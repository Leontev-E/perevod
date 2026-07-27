'use strict';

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

function normalizeGeoReplacements(brief) {
  const source = brief && Array.isArray(brief.geoReplacements) ? brief.geoReplacements : [];
  const seen = new Set();
  const out = [];
  for (const item of source) {
    const from = clean(item && item.source);
    const target = clean(item && item.target);
    if (!from || !target || from.length > 120 || target.length > 120) continue;
    if (from.toLocaleLowerCase() === target.toLocaleLowerCase()) continue;
    if (/https?:\/\/|[<>{}]/i.test(from + target)) continue;
    const key = from.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ source: from, target });
    if (out.length >= 200) break;
  }
  return out;
}

function enforceGeoConsistency(translations, brief) {
  const rules = normalizeGeoReplacements(brief)
    .sort((a, b) => b.source.length - a.source.length)
    .map(rule => ({ ...rule, re: boundaryRe(rule.source, 'giu') }));
  let hits = 0;
  const values = translations && typeof translations === 'object' ? translations : {};
  for (const id of Object.keys(values)) {
    let text = values[id];
    if (typeof text !== 'string' || !text) continue;
    // URL-only fragments and technical paths are not user-facing GEO copy.
    if (/^(?:https?:\/\/|mailto:|[./\\][\w./\\-]+$)/i.test(text.trim())) continue;
    const before = text;
    for (const rule of rules) text = text.replace(rule.re, rule.target);
    if (text !== before) {
      values[id] = text;
      hits++;
    }
  }
  return { hits, rules: rules.length };
}

function verifyGeoConsistency(translations, brief) {
  const rules = normalizeGeoReplacements(brief)
    .map(rule => ({ ...rule, re: boundaryRe(rule.source) }));
  const values = translations && typeof translations === 'object' ? translations : {};
  const items = [];
  for (const id of Object.keys(values)) {
    const text = values[id];
    if (typeof text !== 'string' || !text) continue;
    const matches = [];
    let firstOffset = Number.POSITIVE_INFINITY;
    for (const rule of rules) {
      const found = rule.re.exec(text);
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

function enforceGeoSignoff(signoff, report) {
  const current = signoff && typeof signoff === 'object' ? { ...signoff } : { verdict: 'ok', message: '' };
  if (!report || !report.residue) return current;
  return {
    verdict: 'review',
    message: `GEO-проверка: в готовых файлах осталось ${report.residue} упоминаний исходной страны или города. Проверьте их в превью перед публикацией.`,
  };
}

module.exports = {
  normalizeGeoReplacements,
  enforceGeoConsistency,
  verifyGeoConsistency,
  enforceGeoSignoff,
};
