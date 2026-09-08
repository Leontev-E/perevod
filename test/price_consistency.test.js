'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  applyPriceConsistency, scanPriceResidues, verifyPriceFiles, enforcePriceSignoff, wrapsPriceElements,
} = require('../src/priceConsistency');

const params = { newPrice: '149', oldPrice: '298', currency: 'PLN' };

test('a PHP or JS variable is never mistaken for a dollar amount', () => {
  // Measured 2026-09-08: the currency pass turned `$price` into `PLNprice`,
  // which is a fatal parse error on the shipped page.
  const src = '<span class="price__new"><?php echo $price; ?> zł</span>';
  const out = applyPriceConsistency(src, params);
  assert.equal(out.content, src);
  assert.equal(out.report.dynamic, 1, 'a runtime-filled slot is noted, not flagged');
  assert.equal(out.report.ambiguous.length, 0);

  const js = 'var total = $price + 10; var priceNew = 1990;';
  const outJs = applyPriceConsistency(js, params);
  assert.match(outJs.content, /\$price \+ 10/);
  assert.match(outJs.content, /priceNew = 149/);
});

test('a price container does not overwrite the old price nested inside it', () => {
  // <div class="price"> wraps .price__old and .price__new; treating the wrapper
  // as one slot rewrote the FIRST number in it — the old price.
  const src = '<div class="price">\n  <span class="price__old">3980 zł</span>\n  <span class="price__new">1990 zł</span>\n</div>';
  const out = applyPriceConsistency(src, params);
  assert.match(out.content, /price__old">298 zł/);
  assert.match(out.content, /price__new">149 zł/);
  assert.equal(wrapsPriceElements('<span class="price__old">1</span>'), true);
  assert.equal(wrapsPriceElements('3980 руб.'), false);
  assert.equal(wrapsPriceElements('<b>3980</b> <del>x</del>'), true, '<del> is an old-price marker of its own');
});

test('visible currency wording is left to the translator; code keys get the currency code', () => {
  // Forcing "PLN" into the copy would replace the natural Polish "zł".
  const html = '<span class="price__new">1990 zł</span>';
  assert.match(applyPriceConsistency(html, params).content, /149 zł/);

  const code = "var currency = 'руб.'; var oldPrice = '3980 руб.';";
  const out = applyPriceConsistency(code, params);
  assert.match(out.content, /currency = 'PLN'/);
  assert.match(out.content, /oldPrice = '298 PLN'/);
  assert.equal(out.report.currencyChanged, 1);

  // A hidden field is posted to the CRM, so it carries the code too.
  const hidden = '<input type="hidden" name="price" value="1990 руб.">';
  assert.match(applyPriceConsistency(hidden, params).content, /value="149 PLN"/);
  const visible = '<input type="submit" name="product-price" value="Kup za 1990 zł">';
  assert.match(applyPriceConsistency(visible, params).content, /value="Kup za 149 zł"/);
});

test('percentages, unrelated numbers and already-correct slots are untouched', () => {
  const src = '<p class="lead">Скидка 50% на 3 упаковки</p><span class="price__new">149 zł</span><span class="old-price">298 zł</span>';
  const out = applyPriceConsistency(src, params);
  assert.equal(out.changed, false);
  assert.equal(out.report.checked, 2);
  assert.equal(out.report.changed, 0);
});

test('a correctly processed page reports no unresolved price fields', () => {
  const page = [
    '<?php $price = 149; ?>',
    '<div class="price"><span class="price__old">298 zł</span>',
    '<span class="price__new"><?php echo $price; ?> zł</span></div>',
    "<script>var currency = 'PLN';</script>",
  ].join('\n');
  const scan = scanPriceResidues(page, params);
  assert.equal(scan.unresolved, 0);
  assert.equal(scan.dynamic, 1);

  const report = verifyPriceFiles({ 'index.php': page }, params);
  assert.equal(report.unresolved, 0);
  assert.equal(enforcePriceSignoff({ verdict: 'ok', message: '' }, report).verdict, 'ok');

  const stale = verifyPriceFiles({ 'index.php': '<span class="price__new">1990 zł</span>' }, params);
  assert.equal(stale.unresolved, 1);
  const signoff = enforcePriceSignoff({ verdict: 'ok', message: 'Всё хорошо.' }, stale);
  assert.equal(signoff.verdict, 'review');
  assert.match(signoff.message, /Всё хорошо\. Нужно проверить цены/);
});

test('the pipeline applies a currency-only edit instead of reporting it forever', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'pipeline.js'), 'utf8');
  // A file whose only finding is `currency: 'руб.'` used to be skipped by the
  // `report.checked` guard and then flagged as unresolved by the final verify.
  assert.match(source, /prices\.report\.checked \|\| prices\.report\.currencySlots \|\| prices\.report\.dynamic/);
});
