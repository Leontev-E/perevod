'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  applyPriceConsistency, scanPriceResidues, verifyPriceFiles, enforcePriceSignoff, wrapsPriceElements,
  numericValue, formatLike, formatOldPrice,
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

test('a free offer that says "free" in its current-price slot is resolved, not ambiguous', () => {
  const html = '<b class="new_price js_new_price price_main">Бепул </b><s class="old_price">880 000 сўм</s>';
  const scan = scanPriceResidues(html, { newPrice: '0', oldPrice: '880000', currency: 'UZS' });
  assert.equal(scan.ambiguous.length, 0);
  assert.equal(scan.unresolved, 0);
  // A paid offer with a word in the price slot is still worth a look.
  const paid = scanPriceResidues('<b class="new_price">Скоро</b>', { newPrice: '99', currency: 'UZS' });
  assert.equal(paid.ambiguous.length, 1);
});

test('thousands-grouped prices are one number, and a new price keeps the page format', () => {
  assert.equal(numericValue('880 000'), 880000);
  assert.equal(numericValue('880\u00A0000'), 880000);
  assert.equal(numericValue('1.299,90'), 1299.9);
  assert.equal(numericValue('12,50'), 12.5);
  assert.equal(numericValue('1\'299'), 1299);
  assert.equal(formatLike('880 000', '990000'), '990 000');
  assert.equal(formatLike('1.299,90', '1499.50'), '1.499,50');
  assert.equal(formatLike('39', '49'), '49');
  // Correct already: nothing to change.
  const same = applyPriceConsistency('<s class="old_price">880 000 сўм</s>', { oldPrice: '880000' });
  assert.equal(same.changed, false);
  assert.equal(same.content, '<s class="old_price">880 000 сўм</s>');
  // A different price: rewritten whole, in the page's format.
  const moved = applyPriceConsistency('<s class="old_price">780 000 сўм</s>', { oldPrice: '880000' });
  assert.equal(moved.content, '<s class="old_price">880 000 сўм</s>');
});

test('a thousands gap written as an HTML entity stays one number and keeps its entity', () => {
  const params = { newPrice: '990000', oldPrice: '1980000' };
  assert.equal(applyPriceConsistency('<div class="old-price"> 13&nbsp;000 kes </div>', params).content, '<div class="old-price"> 1&nbsp;980&nbsp;000 kes </div>');
  assert.equal(applyPriceConsistency('<s class="old_price">1&#160;299 Kč</s>', params).content, '<s class="old_price">1&#160;980&#160;000 Kč</s>');
  const same = applyPriceConsistency('<span class="price_new">990&nbsp;000</span>', params);
  assert.equal(same.changed, false);
  assert.equal(numericValue('13&nbsp;000'), 13000);
});

test('a free offer keeps its crossed-out old price as a price (job 1UiXlhFuqWFp)', () => {
  const html = '<s><span class="js_old_price price_old">Бепул</span></s> <b class="new_price js_new_price price_main">Бепул </b>';
  const out = applyPriceConsistency(html, { newPrice: '0', oldPrice: '880000', currency: 'UZS', currencyFormat: '123 000 сўм' });
  assert.match(out.content, /<span class="js_old_price price_old">880 000 сўм<\/span>/);
  assert.match(out.content, /price_main">Бепул <\/b>/);
  assert.equal(formatOldPrice('880000', { currency: 'UZS' }), '880 000 UZS');
  // A plain label in an old-price element is left alone.
  const label = applyPriceConsistency('<span class="old-price-label">Régi ár</span>', { oldPrice: '880000' });
  assert.equal(label.content, '<span class="old-price-label">Régi ár</span>');
});
