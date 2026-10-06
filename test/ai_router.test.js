'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
// Settings live in DATA_DIR; every test file gets its own so parallel test
// processes never race on one settings.json.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'perevod-test-'));
// Env keys are a legacy fallback that settings.js merges into every pool. On a
// server that has them set (prod .env) they would leak into these assertions,
// so the key tests run against the settings file alone.
for (const v of ['KIE_API_KEY', 'KIE_API_KEY_BACKUP', 'CLOSEROUTER_API_KEY', 'CLOSEROUTER_API_KEY_BACKUP']) delete process.env[v];

const settings = require('../src/settings');
const cfg = require('../src/config');
const ai = require('../src/ai');
const closerouter = require('../src/closerouter');

function reply(status, body) {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) };
}

async function withProviders({ closerouterKeys = [], kieKeys = [] }, run) {
  const prevCr = settings.getCloserouterKeys();
  const prevKie = settings.getKieKeys();
  settings.setCloserouterKeys(closerouterKeys);
  settings.setKieKeys(kieKeys);
  try { return await run(); }
  finally { settings.setCloserouterKeys(prevCr); settings.setKieKeys(prevKie); }
}

test('roles and legacy kie ids resolve to closerouter model ids', () => {
  assert.equal(ai.crModel('text'), cfg.closerouter.models.text);
  assert.equal(ai.crModel('strong'), cfg.closerouter.models.strong);
  assert.equal(ai.crModel(undefined, 'gpt'), cfg.closerouter.models.gpt);
  assert.equal(ai.crModel('claude-opus-4-8'), 'anthropic/claude-opus-4.8');
  assert.equal(ai.crModel('gpt-5-6-sol'), 'openai/gpt-5.6-sol');
  assert.equal(ai.crModel('vendor/custom-model'), 'vendor/custom-model');
});

test('a map returned as a JSON string is parsed into an object', () => {
  const obj = ai.normalizeObj({ translations: '{"a":"b","c":"d"}', note: 'plain' });
  assert.deepEqual(obj.translations, { a: 'b', c: 'd' });
  assert.equal(obj.note, 'plain');
});

// A /responses reply carrying one forced function call.
function fnCall(name, args, extra = {}) {
  return { status: 'completed', output: [{ type: 'function_call', name, arguments: JSON.stringify(args) }], ...extra };
}
// The same forced tool answer in the shape of the endpoint that was called:
// the chain mixes OpenAI models (/responses) and Anthropic ones (/messages).
function toolReply(url, name, args) {
  return /\/messages$/.test(url)
    ? reply(200, { content: [{ type: 'tool_use', name, input: args }], stop_reason: 'tool_use' })
    : reply(200, fnCall(name, args));
}

test('an OpenAI model on a role is called on its native /responses: system as instructions, forced function tool, role effort', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  let seen = null;
  global.fetch = async (url, options) => {
    seen = { url, body: JSON.parse(options.body) };
    return reply(200, fnCall('emit', { ok: true }));
  };
  try {
    await withProviders({ closerouterKeys: ['closerouter_x'] }, async () => {
      assert.equal(ai.textProvider(), 'closerouter');
      assert.equal(ai.claudeLikelyDown(), false);
      const r = await ai.claudeToolJson({ system: ai.systemBlocks('stable part', 'dynamic part'), messages: [{ role: 'user', content: 'hi' }], model: 'strong', schema: { type: 'object' } });
      assert.equal(r.provider, 'closerouter');
      assert.deepEqual(r.obj, { ok: true });
      assert.equal(r.stopReason, 'tool_use');
      assert.match(seen.url, /closerouter\.dev\/v1\/responses$/);
      assert.equal(seen.body.model, cfg.closerouter.models.strong);
      // GPT-6 Astra on the /messages shim dropped all three of these (2026-09-23).
      assert.equal(seen.body.instructions, 'stable part\n\ndynamic part');
      assert.deepEqual(seen.body.tool_choice, { type: 'function', name: 'emit' });
      assert.equal(seen.body.tools[0].type, 'function');
      assert.deepEqual(seen.body.input, [{ role: 'user', content: [{ type: 'input_text', text: 'hi' }] }]);
      assert.equal(seen.body.reasoning.effort, cfg.closerouter.efforts.strong);
    });
  } finally {
    global.fetch = previousFetch;
  }
});

test('an Anthropic model is still served by /messages, with the system prompt as cacheable blocks', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  let seen = null;
  global.fetch = async (url, options) => {
    seen = { url, body: JSON.parse(options.body) };
    return reply(200, { content: [{ type: 'tool_use', name: 'emit', input: { ok: true } }], stop_reason: 'tool_use' });
  };
  try {
    await withProviders({ closerouterKeys: ['closerouter_x'] }, async () => {
      const r = await ai.claudeToolJson({ system: ai.systemBlocks('stable part', 'dynamic part'), messages: [{ role: 'user', content: 'hi' }], model: 'anthropic/claude-fable-5', schema: { type: 'object' } });
      assert.deepEqual(r.obj, { ok: true });
      assert.match(seen.url, /closerouter\.dev\/v1\/messages$/);
      assert.equal(seen.body.model, 'anthropic/claude-fable-5');
      assert.equal(seen.body.system[0].cache_control.type, 'ephemeral');
      assert.equal(seen.body.system[1].text, 'dynamic part');
    });
  } finally {
    global.fetch = previousFetch;
  }
});

test('an image block reaches an OpenAI vision model as input_image', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  let seen = null;
  global.fetch = async (url, options) => {
    seen = { url, body: JSON.parse(options.body) };
    return reply(200, fnCall('image_analysis', { category: 'leave' }));
  };
  try {
    await withProviders({ closerouterKeys: ['closerouter_x'] }, async () => {
      const r = await ai.visionJson({ instructions: 'classify', prompt: 'what is it', imageBase64: 'QUJD', mime: 'image/jpeg' });
      assert.deepEqual(r.obj, { category: 'leave' });
      assert.match(seen.url, /\/responses$/);
      assert.equal(seen.body.model, cfg.closerouter.models.vision);
      assert.deepEqual(seen.body.input[0].content, [
        { type: 'input_text', text: 'what is it' },
        { type: 'input_image', image_url: 'data:image/jpeg;base64,QUJD' },
      ]);
    });
  } finally {
    global.fetch = previousFetch;
  }
});

test('a model down at its vendor hands the same request to the backup at once, without tripping the gateway breaker', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  const models = [];
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    models.push(body.model);
    if (body.model === cfg.closerouter.models.text) {
      return reply(502, { error: { code: 'model_unavailable', message: 'The model is temporarily unavailable. Retry shortly.' } });
    }
    return toolReply(url, 'emit', { ok: body.model });
  };
  try {
    await withProviders({ closerouterKeys: ['closerouter_x'] }, async () => {
      const r = await ai.claudeToolJson({ system: 's', messages: [{ role: 'user', content: 'hi' }], model: 'text', schema: { type: 'object' } });
      assert.deepEqual(r.obj, { ok: cfg.closerouter.models.backups[0] });
      // No retries against the dead model: one attempt, then the backup.
      assert.deepEqual(models, [cfg.closerouter.models.text, cfg.closerouter.models.backups[0]]);
      assert.equal(closerouter.likelyDown(), false);
    });
  } finally {
    global.fetch = previousFetch;
  }
});

test('a forced tool call answered with prose goes to the next model; out of credits stops the chain', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  const models = [];
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    models.push(body.model);
    if (body.model === cfg.closerouter.models.text) {
      return reply(200, { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'What should I do with these fragments?' }] }] });
    }
    return toolReply(url, 'emit', { ok: true });
  };
  try {
    await withProviders({ closerouterKeys: ['closerouter_x'] }, async () => {
      const r = await ai.claudeToolJson({ system: 's', messages: [{ role: 'user', content: 'hi' }], model: 'text', schema: { type: 'object' } });
      assert.deepEqual(r.obj, { ok: true });
      assert.deepEqual(models, [cfg.closerouter.models.text, cfg.closerouter.models.backups[0]]);
    });
    models.length = 0;
    global.fetch = async (url, options) => {
      models.push(JSON.parse(options.body).model);
      return reply(402, { error: { message: 'insufficient credits' } });
    };
    await withProviders({ closerouterKeys: ['closerouter_x'] }, async () => {
      await assert.rejects(() => ai.claudeToolJson({ system: 's', messages: [{ role: 'user', content: 'hi' }], model: 'text', schema: { type: 'object' } }), e => e.credits === true);
      assert.deepEqual(models, [cfg.closerouter.models.text]);
    });
  } finally {
    global.fetch = previousFetch;
  }
});

test('a tool call cut at the output cap reads as max_tokens, and effort never drops below the floor', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  const bodies = [];
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    bodies.push(body);
    if (body.instructions === 'cut') {
      return reply(200, { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [{ type: 'function_call', name: 'emit', arguments: '{"translations":{"a":"b' }] });
    }
    return reply(200, fnCall('emit', { ok: true }));
  };
  try {
    await withProviders({ closerouterKeys: ['closerouter_x'] }, async () => {
      const r = await ai.claudeToolJson({ system: 'cut', messages: [{ role: 'user', content: 'hi' }], model: 'text', schema: { type: 'object' }, maxTokens: 1000 });
      assert.equal(r.stopReason, 'max_tokens');
      assert.equal(r.obj, null);
      assert.ok(bodies[0].max_output_tokens > 1000, 'reasoning gets headroom on top of the answer budget');
      bodies.length = 0;
      await ai.gptToolJson({ instructions: 'ok', input: 'hi', schema: { type: 'object' }, effort: 'low' });
      assert.equal(bodies[0].reasoning.effort, cfg.closerouter.minEffort);
    });
  } finally {
    global.fetch = previousFetch;
  }
});

test('orchestrateJson answers through a forced tool call on closerouter and never returns a refusal object', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push(url.replace(/^.*\/v1/, ''));
    if (url.endsWith('/responses') && body.model === cfg.closerouter.models.orchestrator) {
      return reply(200, fnCall('result', { names: ['Osteo9'] }));
    }
    return reply(500, { error: { message: 'unexpected ' + body.model } });
  };
  try {
    await withProviders({ closerouterKeys: ['closerouter_x'] }, async () => {
      const r = await ai.orchestrateJson({ instructions: 'extract', input: 'text', effort: 'low' });
      assert.deepEqual(r.obj, { names: ['Osteo9'] });
      assert.equal(r.via, 'closerouter:' + cfg.closerouter.models.orchestrator);
      assert.deepEqual(calls, ['/responses']);
    });
  } finally {
    global.fetch = previousFetch;
  }
});

test('a closerouter outage falls through to kie when a kie key exists', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  const urls = [];
  global.fetch = async (url) => {
    urls.push(url);
    if (url.includes('closerouter')) return reply(503, { error: { message: 'gateway down' } });
    return reply(200, { code: 200, output_text: '{"ok":true}' });
  };
  try {
    await withProviders({ closerouterKeys: ['closerouter_x'], kieKeys: ['kie_x'] }, async () => {
      const r = await ai.gptJson({ instructions: 'x', input: 'y', retries: 0 });
      assert.deepEqual(r.obj, { ok: true });
      assert.ok(urls.some(u => u.includes('closerouter')), 'closerouter is tried first');
      assert.ok(urls.some(u => u.includes('api.kie.ai')), 'kie is the fallback');
    });
  } finally {
    global.fetch = previousFetch;
    closerouter._state.fails = 0; closerouter._state.until = 0;
  }
});

test('budget preflight follows the text provider; the image preflight never blocks', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  global.fetch = async (url) => {
    if (url.includes('closerouter')) return reply(200, { data: { total_credits: 5, total_usage: 1 } });
    return reply(200, { code: 200, msg: 'success', data: -3 });
  };
  try {
    await withProviders({ closerouterKeys: ['closerouter_x'], kieKeys: ['kie_x'] }, async () => {
      const text = await ai.checkBudget();
      assert.equal(text.ok, true);
      assert.equal(text.balance, 5);
      const images = await ai.checkImageBudget();
      assert.equal(images.ok, false);
      assert.equal(images.balance, -3);
    });
    await withProviders({ closerouterKeys: [], kieKeys: [] }, async () => {
      const none = await ai.checkBudget();
      assert.equal(none.ok, false);
      assert.match(none.message, /closerouter/);
      const images = await ai.checkImageBudget();
      assert.equal(images.missing, true);
    });
  } finally {
    global.fetch = previousFetch;
  }
});

test('closerouter keys are stored separately from kie keys', () => {
  const prev = settings.getCloserouterKeys();
  try {
    settings.setCloserouterKeys(['closerouter_a', 'closerouter_b', 'closerouter_a']);
    assert.deepEqual(settings.getCloserouterKeys(), ['closerouter_a', 'closerouter_b']);
    assert.equal(settings.getCloserouterKey(), 'closerouter_a');
    assert.equal(settings.maskedCloserouterKey(), '••••••••er_a');
    assert.equal(settings.hasTextProvider(), true);
  } finally {
    settings.setCloserouterKeys(prev);
  }
});

test('a call that times out goes to the backup model instead of being retried on the same one', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  const models = [];
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    models.push(body.model);
    if (body.model === cfg.closerouter.models.text) {
      const e = new Error('This operation was aborted'); e.name = 'AbortError'; throw e;
    }
    return toolReply(url, 'emit', { ok: body.model });
  };
  try {
    await withProviders({ closerouterKeys: ['closerouter_x'] }, async () => {
      const r = await ai.claudeToolJson({ system: 's', messages: [{ role: 'user', content: 'hi' }], model: 'text', schema: { type: 'object' } });
      assert.deepEqual(r.obj, { ok: cfg.closerouter.models.backups[0] });
      assert.deepEqual(models, [cfg.closerouter.models.text, cfg.closerouter.models.backups[0]]);
    });
  } finally {
    global.fetch = previousFetch;
  }
});
