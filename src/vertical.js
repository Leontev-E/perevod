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
const COMMERCIAL_RE = /(?:\d[\d\s.,]*\s?%|\b\d{1,2}\s*:\s*\d{2}\b|[$€£¥₽₴₸₺₾₹₫₦₱]\s*\d|\d\s*(?:[$€£¥₽₴₸₺₾₹₫₦₱]|USD|EUR|RUB|UAH|KZT|UZS|TRY|PLN|RON|BGN|GEL|AMD|AZN|MDL|KGS|TJS|zł|lei|лв|сом|сум|руб))/giu;

// A price tag, a discount badge or a countdown is a VALUE: strip the commercial
// tokens and almost nothing is left. A headline that merely mentions the
// discount ("Скидка 50% на крем") is ordinary copy and must stay adaptable —
// the first version of this guard rejected every short fragment containing a
// percentage, so page titles, meta descriptions and alt texts kept the old
// vertical (measured 2026-09-08).
function isCommercialValue(text) {
  COMMERCIAL_RE.lastIndex = 0;
  if (!COMMERCIAL_RE.test(text)) return false;
  COMMERCIAL_RE.lastIndex = 0;
  return wordCount(String(text).replace(COMMERCIAL_RE, ' ')) < 3;
}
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
  if (isCommercialValue(text)) return false;                   // "-50%", "990 руб", таймеры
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
// Words that describe illness in general and stay true for ANY vertical. Asked
// for "stems of the old topic", a model reliably volunteers one or two of them
// ("боль", "pain"), and each one makes every page report residue of a topic it
// no longer mentions — the report then cries wolf on a clean job (measured
// 2026-09-08: a varicose-veins page flagged for the word "боль"). The prompt
// already asks for specific terms; this is the deterministic half of that rule.
const GENERIC_HEALTH_STEMS = new Set([
  // ru
  'боль', 'боли', 'болев', 'болезн', 'больн', 'здоров', 'врач', 'доктор', 'лечен', 'лечени',
  'терап', 'симптом', 'организм', 'самочувств', 'препарат', 'средств', 'проблем', 'дискомфорт',
  'возраст', 'жизн', 'эффект', 'результат', 'курс', 'недуг',
  // en
  'pain', 'health', 'doctor', 'treatment', 'disease', 'symptom', 'body', 'illness',
  'remedy', 'medicine', 'problem', 'discomfort', 'age', 'life', 'effect', 'result',
  // pl / ro / es / it / de / tr
  'ból', 'bol', 'zdrow', 'lekarz', 'leczen', 'objaw', 'organizm',
  'durere', 'sănăt', 'sanat', 'medic', 'tratament', 'simptom',
  'dolor', 'salud', 'médico', 'tratamiento', 'síntoma', 'sintoma', 'organismo',
  'dolore', 'salute', 'trattamento', 'sintomo',
  'schmerz', 'gesund', 'arzt', 'behandlung', 'körper', 'korper',
  'ağrı', 'agri', 'sağlık', 'saglik', 'tedavi', 'semptom', 'vücut', 'vucut',
]);

function isGenericHealthTerm(term) {
  return GENERIC_HEALTH_STEMS.has(String(term || '').trim().toLowerCase());
}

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
    if (!key || seen.has(key) || isGenericHealthTerm(key)) continue;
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

// A brand can name the old vertical itself («Здоровье суставов» on a joints
// page). Translating the topic around it leaves the page contradicting its own
// product name, so the rename is enforced deterministically once the model has
// chosen the new name — every occurrence, in every fragment, identically.
function renameOffer(map, units, oldNames, newName) {
  const target = String(newName || '').trim();
  const names = offerNamesToReplace(oldNames, target);
  if (!target || !names.length) return { hits: 0, names: [] };
  const patterns = names.map(name => ({ name, re: offerNamePattern(name) }));
  let hits = 0;
  for (const unit of units || []) {
    const current = Object.prototype.hasOwnProperty.call(map, unit.gid) ? map[unit.gid] : unit.text;
    if (typeof current !== 'string' || !current) continue;
    let next = current;
    for (const { name, re } of patterns) {
      next = next.replace(re, (match, suffix) => {
        const tail = suffix || '';
        // An inflected brand («Кардиотенсива») keeps its ending only when both
        // names end in a consonant of that alphabet; otherwise it is left for
        // the final residue check rather than glued into a misspelling.
        if (tail && !carriesSuffix(name, target, tail)) return match;
        return caseLike(match.slice(0, match.length - tail.length), target) + tail;
      });
    }
    if (next === current) continue;
    // The same gate as any other rewrite: placeholders, markup and links intact.
    const check = validateVerticalRewrite({ text: current }, next);
    if (!check.ok || check.unchanged) continue;
    map[unit.gid] = check.text;
    hits++;
  }
  return { hits, names };
}

function offerNamesToReplace(oldNames, target) {
  const lower = String(target || '').trim().toLocaleLowerCase();
  return [...new Set((Array.isArray(oldNames) ? oldNames : [])
    .map(n => String(n || '').trim())
    .filter(n => n.length >= 4 && n.toLocaleLowerCase() !== lower))]
    .sort((a, b) => b.length - a.length);
}

// The name as a whole word, optionally followed by a short case ending. A short
// name takes no ending: «Artro» + «sis» is another word, not the brand.
function offerNamePattern(name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ending = name.length >= 6 ? '(\\p{L}{1,3})?' : '()';
  try { return new RegExp(`(?<![\\p{L}\\p{N}])${esc}${ending}(?![\\p{L}\\p{N}])`, 'giu'); }
  catch { return new RegExp(`${esc}()`, 'gi'); }
}

const VOWELS = /[aeiouyáéíóöőúüűàèìòùâêîôûäëïÿąęаеёиоуыэюяіїєўъьй]$/i;
function scriptOf(ch) {
  if (/\p{Script=Cyrillic}/u.test(ch)) return 'cyr';
  if (/\p{Script=Latin}/u.test(ch)) return 'lat';
  return 'other';
}
function carriesSuffix(oldName, target, suffix) {
  const a = oldName.slice(-1), b = target.slice(-1), c = suffix.slice(0, 1);
  if (!/\p{L}/u.test(a) || !/\p{L}/u.test(b)) return false;
  if (VOWELS.test(a) || VOWELS.test(b)) return false;
  const script = scriptOf(c);
  return script !== 'other' && scriptOf(a) === script && scriptOf(b) === script;
}

// «CARDIOTENSIVE» in a heading becomes «NORMOTON», not «Normoton».
function caseLike(found, target) {
  const letters = found.replace(/[^\p{L}]/gu, '');
  if (letters.length >= 2 && letters === letters.toLocaleUpperCase() && letters !== letters.toLocaleLowerCase()) {
    return target.toLocaleUpperCase();
  }
  return target;
}

// Old product names still on the finished page: every whole-word or inflected
// occurrence, counted per text. What renameOffer could not replace safely
// ends up here and the archive asks for a look.
function scanOfferNameResidue(texts, oldNames, newName) {
  const names = offerNamesToReplace(oldNames, newName);
  const hits = [];
  if (!names.length) return { residue: 0, hits };
  const patterns = names.map(name => ({ name, re: offerNamePattern(name) }));
  const entries = Array.isArray(texts) ? texts.map((t, i) => [String(i), t]) : Object.entries(texts || {});
  for (const [gid, text] of entries) {
    const s = String(text || '');
    for (const { name, re } of patterns) {
      re.lastIndex = 0;
      const m = re.exec(s);
      if (m) { hits.push({ gid, name, found: m[0] }); break; }
    }
  }
  return { residue: hits.length, hits };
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
  parseVerticalParams, verticalEnabled, verticalDirective, scanOfferNameResidue,
  isEligibleUnit, hasProseWords, isCommercialValue, validateVerticalRewrite, applyVerticalRewrites,
  scanVerticalResidue, compileTerms, enforceVerticalSignoff, wordCount, isGenericHealthTerm, renameOffer,
  NOTES_MAX, NAME_MAX,
};
