'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

let normalizeImageAnalysis = null;
try { ({ normalizeImageAnalysis } = require('../src/imageAnalysis')); } catch { /* RED */ }

test('vision fallback continues on empty, refusal-shaped and malformed JSON', () => {
  assert.equal(typeof normalizeImageAnalysis, 'function');
  assert.equal(normalizeImageAnalysis({}), null);
  assert.equal(normalizeImageAnalysis({ error: 'refusal' }), null);
  assert.equal(normalizeImageAnalysis({
    category: 'leave',
    hasText: 'false',
    textItems: [],
    brandOnImage: false,
  }), null);
  assert.equal(normalizeImageAnalysis({
    category: 'text_graphic',
    hasText: true,
    textItems: [],
    brandOnImage: false,
    note: 'I cannot assist with this image.',
  }), null);
});

test('valid vision JSON is normalized without inventing fields', () => {
  const result = normalizeImageAnalysis({
    category: 'text_graphic',
    hasText: true,
    textItems: ['60 capsules'],
    brandOnImage: false,
    note: 'label',
  });
  assert.deepEqual(result, {
    category: 'text_graphic',
    hasText: true,
    textItems: ['60 capsules'],
    brandOnImage: false,
    note: 'label',
    // Asked for only when the page changes vertical; absent means "no".
    oldTopicImage: false,
    subject: '',
  });
});
