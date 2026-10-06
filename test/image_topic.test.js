'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const imageAgent = require('../src/agents/imageAgent');
const { normalizeImageAnalysis } = require('../src/imageAnalysis');

const params = { verticalChange: true, verticalFrom: 'суставы', verticalTo: 'гипертония', language: 'Russian', country: 'Russia', offerName: 'Cardiox' };
const brief = { vertical: { oldVertical: 'боли в суставах', newVertical: 'гипертония', conceptMap: [{ from: 'сустав', to: 'сосуд' }, { from: 'хрящ', to: 'стенка сосуда' }] } };

test('the classifier is asked about the old topic only when the vertical changes', () => {
  const asked = imageAgent.topicQuestion(params, brief);
  assert.match(asked, /oldTopicImage/);
  assert.match(asked, /"subject"/);
  assert.match(asked, /боли в суставах/);
  assert.match(asked, /гипертония/);
  // The old rule ("anatomical diagram -> leave") is what made such pictures survive.
  assert.match(asked, /is NOT "leave" in this case/);
  assert.equal(imageAgent.topicQuestion({}, {}), '', 'no vertical change, no extra question');
});

test('the analysis carries the topic verdict through normalization', () => {
  const raw = { category: 'leave', hasText: false, textItems: [], brandOnImage: false, note: '', oldTopicImage: true, subject: 'knee joint x-ray' };
  const ok = normalizeImageAnalysis(raw);
  assert.equal(ok.oldTopicImage, true);
  assert.equal(ok.subject, 'knee joint x-ray');
  // Absent or non-boolean fields degrade to "no".
  assert.equal(normalizeImageAnalysis({ category: 'leave', hasText: false, textItems: [], brandOnImage: false, note: '' }).oldTopicImage, false);
  assert.equal(normalizeImageAnalysis({ category: 'leave', hasText: false, textItems: [], brandOnImage: false, note: '', oldTopicImage: 'yes' }).oldTopicImage, false);
  assert.equal(normalizeImageAnalysis({ category: 'leave', hasText: false, textItems: [], brandOnImage: false, note: '', subject: "I'm sorry, I cannot help with that." }).subject, '');
});

test('a picture of the old condition is redrawn; a package and a neutral icon are not', () => {
  assert.equal(imageAgent.shouldRedrawForTopic({ oldTopicImage: true, category: 'leave' }, params, brief), true, 'an anatomical diagram of the old topic');
  assert.equal(imageAgent.shouldRedrawForTopic({ oldTopicImage: true, category: 'lifestyle' }, params, brief), true, 'a person suffering from the old condition');
  assert.equal(imageAgent.shouldRedrawForTopic({ oldTopicImage: true, category: 'product_hero' }, params, brief), false, 'the package belongs to the form-factor path');
  assert.equal(imageAgent.shouldRedrawForTopic({ oldTopicImage: false, category: 'leave' }, params, brief), false);
  assert.equal(imageAgent.shouldRedrawForTopic({ oldTopicImage: true, category: 'leave' }, {}, {}), false, 'no vertical change requested');
});

test('the redraw instruction holds the composition fixed and moves only the subject', () => {
  const instruction = imageAgent.topicRedrawInstruction({ subject: 'knee joint x-ray' }, params, brief);
  assert.match(instruction, /гипертония/);
  assert.match(instruction, /knee joint x-ray/);
  assert.match(instruction, /сустав → сосуд/);
  assert.match(instruction, /SAME composition, framing, camera angle, colour palette/);
  assert.match(instruction, /SAME image dimensions/);
  assert.match(instruction, /Do not invent medical numbers/);
  assert.match(instruction, /Russian/);
});

test('both pipelines route an old-topic picture to the redraw', () => {
  const translate = fs.readFileSync(path.join(__dirname, '..', 'src', 'pipeline.js'), 'utf8');
  assert.match(translate, /const redrawForTopic = imageAgent\.shouldRedrawForTopic\(analysis, params, brief\)/);
  // It must survive every "leave it alone" branch: no offer photo, no words, design banner.
  assert.match(translate, /!hasOfferPhoto && !synthesizeFormPackage && !redrawForTopic/);
  assert.match(translate, /wordsToEdit \|\| synthesizeFormPackage \|\| redrawForTopic/);
  assert.match(translate, /const wordsToEdit = imageAgent\.isAdapting\(params\) \? !!adaptReason : \(hasWords \|\| analysis\.brandOnImage\)/);
  assert.match(translate, /!isReviewImg && !synthesizeFormPackage && !redrawForTopic/);
  assert.match(translate, /analyzeImage\(buf, mime, params, brief\)/);

  // The adapt service runs the very same image stage.
  const adapt = fs.readFileSync(path.join(__dirname, '..', 'src', 'adaptPipeline.js'), 'utf8');
  assert.match(adapt, /shared\.processImages\(/);
  assert.match(translate, /imageAgent\.reencode\(buf, sib\.ext, dims\)/, 'a .webp sibling must not keep showing the old subject');
});
