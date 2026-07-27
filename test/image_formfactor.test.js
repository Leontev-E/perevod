'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  shouldSynthesizeFormPackage,
  buildPackageSynthesisInstruction,
} = require('../src/imageFormPolicy');

test('missing offer photo still synthesizes a package when a new form factor is requested', () => {
  const params = { offerForm: 'gel' };
  assert.equal(
    shouldSynthesizeFormPackage(false, params, { category: 'product_hero' }, false),
    true,
  );
  assert.equal(
    shouldSynthesizeFormPackage(false, params, { category: 'lifestyle' }, true),
    true,
  );
  assert.equal(
    shouldSynthesizeFormPackage(false, params, { category: 'leave' }, true),
    false,
  );
  assert.equal(
    shouldSynthesizeFormPackage(false, { offerForm: '' }, { category: 'product_hero' }, false),
    false,
  );
  assert.equal(
    shouldSynthesizeFormPackage(true, params, { category: 'product_hero' }, false),
    false,
  );
});

test('package synthesis prompt changes the physical package instead of only relabelling it', () => {
  const prompt = buildPackageSynthesisInstruction({
    country: 'Spain',
    language: 'Spanish',
    offerName: 'ProstaGel',
    offerForm: 'gel',
  }, { category: 'product_hero' });

  assert.match(prompt, /physical package/i);
  assert.match(prompt, /do not merely relabel/i);
  assert.match(prompt, /tube|pump|container/i);
  assert.match(prompt, /ProstaGel/);
});
