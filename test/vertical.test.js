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

  // A price tag is a value; a headline that merely mentions the discount is
  // copy. The first version of this guard rejected every short fragment with a
  // percentage in it, so titles, meta descriptions and alt texts kept the old
  // vertical (measured 2026-09-08).
  assert.equal(vertical.isEligibleUnit({ text: 'Крем «Здоровье суставов» — скидка 50%', ctx: 'title' }), true);
  assert.equal(vertical.isEligibleUnit({ text: 'Скидка 50% на крем', ctx: 'img[alt]' }), true);
  assert.equal(vertical.isEligibleUnit({ text: 'Купите крем со скидкой 50% всего за 1990 рублей', ctx: 'meta[content]' }), true);
  assert.equal(vertical.isCommercialValue('3980 руб.'), true);
  assert.equal(vertical.isCommercialValue('Скидка 50% на крем'), false);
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

  // A word that is true for every vertical must never count as residue: asked
  // for old-topic stems a model volunteers "боль"/"pain", and a varicose-veins
  // page was then flagged for still mentioning pain (measured 2026-09-08).
  assert.equal(vertical.isGenericHealthTerm('Боль'), true);
  assert.equal(vertical.isGenericHealthTerm('pain'), true);
  assert.equal(vertical.isGenericHealthTerm('сустав'), false);
  const generic = vertical.scanVerticalResidue({ a: 'боль в ногах прошла', b: 'больные суставы' }, ['боль', 'сустав']);
  assert.equal(generic.rules, 1, 'only the specific stem survives');
  assert.deepEqual(generic.hits.map(h => h.gid), ['b']);

  const ok = vertical.enforceVerticalSignoff({ verdict: 'ok', message: 'fine' }, { enabled: true, unresolved: 0, rejected: 0, eligible: 50 });
  assert.equal(ok.verdict, 'ok');
  const review = vertical.enforceVerticalSignoff({ verdict: 'ok', message: 'fine' }, { enabled: true, unresolved: 3 });
  assert.equal(review.verdict, 'review');
  assert.match(review.message, /старой вертикали: 3/);
  assert.equal(vertical.enforceVerticalSignoff({ verdict: 'ok', message: '' }, { enabled: true, unavailable: true }).verdict, 'review');
  assert.equal(vertical.enforceVerticalSignoff({ verdict: 'ok', message: '' }, { enabled: false }).verdict, 'ok');
});

test('a brand that names the old vertical is renamed everywhere, through the same gate', () => {
  // «Здоровье суставов» on a joints page: rewriting the topic around the brand
  // leaves the page contradicting its own product name (measured 2026-09-08).
  const units = [
    { gid: 'a', text: 'Крем «Здоровье суставов» от боли' },
    { gid: 'b', text: 'Закажите Здоровье суставов сегодня' },
    { gid: 'c', text: 'Отзывы покупателей' },
    { gid: 'd', text: 'Здоровье суставовский' },
  ];
  const map = Object.fromEntries(units.map(u => [u.gid, u.text]));
  const r = vertical.renameOffer(map, units, ['Здоровье суставов'], 'Здоровье вен');
  assert.equal(r.hits, 2);
  assert.equal(map.a, 'Крем «Здоровье вен» от боли');
  assert.equal(map.b, 'Закажите Здоровье вен сегодня');
  assert.equal(map.c, 'Отзывы покупателей');
  assert.equal(map.d, 'Здоровье суставовский', 'only a standalone occurrence is renamed');

  // Nothing to do without a new name, and a name equal to the old one is a no-op.
  assert.equal(vertical.renameOffer({}, units, ['Здоровье суставов'], '').hits, 0);
  assert.equal(vertical.renameOffer({}, units, ['Здоровье суставов'], 'здоровье суставов').hits, 0);
  assert.equal(vertical.renameOffer({}, units, ['ok'], 'X').hits, 0, 'a 2-letter "brand" is too risky to blind-replace');
});
