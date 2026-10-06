'use strict';

const { isRefusal } = require('./refusal');
const lexicon = require('./formLexicon');

function clean(value) {
  return String(value == null ? '' : value).trim();
}

function hasFormFactorSignal(text) {
  return lexicon.hasFormSignal(text);
}

function enforceFormFactorSignoff(signoff, report) {
  const current = signoff && typeof signoff === 'object' ? { ...signoff } : { verdict: 'ok', message: '' };
  if (!report || !report.enabled) return current;
  if (report.artifactUnavailable) {
    return {
      verdict: 'review',
      message: 'Анализ исходного форм-фактора не завершился. Архив собран, но форм-фактор нужно проверить в превью перед публикацией.',
    };
  }
  if (report.imageUnverified) {
    return {
      verdict: 'review',
      message: `Не подтверждён форм-фактор на ${report.imageUnverified} изображениях. Проверьте эти картинки в превью перед публикацией.`,
    };
  }
  if (!report.unresolved) return current;
  const target = clean(report.target || report.requested) || 'requested form';
  return {
    verdict: 'review',
    message: `Проверка форм-фактора: осталось ${report.unresolved} сомнительных упоминаний для «${target}». Проверьте их в превью перед публикацией.`,
  };
}

function unique(values) {
  const seen = new Set();
  const out = [];
  for (const value of Array.isArray(values) ? values : []) {
    const item = clean(value);
    if (!item) continue;
    const key = item.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

// Family of a form word, in any language the lexicon covers (see formLexicon.js).
function formFamily(value) {
  return lexicon.familyOf(value);
}

// The canonical wording for the buyer's requested form in the target language,
// resolved from the lexicon (no model call). Empty when the language is not in
// the table — the model's answer then stands on its own, still family-checked.
function lexiconTargetForm(params) {
  const family = formFamily(params && params.offerForm);
  if (!family) return '';
  return lexicon.targetTermFor(family, params || {});
}

function requiresFormConsensus(requestedForm) {
  return !formFamily(requestedForm);
}

// Deterministic evidence about the form factor the SOURCE page advertises,
// read straight from its own text. It gives the pipeline two things a model
// call cannot be relied on for: the old form words as written, and — through
// the lexicon — how that old form reads in the TARGET language, which is the
// exact wording a translator produces and QA must catch ("maść" -> "малҳам").
function deriveFormEvidence(texts, params) {
  const requestedFamily = formFamily(params && params.offerForm);
  const terms = new Map();
  const families = new Map();
  for (const text of Array.isArray(texts) ? texts : []) {
    for (const hit of lexicon.familiesInText(text)) {
      if (!hit.family || hit.family === requestedFamily) continue;
      families.set(hit.family, (families.get(hit.family) || 0) + 1);
      const key = hit.term.toLocaleLowerCase();
      if (!terms.has(key)) terms.set(key, hit.term);
    }
  }
  // Only families the page actually leans on; a single stray mention is usually
  // a competitor aside, not the advertised form.
  const strong = [...families.entries()].filter(([, count]) => count >= 2).map(([family]) => family);
  const oldFormTargetVariants = unique(strong
    .map(family => lexicon.targetTermFor(family, params || {}))
    .filter(Boolean));
  return {
    sourceProductForms: [...terms.values()].slice(0, 25),
    sourceFamilies: strong,
    oldFormTargetVariants,
  };
}

function comparableForm(value) {
  return clean(value)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function isFormArtifactCompatible(raw, requestedForm) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const target = clean(source.targetProductForm);
  if (!target) return false;
  const requestedFamily = formFamily(requestedForm);
  if (!requestedFamily) {
    const requestedKey = comparableForm(requestedForm);
    return !!requestedKey && unique([target, ...unique(source.targetProductFormVariants)])
      .some(value => comparableForm(value) === requestedKey);
  }
  const targetFamily = formFamily(target);
  if (targetFamily) return targetFamily === requestedFamily;
  // The target word belongs to no family we recognize. This used to be accepted
  // ("no evidence against it"), which is how a model answer of "малҳам"
  // (Uzbek for ointment) passed as the target for a buyer who asked for
  // capsules and shipped the whole landing in the wrong form. An unrecognized
  // word is now only trusted when a variant proves the family, because the
  // caller has a deterministic lexicon target to fall back to.
  const variantFamilies = unique(source.targetProductFormVariants).map(formFamily).filter(Boolean);
  return variantFamilies.length > 0 && variantFamilies.every(family => family === requestedFamily);
}

function formTargetsAgree(first, second) {
  const a = first && typeof first === 'object' ? first : {};
  const b = second && typeof second === 'object' ? second : {};
  const left = new Set(unique([a.targetProductForm, ...unique(a.targetProductFormVariants)])
    .map(comparableForm).filter(Boolean));
  const right = unique([b.targetProductForm, ...unique(b.targetProductFormVariants)])
    .map(comparableForm).filter(Boolean);
  return right.some(value => left.has(value));
}

// Promo mechanics are not packaging: "guess which box hides the 50% discount"
// was listed by the analysis as a package phrase of the old form (job
// b-So92Ix7aWM), the repair rightly left it alone, and the final file scan,
// which trusts the list and not the repair, flagged a clean page for review.
// A phrase that talks about a discount, a percentage or a promotion names no
// product form, whatever box or door it mentions.
const PROMO_PHRASE_RE = /\d\s*%|%\s*\d|(?<!\p{L})(?:kedvezm|akci[óo]|leárazás|скидк|знижк|акци|отстъпк|промо|discount|sale(?!\p{L})|promo|descuent|rebaj|oferta|sconto|offert|rabat|reducere|sleva|zľav|popust|έκπτωσ|indirim)/iu;
function withoutPromoPhrases(list) {
  return unique(list).filter(phrase => !PROMO_PHRASE_RE.test(phrase));
}

function normalizeFormArtifact(raw, requestedForm, options = {}) {
  const requested = clean(requestedForm);
  if (!requested) return { enabled: false };

  const source = raw && typeof raw === 'object' ? raw : {};
  const compatible = options.consensusConfirmed === true || isFormArtifactCompatible(source, requested);
  const artifactMismatch = source.artifactMismatch === true || !compatible;
  // When the model's target is rejected (or missing), fall back to the lexicon
  // term for the requested family in the target language, and only then to the
  // buyer's own wording. The page must never present the SOURCE form factor.
  const fallbackTarget = clean(options.fallbackTarget)
    || lexiconTargetForm(options.params || {})
    || requested;
  const targetProductForm = compatible ? clean(source.targetProductForm) : fallbackTarget;
  const targetProductFormVariants = unique([
    ...(compatible && Array.isArray(source.targetProductFormVariants) ? source.targetProductFormVariants : []),
    targetProductForm,
    requested,
  ]);

  return {
    enabled: true,
    requested,
    artifactUnavailable: options.artifactUnavailable === true || source.artifactUnavailable === true,
    artifactMismatch,
    consensusConfirmed: options.consensusConfirmed === true || source.consensusConfirmed === true,
    sourceProductForms: unique(source.sourceProductForms),
    oldFormTargetVariants: unique(source.oldFormTargetVariants),
    sourceUsagePhrases: withoutPromoPhrases(source.sourceUsagePhrases),
    sourcePackagePhrases: withoutPromoPhrases(source.sourcePackagePhrases),
    targetProductForm,
    targetProductFormVariants,
    // Never trust model-authored dosage/route/container details here. The artifact
    // identifies terminology; actual usage/package wording stays deliberately
    // neutral so a form conversion cannot invent medical instructions.
    usageGuidance: 'Use a natural target-language equivalent of "use according to the supplied instructions"; do not specify route, frequency, or dose.',
    packageGuidance: 'Use a neutral package reference; do not specify container type, quantity, weight, or volume.',
  };
}

function formFactorDirective(params, brief) {
  const requested = clean(params && params.offerForm);
  if (!requested) return '';

  const artifact = normalizeFormArtifact(brief && brief.formFactor, requested, { params });
  return [
    'REQUIRED PRODUCT FORM FACTOR:',
    `The advertised product must be presented as "${artifact.targetProductForm}"`,
    `(buyer request: "${requested}") in natural grammatical forms for the target language.`,
    artifact.sourceProductForms.length
      ? `Source product-form terms to rewrite in product context: ${JSON.stringify(artifact.sourceProductForms)}.`
      : 'Detect and rewrite any source product-form wording in product context.',
    artifact.oldFormTargetVariants.length
      ? `Old-form words that may appear after translation and must also be rewritten in product context: ${JSON.stringify(artifact.oldFormTargetVariants)}.`
      : '',
    `Usage: ${artifact.usageGuidance}`,
    `Packaging: ${artifact.packageGuidance}`,
    'Rewrite the whole phrase contextually; never perform a blind noun swap.',
    'Do not invent grams, milliliters, unit counts, dose counts, schedules, or medical instructions.',
    'Do not alter unrelated everyday or technical uses of a matching word.',
  ].join(' ');
}

// The target form counts when a word STARTS with it: Uzbek, Kazakh, Turkish,
// Hungarian and Finnish glue case endings on ("томчилар" -> "томчиларни",
// "томчиларидан"), so a whole-word match reported "0 mentions" on a page
// that named the form (job sjXPbZh7IJgY). Short words keep both boundaries.
function literalPrefix(term) {
  const value = clean(term);
  if (value.length < 4) return literalBoundary(value);
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}`, 'iu');
}

function literalBoundary(term) {
  const escaped = clean(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escaped) return null;
  try {
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu');
  } catch {
    return new RegExp(`\\b${escaped}\\b`, 'i');
  }
}

function protectedTokenRe({ includeHtmlTags = true } = {}) {
  const parts = [
    'KIEPHP\\d+ENDK',
    '\\{\\{[\\s\\S]*?\\}\\}',
    '\\[\\[[^\\]\\r\\n]{1,160}\\]\\]',
    '\\$\\{[^}\\r\\n]*\\}',
    '<%[\\s\\S]{1,160}?%>',
    '\\[%[\\s\\S]{1,160}?%\\]',
    '(?<![\\w]):[A-Za-z_][\\w.-]*',
    '__[A-Za-z][A-Za-z0-9_]*__',
    '%\\d*\\$?[sdif]',
    '\\{[A-Za-z_$][^{}\\r\\n]{0,100}\\}',
    "https?:\\/\\/[^\\s\"'<>]+",
    "mailto:[^\\s\"'<>]+",
    '[\\w.+-]+@[\\w.-]+\\.[A-Za-z]{2,}',
    '&(?:#\\d+|#x[\\da-f]+|[a-z][\\w]+);',
  ];
  if (includeHtmlTags) parts.splice(10, 0, '<\\/?[A-Za-z][^>]*>');
  return new RegExp(parts.join('|'), 'giu');
}

function protectedTokens(value) {
  const text = String(value == null ? '' : value);
  return (text.match(protectedTokenRe()) || []).sort();
}

function safeApplyRepair(original, candidate) {
  const before = String(original == null ? '' : original);
  const after = String(candidate == null ? '' : candidate);
  if (!after.trim()) return { ok: false, reason: 'empty' };
  if (isRefusal(after)) return { ok: false, reason: 'model-meta-response' };

  // A contextual noun/usage rewrite may legitimately shorten one sentence, but
  // it must never replace a long JS/JSON/PHP fragment with a tiny model answer.
  if (before.length >= 200 && after.length < Math.floor(before.length * 0.45)) {
    return { ok: false, reason: 'suspicious-truncation' };
  }
  if (JSON.stringify(protectedTokens(before)) !== JSON.stringify(protectedTokens(after))) {
    return { ok: false, reason: 'protected-token-mismatch' };
  }
  return { ok: true, value: after };
}

function verifyFormFactor(translations, brief, params, { lexiconScan = true } = {}) {
  const requested = clean(params && params.offerForm);
  if (!requested) return { enabled: false, checked: 0, violations: [] };

  const artifact = normalizeFormArtifact(brief && brief.formFactor, requested, { params });
  // Family of what the buyer actually ordered. Everything else that names a
  // product form in the finished copy is residue of the old one — this scan is
  // what catches a form word the model never listed (it only ever reported the
  // SOURCE-language "maść", never its Uzbek translation "малҳам").
  const requestedFamily = formFamily(requested) || formFamily(artifact.targetProductForm);
  const targetKeys = new Set(artifact.targetProductFormVariants.map(v => v.toLocaleLowerCase()));
  // A package phrase that names no product form ("only 410 packs left",
  // "which box hides the discount") fits any form: every form comes in a pack.
  // It is still offered to the repair, but on its own it is only listed for a
  // human, like a lexicon hit (job rMXtUk1sBaRP: "mindössze ennyi csomag
  // maradt" put a clean drops page on review).
  const neutralPackage = new Set(artifact.sourcePackagePhrases
    .filter(term => !lexicon.familiesInText(term, { families: null }).length)
    .map(term => term.toLocaleLowerCase()));
  const hardTerms = new Set([...artifact.sourceUsagePhrases, ...artifact.sourceProductForms, ...artifact.oldFormTargetVariants]
    .map(term => term.toLocaleLowerCase()));
  const checks = unique([
    ...artifact.sourceUsagePhrases,
    ...artifact.sourcePackagePhrases,
    ...artifact.sourceProductForms,
    ...artifact.oldFormTargetVariants,
  ])
    .filter(term => !targetKeys.has(term.toLocaleLowerCase()))
    .map(term => {
      const key = term.toLocaleLowerCase();
      return { term, re: literalBoundary(term), soft: neutralPackage.has(key) && !hardTerms.has(key) };
    })
    .filter(item => item.re);

  const violations = [];
  const values = translations && typeof translations === 'object' ? translations : {};
  const targetChecks = artifact.targetProductFormVariants
    .map(term => literalPrefix(term))
    .filter(Boolean);
  let targetMentions = 0;
  for (const id of Object.keys(values)) {
    const text = values[id];
    if (typeof text !== 'string' || !text) continue;
    const matches = [];
    let firstOffset = Number.POSITIVE_INFINITY;
    let hardMatches = 0;
    for (const item of checks) {
      const found = item.re.exec(text);
      if (!found) continue;
      matches.push(item.term);
      if (!item.soft) hardMatches++;
      firstOffset = Math.min(firstOffset, found.index);
    }
    if (lexiconScan && requestedFamily) {
      for (const hit of lexicon.foreignFormFamilies(text, requestedFamily)) {
        if (matches.includes(hit.term)) continue;
        matches.push(hit.term);
        firstOffset = Math.min(firstOffset, hit.index >= 0 ? hit.index : 0);
      }
    }
    if (matches.length) {
      const start = Math.max(0, firstOffset - 100);
      const excerpt = text.slice(start, Math.min(text.length, firstOffset + 160));
      // "soft" = found only by the language-wide lexicon, not by a term the
      // analysis named. Those are worth REPAIRING (a competitor aside gets left
      // alone by the repair model) but must not, on their own, colour a whole
      // job "review" — otherwise every landing that mentions a rival cream
      // would cry wolf.
      violations.push({ id, matches: unique(matches), text: excerpt, offset: firstOffset, soft: hardMatches === 0 });
    }
    if (targetChecks.some(re => re.test(text))) targetMentions++;
  }

  const targetRequired = artifact.sourceProductForms.length > 0 || artifact.oldFormTargetVariants.length > 0;
  return {
    enabled: true,
    checked: Object.keys(values).length,
    violations,
    targetMentions,
    targetMissing: targetRequired && targetMentions === 0,
  };
}

// Raw file bytes (JS, CSS, markup included). The lexicon scan is off here: a
// class name like `.gel-box` or a JS variable is not page copy, and flagging it
// would bury the real findings.
function verifyRawFormFactorFiles(fileTexts, brief, params) {
  return verifyFormFactor(fileTexts, brief, params, { lexiconScan: false });
}

async function resolveFormFactorConsistency(allUnits, translations, brief, params, repairFn) {
  const first = verifyFormFactor(translations, brief, params);
  if (!first.enabled) {
    return {
      enabled: false,
      checked: first.checked,
      initialViolations: 0,
      corrected: 0,
      ignored: 0,
      unresolved: 0,
      unresolvedItems: [],
    };
  }

  const byId = new Map((allUnits || []).map(unit => [unit.gid, unit]));
  const ignored = new Set();
  let corrected = 0;
  let rejectedUnsafe = 0;
  let skippedTooLarge = 0;

  if (first.violations.length && typeof repairFn === 'function') {
    for (let offset = 0; offset < first.violations.length; offset += 40) {
      const group = first.violations.slice(offset, offset + 40);
      const fragments = group.flatMap(v => {
        const unit = byId.get(v.id) || {};
        const source = String(unit.text || '');
        const current = String(translations[v.id] || '');
        // Never truncate a fragment and then apply the truncated response as its
        // replacement. Oversized units remain explicitly unresolved for review.
        if (source.length + current.length > 24000) {
          skippedTooLarge++;
          return [];
        }
        return [{
          id: v.id,
          source,
          current,
          matches: v.matches,
          context: unit.ctx || unit.kind || '',
        }];
      });
      let result = {};
      if (fragments.length) {
        try { result = await repairFn(fragments) || {}; } catch { result = {}; }
      }
      for (const id of Array.isArray(result.ignored) ? result.ignored : []) ignored.add(String(id));
      const improved = result.improved && typeof result.improved === 'object' ? result.improved : {};
      for (const id of Object.keys(improved)) {
        const value = improved[id];
        if (!group.some(v => v.id === id) || typeof value !== 'string' || !value.trim()) continue;
        ignored.delete(id);
        const safe = safeApplyRepair(translations[id], value);
        if (!safe.ok) {
          rejectedUnsafe++;
          continue;
        }
        if (translations[id] !== safe.value) {
          translations[id] = safe.value;
          corrected++;
        }
      }
    }
  }

  const after = verifyFormFactor(translations, brief, params);
  const remaining = after.violations.filter(v => !ignored.has(v.id));
  const unresolvedItems = remaining.filter(v => !v.soft);
  const softItems = remaining.filter(v => v.soft);
  if (after.targetMissing && !unresolvedItems.length) {
    unresolvedItems.push({
      id: '__target_form_missing__',
      matches: ['target form missing'],
      text: '',
    });
  }
  const artifact = normalizeFormArtifact(brief && brief.formFactor, params && params.offerForm, { params });
  return {
    enabled: true,
    requested: artifact.requested,
    target: artifact.targetProductForm,
    artifactUnavailable: artifact.artifactUnavailable,
    sourceForms: artifact.sourceProductForms,
    checked: after.checked,
    initialViolations: first.violations.length,
    corrected,
    ignored: ignored.size,
    rejectedUnsafe,
    skippedTooLarge,
    targetMentions: after.targetMentions,
    targetMissing: after.targetMissing,
    unresolved: unresolvedItems.length,
    unresolvedItems,
    softResidue: softItems.length,
    softResidueItems: softItems.slice(0, 40),
  };
}

function mergePostflightFormReport(previous, finalScan, pass = {}) {
  const base = previous && typeof previous === 'object' ? { ...previous } : {};
  if (!finalScan || !finalScan.enabled) return base;
  const all = Array.isArray(finalScan.violations) ? [...finalScan.violations] : [];
  const violations = all.filter(v => !v.soft);
  const soft = all.filter(v => v.soft);
  if (finalScan.targetMissing && !violations.length) {
    violations.push({
      id: '__target_form_missing__',
      matches: ['target form missing'],
      text: '',
    });
  }
  return {
    ...base,
    enabled: true,
    corrected: (base.corrected || 0) + (pass.corrected || 0),
    postflightCorrected: pass.corrected || 0,
    postflightStructureRejected: pass.structureRejected || 0,
    postflightChecked: finalScan.checked || 0,
    postflightViolations: violations.length,
    targetMentions: finalScan.targetMentions || 0,
    targetMissing: !!finalScan.targetMissing,
    // This scan is deliberately independent of the repair model's "ignored"
    // decisions. If a named old-form term remains in the shipped files, the
    // result is review-labelled instead of silently green. Lexicon-only hits
    // ("soft") are listed for the human but never flip the verdict alone.
    unresolved: violations.length,
    unresolvedItems: violations,
    softResidue: (base.softResidue || 0) + soft.length,
    softResidueItems: soft.slice(0, 40),
  };
}

module.exports = {
  normalizeFormArtifact,
  deriveFormEvidence,
  lexiconTargetForm,
  formFamily,
  requiresFormConsensus,
  isFormArtifactCompatible,
  formTargetsAgree,
  formFactorDirective,
  safeApplyRepair,
  verifyFormFactor,
  verifyRawFormFactorFiles,
  resolveFormFactorConsistency,
  mergePostflightFormReport,
  hasFormFactorSignal,
  enforceFormFactorSignoff,
  protectedTokenRe,
};
