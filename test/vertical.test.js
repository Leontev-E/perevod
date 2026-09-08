'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const vertical = require('../src/vertical');
const { parseUploadParams } = require('../src/uploadParams');
const { parseShortenParams } = require('../src/shortenParams');

test('the vertical toggle needs a target vertical to be active', () => {
  assert.deepEqual(vertical.parseVerticalParams({}), { verticalChange: false, verticalFrom: '', verticalTo: '', verticalNotes: '' });
  assert.equal(vertical.parseVerticalParams({ verticalToggle: 'on' }).verticalChange, false);
  const p = vertical.parseVerticalParams({ verticalToggle: 'on', verticalFrom: '  суставы ', verticalTo: ' гипертония  ', verticalNotes: '  капсулы  ' });
  assert.deepEqual(p, { verticalChange: true, verticalFrom: 'суставы', verticalTo: 'гипертония', verticalNotes: 'капсулы' });
  assert.equal(vertical.verticalEnabled(p), true);
  assert.equal(vertical.parseVerticalParams({ verticalToggle: 'on', verticalTo: 'x', verticalNotes: 'я'.repeat(5000) }).verticalNotes.length, vertical.NOTES_MAX);
});

test('both forms carry the vertical parameters', () => {
  const t = parseUploadParams({ verticalToggle: 'on', verticalTo: 'диабет', offerName: 'X' });
  assert.equal(t.verticalChange, true);
  assert.equal(t.verticalTo, 'диабет');
  assert.equal(parseUploadParams({ offerName: 'X' }).verticalChange, false);
  const s = parseShortenParams({ shortenMode: 'percent', reductionPercent: '40', verticalToggle: 'on', verticalTo: 'зрение', verticalFrom: 'слух' });
  assert.equal(s.verticalChange, true);
  assert.equal(s.verticalFrom, 'слух');
  assert.equal(s.verticalTo, 'зрение');
});

test('the directive names the new topic and the words that must disappear', () => {
  const params = { verticalChange: true, verticalTo: 'гипертония', verticalFrom: 'суставы' };
  assert.equal(vertical.verticalDirective({}, {}), '');
  const line = vertical.verticalDirective(params, { vertical: { oldVertical: 'боли в суставах', newVertical: 'гипертония', oldTerms: ['сустав', 'артрит'], keyBenefits: ['снижает давление'] } });
  assert.match(line, /гипертония/);
  assert.match(line, /боли в суставах/);
  assert.match(line, /"сустав"/);
  assert.match(line, /снижает давление/);
  assert.match(line, /prices, discounts/i);
});

test('commercial values, form controls and wordless fragments are never rewritten', () => {
  assert.equal(vertical.isEligibleUnit({ text: 'Боль в суставах уходит за 3 дня', ctx: 'p' }), true);
  assert.equal(vertical.isEligibleUnit({ text: '-50%', ctx: 'span' }), false);
  assert.equal(vertical.isEligibleUnit({ text: '990 руб', ctx: 'span' }), false);
  assert.equal(vertical.isEligibleUnit({ text: '12:00', ctx: 'span' }), false);
  assert.equal(vertical.isEligibleUnit({ text: 'Ваше имя', ctx: 'input[placeholder]' }), false);
  assert.equal(vertical.isEligibleUnit({ text: '{{price}}', ctx: 'span' }), false);
  assert.equal(vertical.isEligibleUnit({ text: 'Здоровые суставы', ctx: 'img[alt]' }), true);
});

test('a rewrite is accepted only when placeholders, markup, links and length survive', () => {
  const unit = { text: '  Суставы перестают болеть за {days} дней — <b>навсегда</b>! Подробнее: https://x.y/z  ' };
  const ok = vertical.validateVerticalRewrite(unit, 'Давление приходит в норму за {days} дней — <b>навсегда</b>! Подробнее: https://x.y/z');
  assert.equal(ok.ok, true);
  assert.equal(ok.text, '  Давление приходит в норму за {days} дней — <b>навсегда</b>! Подробнее: https://x.y/z  ');
  assert.deepEqual(vertical.validateVerticalRewrite(unit, 'Давление в норме').reasons.sort(), ['length-drift', 'tokens-changed']);
  assert.deepEqual(vertical.validateVerticalRewrite(unit, '').reasons, ['empty', 'tokens-changed', 'length-drift']);
  assert.ok(vertical.validateVerticalRewrite(unit, "I can't help with translating this content. It contains deceptive claims about {days} <b>x</b> https://x.y/z").reasons.includes('refusal'));
  assert.equal(vertical.validateVerticalRewrite(unit, unit.text).unchanged, true);
  // Short fragments (headlines) may move more than paragraphs.
  assert.equal(vertical.validateVerticalRewrite({ text: 'Суставы' }, 'Нормальное давление').ok, true);
});

test('rewrite batches are applied per id with keep/reject accounting', () => {
  const units = [{ gid: 'a', text: 'Суставы болят' }, { gid: 'b', text: 'Купить {name}' }, { gid: 'c', text: 'Отзывы' }];
  const r = vertical.applyVerticalRewrites(units, [
    { id: 'a', action: 'rewrite', text: 'Давление скачет' },
    { id: 'b', action: 'rewrite', text: 'Купить сейчас' },     // lost the placeholder -> rejected
    { id: 'c', action: 'keep', text: '' },
    { id: 'zzz', action: 'rewrite', text: 'unknown id is ignored' },
  ]);
  assert.deepEqual(r.map, { a: 'Давление скачет' });
  assert.deepEqual(r.stats, { rewritten: 1, kept: 1, rejected: 1, missing: 0 });
  assert.equal(r.failures[0].id, 'b');
});

test('old-topic residue is found by stem, case-insensitively, and reported for sign-off', () => {
  const scan = vertical.scanVerticalResidue({ a: 'Ваши СУСТАВЫ скажут спасибо', b: 'Давление в норме', c: 'при артритах', d: 'Суставные боли' }, ['сустав', 'артрит']);
  assert.equal(scan.residue, 3);
  assert.deepEqual(scan.hits.map(h => h.gid), ['a', 'c', 'd']);
  assert.equal(vertical.scanVerticalResidue(['Давление'], []).residue, 0);
  assert.equal(vertical.scanVerticalResidue(['гипертония'], ['гипертон'], { allow: ['гипертон'] }).residue, 0);

  const ok = vertical.enforceVerticalSignoff({ verdict: 'ok', message: 'fine' }, { enabled: true, unresolved: 0, rejected: 0, eligible: 50 });
  assert.equal(ok.verdict, 'ok');
  const review = vertical.enforceVerticalSignoff({ verdict: 'ok', message: 'fine' }, { enabled: true, unresolved: 3 });
  assert.equal(review.verdict, 'review');
  assert.match(review.message, /старой вертикали: 3/);
  assert.equal(vertical.enforceVerticalSignoff({ verdict: 'ok', message: '' }, { enabled: true, unavailable: true }).verdict, 'review');
  assert.equal(vertical.enforceVerticalSignoff({ verdict: 'ok', message: '' }, { enabled: false }).verdict, 'ok');
});
