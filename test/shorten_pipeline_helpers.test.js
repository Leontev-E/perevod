'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  scanSite,
  buildWriterBatches,
  distributeBudget,
  convergeToTarget,
  tighteningCallLimit,
  writerStageComplete,
  combineWriterResponses,
  integritySnapshot,
  verifyIntegrity,
} = require('../src/shortenPipeline');

test('writer batch budgets add up and every unit is assigned exactly once', () => {
  const units = [
    { gid: 'a', sectionId: 's1', text: 'One two three four five six.', words: 6 },
    { gid: 'b', sectionId: 's1', text: 'Seven eight nine ten.', words: 4 },
    { gid: 'c', sectionId: 's2', text: 'Another compact section with five words.', words: 6 },
  ];
  const sections = [
    { sectionId: 's1', role: 'story', priority: 'high' },
    { sectionId: 's2', role: 'proof', priority: 'medium' },
  ];
  const batches = buildWriterBatches(units, sections, { s1: 7, s2: 4 });

  assert.equal(batches.reduce((sum, batch) => sum + batch.targetWords, 0), 11);
  assert.deepEqual(batches.flatMap((batch) => batch.units.map((unit) => unit.gid)).sort(), ['a', 'b', 'c']);
  assert.deepEqual(distributeBudget([[units[0]], [units[1]]], 7), [4, 3]);
});

test('measured convergence keeps tightening until the result reaches the target range', async () => {
  assert.equal(typeof convergeToTarget, 'function', 'convergeToTarget must exist');
  const words = (prefix, count) => Array.from({ length: count }, (_, index) => `${prefix}${index}`).join(' ');
  const units = [
    { gid: 'a', sectionId: 's1', text: words('a', 100), words: 100 },
    { gid: 'b', sectionId: 's2', text: words('b', 100), words: 100 },
  ];
  const sections = [
    { sectionId: 's1', role: 'story', priority: 'low', sourceWords: 100, minimumWords: 0 },
    { sectionId: 's2', role: 'proof', priority: 'medium', sourceWords: 100, minimumWords: 0 },
  ];
  let calls = 0;
  const result = await convergeToTarget({
    units,
    translations: Object.fromEntries(units.map((unit) => [unit.gid, unit.text])),
    sections,
    budgets: { s1: 40, s2: 40 },
    target: { effectiveTarget: 80, upper: 84 },
    maxRounds: 4,
    initialFailures: [{ id: 'a', reasons: ['protected-numbers'], round: 'writer' }],
    rewriteRound: async ({ units: selected }) => {
      calls++;
      const translations = {};
      for (const unit of selected) {
        const tokens = unit.text.split(/\s+/);
        translations[unit.gid] = tokens.slice(0, Math.max(1, Math.floor(tokens.length / 2))).join(' ');
      }
      return {
        translations,
        failures: [],
        complete: true,
        calls: 1,
        vias: ['test'],
        stats: { rewritten: selected.length, kept: 0, omitted: 0, rejected: 0, missing: 0 },
      };
    },
  });

  assert.equal(result.targetMet, true);
  assert.equal(result.finalWords <= 84, true);
  assert.equal(calls, 2, 'one fixed retry is insufficient for a large miss');
  assert.equal(result.rounds.length, 2);
  assert.equal(result.stopReason, 'target-met');
  assert.deepEqual(result.failures, [], 'a successful retry must clear the historical active failure');
  assert.equal(result.complete, true);
});

test('production regression 3609 → 2439 → 1905 continues to the requested 70% range', async () => {
  assert.equal(typeof convergeToTarget, 'function', 'convergeToTarget must exist');
  const makeWords = (count) => Array.from({ length: count }, (_, index) => `w${index}`).join(' ');
  const unit = { gid: 'a', sectionId: 's1', text: makeWords(3609), words: 3609 };
  const nextSizes = [1905, 1300, 1100];
  const result = await convergeToTarget({
    units: [unit],
    translations: { a: makeWords(2439) },
    sections: [{ sectionId: 's1', role: 'main story', priority: 'low', sourceWords: 3609, minimumWords: 0 }],
    budgets: { s1: 1083 },
    target: { effectiveTarget: 1083, upper: 1138 },
    maxRounds: 4,
    maxCalls: 4,
    rewriteRound: async ({ round }) => ({
      translations: { a: makeWords(nextSizes[round - 1]) },
      attemptedIds: ['a'],
      failures: [],
      complete: true,
      calls: 1,
      vias: ['test'],
      stats: { rewritten: 1, kept: 0, omitted: 0, rejected: 0, missing: 0 },
    }),
  });

  assert.equal(result.targetMet, true);
  assert.equal(result.finalWords, 1100);
  assert.equal(result.rounds.length, 3, 'the pipeline must not stop after the observed 1905-word pass');
  assert.equal(result.stopReason, 'target-met');
});

test('production tightening budget covers the measured number of rounds', () => {
  assert.equal(typeof tighteningCallLimit, 'function', 'tighteningCallLimit must exist');
  // The budget was 6 while batches held up to 62 units. Batches are now capped
  // at 20 units (kie times out on the response size, not the prompt), so one
  // tightening round costs several calls and a 3999->950 job measured 10 rounds.
  // The invariant is that the budget stays FINITE and bounded, not that it is small.
  assert.equal(tighteningCallLimit() >= 3, true);
  assert.equal(tighteningCallLimit() <= 200, true, 'the retry budget must stay bounded');
});

test('measured convergence stops a stalled writer instead of spending the full retry budget', async () => {
  assert.equal(typeof convergeToTarget, 'function', 'convergeToTarget must exist');
  const text = Array.from({ length: 100 }, (_, index) => `w${index}`).join(' ');
  const units = [{ gid: 'a', sectionId: 's1', text, words: 100 }];
  let calls = 0;
  const result = await convergeToTarget({
    units,
    translations: { a: text },
    sections: [{ sectionId: 's1', role: 'story', priority: 'low', sourceWords: 100, minimumWords: 0 }],
    budgets: { s1: 40 },
    target: { effectiveTarget: 40, upper: 42 },
    maxRounds: 4,
    rewriteRound: async ({ units: selected }) => {
      calls++;
      return {
        translations: Object.fromEntries(selected.map((unit) => [unit.gid, unit.text])),
        failures: [],
        complete: true,
        calls: 1,
        vias: ['test'],
        stats: { rewritten: 0, kept: selected.length, omitted: 0, rejected: 0, missing: 0 },
      };
    },
  });

  assert.equal(result.targetMet, false);
  assert.equal(result.stopReason, 'no-progress');
  assert.equal(calls, 1);
});

test('convergence enforces a separate writer-call budget', async () => {
  assert.equal(typeof convergeToTarget, 'function', 'convergeToTarget must exist');
  const words = (prefix) => Array.from({ length: 100 }, (_, index) => `${prefix}${index}`).join(' ');
  const units = [
    { gid: 'a', sectionId: 's1', text: words('a'), words: 100 },
    { gid: 'b', sectionId: 's2', text: words('b'), words: 100 },
    { gid: 'c', sectionId: 's3', text: words('c'), words: 100 },
  ];
  let callbackCalls = 0;
  const result = await convergeToTarget({
    units,
    translations: Object.fromEntries(units.map((unit) => [unit.gid, unit.text])),
    sections: ['s1', 's2', 's3'].map((sectionId) => ({
      sectionId,
      role: 'repeat',
      priority: 'low',
      sourceWords: 100,
      minimumWords: 0,
    })),
    budgets: { s1: 30, s2: 30, s3: 30 },
    target: { effectiveTarget: 90, upper: 95 },
    maxRounds: 4,
    maxCalls: 2,
    rewriteRound: async ({ units: selected, remainingCalls }) => {
      callbackCalls++;
      assert.equal(remainingCalls, 2);
      return {
        translations: Object.fromEntries(selected.map((unit) => [unit.gid, unit.text])),
        attemptedIds: selected.slice(0, 2).map((unit) => unit.gid),
        failures: [],
        complete: true,
        calls: 2,
        vias: ['test'],
        stats: { rewritten: 0, kept: 2, omitted: 0, rejected: 0, missing: 0 },
      };
    },
  });

  assert.equal(callbackCalls, 1);
  assert.equal(result.calls, 2);
  assert.equal(result.stopReason, 'call-limit');
});

test('convergence rejects a safe but longer retry and keeps the current candidate', async () => {
  assert.equal(typeof convergeToTarget, 'function', 'convergeToTarget must exist');
  const text = Array.from({ length: 60 }, (_, index) => `w${index}`).join(' ');
  const longer = `${text} ${Array.from({ length: 10 }, (_, index) => `extra${index}`).join(' ')}`;
  const result = await convergeToTarget({
    units: [{ gid: 'a', sectionId: 's1', text, words: 60 }],
    translations: { a: text },
    sections: [{ sectionId: 's1', role: 'story', priority: 'low', sourceWords: 60, minimumWords: 0 }],
    budgets: { s1: 30 },
    target: { effectiveTarget: 30, upper: 32 },
    maxRounds: 3,
    maxCalls: 3,
    rewriteRound: async () => ({
      translations: { a: longer },
      attemptedIds: ['a'],
      failures: [],
      complete: true,
      calls: 1,
      vias: ['test'],
      stats: { rewritten: 1, kept: 0, omitted: 0, rejected: 0, missing: 0 },
    }),
  });

  assert.equal(result.finalWords, 60);
  assert.equal(result.stopReason, 'no-progress');
  assert.equal(result.failures.some((failure) => failure.reasons.includes('non-shortening-result')), true);
});

test('an incomplete writer response cannot become a clean stage merely by hitting the word target', async () => {
  assert.equal(typeof convergeToTarget, 'function', 'convergeToTarget must exist');
  const makeWords = (count) => Array.from({ length: count }, (_, index) => `w${index}`).join(' ');
  const result = await convergeToTarget({
    units: [{ gid: 'a', sectionId: 's1', text: makeWords(100), words: 100 }],
    translations: { a: makeWords(100) },
    sections: [{ sectionId: 's1', role: 'story', priority: 'low', sourceWords: 100, minimumWords: 0 }],
    budgets: { s1: 40 },
    target: { effectiveTarget: 40, upper: 42 },
    maxRounds: 2,
    maxCalls: 2,
    rewriteRound: async () => ({
      translations: { a: makeWords(40) },
      attemptedIds: ['a'],
      failures: [],
      complete: false,
      calls: 1,
      vias: ['test-incomplete'],
      stats: { rewritten: 1, kept: 0, omitted: 0, rejected: 0, missing: 0 },
    }),
  });

  assert.equal(result.targetMet, true);
  assert.equal(result.complete, false);
});

test('an incomplete initial writer response stays incomplete across a successful convergence phase', async () => {
  const makeWords = (count) => Array.from({ length: count }, (_, index) => `w${index}`).join(' ');
  const result = await convergeToTarget({
    units: [{ gid: 'a', sectionId: 's1', text: makeWords(100), words: 100 }],
    translations: { a: makeWords(100) },
    sections: [{ sectionId: 's1', role: 'story', priority: 'low', sourceWords: 100, minimumWords: 0 }],
    budgets: { s1: 40 },
    target: { effectiveTarget: 40, upper: 42 },
    initialResponseComplete: false,
    maxRounds: 2,
    maxCalls: 2,
    rewriteRound: async () => ({
      translations: { a: makeWords(40) },
      attemptedIds: ['a'],
      failures: [],
      complete: true,
      responseComplete: true,
      calls: 1,
      vias: ['test'],
      stats: { rewritten: 1, kept: 0, omitted: 0, rejected: 0, missing: 0 },
    }),
  });

  assert.equal(result.targetMet, true);
  assert.equal(result.responsesComplete, false);
  assert.equal(result.complete, false);
});

test('writer stage is recomputed from final state after a successful repair', () => {
  assert.equal(typeof writerStageComplete, 'function', 'writerStageComplete must exist');
  assert.equal(writerStageComplete({
    responseComplete: true,
    validationFailures: [],
    finalWords: 100,
    upperTarget: 110,
  }), true);
  // A rewrite the gate rejected kept the fragment's valid text: still complete.
  assert.equal(writerStageComplete({
    responseComplete: true,
    validationFailures: [{ id: 'u1', reasons: ['protected-numbers'] }],
    finalWords: 100,
    upperTarget: 110,
  }), true);
  assert.equal(writerStageComplete({
    responseComplete: true,
    validationFailures: [{ id: 'index.html', reasons: ['file-safety-gate'] }],
    finalWords: 100,
    upperTarget: 110,
  }), false);
  assert.equal(writerStageComplete({
    responseComplete: false,
    validationFailures: [],
    finalWords: 100,
    upperTarget: 110,
  }), false);
  assert.equal(typeof combineWriterResponses, 'function', 'combineWriterResponses must exist');
  assert.equal(combineWriterResponses(true, true), true);
  assert.equal(combineWriterResponses(false, true), false, 'a later phase cannot hide an incomplete earlier response');
});

test('convergence derives the selected-section budget from text already saved elsewhere', async () => {
  assert.equal(typeof convergeToTarget, 'function', 'convergeToTarget must exist');
  const text = (prefix, count) => Array.from({ length: count }, (_, index) => `${prefix}${index}`).join(' ');
  const units = [
    { gid: 'a', sectionId: 's1', text: text('a', 100), words: 100 },
    { gid: 'b', sectionId: 's2', text: text('b', 100), words: 100 },
  ];
  let observedBudget = null;
  await convergeToTarget({
    units,
    translations: { a: text('a', 40), b: text('b', 100) },
    sections: [
      { sectionId: 's1', role: 'story', priority: 'high', sourceWords: 100, minimumWords: 0 },
      { sectionId: 's2', role: 'repeat', priority: 'low', sourceWords: 100, minimumWords: 0 },
    ],
    budgets: { s1: 50, s2: 50 },
    target: { effectiveTarget: 100, upper: 105 },
    maxRounds: 1,
    maxCalls: 1,
    rewriteRound: async ({ budgets }) => {
      observedBudget = budgets.s2;
      return {
        translations: { b: text('b', 60) },
        attemptedIds: ['b'],
        failures: [],
        complete: true,
        calls: 1,
        vias: ['test'],
        stats: { rewritten: 1, kept: 0, omitted: 0, rejected: 0, missing: 0 },
      };
    },
  });

  assert.equal(observedBudget, 60, '40 saved words outside the selected section leave a 60-word budget');
});

test('site scan includes persuasive HTML and chat copy while excluding protected mechanics', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shorten-scan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'error'), { recursive: true });
  fs.writeFileSync(path.join(root, 'api.php'), '<?php echo "backend";');
  fs.writeFileSync(path.join(root, 'error', 'index.php'), '<p>Protected error page</p>');
  fs.writeFileSync(path.join(root, 'index.html'), `<!doctype html><html><body>
    <nav><a href="/">Главная</a></nav>
    <main>
      <h2>Почему?</h2>
      <article><p>Эта подробная история объясняет проблему, решение и важную причину доверять предложению без лишних повторов.</p></article>
      <div class="price">Цена до скидки 98 €</div>
      <form><p>Заполните форму, чтобы оформить заказ и подтвердить свой номер телефона.</p><button>Заказать сейчас</button></form>
      <script>const messages=["Когда Анна впервые заметила проблему, она перепробовала несколько привычных способов, но ни один из них не дал устойчивого результата."];</script>
    </main>
  </body></html>`);

  const scan = scanSite(root);
  const texts = scan.eligible.map((unit) => unit.text.trim());

  assert.equal(scan.perFile.some((file) => file.relpath === 'api.php'), false);
  assert.equal(scan.perFile.some((file) => file.relpath.startsWith('error/')), false);
  assert.equal(texts.includes('Почему?'), true);
  assert.equal(texts.some((text) => text.startsWith('Эта подробная история')), true);
  assert.equal(texts.some((text) => text.startsWith('Когда Анна впервые')), true);
  assert.equal(texts.some((text) => /Цена до скидки/.test(text)), false);
  assert.equal(texts.some((text) => /Заполните форму/.test(text)), false);
  assert.equal(texts.some((text) => /Заказать сейчас/.test(text)), false);
});

test('integrity snapshot detects any change to images or protected files', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shorten-integrity-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'api.php'), '<?php return true;');
  fs.writeFileSync(path.join(root, 'review.jpg'), Buffer.from([1, 2, 3, 4]));
  fs.writeFileSync(path.join(root, 'index.html'), '<p>Editable copy</p>');

  const before = integritySnapshot(root);
  assert.equal(verifyIntegrity(root, before).ok, true);

  fs.writeFileSync(path.join(root, 'review.jpg'), Buffer.from([9, 9, 9]));
  const result = verifyIntegrity(root, before);
  assert.equal(result.ok, false);
  assert.deepEqual(result.failures, [{ relpath: 'review.jpg', reason: 'changed' }]);
});

test('a repeated label survives the protected-copy gate after a rebuild (job 3nhJYRP0DfAh)', () => {
  const { protectedFingerprints, missingProtected } = require('../src/shortenPipeline');
  const { makeFileProcessor } = require('../src/extract');
  const html = '<html><body><div class="chat"><p>Потребител пише съобщение</p><p>Потребител пише съобщение</p></div><p>Дълъг основен текст за продукта.</p></body></html>';
  const scanned = makeFileProcessor('index.html', html).units.map(u => ({ ...u, repeats: u.text.trim() === 'Потребител пише съобщение' ? 2 : 1 }));
  const rescanned = makeFileProcessor('index.html', html).units; // no `repeats`, like the gate's re-scan
  assert.deepEqual(missingProtected(protectedFingerprints(scanned), protectedFingerprints(rescanned)), []);
  assert.ok(protectedFingerprints(rescanned).size >= 1);
});
