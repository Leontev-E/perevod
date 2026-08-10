'use strict';

// Deterministic price pass. It handles only semantic JS keys and HTML slots
// whose attributes explicitly identify an old/current price. Other numbers are
// never rewritten, and percentages are excluded from amount matching.

const CURRENT_KEYS = /^(?:price|productPrice|product_price|newPrice|new_price|priceNew|price_new|currentPrice|current_price|salePrice|sale_price|offerPrice|offer_price)$/i;
const OLD_KEYS = /^(?:oldPrice|old_price|priceOld|price_old|originalPrice|original_price|regularPrice|regular_price|beforePrice|before_price)$/i;
const CURRENCY_KEYS = /^(?:currency|currencyCode|currency_code|priceCurrency|price_currency)$/i;
const KEY_RE = /(?<![\w])['"]?([A-Za-z][A-Za-z0-9_-]*)['"]?\s*[:=]\s*(?:(['"])([\s\S]*?)\2|((?!\s*[{[])\s*[^,;\n\r}]+))/g;
const NUMBER_RE = /(?<![\w])[-+]?\d+(?:[.,]\d+)?(?![\w]|\s*%)/g;
const CURRENCY_RE = /(?:[$€£¥₽₹₴₸₺₼₾]|USD|EUR|GBP|RUB|UAH|KZT|TRY|AZN|GEL|PLN|RON|CZK|HUF|BGN|MDL|UZS|INR|руб\.?|грн\.?|сум|тенге|лей|лир(?:ы)?|манат(?:а)?)/iu;
const PRICE_NAME_RE = /(?:^|[-_])(?:price|cost|amount)(?:$|[-_])|(?:old|new|current|sale|regular|original|before|crossed)[-_]?(?:price|cost|amount)/i;

function clean(value) {
  return String(value == null ? '' : value).trim();
}

function numberPattern(value) {
  const raw = clean(value);
  if (!raw) return null;
  const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[.,]/g, '[.,]');
  return new RegExp(`(?<![\\w])${escaped}(?![\\w]|\\s*%)`, 'u');
}

function replaceAmount(value, target, currency) {
  const source = String(value);
  const amount = clean(target);
  const expected = numberPattern(amount);
  if (!amount || !expected) return { value: source, found: false, compliant: false, changed: false };

  const alreadyCorrect = expected.test(source);
  NUMBER_RE.lastIndex = 0;
  const hasAmount = NUMBER_RE.test(source);
  NUMBER_RE.lastIndex = 0;
  if (!hasAmount) return { value: source, found: false, compliant: false, changed: false };

  let out = source;
  if (!alreadyCorrect) {
    let first = true;
    out = out.replace(NUMBER_RE, match => {
      if (!first) return match;
      first = false;
      return amount;
    });
  }
  if (currency && CURRENCY_RE.test(out)) out = out.replace(CURRENCY_RE, currency);
  return { value: out, found: true, compliant: alreadyCorrect, changed: out !== source };
}

function kindForName(name) {
  const value = String(name || '');
  if (/(?:^|[-_])(?:old|regular|original|before|crossed)(?:[-_]|$)/i.test(value)) return 'old';
  if (/(?:^|[-_])(?:new|current|sale|offer|now)(?:[-_]|$)/i.test(value)) return 'current';
  if (/^(?:price|product[-_]?price|cost|amount)$/i.test(value)) return 'current';
  return null;
}

function noteSlot(report, kind, descriptor, result) {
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
    const result = replaceAmount(value, target, currency);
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

function replaceHtmlElements(content, params, report) {
  const current = clean(params.newPrice);
  const old = clean(params.oldPrice);
  const currency = clean(params.currency);
  const elementRe = /<(span|div|p|strong|b|del|s|ins|em|td)\b([^>]*?)>([\s\S]*?)<\/\1>/gi;
  return String(content).replace(elementRe, (full, tag, attrs, inner) => {
    const names = collectAttributeNames(attrs);
    if (tag.toLowerCase() === 'del' || tag.toLowerCase() === 's') names.push('old-price');
    const signal = names.find(name => PRICE_NAME_RE.test(name));
    const kind = names.map(kindForName).find(Boolean);
    if (!signal || !kind) return full;
    const target = kind === 'current' ? current : old;
    if (!target) return full;
    const result = replaceAmount(inner, target, currency);
    noteSlot(report, kind, `${tag}:${signal}`.slice(0, 160), result);
    return result.changed ? full.replace(inner, result.value) : full;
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
      const result = replaceAmount(value, target, currency);
      noteSlot(report, kind, `input:${signal}`.slice(0, 160), result);
      return result.changed ? `${prefix}${quote}${result.value}${quote}` : full;
    });
  });
}

function applyPriceConsistency(content, params) {
  const report = { checked: 0, changed: 0, currencySlots: 0, currencyChanged: 0, ambiguous: [] };
  const source = String(content);
  let output = replaceSemanticKeys(source, params || {}, report);
  output = replaceHtmlElements(output, params || {}, report);
  output = replacePriceInputs(output, params || {}, report);
  return { content: output, changed: output !== source, report };
}

function scanPriceResidues(content, params) {
  const probe = applyPriceConsistency(content, params);
  return {
    checked: probe.report.checked,
    unresolved: probe.report.changed + probe.report.currencyChanged + probe.report.ambiguous.length,
    ambiguous: probe.report.ambiguous,
  };
}

function verifyPriceFiles(rawFiles, params) {
  const report = { enabled: !!(clean(params && params.newPrice) || clean(params && params.oldPrice)), checked: 0, unresolved: 0, files: [] };
  if (!report.enabled) return report;
  for (const [file, content] of Object.entries(rawFiles || {})) {
    const scan = scanPriceResidues(content, params || {});
    report.checked += scan.checked;
    report.unresolved += scan.unresolved;
    if (scan.unresolved) report.files.push({ file, unresolved: scan.unresolved, ambiguous: scan.ambiguous.slice(0, 10) });
  }
  return report;
}

function enforcePriceSignoff(signoff, report) {
  const out = { ...(signoff || {}) };
  if (!report || !report.enabled || !report.unresolved) return out;
  out.verdict = 'review';
  out.message = `Нужно проверить цены: осталось неоднозначных или не обновлённых ценовых полей: ${report.unresolved}.`;
  return out;
}

module.exports = { applyPriceConsistency, scanPriceResidues, verifyPriceFiles, enforcePriceSignoff };
