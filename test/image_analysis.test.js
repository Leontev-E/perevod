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
    brandTexts: [],
    mediaLabels: [],
    productVisible: true,
    note: 'label',
    // Asked for only when the page changes vertical; absent means "no".
    oldTopicImage: false,
    subject: '',
  });
});

test('a news label is not a brand: brandOnImage follows the listed product names', () => {
  // Job sjXPbZh7IJgY: "HÍRADÓ" (Hungarian: news programme) was taken for the
  // brand and overwritten with the offer name on nine photos.
  const result = normalizeImageAnalysis({
    category: 'leave', hasText: true, textItems: ['HÍRADÓ'], brandOnImage: true,
    brandTexts: [], mediaLabels: ['HÍRADÓ'], note: 'news-style photo',
  });
  assert.equal(result.brandOnImage, false);
  assert.deepEqual(result.mediaLabels, ['HÍRADÓ']);
  const product = normalizeImageAnalysis({
    category: 'product_hero', hasText: true, textItems: ['Cardiotensive'], brandOnImage: true,
    brandTexts: ['Cardiotensive'], mediaLabels: [], note: 'pack',
  });
  assert.equal(product.brandOnImage, true);
  assert.equal(normalizeImageAnalysis({
    category: 'leave', hasText: false, textItems: [], brandOnImage: false, brandTexts: 'x', note: '',
  }), null);
});

test('the edit instruction replaces only the product name, keeps its spelling and translates media labels', () => {
  const imageAgent = require('../src/agents/imageAgent');
  const params = { offerName: 'Neyrogrin', language: 'Uzbek', script: 'cyrillic', country: 'UZ' };
  const news = { brandOnImage: false, brandTexts: [], mediaLabels: ['HÍRADÓ'] };
  assert.match(imageAgent.brandLine(news, params, {}), /do not add "Neyrogrin"/);
  assert.match(imageAgent.mediaLine(news, params), /NOT the product/);
  const pack = { brandOnImage: true, brandTexts: ['Cardiotensive'], mediaLabels: [] };
  const line = imageAgent.brandLine(pack, params, {});
  assert.match(line, /\["Cardiotensive"\].*"Neyrogrin"/);
  assert.match(line, /never transliterate/);
  assert.equal(imageAgent.mediaLine(pack, params), '');
});

test('generation resolution covers the original size', () => {
  const { pickResolution } = require('../src/agents/imageAgent');
  assert.equal(pickResolution({ width: 800, height: 600 }), '1K');
  assert.equal(pickResolution({ width: 1600, height: 900 }), '2K');
  assert.equal(pickResolution({ width: 3000, height: 2000 }), '4K');
});

test('a failed or unchecked image edit sends the job to review', () => {
  const { enforceImageSignoff } = require('../src/agents/imageAgent');
  assert.deepEqual(enforceImageSignoff({ verdict: 'done' }, { failed: [], unchecked: [] }), { verdict: 'done' });
  const out = enforceImageSignoff({ verdict: 'done' }, { failed: [{ relpath: 'a.jpg' }], unchecked: [] });
  assert.equal(out.verdict, 'review');
  assert.match(out.message, /картинок/);
});

test('a person without the product is not a composite target', () => {
  const r = normalizeImageAnalysis({ category: 'lifestyle', hasText: false, textItems: [], brandOnImage: false, productVisible: false, note: '' });
  assert.equal(r.productVisible, false);
  assert.equal(normalizeImageAnalysis({ category: 'lifestyle', hasText: false, textItems: [], brandOnImage: false, note: '' }).productVisible, true);
});

test('the image model is asked for the original shape when no standard ratio is close', () => {
  const { pickAspect } = require('../src/agents/imageAgent');
  assert.equal(pickAspect(1600, 900), '16:9');
  assert.equal(pickAspect(1200, 380), 'auto');
});
