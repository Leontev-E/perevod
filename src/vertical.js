'use strict';
// "Change the vertical" — deterministic half. A landing written for one nutra
// vertical (e.g. joints) is re-targeted to another (e.g. hypertension): the
// problem, symptoms, mechanism, benefits, expert framing and testimonial
// outcomes are rewritten for the new topic while the page's structure, prices,
// forms, CTAs, names, placeholders and length stay as they were. The model
// half lives in agents/verticalAgent.js; everything here is rule-based and
// unit-tested: parameter parsing, which fragments are eligible, whether a
// rewrite is safe to apply, and how old-vertical residue is detected.
const { isRefusal } = require('./refusal');

const NOTES_MAX = 3000;
const NAME_MAX = 120;

function clean(v, max) { return String(v == null ? '' : v).trim().replace(/\s+/g, ' ').slice(0, max); }

// Form -> params. Enabled only when the toggle is on AND a target vertical is
// named; a bare toggle is a no-op rather than an error.
function parseVerticalParams(body) {
  const b = body || {};
  const on = b.verticalToggle != null;
  const to = clean(b.verticalTo, NAME_MAX);
  if (!on || !to) return { verticalChange: false, verticalFrom: '', verticalTo: '', verticalNotes: '' };
  return {
    verticalChange: true,
    verticalFrom: clean(b.verticalFrom, NAME_MAX),
    verticalTo: to,
    verticalNotes: String(b.verticalNotes == null ? '' : b.verticalNotes).trim().slice(0, NOTES_MAX),
  };
}

function verticalEnabled(params) {
  return !!(params && params.verticalChange && String(params.verticalTo || '').trim());
}

// Directive shared by every prompt that touches copy after the adaptation
// (translator tiers, editor pass, image text) — a safety net so a fragment the
// adapter missed is still rendered in the new vertical downstream.
function verticalDirective(params, brief) {
  if (!verticalEnabled(params)) return '';
  const v = (brief && brief.vertical) || {};
  const from = v.oldVertical || params.verticalFrom || 'the page\'s original health topic';
  const to = v.newVertical || params.verticalTo;
  const bits = [
    `VERTICAL: this page now advertises a product for "${to}" instead of "${from}".`,
    'Every health claim, symptom, body part, mechanism, benefit, expert specialty, testimonial outcome and comparison must be about the NEW vertical; nothing about the old topic may survive.',
  ];
  if (v.productSummary) bits.push(`New product: ${v.productSummary}`);
  if (Array.isArray(v.keyBenefits) && v.keyBenefits.length) bits.push(`Key benefits to convey: ${v.keyBenefits.slice(0, 8).join('; ')}.`);
  if (Array.isArray(v.oldTerms) && v.oldTerms.length) bits.push(`Old-topic words that must not appear: ${JSON.stringify(v.oldTerms.slice(0, 20))}.`);
  bits.push('Keep prices, discounts, quantities, timers, form labels, names, placeholders, links and layout exactly; do not invent dosages, clinical numbers or certifications that the copy did not already have.');
  return bits.join(' ');
}

// ---- eligibility ----------------------------------------------------------------
// Numbers-with-meaning that must not be touched: prices, discounts, stock,
// countdowns. Mirrors shortenPolicy's commercial-value guard.
const COMMERCIAL_RE = /(?:\d[\d\s.,]*\s?%|\b\d{1,2}\s*:\s*\d{2}\b|[$€£¥₽₴₸₺₾₹₫₦₱]\s*\d|\d\s*(?:[$€£¥₽₴₸₺₾₹₫₦₱]|USD|EUR|RUB|UAH|KZT|UZS|TRY|PLN|RON|BGN|GEL|AMD|AZN|MDL|KGS|TJS|zł|lei|лв|сом|сум|руб))/iu;
const PROTECTED_CTX_RE = /^(?:input|select|option|textarea)(?:\[|$)/i;

// A fragment whose words all live INSIDE placeholders/markup/URLs ("{{price}}",
// "<br>", "https://x.y/z") carries no copy to re-target — stripping the tokens
// leaves nothing but punctuation and digits.
function hasProseWords(text) {
  return /\p{L}{2,}/u.test(String(text || '').replace(TOKEN_RE, ' '));
}

function isEligibleUnit(unit) {
  const u = unit || {};
  const text = String(u.text || '');
  if (!hasProseWords(text)) return false;                     // no words of its own
  if (u.notranslate || u.protected) return false;
  if (PROTECTED_CTX_RE.test(String(u.ctx || ''))) return false; // form controls
  if (COMMERCIAL_RE.test(text) && text.length < 80) return false; // "-50%", "990 руб", timers
  return true;
}

// ---- validation of a proposed rewrite ----------------------------------------------
const TOKEN_RE = /(?:KIEPHP\d+ENDK|\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|\$\{[^}]*\}|\{[A-Za-z_][\w.-]*\}|%\d*\$?[sdif]|<[^>]+>|&[a-z#0-9]+;|https?:\/\/[^\s<>"']+|[\w.+-]+@[\w-]+\.[\w.-]+)/g;

function tokenCounts(text) {
  const counts = new Map();
  for (const m of String(text || '').match(TOKEN_RE) || []) counts.set(m, (counts.get(m) || 0) + 1);
  return counts;
}
function sameTokens(a, b) {
  const ca = tokenCounts(a), cb = tokenCounts(b);
  if (ca.size !== cb.size) return false;
  for (const [k, n] of ca) if (cb.get(k) !== n) return false;
  return true;
}
function leadingWs(s) { return (String(s).match(/^\s*/) || [''])[0]; }
function trailingWs(s) { return (String(s).match(/\s*$/) || [''])[0]; }

function wordCount(text) { return (String(text || '').match(/\p{L}[\p{L}\p{N}'’-]*/gu) || []).length; }

// Accept a rewrite only when it is safe to drop into the page: same
// placeholders/markup/links, same edge whitespace, not empty, not a refusal,
// and within a sane length band (headlines may move more than paragraphs).
function validateVerticalRewrite(unit, candidate) {
  const src = String(unit && unit.text || '');
  const out = candidate == null ? '' : String(candidate);
  const reasons = [];
  if (!out.trim()) reasons.push('empty');
  if (isRefusal(out)) reasons.push('refusal');
  if (!sameTokens(src, out)) reasons.push('tokens-changed');
  if (out.trim() === src.trim()) return { ok: true, unchanged: true, text: src, reasons: [] };
  const ws = wordCount(src), wo = wordCount(out);
  if (ws >= 6) {
    const ratio = wo / Math.max(1, ws);
    if (ratio < 0.5 || ratio > 1.8) reasons.push('length-drift');
  } else if (wo > ws * 3 + 3) reasons.push('length-drift');
  if (/\n/.test(out) && !/\n/.test(src)) reasons.push('newline-added');
  if (reasons.length) return { ok: false, reasons, text: src };
  // Re-attach the source's edge whitespace: reinsertion is byte-faithful.
  const fixed = leadingWs(src) + out.trim() + trailingWs(src);
  return { ok: true, unchanged: false, text: fixed, reasons: [] };
}

// Apply a batch of {id, action, text} rewrites to a unit list -> {map, stats, failures}.
function applyVerticalRewrites(units, items) {
  const byId = new Map((units || []).map(u => [String(u.gid), u]));
  const map = {};
  const stats = { rewritten: 0, kept: 0, rejected: 0, missing: 0 };
  const failures = [];
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    const id = String(item && item.id || '');
    const unit = byId.get(id);
    if (!unit || seen.has(id)) continue;
    seen.add(id);
    const action = String(item.action || 'rewrite').toLowerCase();
    if (action === 'keep') { stats.kept++; continue; }
    const v = validateVerticalRewrite(unit, item.text);
    if (!v.ok) { stats.rejected++; failures.push({ id, reasons: v.reasons }); continue; }
    if (v.unchanged) { stats.kept++; continue; }
    map[id] = v.text; stats.rewritten++;
  }
  stats.missing = (units || []).filter(u => !seen.has(String(u.gid))).length;
  return { map, stats, failures };
}

// ---- residue -----------------------------------------------------------------------
// Old-vertical terms are matched as word STEMS (Slavic inflection: "сустав"
// matches "суставов"/"суставах"), case-insensitively, with a Unicode boundary
// on the left only.
function stemRegex(term) {
  const t = String(term || '').trim().toLowerCase();
  if (t.length < 3) return null;
  const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try { return new RegExp(`(?<![\\p{L}\\p{N}])${esc}`, 'iu'); }
  catch { return new RegExp(`\\b${esc}`, 'i'); }
}

function compileTerms(terms) {
  const out = [];
  const seen = new Set();
  for (const t of Array.isArray(terms) ? terms : []) {
    const key = String(t || '').trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const re = stemRegex(key);
    if (re) out.push({ term: key, re });
  }
  return out;
}

// texts: {gid: text} | string[] -> { residue, hits: [{gid, term}] }
function scanVerticalResidue(texts, terms, { allow = [] } = {}) {
  const compiled = compileTerms(terms);
  const allowed = new Set((allow || []).map(s => String(s || '').trim().toLowerCase()).filter(Boolean));
  const hits = [];
  if (!compiled.length) return { residue: 0, hits, rules: 0 };
  const entries = Array.isArray(texts) ? texts.map((t, i) => [String(i), t]) : Object.entries(texts || {});
  for (const [gid, text] of entries) {
    const s = String(text || '');
    if (!s) continue;
    for (const c of compiled) {
      if (allowed.has(c.term)) continue;
      if (c.re.test(s)) { hits.push({ gid, term: c.term }); break; }
    }
  }
  return { residue: hits.length, hits, rules: compiled.length };
}

// Sign-off gate: unresolved old-vertical residue or an adaptation that never
// ran means a human must look before the page ships.
function enforceVerticalSignoff(signoff, report) {
  if (!report || !report.enabled) return signoff;
  const out = { ...(signoff || { verdict: 'ok', message: '' }) };
  const problems = [];
  if (report.unavailable) problems.push('смена вертикали не выполнена: ИИ-анализ не ответил');
  if (report.unresolved) problems.push(`остались упоминания старой вертикали: ${report.unresolved}`);
  if (report.rejected && report.rejected > Math.max(3, Math.round((report.eligible || 0) * 0.1))) problems.push(`отклонено защитой правок: ${report.rejected}`);
  if (!problems.length) return out;
  out.verdict = 'review';
  const line = 'Вертикаль: ' + problems.join('; ') + '.';
  out.message = out.message ? `${out.message} ${line}` : line;
  return out;
}

module.exports = {
  parseVerticalParams, verticalEnabled, verticalDirective,
  isEligibleUnit, hasProseWords, validateVerticalRewrite, applyVerticalRewrites,
  scanVerticalResidue, compileTerms, enforceVerticalSignoff, wordCount,
  NOTES_MAX, NAME_MAX,
};
