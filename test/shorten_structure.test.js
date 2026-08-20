'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { makeFileProcessor } = require('../src/extract');
const { compareStructure } = require('../src/verify/structure');
const { classifyUnit, structuralRole, isGridUnit } = require('../src/shortenPolicy');

// The real shape of the results table that shipped gutted on 2026-08-20:
// labels on the left, percentages on the right.
const TABLE_PAGE = `<!doctype html><html><body>
<table class="results"><tbody>
  <tr><td class="one">Ağrı ve iltihapların giderilmesi</td><td class="two">100%</td></tr>
  <tr><td class="one">Tendinit, Bursit</td><td class="two">97,0</td></tr>
</tbody></table>
<ul class="benefits">
  <li>Быстрое снятие боли в суставах</li>
  <li>Полное восстановление хряща за курс</li>
</ul>
<p>Первый абзац основного текста, который можно сократить.</p>
</body></html>`;

test('a table cell may be shortened but never emptied', () => {
  const cell = { kind: 'text', text: 'Tendinit, Bursit', ctx: 'td', scope: 'html>body>table.results>tbody>tr>td.one' };
  const classification = classifyUnit(cell);
  assert.equal(classification.action, 'rewrite');
  assert.equal(classification.allowOmit, false, 'emptying one cell leaves a row of numbers with no labels');
  assert.equal(classification.reason, 'table-cell');
  assert.equal(isGridUnit(cell), true);
  assert.equal(structuralRole(cell), 'table-cell');
});

test('an ordinary paragraph can still be dropped', () => {
  const para = { kind: 'text', text: 'Обычный абзац, который можно убрать целиком.', ctx: 'p', scope: 'html>body>div>p' };
  assert.equal(classifyUnit(para).allowOmit, true);
  assert.equal(structuralRole(para), 'paragraph');
});

test('dropping a list item removes the bullet, not just its text', () => {
  const proc = makeFileProcessor('index.html', TABLE_PAGE);
  const item = proc.units.find(u => /Полное восстановление/.test(u.text));
  assert.ok(item, 'the list item is extracted');
  const applied = proc.apply({ [item.id]: '' }, { pruneEmpty: true });
  assert.equal(applied.pruned.li, 1);
  assert.equal((applied.content.match(/<li>/g) || []).length, 1);
  assert.ok(!/<li>\s*<\/li>/.test(applied.content), 'no empty bullet is left behind');
});

test('a row is dropped whole, and only when every cell of it went', () => {
  const proc = makeFileProcessor('index.html', TABLE_PAGE);
  const label = proc.units.find(u => /Tendinit/.test(u.text));
  const value = proc.units.find(u => /^97,0/.test(u.text));

  // Only the label removed: the row must survive untouched, because a lone
  // number with no label is exactly the bug being fixed.
  const partial = makeFileProcessor('index.html', TABLE_PAGE).apply({ [label.id]: '' }, { pruneEmpty: true });
  assert.equal(partial.pruned.tr, undefined);
  assert.equal((partial.content.match(/<tr>/g) || []).length, 2);

  const whole = proc.apply({ [label.id]: '', [value.id]: '' }, { pruneEmpty: true });
  assert.equal(whole.pruned.tr, 1);
  assert.equal(whole.pruned.td, 2, 'the row takes its cells with it');
  assert.equal((whole.content.match(/<tr>/g) || []).length, 1);
});

test('a cell that was already empty in the source is left alone', () => {
  const page = `<!doctype html><html><body><table><tbody>
    <tr><td class="one"></td><td class="two">93,4</td></tr>
    <tr><td class="one">Osteoartrit</td><td class="two">84,4</td></tr>
  </tbody></table><p>Текст который уберём целиком.</p></body></html>`;
  const proc = makeFileProcessor('index.html', page);
  const para = proc.units.find(u => /уберём/.test(u.text));
  const applied = proc.apply({ [para.id]: '' }, { pruneEmpty: true });
  assert.equal((applied.content.match(/<tr>/g) || []).length, 2, 'author-made empty cells are layout, not leftovers');
  assert.equal(applied.pruned.p, 1);
});

test('the structure gate allows exactly the removals the pass reports', () => {
  const proc = makeFileProcessor('index.html', TABLE_PAGE);
  const item = proc.units.find(u => /Полное восстановление/.test(u.text));
  const applied = proc.apply({ [item.id]: '' }, { pruneEmpty: true });

  // Without an allowance a removed element is still drift.
  assert.equal(compareStructure(TABLE_PAGE, applied.content, 'html').ok, false);
  assert.equal(compareStructure(TABLE_PAGE, applied.content, 'html', { allowRemoved: applied.pruned }).ok, true);
  // The allowance is exact: it does not license removing something else.
  const extra = applied.content.replace('<table class="results">', '<table class="results" hidden>');
  assert.equal(compareStructure(TABLE_PAGE, extra, 'html', { allowRemoved: applied.pruned }).ok, true);
  const gutted = applied.content.replace(/<table[\s\S]*?<\/table>/, '');
  assert.equal(compareStructure(TABLE_PAGE, gutted, 'html', { allowRemoved: applied.pruned }).ok, false);
});

test('nothing is pruned unless the caller asks for it', () => {
  const proc = makeFileProcessor('index.html', TABLE_PAGE);
  const item = proc.units.find(u => /Полное восстановление/.test(u.text));
  const applied = proc.apply({ [item.id]: '' });
  assert.deepEqual(applied.pruned, {});
  assert.equal((applied.content.match(/<li>/g) || []).length, 2);
});

test('a wrapped bullet is removed together with its wrapper', () => {
  const page = `<!doctype html><html><body><ul>
    <li><span class="txt">Первый пункт списка преимуществ</span></li>
    <li><span class="txt">Второй пункт списка преимуществ</span></li>
  </ul></body></html>`;
  const proc = makeFileProcessor('index.html', page);
  const second = proc.units.find(u => /Второй/.test(u.text));
  const applied = proc.apply({ [second.id]: '' }, { pruneEmpty: true });
  assert.equal(applied.pruned.li, 1);
  assert.equal(applied.pruned.span, 1, 'the wrapper leaves as part of the bullet');
  assert.ok(!/<li>\s*<span[^>]*>\s*<\/span>\s*<\/li>/.test(applied.content));
  assert.equal(compareStructure(page, applied.content, 'html', { allowRemoved: applied.pruned }).ok, true);
});

test('an icon span with no copy of its own is never touched', () => {
  const page = `<!doctype html><html><body><ul>
    <li><i class="icon"></i><span>Пункт который убираем целиком</span></li>
    <li><i class="icon"></i><span>Пункт который остаётся на месте</span></li>
  </ul></body></html>`;
  const proc = makeFileProcessor('index.html', page);
  const gone = proc.units.find(u => /убираем/.test(u.text));
  const applied = proc.apply({ [gone.id]: '' }, { pruneEmpty: true });
  // The whole bullet goes, taking its own icon with it — the surviving bullet
  // keeps both its icon and its text.
  assert.equal((applied.content.match(/<i class="icon">/g) || []).length, 1);
  assert.match(applied.content, /Пункт который остаётся на месте/);
});

test('an audit that never ran is not reported as an audit that found problems', () => {
  const { evaluateSignoff } = require('../src/shortenPolicy');
  const failed = evaluateSignoff({
    stages: { planner: true, writer: true, auditor: false },
    validationFailures: [],
    audit: { verdict: 'review', coverageOk: false, issues: [] },
    render: { verdict: 'ok' },
  });
  assert.ok(failed.reasons.includes('stage-auditor-incomplete'));
  assert.ok(!failed.reasons.includes('audit-review'), 'a missing audit is not a negative audit');
  assert.match(failed.message, /не завершилась/);

  const flagged = evaluateSignoff({
    stages: { planner: true, writer: true, auditor: true },
    validationFailures: [],
    audit: { verdict: 'review', coverageOk: false, issues: [{ severity: 'major' }] },
    render: { verdict: 'ok' },
  });
  assert.ok(flagged.reasons.includes('audit-review'), 'a real audit verdict still counts');

  const clean = evaluateSignoff({
    stages: { planner: true, writer: true, auditor: true },
    validationFailures: [],
    audit: {
      verdict: 'ok', coverageOk: true, coreMessagePreserved: true,
      persuasionPreserved: true, factualFidelity: true, issues: [],
    },
    render: { verdict: 'ok' },
  });
  assert.equal(clean.verdict, 'ok');
});

test('formatting elements the parser re-creates do not fail the gate', () => {
  // Unclosed <b> makes the HTML parser reconstruct the formatting element in
  // every following block, so the number of <b> in the document cannot be
  // accounted for by counting the ones we removed. Structural tags still must.
  const page = `<!doctype html><html><body>
    <p><b>Первый абзац с жирным началом текста</p>
    <p>Второй абзац который мы уберём целиком отсюда</p>
    <p>Третий абзац остаётся на своём месте</p>
  </body></html>`;
  const proc = makeFileProcessor('index.html', page);
  const gone = proc.units.filter(u => /уберём/.test(u.text));
  assert.ok(gone.length);
  const map = {};
  for (const u of gone) map[u.id] = '';
  const applied = proc.apply(map, { pruneEmpty: true });
  const cmp = compareStructure(page, applied.content, 'html', { allowRemoved: applied.pruned });
  assert.equal(cmp.ok, true, JSON.stringify(cmp.tagDiffs));
});

test('a bare inline wrapper is left alone', () => {
  const page = `<!doctype html><html><body><div class="box"><span>Текст который уберём</span></div></body></html>`;
  const proc = makeFileProcessor('index.html', page);
  const unit = proc.units.find(u => /уберём/.test(u.text));
  const applied = proc.apply({ [unit.id]: '' }, { pruneEmpty: true });
  // Nothing is removed: an empty inline element is invisible, and deleting it
  // would only make the structural accounting unreliable.
  assert.deepEqual(applied.pruned, {});
  assert.match(applied.content, /<span><\/span>/);
});
