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

test('with a closerouter key the Anthropic tier is served by /messages, with the system prompt as cacheable blocks', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  let seen = null;
  global.fetch = async (url, options) => {
    seen = { url, body: JSON.parse(options.body) };
    return reply(200, { content: [{ type: 'tool_use', name: 'emit', input: { ok: true } }], stop_reason: 'tool_use' });
  };
  try {
    await withProviders({ closerouterKeys: ['closerouter_x'] }, async () => {
      assert.equal(ai.textProvider(), 'closerouter');
      assert.equal(ai.claudeLikelyDown(), false);
      const r = await ai.claudeToolJson({ system: ai.systemBlocks('stable part', 'dynamic part'), messages: [{ role: 'user', content: 'hi' }], model: 'strong', schema: { type: 'object' } });
      assert.equal(r.provider, 'closerouter');
      assert.deepEqual(r.obj, { ok: true });
      assert.match(seen.url, /closerouter\.dev\/v1\/messages$/);
      assert.equal(seen.body.model, cfg.closerouter.models.strong);
      assert.equal(seen.body.system[0].cache_control.type, 'ephemeral');
      assert.equal(seen.body.system[1].text, 'dynamic part');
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
    if (url.endsWith('/messages')) {
      return reply(200, { content: [{ type: 'tool_use', name: 'result', input: { names: ['Osteo9'] } }], stop_reason: 'tool_use' });
    }
    return reply(500, { error: { message: 'unexpected ' + body.model } });
  };
  try {
    await withProviders({ closerouterKeys: ['closerouter_x'] }, async () => {
      const r = await ai.orchestrateJson({ instructions: 'extract', input: 'text', effort: 'low' });
      assert.deepEqual(r.obj, { names: ['Osteo9'] });
      assert.match(r.via, /^closerouter:/);
      assert.deepEqual(calls, ['/messages']);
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
      assert.equal(text.balance, 4);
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
