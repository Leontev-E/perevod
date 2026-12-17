'use strict';

// Free offers (price 0 / 100% off) are worded as a "100% discount" in the
// landing language — never "free", never "0 <currency>" (owner decision
// 2026-11-12). Machine-read price fields keep the number 0.

const test = require('node:test');
const assert = require('node:assert/strict');

const { isFreeOffer, discount100Label, capitalizeFirst, labelLike } = require('../src/freeOffer');
const { applyPriceConsistency, scanPriceResidues, freeLabelSlot } = require('../src/priceConsistency');
const { computePricingMode, applyFreeLabelToFragments } = require('../src/pipeline');
const { renderKit } = require('../src/formkits/inject');
const textAgent = require('../src/agents/textAgent');
const controller = require('../src/agents/controller');
const lessons = require('../src/lessons');

const PL = { country: 'PL', language: 'Polish', currency: 'PLN', newPrice: '0', oldPrice: '199', discount: '100%', offerName: 'Prostamen' };
const free = (extra) => ({ ...PL, freeLabel: 'rabat 100%', ...(extra || {}) });

test('what counts as a free offer', () => {
  for (const p of [{ newPrice: '0' }, { newPrice: '0,00' }, { newPrice: '0.0' }, { newPrice: '' }, { newPrice: '99', discount: '100%' }, { newPrice: '99', discount: '100' }]) {
    assert.equal(isFreeOffer(p), true, JSON.stringify(p));
  }
  for (const p of [{ newPrice: '99', discount: '50%' }, { newPrice: '10', discount: '1000' }, { newPrice: '1' }]) {
    assert.equal(isFreeOffer(p), false, JSON.stringify(p));
  }
  assert.equal(computePricingMode({ newPrice: '0' }), 'free');
  assert.equal(computePricingMode({ newPrice: '149', discount: '50%' }), 'discount');
});

test('the 100% discount phrase follows the language and its alphabet', () => {
  assert.equal(discount100Label(PL), 'rabat 100%');
  assert.equal(discount100Label({ language: 'Romanian' }), 'reducere 100%');
  assert.equal(discount100Label({ language: 'Russian' }), 'скидка 100%');
  assert.equal(discount100Label({ language: 'Uzbek', script: 'cyrillic' }), '100% чегирма');
  assert.equal(discount100Label({ language: 'Uzbek', script: 'latin' }), '100% chegirma');
  assert.equal(discount100Label({ language: 'Serbian' }, { countryNativeName: 'Србија' }), 'попуст 100%');
  assert.equal(discount100Label({ language: 'Serbian' }, { countryNativeName: 'Srbija' }), 'popust 100%');
  assert.equal(discount100Label({ language: 'Klingon' }, { discount100: 'qaS 100%' }), 'qaS 100%');
  assert.equal(discount100Label({ language: 'Klingon' }, { discount100: 'free stuff' }), '100% discount');
  assert.equal(capitalizeFirst('rabat 100%'), 'Rabat 100%');
  assert.equal(capitalizeFirst('%100 indirim'), '%100 indirim');
  assert.equal(labelLike('ZA DARMO', 'rabat 100%'), 'RABAT 100%');
  assert.equal(labelLike('Gratis', 'rabat 100%'), 'Rabat 100%');
});

test('a visible current price "0 zł" becomes the label; the old price stays a price', () => {
  const html = '<s class="old_price">199 zł</s> <b class="new_price">0 zł</b>';
  const out = applyPriceConsistency(html, free());
  assert.equal(out.content, '<s class="old_price">199 zł</s> <b class="new_price">Rabat 100%</b>');
});

test('the currency in its own tag is emptied, never removed (the structural gate keeps the page)', () => {
  const html = '<span class="price_new">0<span class="cur">zł</span></span>';
  const out = applyPriceConsistency(html, free());
  assert.equal(out.content, '<span class="price_new">Rabat 100%<span class="cur"></span></span>');
});

test('a slot that says "free" gets the label in the same case', () => {
  const out = applyPriceConsistency('<b class="new_price js_new_price price_main">Бепул </b>', { ...free(), language: 'Uzbek', freeLabel: '100% чегирма' });
  assert.equal(out.content, '<b class="new_price js_new_price price_main">100% чегирма</b>');
  const caps = applyPriceConsistency('<div class="price-new">ZA DARMO</div>', free());
  assert.equal(caps.content, '<div class="price-new">RABAT 100%</div>');
});

test('a price inside a sentence is replaced in place, the words stay', () => {
  const out = applyPriceConsistency('<span class="price_new">Teraz tylko 0 zł</span>', free());
  assert.equal(out.content, '<span class="price_new">Teraz tylko rabat 100%</span>');
});

test('machine-read prices keep the number: JS keys, hidden inputs, runtime PHP', () => {
  const js = 'var cfg = { price: 0, oldPrice: 199, currency: "PLN" };';
  assert.equal(applyPriceConsistency(js, free()).content, js);
  const hidden = '<input type="hidden" name="price" value="0">';
  assert.equal(applyPriceConsistency(hidden, free()).content, hidden);
  const php = '<span class="new_price"><?= $price ?> zł</span>';
  assert.equal(applyPriceConsistency(php, free()).content, php);
  const visible = '<input type="text" class="price_new" value="0 zł" readonly>';
  assert.equal(applyPriceConsistency(visible, free()).content, '<input type="text" class="price_new" value="Rabat 100%" readonly>');
});

test('second pass changes nothing and the final check reports nothing to review', () => {
  const html = '<s class="old_price">199 zł</s> <b class="new_price">0 zł</b> <span class="price_new">Teraz tylko 0 zł</span>';
  const once = applyPriceConsistency(html, free()).content;
  assert.equal(applyPriceConsistency(once, free()).content, once);
  assert.equal(scanPriceResidues(once, free()).unresolved, 0);
  // a leftover "0 zł" is reported for review
  assert.ok(scanPriceResidues(html, free()).unresolved > 0);
  assert.equal(freeLabelSlot('Rabat 100%', 'rabat 100%').compliant, true);
});

test('without a label (paid offers, older callers) the price pass is unchanged', () => {
  const html = '<b class="new_price">99 zł</b>';
  assert.equal(applyPriceConsistency(html, { ...PL, newPrice: '0' }).content, '<b class="new_price">0 zł</b>');
});

test('translated fragments: lone "free" and lone "0 zł" become the label, sentences are only reported', () => {
  const t = { a: 'Za darmo', b: 'ZA DARMO!', c: '0 zł', d: '00', e: 'Zamów teraz za darmo', f: '0 dni', g: 'Darmowa dostawa', h: '0 PLN' };
  const r = applyFreeLabelToFragments(t, 'rabat 100%', 'za darmo', 'PLN');
  assert.equal(t.a, 'Rabat 100%');
  assert.equal(t.b, 'RABAT 100%!');
  assert.equal(t.c, 'Rabat 100%');
  assert.equal(t.h, 'Rabat 100%');
  assert.equal(t.d, '00');
  assert.equal(t.e, 'Zamów teraz za darmo');
  assert.equal(t.f, '0 dni');
  assert.equal(r.replaced, 4);
  assert.ok(r.residual.some(s => s.includes('Zamów teraz za darmo')));
});

test('form kit: the new price shows the label, the crossed-out price stays', () => {
  const html = '<s>__OLD_PRICE__</s> <b>__NEW_PRICE__</b>';
  const out = renderKit('medboxes', html, '/k/', { oldPrice: '199', newPrice: '0', currency: 'PLN', freeLabel: 'rabat 100%' }, []);
  assert.ok(out.includes('<s>199 PLN</s> <b>Rabat 100%</b>'), out);
  const paid = renderKit('medboxes', html, '/k/', { oldPrice: '199', newPrice: '99', currency: 'PLN', freeLabel: '' }, []);
  assert.ok(paid.includes('<b>99 PLN</b>'), paid);
});

test('every translator/reviewer prompt asks for a 100% discount, never "free"', () => {
  const brief = { pricingMode: 'free', freeLabel: 'rabat 100%', localeRules: {} };
  const sys = textAgent.systemPrompt(PL, brief);
  assert.match(sys, /«rabat 100%»/);
  assert.match(sys, /NEVER call the product free/);
  assert.doesNotMatch(sys, /FREE giveaway|natural free wording/);
  assert.match(textAgent.fallbackPrompt([{ gid: 'g1', text: 'Darmo' }], PL, brief), /«rabat 100%»/);
  const review = controller.reviewSystem(PL, brief, 'free');
  assert.match(review, /100% DISCOUNT/);
  assert.match(review, /«rabat 100%»/);
  assert.doesNotMatch(review, /rewrite it as free\/gratis/);
});

test('old "say it is free" house rules in the data file are swapped for the new rule', () => {
  const old = [
    { scope: 'text', rule: 'If the offer is free (price 0 or 100% off), never mix "free" with "discount/paid" wording; say it is free.' },
    { scope: 'text', rule: lessons.FREE_RULE },
    { scope: 'text', rule: 'Something else.' },
  ];
  const out = lessons.migrate(old);
  assert.deepEqual(out.map(l => l.rule), [lessons.FREE_RULE, 'Something else.']);
  assert.ok(lessons.SEED.some(l => l.rule === lessons.FREE_RULE));
  assert.ok(!lessons.SEED.some(l => /say it is free/.test(l.rule)));
});
