'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { adaptForms } = require('../src/geoforms');

const params = { country: 'RO', language: 'Romanian' };
const localeRules = { countryNativeName: 'România', phonePrefix: '+40' };

function page(inner) {
  return `<!doctype html><html lang="pl"><head><meta charset="utf-8"></head><body><form action="api.php" method="post">${inner}</form></body></html>`;
}

test('a single-option country select is re-pointed at the target country', () => {
  const src = page('<select name="country" class="country_select"><option value="PL" selected>Polska</option></select>');
  const { content, changes } = adaptForms(src, 'html', params, localeRules);

  // The submitted value must match the visible label — a lead from a Romanian
  // page must not be posted as country=PL.
  assert.match(content, /<option value="RO"[^>]*>România<\/option>/);
  assert.ok(changes.some(c => c.startsWith('select[country]')));
});

test('single-option casing follows the source form', () => {
  const src = page('<select name="country"><option value="pl" selected>Polska</option></select>');
  const { content } = adaptForms(src, 'html', params, localeRules);
  assert.match(content, /<option value="ro"/);
});

test('a short non-country picker is left alone', () => {
  const src = page('<select name="size"><option value="XL" selected>XL</option><option value="XS">XS</option></select>');
  const { content, changes } = adaptForms(src, 'html', params, localeRules);

  assert.match(content, /<option value="XL"[^>]*>XL<\/option>/);
  assert.equal(changes.some(c => c.startsWith('select[size]')), false);
});

test('a short select without ISO values is left alone even when named country-ish', () => {
  const src = page('<select name="region"><option value="north" selected>Nord</option><option value="south">Sud</option></select>');
  const { content } = adaptForms(src, 'html', params, localeRules);
  assert.match(content, /<option value="north"[^>]*>Nord<\/option>/);
});

test('a label already translated to the target country gets its stale ISO value fixed', () => {
  // The translator renames the label before geoforms runs, so matching by text
  // must not be taken as "this option already points at the target country".
  const src = page('<select name="country"><option value="PL" selected>România</option></select>');
  const { content, changes } = adaptForms(src, 'html', params, localeRules);

  assert.match(content, /<option value="RO"[^>]*>România<\/option>/);
  assert.ok(changes.some(c => /option\.value PL→RO/.test(c)));
});

test('an option that already carries the target code is left as is', () => {
  const src = page('<select name="country"><option value="RO" selected>România</option><option value="PL">Polonia</option><option value="HU">Ungaria</option></select>');
  const { content } = adaptForms(src, 'html', params, localeRules);

  assert.match(content, /<option value="RO" selected="selected">România<\/option>/);
  assert.match(content, /<option value="PL">Polonia<\/option>/);
});

test('a full country list still picks the existing target option', () => {
  const src = page('<select name="country"><option value="PL" selected>Polska</option><option value="RO">Rumunia</option><option value="HU">Węgry</option></select>');
  const { content } = adaptForms(src, 'html', params, localeRules);

  assert.match(content, /<option value="RO" selected="selected">Rumunia<\/option>/);
  assert.match(content, /<option value="PL">Polska<\/option>/);
});
