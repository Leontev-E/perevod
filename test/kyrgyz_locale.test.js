'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const lang = require('../src/util/lang');
const { discount100Label } = require('../src/freeOffer');
const { targetTermFor, familiesInText } = require('../src/formLexicon');
const { resolveTranslationGeo } = require('../src/sourceCountry');
const { adaptJsDates } = require('../src/dateLocalization');
const priceConsistency = require('../src/priceConsistency');
const personNames = require('../src/personNames');
const ui = require('../src/ui');

test('MAP.KG, LANGUAGES, and LANG_ISO support Kyrgyz and Kyrgyzstan', () => {
  assert.deepEqual(lang.MAP.KG, {
    name: 'Кыргызстан',
    language: 'Kyrgyz',
    currency: 'KGS',
    dial: '+996',
  });
  assert.ok(lang.LANGUAGES.includes('Kyrgyz'));
  assert.equal(lang.langCode('Kyrgyz'), 'ky');
  assert.equal(lang.langCode('Kirghiz'), 'ky');
  assert.deepEqual(lang.defaultsFor('KG'), { language: 'Kyrgyz', currency: 'KGS' });
  assert.equal(lang.dialCode('KG'), '+996');
});

test('freeOffer returns Kyrgyz 100% discount label', () => {
  assert.equal(discount100Label({ language: 'Kyrgyz', country: 'KG' }), '100% арзандатуу');
});

test('formLexicon provides Kyrgyz target terms and recognizes Kyrgyz form words', () => {
  const params = { language: 'Kyrgyz', country: 'KG' };
  assert.equal(targetTermFor('capsule', params), 'капсулалар');
  assert.equal(targetTermFor('drops', params), 'тамчылар');
  assert.equal(targetTermFor('powder', params), 'порошок');
  assert.equal(targetTermFor('ointment', params), 'мазь');
  assert.ok(familiesInText('тамчылар 2 маал ичилет').some(h => h.family === 'drops'));
  assert.ok(familiesInText('күкүм сууга эритилет').some(h => h.family === 'powder'));
});

test('sourceCountry resolves Кыргызстан and Киргизия to KG', () => {
  const makeDir = (html) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-geo-'));
    fs.writeFileSync(path.join(d, 'index.html'), html);
    return d;
  };
  const d1 = makeDir('<p>Доставка по всему Кыргызстану за 2 дня.</p>');
  const d2 = makeDir('<p>Только для жителей Киргизии и города Бишкек.</p>');
  try {
    assert.equal(resolveTranslationGeo(d1, { country: 'auto', language: 'Kyrgyz', currency: '' }).country, 'KG');
    assert.equal(resolveTranslationGeo(d2, { country: 'auto', language: 'Kyrgyz', currency: '' }).country, 'KG');
  } finally {
    fs.rmSync(d1, { recursive: true, force: true });
    fs.rmSync(d2, { recursive: true, force: true });
  }
});

test('dateLocalization localizes month arrays and conjunctions to Kyrgyz', () => {
  const src = 'const p = new Date(); const m = ["января","февраля","марта","апреля","мая","июня","июля","августа","сентября","октября","ноября","декабря"]; const s = m[p.getMonth()] + " и " + m[p.getMonth() + 1];';
  const res = adaptJsDates(src, { country: 'KG', language: 'Kyrgyz' });
  assert.equal(res.monthTables, 1);
  assert.equal(res.localizedTables, 1);
  assert.match(res.code, /"январь"/u);
  assert.match(res.code, /" жана "/u);
});

test('priceConsistency recognizes KGS and сом', () => {
  assert.equal(priceConsistency.CURRENCY_RE.test('990 сом'), true);
  assert.equal(priceConsistency.CURRENCY_RE.test('1980 KGS'), true);
  const res = priceConsistency.applyPriceConsistency(
    '<span class="new_price">500 сом</span> <span class="old_price">1000 сом</span>',
    { newPrice: '990', oldPrice: '1980', currency: 'KGS' },
  );
  assert.match(res.content, /990/);
  assert.match(res.content, /1980/);
});

test('personNames skeleton transliterates Kyrgyz Cyrillic letters', () => {
  assert.ok(personNames.skeleton('Күмүшбек Өмүрбеков').length > 4);
  assert.notEqual(personNames.skeleton('Айгүл Үсөнова'), personNames.skeleton('Бакыт Асанов'));
});

test('ui pages include Kyrgyz aliases, drop preventDefault, and no blocking required hidden input', () => {
  const html = ui.uploadPage({ hasKey: true, balance: 10, provider: 'closerouter', hasImageKey: true });
  assert.ok(html.includes('value="KG"') && html.includes('Кыргызстан (KG)'));
  assert.match(html, /Киргизия/);
  assert.match(html, /value="Kyrgyz" label="Киргизский"/);
  assert.match(html, /кыргызский/);
  assert.ok(html.includes("drop.addEventListener('drop',function(e){e.preventDefault();"));
  assert.doesNotMatch(html, /id="file"[^>]*required/);

  const adaptHtml = ui.adaptPage({ hasKey: true, balance: 10, provider: 'closerouter', hasImageKey: true });
  assert.ok(adaptHtml.includes("drop.addEventListener('drop',function(e){e.preventDefault();"));
  assert.ok(adaptHtml.includes("pdrop.addEventListener('drop',function(e){e.preventDefault();"));
  assert.doesNotMatch(adaptHtml, /id="adapt-file"[^>]*required/);

  const shortenHtml = ui.shortenPage({ hasKey: true, balance: 10, provider: 'closerouter', hasImageKey: true });
  assert.ok(shortenHtml.includes("drop.addEventListener('drop',function(e){e.preventDefault();"));
  assert.doesNotMatch(shortenHtml, /id="shorten-file"[^>]*required/);
});
