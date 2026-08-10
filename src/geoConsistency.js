'use strict';

const { protectedTokenRe } = require('./formfactor');

function clean(value) {
  return String(value == null ? '' : value).trim();
}

function escapeRe(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function boundaryRe(value, flags = 'iu') {
  const escaped = escapeRe(value);
  try { return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, flags); }
  catch { return new RegExp(`\\b${escaped}\\b`, flags.replace('u', '')); }
}

function normalizeGeoReplacements(brief, { minLength = 4, protect = [] } = {}) {
  const source = brief && Array.isArray(brief.geoReplacements) ? brief.geoReplacements : [];
  const blocked = new Set(protect.map(p => clean(p).toLocaleLowerCase()).filter(Boolean));
  const seen = new Set();
  const out = [];
  for (const item of source) {
    const from = clean(item && item.source);
    const target = clean(item && item.target);
    if (!from || !target || from.length > 120 || target.length > 120) continue;
    // Two/three-letter codes and abbreviations are too ambiguous for a blind
    // rewrite, but uppercase occurrences are still useful postflight evidence.
    if (from.length < minLength && from !== from.toLocaleUpperCase()) continue;
    if (from.toLocaleLowerCase() === target.toLocaleLowerCase()) continue;
    if (/https?:\/\/|[<>{}]/i.test(from + target)) continue;
    // The offer name and other pinned terms must survive every pass — a rewrite
    // that renames the product is far worse than a residual city name.
    if (blocked.has(from.toLocaleLowerCase())) continue;
    const key = from.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ source: from, target, safeToReplace: from.length >= minLength });
    if (out.length >= 200) break;
  }
  return out;
}

// Apply source->target term replacements to a {id: text} map, outside protected
// tokens (placeholders / HTML tags / URLs) and skipping technical fragments.
// Shared by the brief-driven GEO enforcement and by the post-translation locale
// audit, so both obey exactly the same safety rules.
function applyReplacements(translations, pairs, { minLength = 4, protect = [] } = {}) {
  const rules = normalizeGeoReplacements({ geoReplacements: pairs }, { minLength, protect })
    .filter(rule => rule.safeToReplace)
    .sort((a, b) => b.source.length - a.source.length);
  const bySource = new Map(rules.map(rule => [rule.source.toLocaleLowerCase(), rule.target]));
  let combined = null;
  if (rules.length) {
    const alternatives = rules.map(rule => escapeRe(rule.source)).join('|');
    try { combined = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`, 'giu'); }
    catch { combined = new RegExp(`\\b(?:${alternatives})\\b`, 'gi'); }
  }
  let hits = 0;
  const values = translations && typeof translations === 'object' ? translations : {};
  for (const id of Object.keys(values)) {
    let text = values[id];
    if (typeof text !== 'string' || !text) continue;
    // URL-only fragments and technical paths are not user-facing GEO copy.
    if (/^(?:https?:\/\/|mailto:|[./\\][\w./\\-]+$)/i.test(text.trim())) continue;
    const before = text;
    if (combined) {
      text = transformOutsideProtected(text, segment =>
        segment.replace(combined, match => bySource.get(match.toLocaleLowerCase()) || match));
    }
    if (text !== before) {
      values[id] = text;
      hits++;
    }
  }
  return { hits, rules: rules.length };
}

function enforceGeoConsistency(translations, brief) {
  return applyReplacements(translations, (brief && brief.geoReplacements) || []);
}

function verifyGeoConsistency(translations, brief) {
  const rules = normalizeGeoReplacements(brief)
    .map(rule => ({
      ...rule,
      re: boundaryRe(rule.source, rule.source.length < 4 ? 'u' : 'iu'),
    }));
  const values = translations && typeof translations === 'object' ? translations : {};
  const items = [];
  for (const id of Object.keys(values)) {
    const text = values[id];
    if (typeof text !== 'string' || !text) continue;
    const scannable = maskProtected(text);
    const matches = [];
    let firstOffset = Number.POSITIVE_INFINITY;
    for (const rule of rules) {
      const found = rule.re.exec(scannable);
      if (!found) continue;
      matches.push(rule.source);
      firstOffset = Math.min(firstOffset, found.index);
    }
    if (!matches.length) continue;
    const start = Math.max(0, firstOffset - 100);
    items.push({
      id,
      matches,
      offset: firstOffset,
      text: text.slice(start, Math.min(text.length, firstOffset + 160)),
    });
  }
  return { checked: Object.keys(values).length, rules: rules.length, residue: items.length, items };
}

function transformOutsideProtected(text, transform) {
  const re = protectedTokenRe();
  let out = '';
  let last = 0;
  let match;
  while ((match = re.exec(text))) {
    out += transform(text.slice(last, match.index)) + match[0];
    last = match.index + match[0].length;
  }
  return out + transform(text.slice(last));
}

const GEO_HTML_ATTR_RE = /\b(?:placeholder|value|alt|title|aria-label|data-(?:country|city|region|geo|location))\s*=\s*(?:(["'])([\s\S]*?)\1|([^\s"'=<>`]+))/giu;

function maskHtmlTagKeepingGeoAttributes(tag) {
  const visible = new Array(tag.length).fill(' ');
  let match;
  GEO_HTML_ATTR_RE.lastIndex = 0;
  while ((match = GEO_HTML_ATTR_RE.exec(tag))) {
    const value = match[2] == null ? match[3] : match[2];
    const relative = match[0].indexOf(value);
    if (relative < 0) continue;
    const start = match.index + relative;
    for (let i = 0; i < value.length; i++) visible[start + i] = value[i];
  }
  return visible.join('');
}

function maskProtected(text) {
  return String(text)
    .replace(protectedTokenRe({ includeHtmlTags: false }), match => ' '.repeat(match.length))
    .replace(/<\/?[A-Za-z][^>]*>/gu, maskHtmlTagKeepingGeoAttributes);
}

function enforceGeoSignoff(signoff, report) {
  const current = signoff && typeof signoff === 'object' ? { ...signoff } : { verdict: 'ok', message: '' };
  if (report && report.artifactUnavailable) {
    return {
      verdict: 'review',
      message: 'Анализ исходного GEO не завершился. Архив собран, но страну, города и демонимы нужно проверить в превью.',
    };
  }
  if (!report || !report.residue) return current;
  return {
    verdict: 'review',
    message: `GEO-проверка: в готовых файлах осталось ${report.residue} упоминаний исходной страны или города. Проверьте их в превью перед публикацией.`,
  };
}

module.exports = {
  normalizeGeoReplacements,
  applyReplacements,
  enforceGeoConsistency,
  verifyGeoConsistency,
  enforceGeoSignoff,
};
