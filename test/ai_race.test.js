'use strict';

// The model chain races a slow primary with cross-vendor backups, aborts losing
// hedged requests when a winner settles, and hands over on 504 or transient 403.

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

test('cross-vendor model chains and hedge thresholds match config', () => {
  assert.deepEqual(ai.modelChain('gptStrong', 'gpt').slice(0, 2), [cfg.closerouter.models.gptStrong, cfg.closerouter.models.backups[0]]);
  assert.deepEqual(ai.modelChain('text', 'text').slice(0, 2), [cfg.closerouter.models.text, cfg.closerouter.models.backups[0]]);
  assert.deepEqual(ai.modelChain('vision', 'vision').slice(0, 2), [cfg.closerouter.models.vision, cfg.closerouter.models.visionBackups[0]]);
  assert.equal(ai.hedgeFor(150000), 67500);
  assert.equal(ai.hedgeFor(20000), 25000);
  assert.equal(ai.hedgeFor(600000), 90000);
});

test('a slow primary is joined by the backup, the first usable answer wins, and the loser is aborted', async () => {
  const started = [];
  const aborted = [];
  const t0 = Date.now();
  const r = await ai.raceChain(['a', 'b', 'c'], async (m, signal) => {
    started.push(m);
    if (signal) signal.addEventListener('abort', () => aborted.push(m));
    return m === 'a' ? wait(500, { m }) : wait(10, { m });
  }, { hedgeAfterMs: 40 });
  assert.equal(r.out.m, 'b');
  assert.deepEqual(started, ['a', 'b'], 'never more than two at a time');
  assert.deepEqual(aborted, ['a'], 'losing hedged request is aborted');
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

test('a gateway 504 goes to the backup at once without retrying the primary', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  const prevKeys = settings.getCloserouterKeys();
  const calls = [];
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, model: body.model, instructions: body.instructions, toolChoice: body.tool_choice });
    if (body.model === cfg.closerouter.models.gptStrong) return reply(504, '<!DOCTYPE html><title>Error 504</title>', 'text/html');
    return reply(200, { status: 'completed', output: [{ type: 'function_call', name: 'emit', arguments: JSON.stringify({ ok: body.model }) }] });
  };
  settings.setCloserouterKeys(['closerouter_x']);
  try {
    const r = await ai.gptToolJson({ instructions: 'Translate.', input: 'Szia', toolName: 'emit', schema: { type: 'object' }, model: 'gptStrong', retries: 1 });
    assert.deepEqual(r.obj, { ok: cfg.closerouter.models.backups[0] });
    assert.deepEqual(calls.map(c => c.model), [cfg.closerouter.models.gptStrong, cfg.closerouter.models.backups[0]], '504 is not retried on primary');
    assert.match(calls[1].url, /\/responses$/);
    assert.deepEqual(calls[1].toolChoice, { type: 'function', name: 'emit' });
    assert.match(String(calls[1].instructions), /Translate\./);
  } finally {
    global.fetch = previousFetch;
    settings.setCloserouterKeys(prevKeys);
  }
});

test('transient HTTP 403 temporarily unavailable moves to backup instead of failing auth', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  const prevKeys = settings.getCloserouterKeys();
  const calls = [];
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body.model);
    if (body.model === cfg.closerouter.models.text) {
      return reply(403, { error: { message: 'The provider is temporarily unavailable. Retry shortly.' } });
    }
    return reply(200, { status: 'completed', output: [{ type: 'function_call', name: 'emit', arguments: JSON.stringify({ ok: body.model }) }] });
  };
  settings.setCloserouterKeys(['closerouter_x']);
  try {
    const r = await ai.claudeToolJson({ system: 'Translate.', messages: [{ role: 'user', content: 'Hi' }], toolName: 'emit', schema: { type: 'object' }, model: 'text', retries: 1 });
    assert.deepEqual(r.obj, { ok: cfg.closerouter.models.backups[0] });
    assert.deepEqual(calls, [cfg.closerouter.models.text, cfg.closerouter.models.backups[0]]);
  } finally {
    global.fetch = previousFetch;
    settings.setCloserouterKeys(prevKeys);
  }
});
