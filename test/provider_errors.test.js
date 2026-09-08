'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
{
  const os = require('node:os');
  const fs = require('node:fs');
  const path = require('node:path');
  // Own DATA_DIR per test process: settings.json must not be shared with
  // other test files running in parallel.
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'perevod-test-'));
  // Env keys are a legacy fallback merged into every key pool; on a server
  // that sets them (prod .env) they would leak into these assertions.
  for (const v of ['KIE_API_KEY', 'KIE_API_KEY_BACKUP', 'CLOSEROUTER_API_KEY', 'CLOSEROUTER_API_KEY_BACKUP']) delete process.env[v];
}
const fs = require('fs');
const path = require('path');

const kie = require('../src/kie');

function mockFetch(body, { status = 200 } = {}) {
  return async () => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
}

// kie answers HTTP 200 and puts the real verdict in the body. Reading that body
// as a payload is what let a job "succeed" with nothing translated.
test('an out-of-credits body is an error, not an answer', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  global.fetch = mockFetch({ code: 402, msg: 'Credits insufficient : Your current balance…', data: null });
  try {
    await assert.rejects(
      () => kie.gptJson({ instructions: 'x', input: 'y', retries: 0 }),
      (err) => err && err.credits === true && err.providerCode === 402,
    );
    assert.equal(kie.creditsExhausted(), true);
  } finally {
    global.fetch = previousFetch;
  }
});

test('a rate-limit body is retried and then reported', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls++;
    return { ok: true, status: 200, text: async () => JSON.stringify({ code: 429, msg: 'Your call frequency is too high.' }) };
  };
  try {
    await assert.rejects(
      () => kie.gptJson({ instructions: 'x', input: 'y', retries: 1 }),
      (err) => err && err.rateLimited === true,
    );
    assert.ok(calls > 1, 'a rate limit deserves at least one retry');
  } finally {
    global.fetch = previousFetch;
  }
});

test('a healthy body still comes back untouched', { concurrency: false }, async () => {
  const previousFetch = global.fetch;
  global.fetch = mockFetch({ code: 200, msg: 'success', output_text: '{"ok":true}' });
  try {
    const { obj } = await kie.gptJson({ instructions: 'x', input: 'y', retries: 0 });
    assert.deepEqual(obj, { ok: true });
    assert.equal(kie.creditsExhausted(), false, 'a success clears the out-of-credits flag');
  } finally {
    global.fetch = previousFetch;
  }
});

test('the budget preflight blocks a job on an empty balance', { concurrency: false }, async () => {
  const settings = require('../src/settings');
  const previousFetch = global.fetch;
  const previousKeys = settings.getKieKeys();
  settings.setKieKeys(['probe-key']);
  try {
    global.fetch = mockFetch({ code: 200, msg: 'success', data: -284.27 });
    const broke = await kie.checkBudget();
    assert.equal(broke.ok, false);
    assert.equal(broke.balance, -284.27);
    assert.match(broke.message, /кредит/i);

    global.fetch = mockFetch({ code: 200, msg: 'success', data: 42.5 });
    const funded = await kie.checkBudget();
    assert.equal(funded.ok, true);
    assert.equal(funded.balance, 42.5);

    // An unreachable probe must never block a paid account.
    global.fetch = async () => { throw new Error('network down'); };
    const unknown = await kie.checkBudget();
    assert.equal(unknown.ok, true);
    assert.equal(unknown.unknown, true);
  } finally {
    global.fetch = previousFetch;
    settings.setKieKeys(previousKeys);
  }
});

test('the pipeline refuses to ship a mostly-untranslated archive', () => {
  // The gate itself needs the whole pipeline to exercise, so this pins the
  // contract: a preflight before the work, and a completeness check after the
  // translation that THROWS instead of continuing to zip.
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'pipeline.js'), 'utf8');
  assert.match(source, /ai\.checkBudget\(\)/);
  assert.match(source, /missRatio\s*>\s*0\.15/);
  const gate = source.slice(source.indexOf('const missRatio'), source.indexOf('const missRatio') + 900);
  assert.match(gate, /throw new Error/);
  // The shortener shares the same exposure.
  const shorten = fs.readFileSync(path.join(__dirname, '..', 'src', 'shortenPipeline.js'), 'utf8');
  assert.match(shorten, /ai\.checkBudget\(\)/);
});

test('a second key takes over when the first runs out', { concurrency: false }, async () => {
  const settings = require('../src/settings');
  const previousFetch = global.fetch;
  const previousKeys = settings.getKieKeys();
  const seen = [];
  global.fetch = async (_url, options) => {
    const key = String(options.headers.Authorization || '').replace('Bearer ', '');
    seen.push(key);
    if (key === 'dead-key') {
      return { ok: true, status: 200, text: async () => JSON.stringify({ code: 402, msg: 'Credits insufficient' }) };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, output_text: '{"ok":true}' }) };
  };
  try {
    settings.setKieKeys(['dead-key', 'funded-key']);
    const { obj } = await kie.gptJson({ instructions: 'x', input: 'y', retries: 0 });
    assert.deepEqual(obj, { ok: true });
    assert.deepEqual(seen, ['dead-key', 'funded-key']);
    // The parked key is skipped from now on instead of being retried per call.
    assert.equal(kie.activeKey(), 'funded-key');
  } finally {
    global.fetch = previousFetch;
    settings.setKieKeys(previousKeys);
  }
});

test('keys are stored as a list and the first one stays the primary', () => {
  const settings = require('../src/settings');
  const previousKeys = settings.getKieKeys();
  try {
    settings.setKieKeys(['aaa', 'bbb', 'aaa']);
    assert.deepEqual(settings.getKieKeys(), ['aaa', 'bbb']);
    assert.equal(settings.getKieKey(), 'aaa');
    assert.equal(settings.maskedKieKeys().length, 2);
  } finally {
    settings.setKieKeys(previousKeys);
  }
});

test('a job interrupted by a restart is closed, not left spinning', () => {
  const os = require('os');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'perevod-jobs-'));
  const previous = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  // config + jobs read DATA_DIR at require time, so load them fresh.
  for (const mod of ['../src/config', '../src/jobs']) delete require.cache[require.resolve(mod)];
  try {
    const jobs = require('../src/jobs');
    const dir = path.join(dataDir, 'jobs', 'zombie');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ id: 'zombie', status: 'running' }));
    jobs.failInterruptedJobs();
    const after = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    assert.equal(after.status, 'error');
    assert.match(after.statusMsg, /перезапуск/i);
  } finally {
    if (previous == null) delete process.env.DATA_DIR; else process.env.DATA_DIR = previous;
    for (const mod of ['../src/config', '../src/jobs']) delete require.cache[require.resolve(mod)];
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
