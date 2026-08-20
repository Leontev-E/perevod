'use strict';

const PLACEHOLDER_RE = /(?:\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|\$\{[^}]*\}|<%[\s\S]*?%>|\[\[[^\]]+\]\]|%%?[A-Za-z_][A-Za-z0-9_]*%%?|__[A-Z][A-Z0-9_]*__)/g;
const URL_RE = /(?:https?:\/\/|ftp:\/\/|www\.)[^\s<>"']+/gi;
const MARKUP_RE = /<\s*\/?\s*(?:[a-z][\w:-]*|!doctype)\b[^>]*>/i;
const NUMBER_RE = /[+-]?\d+(?:[.,:/-]\d+)*(?:\s?[%‰])?/g;

const PROTECTED_TAGS = new Set([
  'button', 'input', 'select', 'option', 'textarea', 'label',
]);

const PROTECTED_SCOPE_RE = new RegExp(
  String.raw`(?:^|[>.\s#_:-])(?:` +
  [
    'nav', 'navbar', 'navigation', 'menu', 'breadcrumb',
    'form', 'order-form', 'orderform', 'checkout', 'lead-form',
    'footer', 'cookie', 'consent', 'privacy', 'policy', 'legal', 'terms',
    'price', 'pricing', 'discount', 'sale', 'timer', 'countdown', 'stock',
    'quantity', 'qty', 'counter', 'copyright',
    'btn', 'button', 'cta', 'submit',
    'validation', 'error', 'success', 'system',
    'modal', 'popup',
  ].join('|') +
  String.raw`)(?:$|[>.\s#_:-])`,
  'i',
);

const UI_CONTEXT_RE = /^(?:button|input|select|option|textarea|label)(?:\[|$)/i;

// Fragments whose removal breaks the landing's opening framing: hero/header
// copy, headlines, pull-quotes, captions, leads. They MAY be rewritten shorter,
// but must never be omitted entirely (the 2026-08-05 regression cut the whole
// header because the budget allocator gave the small header section ~0 words).
// Note: h1-h6 are already allowOmit:false in classifyUnit; this extends the
// same protection to scopes that carry the meaning but aren't a heading tag.
const NO_OMIT_SCOPE_RE = new RegExp(
  String.raw`(?:^|[>.#_:-])(?:` +
  [
    'header', 'hero', 'masthead', 'top', 'banner', 'slider', 'carousel',
    'title', 'headline', 'heading', 'subtitle', 'tagline', 'slogan',
    'quote', 'blockquote', 'testimonial', 'lead', 'intro', 'byline',
    'first-paragraph', 'top-block', 'top_block',
  ].join('|') +
  String.raw`)(?:$|[>.#_:-])`,
  'i',
);

// Scope tokens that mark a fragment as part of the "cold open": these are the
// first thing a visitor reads. Omitting them destroys the sales narrative even
// if word count drops. (Also: `footer` is already in PROTECTED_SCOPE_RE.)
function scopeIsStructuralCritical(unit) {
  return NO_OMIT_SCOPE_RE.test(String(unit.scope || ''));
}

// A table is a grid: the meaning of a cell lives in its position, not in the
// sentence. Emptying one cell leaves the row still standing with a number and
// no label — which is exactly what a results table looked like after the
// 2026-08-20 run ("Tendinit, Bursit" gone, "97,0" kept). Cells may be rewritten
// shorter; dropping content is a decision about the whole ROW, made structurally.
const GRID_CTX_RE = /^(?:td|th)(?:\[|$)/i;
const GRID_SCOPE_RE = /(?:^|>)(?:table|thead|tbody|tfoot|tr)(?:[.#>[]|$)/i;
function isGridUnit(unit) {
  const u = unit || {};
  return GRID_CTX_RE.test(String(u.ctx || '')) || GRID_SCOPE_RE.test(String(u.scope || ''));
}

// Human-readable structural role handed to the editor model. Without it the
// model sees a bare sentence and cannot tell a table cell from a paragraph.
function structuralRole(unit) {
  const u = unit || {};
  const ctx = String(u.ctx || '').toLowerCase();
  const tag = (ctx.match(/^([a-z0-9-]+)/i) || [])[1] || '';
  if (isGridUnit(u)) return 'table-cell';
  if (tag === 'li') return 'list-item';
  if (/^h[1-6]$/.test(tag)) return 'heading';
  if (tag === 'blockquote' || /quote|testimonial/i.test(String(u.scope || ''))) return 'quote';
  if (tag === 'figcaption' || /caption/i.test(String(u.scope || ''))) return 'caption';
  if (u.kind === 'attr') return 'attribute';
  if (u.kind === 'js' || u.kind === 'json') return 'script-string';
  return 'paragraph';
}
const PRICE_ONLY_RE = /^\s*(?:от\s+|from\s+)?(?:[$€£¥₽₴₸₺₾₹₫₦₱]\s*)?\d[\d\s.,]*(?:\s*(?:[$€£¥₽₴₸₺₾₹₫₦₱]|USD|EUR|RUB|UAH|KZT|UZS|TRY|PLN|RON|BGN|GEL|AMD|AZN|MDL|KGS|TJS|сом|сум|руб(?:\.|лей)?))?\s*$/iu;
const DISCOUNT_WORD = String.raw`(?:скидк\p{L}*|discount\p{L}*|descuento\p{L}*|desconto\p{L}*|rabatt\p{L}*|sconto\p{L}*|rabat\p{L}*|reducere\p{L}*|indirim\p{L}*|chegirma\p{L}*|жеңілдік\p{L}*|знижк\p{L}*)`;
const DISCOUNT_RE = new RegExp(`(?:${DISCOUNT_WORD}.{0,24}\\d[\\d.,]*\\s?%|\\d[\\d.,]*\\s?%.{0,24}${DISCOUNT_WORD})`, 'iu');
const PRICE_WORD = String.raw`(?<!\p{L})(?:цена|цены|цену|цене|ценой|ценам|ценами|ценах|стоимост\p{L}*|price\p{L}*|precio\p{L}*|preço\p{L}*|preis\p{L}*|prezzo\p{L}*|cena|ceny|cenę|cenie|preț\p{L}*|fiyat\p{L}*|narx\p{L}*|баға\p{L}*)(?!\p{L})`;
const PRICE_LABEL_RE = new RegExp(`(?:${PRICE_WORD}.{0,32}\\d|\\d.{0,20}${PRICE_WORD})`, 'iu');
const STOCK_RE = /(?:остал\p{L}*|в\s+наличи\p{L}*|left\s+in\s+stock|remaining|stock\s+left|quedan|restano|pozosta\p{L}*|kaldı|qoldi|қалды).{0,24}\d|\d.{0,24}(?:упаков\p{L}*|pack\p{L}*|sztuk\p{L}*|adet\p{L}*)/iu;
const TIME_WORD_RE = /(?:до\s+конца|остал\p{L}*|remaining|left|expires?|termina|rimangono|pozosta\p{L}*|kaldı|qoldi).{0,28}\d.{0,18}(?:секунд\p{L}*|минут\p{L}*|час\p{L}*|seconds?|minutes?|hours?|minuti|dakika)/iu;
const TIMER_RE = /^(?:\D{0,24})?\d{1,2}\s*:\s*\d{2}(?:\s*:\s*\d{2})?(?:\D{0,20})?$/u;

function stripPlaceholders(text) {
  return String(text == null ? '' : text).replace(PLACEHOLDER_RE, ' ');
}

function countWords(text) {
  const clean = stripPlaceholders(text).replace(URL_RE, ' ');
  if (!clean.trim()) return 0;

  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
    let count = 0;
    for (const part of segmenter.segment(clean)) if (part.isWordLike) count++;
    return count;
  }

  const words = clean.match(/[\p{L}\p{N}]+(?:['’ʼ-][\p{L}\p{N}]+)*/gu);
  return words ? words.length : 0;
}

function resolveWordTarget(params, sourceWords, plannerMinimum) {
  const source = Math.max(0, Math.round(Number(sourceWords) || 0));
  const mode = params && params.shortenMode === 'percent' ? 'percent' : 'target';
  const rawTarget = mode === 'percent'
    ? Math.round(source * (1 - Math.max(0, Math.min(100, Number(params.reductionPercent) || 0)) / 100))
    : Math.round(Number(params && params.targetWords) || source);
  const requestedTarget = Math.max(0, Math.min(source, rawTarget));
  const safeMinimum = Math.max(0, Math.min(source, Math.round(Number(plannerMinimum) || 0)));
  const effectiveTarget = Math.min(source, Math.max(requestedTarget, safeMinimum));
  const tolerance = Math.max(10, effectiveTarget * 0.05);

  return {
    mode,
    sourceWords: source,
    requestedTarget,
    effectiveTarget,
    lower: Math.max(0, Math.floor(effectiveTarget - tolerance)),
    upper: Math.ceil(effectiveTarget + tolerance),
    adjustedForSafety: effectiveTarget > requestedTarget,
  };
}

function scopeHas(scope, token) {
  return new RegExp(`(?:^|[>.#_-])${token}(?:$|[>.#_-])`, 'i').test(scope || '');
}

function classifyUnit(unit) {
  const u = unit || {};
  const text = String(u.text || '');
  const ctx = String(u.ctx || '').toLowerCase();
  const scope = String(u.scope || '');
  const semanticScope = `${scope}>${ctx}`;
  const tag = (ctx.match(/^([a-z0-9-]+)/i) || [])[1] || '';

  if (u.protected || UI_CONTEXT_RE.test(ctx) || PROTECTED_TAGS.has(tag)) {
    return { action: 'protected', countInBudget: false, allowOmit: false, reason: 'ui-control' };
  }
  if (scopeHas(scope, 'nav') || ctx === 'a' || PROTECTED_SCOPE_RE.test(semanticScope)) {
    return { action: 'protected', countInBudget: false, allowOmit: false, reason: 'protected-scope' };
  }
  if (PRICE_ONLY_RE.test(text) || PRICE_LABEL_RE.test(text) || DISCOUNT_RE.test(text)
      || STOCK_RE.test(text) || TIME_WORD_RE.test(text) || TIMER_RE.test(text)) {
    return { action: 'protected', countInBudget: false, allowOmit: false, reason: 'commercial-ui-value' };
  }
  if (scopeIsStructuralCritical(unit)) {
    return { action: 'rewrite', countInBudget: true, allowOmit: false, reason: 'structural-critical' };
  }
  if (u.kind === 'text' && isGridUnit(u)) {
    return {
      action: 'rewrite',
      countInBudget: true,
      allowOmit: false,
      reason: 'table-cell',
      words: countWords(text),
    };
  }

  if (u.kind === 'js' || u.kind === 'json') {
    const words = countWords(text);
    if (words >= 12) {
      return {
        action: 'rewrite',
        countInBudget: true,
        allowOmit: false,
        reason: 'structured-main-copy',
        words,
      };
    }
    return { action: 'protected', countInBudget: false, allowOmit: false, reason: 'structured-ui-or-short-copy' };
  }
  if (u.kind !== 'text') {
    return { action: 'protected', countInBudget: false, allowOmit: false, reason: 'non-text-unit' };
  }

  const words = countWords(text);
  if (/^h[1-6]$/i.test(tag) && words >= 1) {
    return {
      action: 'rewrite',
      countInBudget: true,
      allowOmit: false,
      reason: 'persuasive-heading',
      words,
    };
  }
  if (words < 2) {
    return { action: 'protected', countInBudget: false, allowOmit: false, reason: 'too-short-or-label' };
  }

  return {
    action: 'rewrite',
    countInBudget: true,
    allowOmit: true,
    reason: 'main-copy',
    words,
  };
}

function normalizedMatches(text, re) {
  const matches = String(text || '').match(re) || [];
  return matches.map((value) => value.trim());
}

function sameMultiset(a, b) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function validateRewrite(unit, candidate) {
  const c = candidate || {};
  const action = String(c.action || '').toLowerCase();
  const classification = classifyUnit(unit);
  const reasons = [];

  if (!['rewrite', 'keep', 'omit'].includes(action)) reasons.push('invalid-action');
  if (classification.action === 'protected') {
    if (action !== 'keep' || (c.text != null && String(c.text) !== String(unit && unit.text || ''))) {
      reasons.push('protected-unit');
    }
    return { ok: reasons.length === 0, reasons };
  }

  if (action === 'omit') {
    if (!classification.allowOmit) reasons.push('omit-not-allowed');
    const original = String(unit && unit.text || '');
    if (normalizedMatches(original, PLACEHOLDER_RE).length) reasons.push('protected-placeholders');
    if (normalizedMatches(original, URL_RE).length) reasons.push('protected-urls');
    if (normalizedMatches(original, NUMBER_RE).length) reasons.push('protected-numbers');
    if (c.text != null && String(c.text).trim()) reasons.push('omit-must-be-empty');
    return { ok: reasons.length === 0, reasons };
  }

  if (action === 'keep') {
    if (c.text != null && String(c.text) !== String(unit && unit.text || '')) reasons.push('keep-changed-text');
    return { ok: reasons.length === 0, reasons };
  }

  const original = String(unit && unit.text || '');
  const output = String(c.text == null ? '' : c.text);
  if (!output.trim()) reasons.push('empty-rewrite');
  if (MARKUP_RE.test(output)) reasons.push('markup');
  if (!sameMultiset(normalizedMatches(original, PLACEHOLDER_RE), normalizedMatches(output, PLACEHOLDER_RE))) {
    reasons.push('protected-placeholders');
  }
  if (!sameMultiset(normalizedMatches(original, URL_RE), normalizedMatches(output, URL_RE))) {
    reasons.push('protected-urls');
  }
  if (!sameMultiset(normalizedMatches(original, NUMBER_RE), normalizedMatches(output, NUMBER_RE))) {
    reasons.push('protected-numbers');
  }

  return { ok: reasons.length === 0, reasons };
}

function evaluateSignoff(input) {
  const v = input || {};
  const reasons = [];
  const stages = v.stages || {};
  for (const stage of ['planner', 'writer', 'auditor']) {
    if (stages[stage] !== true) reasons.push(`stage-${stage}-incomplete`);
  }
  if (Array.isArray(v.validationFailures) && v.validationFailures.length) reasons.push('unsafe-rewrites');
  // An audit that never came back is already reported as
  // `stage-auditor-incomplete`; calling it "found problems" on top of that told
  // the buyer to hunt for issues the report does not list.
  const auditRan = stages.auditor === true;
  if (auditRan && (!v.audit
      || v.audit.verdict !== 'ok'
      || v.audit.coverageOk !== true
      || v.audit.coreMessagePreserved !== true
      || v.audit.persuasionPreserved !== true
      || v.audit.factualFidelity !== true)) reasons.push('audit-review');
  if (!v.render || v.render.verdict !== 'ok') reasons.push('render-review');
  if (v.target && Number(v.finalWords) > Number(v.target.upper)) reasons.push('over-target');

  const verdict = reasons.length ? 'review' : 'ok';
  const reasonLabels = {
    'stage-planner-incomplete': 'смысловой план получен не полностью',
    'stage-writer-incomplete': 'редактор не завершил все безопасные правки',
    'stage-auditor-incomplete': 'независимая проверка смысла не завершилась — сверьте текст сами',
    'unsafe-rewrites': 'часть предложенных правок отклонена защитой',
    'audit-review': 'аудит обнаружил смысловые замечания',
    'render-review': 'проверка сайта в браузере не пройдена',
    'over-target': 'итоговый объём выше целевого диапазона',
  };
  return {
    verdict,
    reasons,
    message: verdict === 'ok'
      ? 'Текст сокращён, смысл и структура прошли независимую проверку.'
      : 'Архив собран, но перед запуском нужна ручная проверка: '
        + reasons.map(reason => reasonLabels[reason] || 'непройденная проверка').join('; ')
        + '.',
  };
}

function allocateSectionBudgets(sections, targetWords) {
  const priorityWeight = { high: 1.6, medium: 1, low: 0.45 };
  const normalized = (sections || []).map((section, index) => {
    const sourceWords = Math.max(0, Math.round(Number(section.sourceWords) || 0));
    const minimumWords = Math.min(sourceWords, Math.max(0, Math.round(Number(section.minimumWords) || 0)));
    const priority = ['high', 'medium', 'low'].includes(section.priority) ? section.priority : 'medium';
    return {
      sectionId: String(section.sectionId || `section-${index}`),
      sourceWords,
      minimumWords,
      priority,
      budget: minimumWords,
    };
  });
  const sourceTotal = normalized.reduce((sum, section) => sum + section.sourceWords, 0);
  const minimumTotal = normalized.reduce((sum, section) => sum + section.minimumWords, 0);
  const goal = Math.min(sourceTotal, Math.max(minimumTotal, Math.round(Number(targetWords) || 0)));
  let remaining = goal - minimumTotal;

  while (remaining > 0) {
    const active = normalized.filter(section => section.budget < section.sourceWords);
    if (!active.length) break;
    const weighted = active.map(section => ({
      section,
      weight: Math.max(1, section.sourceWords - section.budget) * priorityWeight[section.priority],
    }));
    const totalWeight = weighted.reduce((sum, item) => sum + item.weight, 0);
    let allocated = 0;
    for (const item of weighted) {
      const capacity = item.section.sourceWords - item.section.budget;
      const share = Math.min(capacity, Math.floor(remaining * item.weight / totalWeight));
      if (share > 0) {
        item.section.budget += share;
        allocated += share;
      }
    }
    remaining -= allocated;
    if (remaining <= 0) break;

    // Fractional remainders can round every share to zero. Give one word to the
    // section with the strongest weighted need, then recalculate.
    weighted.sort((a, b) => b.weight - a.weight);
    const next = weighted.find(item => item.section.budget < item.section.sourceWords);
    if (!next) break;
    next.section.budget++;
    remaining--;
  }

  const budgets = {};
  for (const section of normalized) budgets[section.sectionId] = section.budget;
  return {
    budgets,
    total: normalized.reduce((sum, section) => sum + section.budget, 0),
    requested: Math.round(Number(targetWords) || 0),
    sourceTotal,
    minimumTotal,
    adjustedForMinimum: goal > Math.round(Number(targetWords) || 0),
  };
}

function applyValidatedRewrites(units, rewriteItems) {
  const source = new Map((units || []).map(unit => [String(unit.gid || unit.id || ''), unit]));
  const supplied = new Map();
  const failures = [];
  for (const item of rewriteItems || []) {
    const id = String(item && item.id || '');
    if (!source.has(id)) {
      failures.push({ id, reasons: ['unknown-id'] });
      continue;
    }
    if (supplied.has(id)) {
      failures.push({ id, reasons: ['duplicate-result'] });
      continue;
    }
    supplied.set(id, item);
  }

  const translations = {};
  const candidateUnits = [];
  const stats = { rewritten: 0, kept: 0, omitted: 0, rejected: 0, missing: 0 };
  for (const [id, unit] of source) {
    const item = supplied.get(id);
    if (!item) {
      translations[id] = String(unit.text || '');
      failures.push({ id, reasons: ['missing-result'] });
      stats.missing++;
    } else {
      // Models occasionally emit a valid shorter text but label it as "keep".
      // The action is metadata; the candidate text still passes every
      // deterministic safety check before it can be applied.
      const normalizedItem = item.action === 'keep'
        && String(item.text == null ? '' : item.text) !== String(unit.text || '')
        ? { ...item, action: 'rewrite' }
        : item;
      const checked = validateRewrite(unit, normalizedItem);
      if (!checked.ok) {
        translations[id] = String(unit.text || '');
        failures.push({ id, reasons: checked.reasons });
        stats.rejected++;
      } else if (normalizedItem.action === 'omit') {
        translations[id] = '';
        stats.omitted++;
      } else if (normalizedItem.action === 'keep') {
        translations[id] = String(unit.text || '');
        stats.kept++;
      } else {
        translations[id] = String(normalizedItem.text);
        stats.rewritten++;
      }
    }
    candidateUnits.push({ ...unit, text: translations[id] });
  }

  return { translations, candidateUnits, failures, stats };
}

module.exports = {
  isGridUnit,
  structuralRole,
  countWords,
  resolveWordTarget,
  classifyUnit,
  validateRewrite,
  evaluateSignoff,
  allocateSectionBudgets,
  applyValidatedRewrites,
  stripPlaceholders,
};
