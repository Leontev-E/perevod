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
const closerouter = require('../src/closerouter');

function withKeys(keys, run) {
  const previous = settings.getCloserouterKeys();
  settings.setCloserouterKeys(keys);
  return Promise.resolve().then(run).finally(() => settings.setCloserouterKeys(previous));
}

function reply(status, body) {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) };
}

test('a forced tool call on /messages comes back as typed JSON with cacheable system blocks', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  let seen = null;
  global.fetch = async (url, options) => {
    seen = { url, body: JSON.parse(options.body), headers: options.headers };
    return reply(200, {
      content: [{ type: 'tool_use', name: 'translations', input: { translations: { a: 'Cześć' } } }],
      stop_reason: 'tool_use',
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 7 },
    });
  };
  try {
    await withKeys(['closerouter_test'], async () => {
      const r = await closerouter.messagesTool({
        model: 'anthropic/claude-sonnet-5',
        system: [{ type: 'text', text: 'stable', cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: 'x' }],
        toolName: 'translations',
        schema: { type: 'object' },
      });
      assert.equal(r.via, 'tool');
      assert.deepEqual(r.obj, { translations: { a: 'Cześć' } });
      assert.equal(r.usage.cache_read_input_tokens, 7);
      assert.match(seen.url, /\/v1\/messages$/);
      assert.equal(seen.headers.Authorization, 'Bearer closerouter_test');
      assert.equal(seen.body.tool_choice.name, 'translations');
      assert.equal(seen.body.system[0].cache_control.type, 'ephemeral');
      assert.equal(seen.body.temperature, 0);
    });
  } finally {
    global.fetch = previousFetch;
  }
});

test('gateway error shapes are classified: credits, auth, unknown model', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  try {
    await withKeys(['closerouter_test'], async () => {
      global.fetch = async () => reply(402, { error: { code: 'insufficient_credits', message: 'Insufficient credits', status: 402 } });
      await assert.rejects(() => closerouter.messages({ messages: [{ role: 'user', content: 'x' }], retries: 0 }), e => e.credits === true);
      assert.equal(closerouter.creditsExhausted(), true);

      global.fetch = async () => reply(401, { error: { code: 'invalid_api_key', message: 'Invalid API key', status: 401 } });
      await assert.rejects(() => closerouter.chat({ model: 'x/y', messages: [], retries: 0 }), e => e.auth === true);

      global.fetch = async () => reply(404, { error: { code: 'model_not_found', message: "Model 'x/y' was not found or is unavailable", status: 404 } });
      await assert.rejects(() => closerouter.chat({ model: 'x/y', messages: [], retries: 0 }), e => e.unsupported === true);

      // A success clears the sticky out-of-credits state.
      global.fetch = async () => reply(200, { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' });
      const r = await closerouter.messages({ model: 'anthropic/claude-haiku-4.5', messages: [{ role: 'user', content: 'x' }], retries: 0 });
      assert.equal(r.text, 'ok');
      assert.equal(closerouter.creditsExhausted(), false);
    });
  } finally {
    global.fetch = previousFetch;
    closerouter._state.creditsAt = 0;
    closerouter._state.fails = 0; closerouter._state.until = 0;
  }
});

test('a second key takes over when the first one is out of credits', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  const seen = [];
  global.fetch = async (_url, options) => {
    const key = String(options.headers.Authorization).replace('Bearer ', '');
    seen.push(key);
    if (key === 'dead') return reply(402, { error: { message: 'Insufficient credits' } });
    return reply(200, { content: [{ type: 'text', text: 'paid' }], stop_reason: 'end_turn' });
  };
  try {
    await withKeys(['dead', 'funded'], async () => {
      const r = await closerouter.messages({ model: 'anthropic/claude-haiku-4.5', messages: [{ role: 'user', content: 'x' }], retries: 0 });
      assert.equal(r.text, 'paid');
      assert.deepEqual(seen, ['dead', 'funded']);
      assert.equal(closerouter.activeKey(), 'funded');
    });
  } finally {
    global.fetch = previousFetch;
    closerouter._state.creditsAt = 0;
  }
});

test('the credits endpoint shape {data:{total_credits,total_usage}}: total_credits IS the balance', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  global.fetch = async () => reply(200, { data: { total_credits: 143.064, total_usage: 0.864 } });
  try {
    await withKeys(['closerouter_test'], async () => {
      const c = await closerouter.getCredits();
      assert.equal(c.total, 143.064);
      assert.equal(c.used, 0.864);
      assert.ok(Math.abs(c.remaining - 143.064) < 0.001);
      const budget = await closerouter.checkBudget();
      assert.equal(budget.ok, true);
      assert.ok(budget.balance > 100);
    });
    // Real 2026-10-06 shape: lifetime usage above the balance must NOT read as negative.
    global.fetch = async () => reply(200, { data: { total_credits: 41.76864255, total_usage: 102.15926443 } });
    await withKeys(['closerouter_test'], async () => {
      const budget = await closerouter.checkBudget();
      assert.equal(budget.ok, true);
      assert.ok(Math.abs(budget.balance - 41.7686) < 0.001);
    });
    global.fetch = async () => reply(200, { data: { total_credits: 0, total_usage: 10 } });
    await withKeys(['closerouter_test'], async () => {
      const budget = await closerouter.checkBudget();
      assert.equal(budget.ok, false);
      assert.match(budget.message, /closerouter/);
    });
  } finally {
    global.fetch = previousFetch;
  }
});

test('chat completions read json_object content and function-call arguments', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  let body = null;
  global.fetch = async (_url, options) => {
    body = JSON.parse(options.body);
    return reply(200, { choices: [{ finish_reason: 'stop', message: { content: '{"translations":{"a":"b"}}' } }] });
  };
  try {
    await withKeys(['closerouter_test'], async () => {
      const r = await closerouter.chatJson({ model: 'google/gemini-3.1-pro', messages: [{ role: 'user', content: 'x' }], retries: 0 });
      assert.deepEqual(r.obj, { translations: { a: 'b' } });
      assert.equal(body.response_format.type, 'json_object');
    });
    global.fetch = async () => reply(200, { choices: [{ message: { tool_calls: [{ function: { name: 'f', arguments: '{"k":1}' } }] } }] });
    await withKeys(['closerouter_test'], async () => {
      const r = await closerouter.chat({ model: 'openai/gpt-5.5', messages: [], tools: [{ type: 'function', function: { name: 'f', parameters: {} } }], retries: 0 });
      assert.deepEqual(r.toolInput, { k: 1 });
    });
  } finally {
    global.fetch = previousFetch;
  }
});
