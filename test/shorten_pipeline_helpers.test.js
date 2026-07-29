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
