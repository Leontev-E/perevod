'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

let parseShortenParams;
try { ({ parseShortenParams } = require('../src/shortenParams')); } catch { /* RED: feature not implemented yet */ }

test('exact-word shortening parameters are normalized for a shortening job', () => {
  assert.equal(typeof parseShortenParams, 'function', 'parseShortenParams must exist');
  const params = parseShortenParams({
    shortenMode: 'target',
    targetWords: ' 700 ',
    reductionPercent: '35',
    mustPreserve: '  Keep the doctor qualification and guarantee.  ',
  });

  assert.deepEqual(params, {
    operation: 'shorten',
    shortenMode: 'target',
    targetWords: 700,
    reductionPercent: null,
    mustPreserve: 'Keep the doctor qualification and guarantee.',
    verticalChange: false,
    verticalFrom: '',
    verticalTo: '',
    verticalNotes: '',
  });
});

test('percentage shortening parameters ignore the inactive exact target', () => {
  assert.equal(typeof parseShortenParams, 'function', 'parseShortenParams must exist');
  const params = parseShortenParams({
    shortenMode: 'percent',
    targetWords: '999',
    reductionPercent: '45',
  });

  assert.equal(params.operation, 'shorten');
  assert.equal(params.shortenMode, 'percent');
  assert.equal(params.targetWords, null);
  assert.equal(params.reductionPercent, 45);
  assert.equal(params.mustPreserve, '');
});

test('shortening parameters reject unsafe ranges and cap free-form instructions', () => {
  assert.equal(typeof parseShortenParams, 'function', 'parseShortenParams must exist');
  assert.throws(() => parseShortenParams({ shortenMode: 'target', targetWords: '99' }), /100/i);
  assert.throws(() => parseShortenParams({ shortenMode: 'target', targetWords: '20001' }), /20000/i);
  assert.throws(() => parseShortenParams({ shortenMode: 'percent', reductionPercent: '4' }), /5/i);
  assert.throws(() => parseShortenParams({ shortenMode: 'percent', reductionPercent: '86' }), /85/i);
  assert.throws(() => parseShortenParams({ shortenMode: 'mystery' }), /режим/i);

  const params = parseShortenParams({
    shortenMode: 'target',
    targetWords: '500',
    mustPreserve: 'я'.repeat(2100),
  });
  assert.equal(params.mustPreserve.length, 2000);
});
