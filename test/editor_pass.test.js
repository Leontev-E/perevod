'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
// Settings live in DATA_DIR; every test file gets its own so parallel test
// processes never race on one settings.json.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'perevod-test-'));

const ai = require('../src/ai');
const controller = require('../src/agents/controller');

const params = { country: 'PL', language: 'Polish', currency: 'PLN', offerName: 'Cardiox', newPrice: '149', oldPrice: '298', discount: '50%' };

function withAi(overrides, run) {
  const saved = {};
  for (const k of Object.keys(overrides)) { saved[k] = ai[k]; ai[k] = overrides[k]; }
  return Promise.resolve().then(run).finally(() => Object.assign(ai, saved));
}

test('the native-editor pass sees the whole file with full source text and applies only safe improvements', async () => {
  let seen = null;
  const fragments = [
    { id: 't1', ctx: 'h1', src: 'Суставы перестают болеть', cur: 'Stawy przestają boleć' },
    { id: 't2', ctx: 'p', src: 'Закажите со скидкой {discount} сегодня', cur: 'Zamów z rabatem {discount} dzisiaj' },
    { id: 't3', ctx: 'p', src: 'Отзыв', cur: 'Opinia' },
  ];
  await withAi({
    toolCall: async (args) => {
      seen = args;
      return { obj: { improved: {
        t1: 'Stawy przestają boleć raz na zawsze',
        t2: 'Zamów dzisiaj z rabatem',                   // dropped the placeholder -> rejected
        t3: "I'm sorry, I cannot translate this text.",  // refusal -> rejected
      } } };
    },
  }, async () => {
    const r = await controller.reviewFile('index.html', fragments, params, { pageSummary: 'Sells a joint gel.', terminology: [{ src: 'Заказать', target: 'Zamów' }] }, 'discount');
    assert.deepEqual(r.improved, { t1: 'Stawy przestają boleć raz na zawsze' });
    assert.equal(r.rejected, 2);
    assert.equal(seen.role, 'text');
    assert.equal(seen.toolName, 'review');
    assert.match(seen.stableSystem, /native Polish/i);
    assert.match(seen.stableSystem, /PAGE CONTEXT: Sells a joint gel\./);
    assert.match(seen.stableSystem, /"Заказать"→"Zamów"/);
    assert.match(seen.stableSystem, /149/);
    assert.match(seen.user, /"src":"Закажите со скидкой \{discount\} сегодня"/);
  });
});

test('quality mode runs the second review on the strong tier', async () => {
  const roles = [];
  await withAi({
    toolCall: async (args) => { roles.push(args.role); return { obj: { improved: {} } }; },
  }, async () => {
    await controller.reviewFile('a.html', [{ id: 'x', src: 's', cur: 'c' }], params, {}, 'discount', { strong: true });
    await controller.reviewFile('a.html', [{ id: 'x', src: 's', cur: 'c' }], params, {}, 'discount');
  });
  assert.deepEqual(roles, ['strong', 'text']);
  const sys = controller.reviewSystem(params, {}, 'discount', { strong: true });
  assert.match(sys, /second, senior/);
});

test('the pipeline wires the editor pass (full fragments, quality = one review on the strong tier) instead of the truncated polish', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'pipeline.js'), 'utf8');
  assert.match(source, /controller\.reviewFile\(/);
  assert.match(source, /src: String\(u\.text\), cur: String\(map\[u\.id\]\)/);
  assert.doesNotMatch(source, /slice\(0, 300\)/);
  // One review; quality mode runs it on the strong tier rather than adding a
  // second sequential pass (two passes held a job for 20 minutes).
  assert.match(source, /const passes = \[\{ strong: !!params\.qualityMode \}\]/);
  // The site artifact now carries the page story every batch translates with.
  const ctrl = fs.readFileSync(path.join(__dirname, '..', 'src', 'agents', 'controller.js'), 'utf8');
  assert.match(ctrl, /pageSummary/);
  const text = fs.readFileSync(path.join(__dirname, '..', 'src', 'agents', 'textAgent.js'), 'utf8');
  assert.match(text, /PAGE CONTEXT/);
});
