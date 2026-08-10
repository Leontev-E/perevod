'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const geo = require('../src/geoConsistency');
const textAgent = require('../src/agents/textAgent');
const controller = require('../src/agents/controller');

test('applyReplacements rewrites audited terms outside protected tokens', () => {
  const translations = {
    a: 'Ieri toată Polonia a tremurat.',
    b: 'Jurnalista (Ioana Kowalska) scrie din Varșovia.',
    c: 'Sunați la {phone} — livrare în Polonia.',
    d: 'https://example.com/polonia/page',
  };
  const pairs = [
    { source: 'Polonia', target: 'România' },
    { source: 'Varșovia', target: 'București' },
    { source: 'Kowalska', target: 'Popescu' },
  ];
  const res = geo.applyReplacements(translations, pairs, { minLength: 3 });

  assert.equal(res.rules, 3);
  assert.equal(translations.a, 'Ieri toată România a tremurat.');
  assert.equal(translations.b, 'Jurnalista (Ioana Popescu) scrie din București.');
  assert.equal(translations.c, 'Sunați la {phone} — livrare în România.');
  // URL-only fragments stay technical.
  assert.equal(translations.d, 'https://example.com/polonia/page');
  assert.equal(res.hits, 3);
});

test('applyReplacements never renames the offer or a protected term', () => {
  const translations = { a: 'Venoxin ajută venele. Fleboxin este vechiul nume.' };
  const res = geo.applyReplacements(
    translations,
    [{ source: 'Venoxin', target: 'Altceva' }, { source: 'Fleboxin', target: 'Altceva' }],
    { minLength: 3, protect: ['Venoxin', 'Fleboxin'] },
  );

  assert.equal(res.rules, 0);
  assert.equal(res.hits, 0);
  assert.equal(translations.a, 'Venoxin ajută venele. Fleboxin este vechiul nume.');
});

test('short audit terms are allowed only when the caller lowers the floor', () => {
  const before = { a: 'Dr. Ana lucrează la Lodz.' };
  assert.equal(geo.applyReplacements(before, [{ source: 'Lodz', target: 'Cluj' }]).hits, 1);

  const strict = { a: 'Ion vine.' };
  assert.equal(geo.applyReplacements(strict, [{ source: 'Ion', target: 'Andrei' }]).hits, 0);

  const loose = { a: 'Ion vine.' };
  assert.equal(geo.applyReplacements(loose, [{ source: 'Ion', target: 'Andrei' }], { minLength: 3 }).hits, 1);
  assert.equal(loose.a, 'Andrei vine.');
});

test('enforceGeoConsistency keeps its 4-char floor after the refactor', () => {
  const translations = { a: 'Delivery across Nigeria', b: 'Code UK stays' };
  const result = geo.enforceGeoConsistency(translations, {
    geoReplacements: [{ source: 'Nigeria', target: 'España' }, { source: 'Ivy', target: 'Hiedra' }],
  });

  assert.equal(result.rules, 1);
  assert.equal(translations.a, 'Delivery across España');
});

test('every translation tier carries the same replace-do-not-translate GEO contract', () => {
  const params = { country: 'RO', language: 'Romanian', currency: 'RON', offerName: 'Venoxin', newPrice: '149', oldPrice: '298', discount: '50' };
  const brief = { localeRules: { countryNativeName: 'România', phonePrefix: '+40', cityExamples: ['București', 'Cluj-Napoca'], nameExamples: ['Andrei Popescu'] } };

  const directive = textAgent.geoDirective(params, brief);
  assert.match(directive, /REPLACE — do not merely translate/);
  assert.match(directive, /București/);
  assert.match(directive, /never a hybrid/);

  // The full system prompt embeds it, so the Claude tier keeps its behavior.
  assert.ok(textAgent.systemPrompt(params, brief).includes(directive));
});

test('an empty artifact is not accepted as a result', () => {
  assert.equal(controller.artifactHasContent(null), false);
  assert.equal(controller.artifactHasContent({}), false);
  assert.equal(controller.artifactHasContent({ persons: [], geoReplacements: [] }), false);
  assert.equal(controller.artifactHasContent({ geoReplacements: [{ source: 'Polska', target: 'România' }] }), true);
});

test('the artifact prompt asks for target-language spellings of the old GEO', () => {
  const prompt = controller.artifactPrompt(
    ['Cała Polska drży'],
    { cityExamples: ['București'], nameExamples: ['Andrei'] },
    { country: 'RO', language: 'Romanian', offerName: 'Venoxin' },
  );
  assert.match(prompt, /Polonia/);
  assert.match(prompt, /half-localized hybrid/);
});
