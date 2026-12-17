'use strict';

const { capitalizeFirst, labelLike } = require('./freeOffer');

// Deterministic price pass. It handles only semantic JS/PHP keys and HTML slots
// whose attributes explicitly identify an old/current price. Other numbers are
// never rewritten, and percentages are excluded from amount matching.
//
// Three rules keep it from doing damage (each learned from a real run):
//  1. CODE IS MASKED. `<?php echo $price; ?>`, `${x}`, `{{x}}` and HTML tags are
//     replaced by opaque placeholders before anything is rewritten. Without this
//     the currency pass turned a PHP variable `$price` into `PLNprice` — a fatal
//     parse error on the shipped page (measured 2026-09-08).
//  2. CONTAINERS ARE SKIPPED. `<div class="price">` wraps `.price__old` and
//     `.price__new`; treating the wrapper as one slot rewrote the FIRST number in
//     it — the old price — with the new price (same run).
//  3. VISIBLE CURRENCY WORDING IS THE TRANSLATOR'S. Only a semantic `currency`
//     key in code is normalized to the buyer's currency code; on the page the
//     natural local form ("zł", "лв", "Kč") must survive, so it is never
//     force-replaced by the currency code the buyer typed.

const CURRENT_KEYS = /^(?:price|productPrice|product_price|newPrice|new_price|priceNew|price_new|currentPrice|current_price|salePrice|sale_price|offerPrice|offer_price)$/i;
const OLD_KEYS = /^(?:oldPrice|old_price|priceOld|price_old|originalPrice|original_price|regularPrice|regular_price|beforePrice|before_price)$/i;
const CURRENCY_KEYS = /^(?:currency|currencyCode|currency_code|priceCurrency|price_currency)$/i;
const KEY_RE = /(?<![\w])['"]?([A-Za-z][A-Za-z0-9_-]*)['"]?\s*[:=]\s*(?:(['"])([\s\S]*?)\2|((?!\s*[{[])\s*[^,;\n\r}]+))/g;
// A price as a page writes it: plain ("880000") or grouped by thousands with a
// space, no-break space, narrow no-break space, dot, comma or apostrophe
// ("880 000", "1.299", "1'299"), with an optional 1-2 digit decimal part.
// Grouped thousands used to read as TWO numbers, and "880 000 сўм" came out
// as "880000 000 сўм" — a broken price on every space-grouped GEO.
const NUMBER_RE = /(?<![\w])[-+]?(?:\d{1,3}(?:[ \u00A0\u2009\u202F.,'’\uE000-\uE006]\d{3})+|\d+)(?:[.,]\d{1,2})?(?![\w]|\s*%)/gu;

// Landings often write the thousands gap as an HTML entity ("13&nbsp;000").
// While a slot is processed each entity stands in as one private-use
// character, so the amount reads as one number, and goes back unchanged.
const ENTITY_SEPARATORS = [
  ['&nbsp;', '\uE000'], ['&#160;', '\uE001'], ['&#xa0;', '\uE002'], ['&thinsp;', '\uE003'],
  ['&#8201;', '\uE004'], ['&#8239;', '\uE005'], ['&#x202f;', '\uE006'],
];
function hideEntitySeparators(text) {
  let out = String(text);
  for (const [entity, ch] of ENTITY_SEPARATORS) out = out.replace(new RegExp(entity, 'gi'), ch);
  return out;
}
function showEntitySeparators(text) {
  let out = String(text);
  for (const [entity, ch] of ENTITY_SEPARATORS) out = out.split(ch).join(entity);
  return out;
}
// `$` only counts as a currency when it is NOT the start of an identifier, so a
// PHP/JS variable (`$price`, `$total`) is never mistaken for a dollar amount.
const CURRENCY_RE = /(?:\$(?![A-Za-z_])|[€£¥₽₹₴₸₺₼₾]|USD|EUR|GBP|RUB|UAH|KZT|KGS|TJS|TMT|BYN|AMD|RSD|ALL|BAM|MKD|TRY|AZN|GEL|PLN|RON|CZK|HUF|BGN|MDL|UZS|INR|zł|Kč|Ft|lei|лв|руб\.?|грн\.?|сум|сўм|сом(?:а|ов)?|сомон[ӣи]|тенге|лей|лир(?:ы)?|манат(?:а)?)/iu;
const PRICE_NAME_RE = /(?:^|[-_])(?:price|cost|amount)(?:$|[-_])|(?:old|new|current|sale|regular|original|before|crossed)[-_]?(?:price|cost|amount)/i;
// Anything whose value is produced at runtime: a PHP echo, a template variable,
// a JS interpolation. A price slot filled by one of these has no literal amount
// to check — the code that feeds it is what the semantic-key pass updates.
const CODE_SPAN_RE = /<\?[\s\S]*?(?:\?>|$)|<%[\s\S]*?%>|\$\{[^}]*\}|\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|<[^>]+>/g;
const MASK = '\u0001CODE';

function clean(value) {
  return String(value == null ? '' : value).trim();
}

// Replace code/markup spans with an opaque, digit-free, symbol-free placeholder
// so no rewrite below can reach inside them.
function maskCode(text) {
  const spans = [];
  const masked = String(text).replace(CODE_SPAN_RE, (match) => {
    spans.push(match);
    return `${MASK}${spans.length - 1}\u0002`;
  });
  return {
    masked,
    hasCode: spans.length > 0,
    restore: (value) => String(value).replace(/\u0001CODE(\d+)\u0002/g, (_m, i) => spans[Number(i)]),
  };
}

// The numeric value of a written amount: "880 000" -> 880000,
// "1.299,90" -> 1299.9, "12,50" -> 12.5. NaN when it is not a number.
function numericValue(text) {
  const s = hideEntitySeparators(text == null ? '' : text).replace(/[\s\u00A0\u2009\u202F'’\uE000-\uE006]/g, '');
  const m = s.match(/^([-+]?[\d.,]*?)(?:[.,](\d{1,2}))?$/);
  if (!m || !/\d/.test(m[1] + (m[2] || ''))) return NaN;
  const whole = m[1].replace(/[.,]/g, '');
  return Number((whole || '0') + (m[2] ? '.' + m[2] : ''));
}

// Write `amount` the way `sample` is written on the page: same thousands
// separator, same decimal mark. "880 000" + 990000 -> "990 000".
function formatLike(sample, amount) {
  const raw = clean(amount);
  const value = numericValue(raw);
  if (!Number.isFinite(value)) return raw;
  const group = (String(sample).match(/\d([ \u00A0\u2009\u202F.,'’\uE000-\uE006])\d{3}(?!\d)/) || [])[1] || '';
  const decMatch = String(sample).match(/([.,])\d{1,2}$/);
  const ownDec = (raw.match(/[.,](\d{1,2})$/) || [])[1] || '';
  const decimalMark = decMatch && decMatch[1] !== group ? decMatch[1] : (group === ',' ? '.' : (group === '.' ? ',' : (raw.match(/([.,])\d{1,2}$/) || [])[1] || '.'));
  const whole = String(Math.trunc(Math.abs(value)));
  const grouped = group ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, group) : whole;
  return (value < 0 ? '-' : '') + grouped + (ownDec ? decimalMark + ownDec : '');
}

// value -> the same string with its first literal amount set to `target`.
// `currency` is applied only when the caller allows it (code slots).
function replaceAmount(value, target, currency, { allowCurrency = false } = {}) {
  const source = String(value);
  const amount = clean(target);
  const expected = numericValue(amount);
  if (!amount || !Number.isFinite(expected)) return { value: source, found: false, compliant: false, changed: false, dynamic: false };

  const code = maskCode(source);
  const body = hideEntitySeparators(code.masked);

  const numbers = body.match(NUMBER_RE) || [];
  const alreadyCorrect = numbers.some(n => numericValue(n) === expected);
  const hasAmount = numbers.length > 0;
  if (!hasAmount) {
    // A free offer (target 0) says so in words — "Бепул", "Gratis" — in its
    // current-price slot. That is the right content, not an unresolved slot;
    // flagging it sent every free-mode job to "review" (job sjXPbZh7IJgY).
    const words = body.replace(/\u0001CODE\d+\u0002/g, ' ');
    if (Number(amount.replace(',', '.')) === 0 && /\p{L}{2,}/u.test(words)) {
      return { value: source, found: true, compliant: true, changed: false, dynamic: false };
    }
    // No literal number of its own: either a runtime-filled slot (fine — the
    // code feeding it is updated elsewhere) or genuinely nothing to check.
    return { value: source, found: false, compliant: false, changed: false, dynamic: code.hasCode };
  }

  let out = body;
  if (!alreadyCorrect) {
    let first = true;
    out = out.replace(NUMBER_RE, match => {
      if (!first) return match;
      first = false;
      return formatLike(match, amount);
    });
  }
  if (allowCurrency && currency && CURRENCY_RE.test(out)) {
    out = out.replace(new RegExp(CURRENCY_RE.source, 'giu'), currency);
  }
  const restored = code.restore(showEntitySeparators(out));
  return { value: restored, found: true, compliant: alreadyCorrect, changed: restored !== source, dynamic: false };
}

// "Free" in the languages this tool writes. An OLD-price slot that reads
// "free" is always wrong: the struck-through price is the value the reader
// gets for nothing ("~~Бепул~~ Бепул" shipped on job 1UiXlhFuqWFp).
const FREE_WORD_RE = /(?<!\p{L})(?:free|gratis|gratuit\p{L}*|kostenlos|umsonst|gratuito|gratuita|бесплатн\p{L}*|безкоштовн\p{L}*|безплатн\p{L}*|бепул|bepul|тегін|tegin|акысыз|бесплатан|besplatn\p{L}*|za darmo|darmow\p{L}*|zdarma|zadarmo|ingyen\p{L}*|ücretsiz|pulsuz|უფასო|անվճար|δωρεάν|nemokam\p{L}*|bezmaksas|tasuta|ilmaiseksi|ilmainen|gratuitement|miễn phí|percuma)(?!\p{L})/iu;

// Code that fills a slot at runtime (PHP echo, template variable, JS
// interpolation). Unlike plain markup it carries the amount itself.
const RUNTIME_CODE_RE = /<\?[\s\S]*?(?:\?>|$)|<%[\s\S]*?%>|\$\{[^}]*\}|\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/;
const SEP = '[\\s\\u00A0\\u2009\\u202F\\uE000-\\uE006]*';
// An amount with the currency written next to it, on either side: "0 zł", "$0", "0,00 €".
const AMOUNT_WITH_CURRENCY_RE = new RegExp(`(?:(?:${CURRENCY_RE.source})${SEP})?(?:${NUMBER_RE.source})(?:${SEP}(?:${CURRENCY_RE.source}))?`, 'giu');
const FREE_OR_AMOUNT_RE = new RegExp(`${AMOUNT_WITH_CURRENCY_RE.source}|${FREE_WORD_RE.source}`, 'giu');

function escapeRe(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Free offer, VISIBLE current-price slot: the reader gets the "100% discount"
// label instead of "0 zł" / "free" (owner decision 2026-11-12). Only text is
// rewritten — every tag stays (the structural gate rolls back a removed
// element), and a slot filled at runtime is left to the code that feeds it.
function freeLabelSlot(value, label) {
  const source = String(value);
  if (RUNTIME_CODE_RE.test(source)) return { value: source, found: false, compliant: false, changed: false, dynamic: true };
  const code = maskCode(source);
  const body = hideEntitySeparators(code.masked);
  const visible = body.replace(/\u0001CODE\d+\u0002/g, ' ');
  if (new RegExp(escapeRe(label), 'iu').test(visible) || /100\s*[%٪]|[%٪]\s*100/.test(visible)) {
    return { value: source, found: true, compliant: true, changed: false, dynamic: false };
  }
  const hasAmount = (visible.match(NUMBER_RE) || []).length > 0;
  if (!hasAmount && !FREE_WORD_RE.test(visible)) {
    // Words of its own and no amount: the translator's wording, nothing to fix.
    const words = /\p{L}{2,}/u.test(visible);
    return { value: source, found: words, compliant: words, changed: false, dynamic: false };
  }
  // Nothing but price furniture (amount, currency, "free", punctuation)?
  const rest = visible.replace(FREE_OR_AMOUNT_RE, ' ').replace(new RegExp(CURRENCY_RE.source, 'giu'), ' ').replace(/[\s\p{P}\p{S}]/gu, '');
  const priceOnly = rest === '';
  let placed = false;
  let out = body.replace(FREE_OR_AMOUNT_RE, (match) => {
    if (placed) return priceOnly ? '' : match;
    placed = true;
    if (/\d/.test(match)) return priceOnly ? capitalizeFirst(label) : label;
    return labelLike(match, label);
  });
  if (priceOnly) out = out.replace(new RegExp(CURRENCY_RE.source, 'giu'), '').replace(/[\s -]+(?=\u0001CODE\d+\u0002|$)/g, '');
  const restored = code.restore(showEntitySeparators(out));
  return { value: restored, found: true, compliant: false, changed: restored !== source, dynamic: false };
}

// The old price written the way this market writes prices: the locale's
// example ("123 000 сўм") with the amount put in, else "<amount> <code>".
function formatOldPrice(amount, params) {
  const raw = clean(amount);
  if (!raw) return '';
  const example = clean(params && params.currencyFormat);
  const token = example && (example.match(NUMBER_RE) || [])[0];
  if (token) return example.replace(token, formatLike(token, raw));
  const code = clean(params && params.currency);
  return code ? `${formatLike('1 000', raw)} ${code}` : formatLike('1 000', raw);
}

function kindForName(name) {
  const value = String(name || '');
  if (/(?:^|[-_])(?:old|regular|original|before|crossed)(?:[-_]|$)/i.test(value)) return 'old';
  if (/(?:^|[-_])(?:new|current|sale|offer|now)(?:[-_]|$)/i.test(value)) return 'current';
  if (/^(?:price|product[-_]?price|cost|amount)$/i.test(value)) return 'current';
  return null;
}

function noteSlot(report, kind, descriptor, result) {
  if (result.dynamic) { report.dynamic++; return; }
  report.checked++;
  if (result.changed) report.changed++;
  if (!result.found) report.ambiguous.push({ kind, slot: descriptor });
}

function replaceSemanticKeys(content, params, report) {
  const current = clean(params.newPrice);
  const old = clean(params.oldPrice);
  const currency = clean(params.currency);
  return String(content).replace(KEY_RE, (full, key, valueQuote, quoted, bare) => {
    if (CURRENCY_KEYS.test(key)) {
      const value = valueQuote ? quoted : String(bare || '').trim();
      if (!currency || !value) return full;
      report.currencySlots++;
      if (value === currency) return full;
      report.currencyChanged++;
      return valueQuote ? full.replace(quoted, currency) : full.replace(bare, currency);
    }

    const kind = CURRENT_KEYS.test(key) ? 'current' : OLD_KEYS.test(key) ? 'old' : null;
    if (!kind) return full;
    const target = kind === 'current' ? current : old;
    if (!target) return full;
    const value = valueQuote ? quoted : bare;
    // A code slot carries the machine-readable amount, so the currency code the
    // buyer typed belongs here (never in the visible copy).
    const result = replaceAmount(value, target, currency, { allowCurrency: true });
    noteSlot(report, kind, `key:${key}`, result);
    if (!result.changed) return full;
    return valueQuote ? full.replace(quoted, result.value) : full.replace(bare, result.value);
  });
}

function collectAttributeNames(attrs) {
  const names = [];
  const attrRe = /(?:class|id|name|data-[\w-]+)\s*=\s*(['"])(.*?)\1/gi;
  let match;
  while ((match = attrRe.exec(attrs))) names.push(...match[2].split(/\s+/).filter(Boolean));
  return names;
}

// True when this element only WRAPS other price elements (e.g. <div class="price">
// around .price__old and .price__new). The children own the amounts; rewriting
// the wrapper would overwrite whichever number comes first.
function wrapsPriceElements(inner) {
  const childRe = /<(?:span|div|p|strong|b|del|s|ins|em|td)\b([^>]*)>/gi;
  let match;
  while ((match = childRe.exec(String(inner)))) {
    const names = collectAttributeNames(match[1]);
    if (names.some(name => PRICE_NAME_RE.test(name)) && names.map(kindForName).some(Boolean)) return true;
  }
  return /<(?:del|s)\b/i.test(String(inner));
}

// Elements are walked CHILDREN FIRST. A regex `.replace` consumes the whole
// matched element, so without recursion any wrapper — `<div class="price">`, or
// even a plain `<div>` — hid every price element inside it from this pass.
function replaceHtmlElements(content, params, report, depth = 0) {
  const current = clean(params.newPrice);
  const old = clean(params.oldPrice);
  const currency = clean(params.currency);
  const elementRe = /<(span|div|p|strong|b|del|s|ins|em|td)\b([^>]*?)>([\s\S]*?)<\/\1>/gi;
  return String(content).replace(elementRe, (full, tag, attrs, inner) => {
    const innerOut = depth < 8 ? replaceHtmlElements(inner, params, report, depth + 1) : inner;
    const rebuilt = innerOut === inner ? full : `<${tag}${attrs}>${innerOut}</${tag}>`;
    const names = collectAttributeNames(attrs);
    if (tag.toLowerCase() === 'del' || tag.toLowerCase() === 's') names.push('old-price');
    const signal = names.find(name => PRICE_NAME_RE.test(name));
    const kind = names.map(kindForName).find(Boolean);
    if (!signal || !kind) return rebuilt;
    if (wrapsPriceElements(inner)) return rebuilt;           // container: children own the amounts
    const freeLabel = clean(params.freeLabel);
    if (kind === 'current' && freeLabel) {
      const result = freeLabelSlot(innerOut, freeLabel);
      noteSlot(report, kind, `${tag}:${signal}`.slice(0, 160), result);
      return result.changed ? `<${tag}${attrs}>${result.value}</${tag}>` : rebuilt;
    }
    const target = kind === 'current' ? current : old;
    if (!target) return rebuilt;
    if (kind === 'old' && !/\d/.test(innerOut.replace(/<[^>]*>/g, '')) && FREE_WORD_RE.test(innerOut.replace(/<[^>]*>/g, ' '))) {
      const restored = formatOldPrice(target, params);
      if (restored) {
        report.checked++;
        report.changed++;
        return `<${tag}${attrs}>${restored}</${tag}>`;
      }
    }
    const result = replaceAmount(innerOut, target, currency);
    noteSlot(report, kind, `${tag}:${signal}`.slice(0, 160), result);
    return result.changed ? `<${tag}${attrs}>${result.value}</${tag}>` : rebuilt;
  });
}

function replacePriceInputs(content, params, report) {
  const current = clean(params.newPrice);
  const old = clean(params.oldPrice);
  const currency = clean(params.currency);
  return String(content).replace(/<input\b[^>]*>/gi, tag => {
    const names = collectAttributeNames(tag);
    const signal = names.find(name => PRICE_NAME_RE.test(name));
    const kind = names.map(kindForName).find(Boolean);
    if (!signal || !kind) return tag;
    const target = kind === 'current' ? current : old;
    if (!target) return tag;
    return tag.replace(/(\bvalue\s*=\s*)(['"])(.*?)\2/i, (full, prefix, quote, value) => {
      // A hidden price field is machine-read (it is posted to the CRM), so the
      // currency code belongs there too.
      const hidden = /type\s*=\s*['"]?hidden/i.test(tag);
      // A free offer shows "100% discount" in a VISIBLE price field; a hidden
      // one keeps the number the CRM expects.
      const freeLabel = clean(params.freeLabel);
      const result = kind === 'current' && freeLabel && !hidden
        ? freeLabelSlot(value, freeLabel)
        : replaceAmount(value, target, currency, { allowCurrency: hidden });
      noteSlot(report, kind, `input:${signal}`.slice(0, 160), result);
      return result.changed ? `${prefix}${quote}${result.value}${quote}` : full;
    });
  });
}

function applyPriceConsistency(content, params) {
  const report = { checked: 0, changed: 0, currencySlots: 0, currencyChanged: 0, dynamic: 0, ambiguous: [] };
  const source = String(content);
  let output = replaceSemanticKeys(source, params || {}, report);
  output = replaceHtmlElements(output, params || {}, report);
  output = replacePriceInputs(output, params || {}, report);
  return { content: output, changed: output !== source, report };
}

// What a SECOND pass would still want to change. On correctly processed output
// this is zero; anything left is a slot a human should look at.
function scanPriceResidues(content, params) {
  const probe = applyPriceConsistency(content, params);
  return {
    checked: probe.report.checked,
    dynamic: probe.report.dynamic,
    unresolved: probe.report.changed + probe.report.currencyChanged + probe.report.ambiguous.length,
    ambiguous: probe.report.ambiguous,
  };
}

function verifyPriceFiles(rawFiles, params) {
  const report = {
    enabled: !!(clean(params && params.newPrice) || clean(params && params.oldPrice)),
    checked: 0, unresolved: 0, dynamic: 0, files: [],
  };
  if (!report.enabled) return report;
  for (const [file, content] of Object.entries(rawFiles || {})) {
    const scan = scanPriceResidues(content, params || {});
    report.checked += scan.checked;
    report.dynamic += scan.dynamic;
    report.unresolved += scan.unresolved;
    if (scan.unresolved) report.files.push({ file, unresolved: scan.unresolved, ambiguous: scan.ambiguous.slice(0, 10) });
  }
  return report;
}

function enforcePriceSignoff(signoff, report) {
  const out = { ...(signoff || {}) };
  if (!report || !report.enabled || !report.unresolved) return out;
  out.verdict = 'review';
  const line = `Нужно проверить цены: осталось неоднозначных или не обновлённых ценовых полей: ${report.unresolved}.`;
  out.message = out.message ? `${out.message} ${line}` : line;
  return out;
}

module.exports = { applyPriceConsistency, scanPriceResidues, verifyPriceFiles, enforcePriceSignoff, maskCode, wrapsPriceElements, numericValue, formatLike, formatOldPrice, freeLabelSlot, FREE_WORD_RE, CURRENCY_RE };
