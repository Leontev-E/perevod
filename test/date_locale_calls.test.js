'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { adaptJsDates, adaptInlineScriptDates, hasDateLocalizationSignal } = require('../src/dateLocalization');

const UZ_CYR = { country: 'UZ', language: 'Uzbek', script: 'cyrillic' };

// The real snippet from the owner's landing: the page printed a live month name
// through toLocaleString, which the date pass did not patch — so an Uzbek page
// greeted readers with the Polish "sierpień".
const CURRENT_MONTH = `
const currentMonth = new Date().toLocaleString("pl-PL", { month: "long" });
document.getElementById("current-month").textContent = currentMonth;
`;

test('a live month printed through toLocaleString is localized', () => {
  const result = adaptJsDates(CURRENT_MONTH, UZ_CYR);
  assert.equal(result.localeEdits, 1);
  assert.ok(!/pl-PL/.test(result.code));
  assert.match(result.code, /toLocaleString\(\s*"uz/);
});

test('the same call inside an inline script tag is localized', () => {
  const html = `<div><span id="current-month">sierpień</span><script>${CURRENT_MONTH}</script></div>`;
  const result = adaptInlineScriptDates(html, UZ_CYR);
  assert.equal(result.localeEdits, 1);
  assert.ok(!/pl-PL/.test(result.content));
});

test('toLocaleTimeString and a date-named receiver are covered too', () => {
  const time = adaptJsDates('el.textContent = d.toLocaleTimeString("pl-PL");', UZ_CYR);
  assert.equal(time.localeEdits, 1);
  const named = adaptJsDates('const s = deadlineDate.toLocaleString("pl-PL");', UZ_CYR);
  assert.equal(named.localeEdits, 1);
});

test('a number formatted with toLocaleString keeps its own locale', () => {
  // Same method name, different receiver: rewriting this would silently change
  // price separators.
  const result = adaptJsDates('const price = total.toLocaleString("pl-PL", { minimumFractionDigits: 2 });', UZ_CYR);
  assert.equal(result.localeEdits, 0);
  assert.match(result.code, /pl-PL/);
});

test('a date library locale switch is localized as well', () => {
  const result = adaptJsDates('moment.locale("pl");', UZ_CYR);
  assert.equal(result.localeEdits, 1);
  assert.ok(!/"pl"/.test(result.code));
});

test('the file pre-scan sees toLocaleString pages', () => {
  assert.equal(hasDateLocalizationSignal(CURRENT_MONTH), true);
});
