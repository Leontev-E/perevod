'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

let geo = null;
try { geo = require('../src/geoConsistency'); } catch { /* RED */ }

test('geo consistency replaces residual source country and demonym as whole tokens', () => {
  assert.ok(geo);
  const brief = {
    geoReplacements: [
      { source: 'Nigeria', target: 'España' },
      { source: 'Nigerian', target: 'españoles' },
    ],
  };
  const translations = {
    a: 'Entrega en todo el país: Nigeria',
    b: 'Los nutricionistas Nigerian desarrollaron la fórmula.',
    c: 'The NigerianPrince class name is technical.',
  };

  const result = geo.enforceGeoConsistency(translations, brief);
  assert.equal(result.hits, 2);
  assert.equal(translations.a, 'Entrega en todo el país: España');
  assert.equal(translations.b, 'Los nutricionistas españoles desarrollaron la fórmula.');
  assert.equal(translations.c, 'The NigerianPrince class name is technical.');
  assert.equal(geo.verifyGeoConsistency(translations, brief).residue, 0);
});

test('geo verifier reports bounded excerpts without storing a whole file', () => {
  const brief = { geoReplacements: [{ source: 'Nigeria', target: 'España' }] };
  const text = 'x'.repeat(3000) + ' Nigeria ' + 'y'.repeat(3000);
  const result = geo.verifyGeoConsistency({ 'index.php': text }, brief);

  assert.equal(result.residue, 1);
  assert.equal(result.items[0].id, 'index.php');
  assert.ok(result.items[0].text.length <= 260);
  assert.ok(result.items[0].offset >= 3000);
});

test('residual source GEO cannot receive a clean sign-off', () => {
  const clean = geo.enforceGeoSignoff({ verdict: 'ok', message: 'Ready' }, { residue: 0 });
  assert.equal(clean.verdict, 'ok');

  const blocked = geo.enforceGeoSignoff({ verdict: 'ok', message: 'Ready' }, { residue: 2 });
  assert.equal(blocked.verdict, 'review');
  assert.match(blocked.message, /GEO|гео/i);
  assert.match(blocked.message, /2/);

  const unavailable = geo.enforceGeoSignoff(
    { verdict: 'ok', message: 'Ready' },
    { residue: 0, artifactUnavailable: true },
  );
  assert.equal(unavailable.verdict, 'review');
  assert.match(unavailable.message, /анализ|analysis/i);
});

test('GEO enforcement ignores ambiguous short codes and protected templates', () => {
  const brief = {
    geoReplacements: [
      { source: 'US', target: 'Nigeria' },
      { source: 'Nigeria', target: 'España' },
    ],
  };
  const translations = {
    a: 'Contact us today.',
    b: 'Keep {{ Nigeria }} and https://example.test/Nigeria unchanged.',
  };

  geo.enforceGeoConsistency(translations, brief);
  assert.equal(translations.a, 'Contact us today.');
  assert.equal(translations.b, 'Keep {{ Nigeria }} and https://example.test/Nigeria unchanged.');
  assert.equal(geo.verifyGeoConsistency(translations, brief).residue, 0);
  assert.equal(geo.verifyGeoConsistency({ d: 'Ship to US' }, brief).residue, 1);
});

test('GEO enforcement preserves every supported template token shape', () => {
  const brief = { geoReplacements: [{ source: 'Nigeria', target: 'Spain' }] };
  const translations = {
    a: '__NIGERIA__ {Nigeria} :Nigeria {{ Nigeria }} [[Nigeria]] ${Nigeria}',
  };

  geo.enforceGeoConsistency(translations, brief);
  assert.equal(
    translations.a,
    '__NIGERIA__ {Nigeria} :Nigeria {{ Nigeria }} [[Nigeria]] ${Nigeria}',
  );
  assert.equal(geo.verifyGeoConsistency(translations, brief).residue, 0);
});

test('raw GEO verifier scans visible and functional HTML attribute values', () => {
  const brief = { geoReplacements: [{ source: 'Nigeria', target: 'Spain' }] };
  const html = [
    '<input placeholder="Delivery in Nigeria" value="Nigeria">',
    '<img alt="Customers in Nigeria" title="Nigeria">',
    '<div aria-label="Nigeria" data-country="Nigeria" class="Nigeria-card"></div>',
    '<button data-city=Nigeria aria-label=Nigeria>Order</button>',
  ].join('');
  const result = geo.verifyGeoConsistency({ 'index.html': html }, brief);

  assert.equal(result.residue, 1);
  assert.deepEqual(result.items[0].matches, ['Nigeria']);
  assert.match(result.items[0].text, /placeholder|Nigeria/);
});

test('GEO replacements are one-pass and cannot cascade through another source rule', () => {
  const brief = {
    geoReplacements: [
      { source: 'Nigeria', target: 'Spain' },
      { source: 'Spain', target: 'Portugal' },
    ],
  };
  const translations = { a: 'Delivery: Nigeria' };

  geo.enforceGeoConsistency(translations, brief);
  assert.equal(translations.a, 'Delivery: Spain');
});

test('the GEO postflight reads what a visitor sees, not tracking ids or code comments (job 1UiXlhFuqWFp)', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { collectVisibleText } = require('../src/pipeline');
  const { verifyGeoConsistency } = require('../src/geoConsistency');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-visible-'));
  fs.writeFileSync(path.join(root, 'index.html'), `<html><body><p>Ўзбекистон бўйлаб етказиб бериш.</p>
    <script>const hidden = [{ name: 'adset_id', value: 'SL_HU_61%28nstov%29_1' }];</script></body></html>`);
  fs.writeFileSync(path.join(root, 'dates.js'), "switch (lang) { case 'en': // USA\n months = ['январ']; }");
  const brief = { geoReplacements: [{ source: 'HU', target: 'UZ' }, { source: 'USA', target: 'Ўзбекистон' }, { source: 'Magyarország', target: 'Ўзбекистон' }] };
  assert.equal(verifyGeoConsistency(collectVisibleText(root), brief).residue, 0);
  fs.writeFileSync(path.join(root, 'index.html'), '<html><body><p>Szállítás Magyarország egész területén.</p></body></html>');
  assert.equal(verifyGeoConsistency(collectVisibleText(root), brief).residue, 1);
});

test('the brand is put back letter for letter when its tail was rewritten in Cyrillic', () => {
  const { repairBrandSpelling } = require('../src/pipeline');
  assert.equal(repairBrandSpelling('Neyrogrинни бепул олиш имконияти', 'Neyrogrin'), 'Neyrogrinни бепул олиш имконияти');
  assert.equal(repairBrandSpelling('Neyrogrin томчилари', 'Neyrogrin'), 'Neyrogrin томчилари');
  assert.equal(repairBrandSpelling('Neyrogrinни', 'Neyrogrin'), 'Neyrogrinни');
  assert.equal(repairBrandSpelling('Нейрогрин', 'Neyrogrin'), 'Нейрогрин');
});

test('a Latin case ending after the brand is written in Cyrillic on a Cyrillic page (job moPO1Til7LGA)', () => {
  const { cyrillicBrandSuffix } = require('../src/pipeline');
  assert.equal(cyrillicBrandSuffix('Neyrogrinni oling, Neyrogrinning tarkibi', 'Neyrogrin'), 'Neyrogrinни oling, Neyrogrinнинг tarkibi');
  assert.equal(cyrillicBrandSuffix('Neyrogrindan va Neyrogrin', 'Neyrogrin'), 'Neyrogrinдан va Neyrogrin');
  assert.equal(cyrillicBrandSuffix('Neyrogrinни', 'Neyrogrin'), 'Neyrogrinни');
});
