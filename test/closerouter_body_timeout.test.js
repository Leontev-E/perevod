'use strict';

// The request timeout must cover the whole answer, not just its headers: the
// gateway can answer "200" at once and then hold the body while the model
// thinks. With the timer cleared on the headers a planner call waited 27+
// minutes (job oeNl41Ls27Je, 2026-09-24).

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const cfg = require('../src/config');
const closerouter = require('../src/closerouter');

test('a body that never finishes ends in a timeout, not a hang', async () => {
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{"output":');   // headers and a first chunk, then silence
  });
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const saved = cfg.closerouter.baseUrl;
  cfg.closerouter.baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  try {
    const t0 = Date.now();
    await assert.rejects(
      closerouter.request('/responses', { model: 'x' }, { retries: 0, timeoutMs: 300, key: 'test-key' }),
      (error) => error.timeout === true,
    );
    assert.ok(Date.now() - t0 < 3000, 'the call gave up at its timeout');
  } finally {
    cfg.closerouter.baseUrl = saved;
    for (const s of sockets) s.destroy();
    await new Promise(resolve => server.close(resolve));
  }
});
