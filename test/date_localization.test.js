'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

let dates = {};
try {
  dates = require('../src/dateLocalization');
} catch {
  dates = {};
}

const UZ_CYR = {
  country: 'UZ',
  language: 'Uzbek',
  script: 'cyrillic',
};

const PRODUCTION_MONTH_SCRIPT = `
let p = new Date();
var arr = [
  "január",
  "február",
  "marec",
  "apríl",
  "máj",
  "jún",
  "júl",
  "august",
  "september",
  "október",
  "november",
  "december",
  "január",
];
document.write(arr[p.getMonth()] + " a " + arr[p.getMonth() + 1]);
`;

test('production Slovak month table is localized to Uzbek Cyrillic without changing JS structure', () => {
  assert.equal(typeof dates.adaptJsDates, 'function', 'date localizer must exist');

  const result = dates.adaptJsDates(PRODUCTION_MONTH_SCRIPT, UZ_CYR);

  assert.equal(result.monthTables, 1);
  assert.equal(result.localizedTables, 1);
  assert.equal(result.unresolved, 0);
  assert.match(result.code, /"январ"/u);
  assert.match(result.code, /"декабр"/u);
  assert.match(result.code, /" ва "/u);
  assert.doesNotMatch(result.code, /január|december/u);
  assert.equal(dates.parseJs(result.code) != null, true, 'localized JavaScript must still parse');
});

test('month grammar follows the source table role for dates containing a day number', () => {
  assert.equal(typeof dates.adaptJsDates, 'function', 'date localizer must exist');
  const source = `
const months = [
  "января", "февраля", "марта", "апреля", "мая", "июня",
  "июля", "августа", "сентября", "октября", "ноября", "декабря"
];
label.textContent = day + " " + months[date.getMonth()] + " " + year;
`;

  const result = dates.adaptJsDates(source, {
    country: 'PL',
    language: 'Polish',
    script: 'latin',
  });

  assert.equal(result.unresolved, 0);
  assert.match(result.code, /"stycznia"/u);
  assert.match(result.code, /"lutego"/u);
  assert.match(result.code, /"grudnia"/u);
  assert.doesNotMatch(result.code, /"styczeń"/u, 'date table needs the contextual/genitive form');
});

test('recognized calendar literals are protected from generic per-string LLM translation', () => {
  const { extractJsUnits } = require('../src/extract/js');
  const source = `
const months = [
  "января", "февраля", "марта", "апреля", "мая", "июня",
  "июля", "августа", "сентября", "октября", "ноября", "декабря"
];
label.textContent = day + " " + months[date.getMonth()] + " " + year;
`;
  const extracted = extractJsUnits(source, 'calendar_');

  assert.equal(extracted.ok, true);
  assert.equal(
    extracted.units.some(unit => /январ|феврал|декабр/u.test(unit.text)),
    false,
    'month grammar must be handled by the deterministic calendar localizer as one table',
  );
});

test('explicit locale arguments in browser date formatters are changed to the target locale', () => {
  assert.equal(typeof dates.adaptJsDates, 'function', 'date localizer must exist');
  const source = `
const a = date.toLocaleDateString("sk-SK", { month: "long" });
const b = new Intl.DateTimeFormat('sk-SK', { day: 'numeric', month: 'long' }).format(date);
`;

  const result = dates.adaptJsDates(source, {
    country: 'ES',
    language: 'Spanish',
    script: 'latin',
  });

  assert.equal(result.localeEdits, 2);
  assert.match(result.code, /toLocaleDateString\("es-ES"/u);
  assert.match(result.code, /DateTimeFormat\('es-ES'/u);
  assert.equal(dates.parseJs(result.code) != null, true);
});

test('non-calendar arrays and locale-like technical strings remain byte-identical', () => {
  assert.equal(typeof dates.adaptJsDates, 'function', 'date localizer must exist');
  const source = `
const classes = ["hero", "active", "hidden", "wide", "small", "left",
  "right", "top", "bottom", "open", "closed", "ready"];
const endpoint = "en-US";
document.body.classList.add(classes[0]);
`;

  const result = dates.adaptJsDates(source, UZ_CYR);

  assert.equal(result.edits, 0);
  assert.equal(result.monthTables, 0);
  assert.equal(result.code, source);
});

test('month conjunction rewrite does not leak into a shadowed non-calendar array', () => {
  assert.equal(typeof dates.adaptJsDates, 'function', 'date localizer must exist');
  const source = `
const months = [
  "január", "február", "marec", "apríl", "máj", "jún",
  "júl", "august", "september", "október", "november", "december"
];
const range = months[date.getMonth()] + " a " + months[date.getMonth() + 1];
function unrelated() {
  const months = ["left", "right"];
  return months[0] + " a " + months[1];
}
`;

  const result = dates.adaptJsDates(source, UZ_CYR);

  assert.match(result.code, /getMonth\(\)\] \+ " ва " \+ months/u);
  assert.match(result.code, /return months\[0\] \+ " a " \+ months\[1\]/u);
});

test('inline JavaScript months are localized while JSON-LD and external scripts are untouched', () => {
  assert.equal(typeof dates.adaptInlineScriptDates, 'function', 'inline date localizer must exist');
  const html = `<!doctype html><html><body>
<script>${PRODUCTION_MONTH_SCRIPT}</script>
<script type="application/ld+json">{"month":"december"}</script>
<script src="calendar.js"></script>
</body></html>`;

  const result = dates.adaptInlineScriptDates(html, UZ_CYR);

  assert.equal(result.monthTables, 1);
  assert.equal(result.unresolved, 0);
  assert.match(result.content, /"январ"/u);
  assert.equal(result.content.includes('application/ld+json">{"month":"december"}'), true);
  assert.match(result.content, /<script src="calendar\.js"><\/script>/u);
});

test('date-only files enter post-processing and unresolved tables force review', () => {
  assert.equal(typeof dates.hasDateLocalizationSignal, 'function', 'date signal detector must exist');
  assert.equal(typeof dates.mergeDateLocalizationReport, 'function', 'date report merger must exist');
  assert.equal(typeof dates.enforceDateSignoff, 'function', 'date sign-off guard must exist');

  assert.equal(dates.hasDateLocalizationSignal(PRODUCTION_MONTH_SCRIPT), true);
  assert.equal(dates.hasDateLocalizationSignal('const colors = ["red", "blue"];'), false);

  const report = dates.mergeDateLocalizationReport(null, {
    monthTables: 1,
    localizedTables: 0,
    localeEdits: 0,
    connectorEdits: 0,
    unresolved: 1,
  }, 'calendar.js');
  const signoff = dates.enforceDateSignoff({ verdict: 'ok', message: 'Готово.' }, report);

  assert.equal(report.unresolved, 1);
  assert.equal(signoff.verdict, 'review');
  assert.match(signoff.message, /месяц|календар/u);
  assert.doesNotMatch(signoff.message, /unresolved|monthTables/u);
});

test('unexpected calendar-localizer errors fail closed and keep the original JavaScript', () => {
  assert.equal(typeof dates.adaptJsDates, 'function', 'date localizer must exist');
  const hostileParams = new Proxy({}, {
    get() { throw new Error('unexpected locale failure'); },
  });

  const result = dates.adaptJsDates(PRODUCTION_MONTH_SCRIPT, hostileParams);

  assert.equal(result.code, PRODUCTION_MONTH_SCRIPT);
  assert.equal(result.edits, 0);
  assert.equal(result.unresolved, 1);
  assert.equal(result.error, 'internal-error');
});

test('pipeline wires deterministic date localization after promo edits and into final sign-off', () => {
  const fs = require('node:fs');
  const pipeline = fs.readFileSync(require.resolve('../src/pipeline'), 'utf8');

  assert.match(pipeline, /hasDateLocalizationSignal\(read\.text\)/u);
  assert.match(pipeline, /adaptJsDates\(applied\.content,\s*params\)/u);
  assert.match(pipeline, /adaptInlineScriptDates\(applied\.content,\s*params\)/u);
  assert.match(pipeline, /enforceDateSignoff\(signoff,\s*report\.dateLocalization\)/u);
});
