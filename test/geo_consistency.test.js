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
});
