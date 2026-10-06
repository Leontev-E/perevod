'use strict';

// The model chain races a slow primary with its backup (Claude Opus 5.5 first,
// then the rest), and a gateway 504 is a slow model, not a retry.

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'perevod-race-'));
for (const v of ['KIE_API_KEY', 'KIE_API_KEY_BACKUP', 'CLOSEROUTER_API_KEY', 'CLOSEROUTER_API_KEY_BACKUP']) delete process.env[v];

const settings = require('../src/settings');
const cfg = require('../src/config');
const ai = require('../src/ai');

const wait = (ms, value) => new Promise(resolve => setTimeout(() => resolve(value), ms));

test('Claude Opus 5.5 is the first backup for text and for pictures', () => {
  assert.deepEqual(ai.modelChain('gptStrong', 'gpt').slice(0, 2), ['openai/gpt-6-astra', 'anthropic/claude-opus-5.5']);
  assert.deepEqual(ai.modelChain('text', 'text').slice(0, 2), ['openai/gpt-6-astra', 'anthropic/claude-opus-5.5']);
  assert.deepEqual(ai.modelChain('vision', 'vision').slice(0, 2), ['openai/gpt-6-astra', 'anthropic/claude-opus-5.5']);
  assert.equal(ai.hedgeFor(150000), 75000);
  assert.equal(ai.hedgeFor(20000), 30000);
  assert.equal(ai.hedgeFor(600000), 120000);
});

test('a slow primary is joined by the backup, and the first usable answer wins', async () => {
  const started = [];
  const t0 = Date.now();
  const r = await ai.raceChain(['a', 'b', 'c'], async (m) => {
    started.push(m);
    return m === 'a' ? wait(500, { m }) : wait(10, { m });
  }, { hedgeAfterMs: 40 });
  assert.equal(r.out.m, 'b');
  assert.deepEqual(started, ['a', 'b'], 'never more than two at a time');
  assert.ok(Date.now() - t0 < 300);
});

test('a failure or an unusable answer hands over at once; out of credits stops everything', async () => {
  const failed = await ai.raceChain(['a', 'b'], async (m) => { if (m === 'a') throw new Error('502'); return { m }; }, { hedgeAfterMs: 5000 });
  assert.equal(failed.out.m, 'b');
  const prose = await ai.raceChain(['a', 'b'], async (m) => ({ m, tool: m === 'b' }), { hedgeAfterMs: 5000, usable: o => o.tool });
  assert.equal(prose.out.m, 'b');
  const none = await ai.raceChain(['a', 'b'], async (m) => ({ m, tool: false }), { usable: o => o.tool });
  assert.equal(none.out, undefined);
  assert.equal(none.prose.m, 'a', 'the first prose answer is kept for the caller');
  const started = [];
  const broke = await ai.raceChain(['a', 'b'], async (m) => { started.push(m); const e = new Error('402'); e.credits = true; throw e; }, { hedgeAfterMs: 5000 });
  assert.equal(broke.lastErr.credits, true);
  assert.deepEqual(started, ['a']);
});

function reply(status, body, contentType = 'application/json') {
  return { ok: status < 400, status, headers: { get: () => contentType }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
}

test('a gateway 504 goes to the backup at once, and the GPT route reaches Claude Opus 5.5 on /messages', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  const prevKeys = settings.getCloserouterKeys();
  const calls = [];
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, model: body.model, system: body.system, toolChoice: body.tool_choice });
    if (body.model === 'openai/gpt-6-astra') return reply(504, '<!DOCTYPE html><title>Error 504</title>', 'text/html');
    return reply(200, { content: [{ type: 'tool_use', name: 'emit', input: { ok: body.model } }], stop_reason: 'tool_use' });
  };
  settings.setCloserouterKeys(['closerouter_x']);
  try {
    const r = await ai.gptToolJson({ instructions: 'Translate.', input: 'Szia', toolName: 'emit', schema: { type: 'object' }, model: 'gptStrong', retries: 1 });
    assert.deepEqual(r.obj, { ok: 'anthropic/claude-opus-5.5' });
    assert.deepEqual(calls.map(c => c.model), ['openai/gpt-6-astra', 'anthropic/claude-opus-5.5'], 'the 504 is not retried on Astra');
    assert.match(calls[1].url, /\/messages$/);
    assert.deepEqual(calls[1].toolChoice, { type: 'tool', name: 'emit' });
    assert.match(JSON.stringify(calls[1].system), /Translate\./);
  } finally {
    global.fetch = previousFetch;
    settings.setCloserouterKeys(prevKeys);
  }
});
