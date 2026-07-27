'use strict';

const { isRefusal } = require('./refusal');

function clean(value) {
  return String(value == null ? '' : value).trim();
}

const HIGH_CONFIDENCE_FORM_RE = /(capsul|kapsu|капсул|table(?:t|tk)|таблет|suppos|č[ií]pek|свеч|sachet|saszet|саше|powder|proszek|порош|drops?|kropl|капл|spray|спре|syrup|sirop|сироп|patch|plaster|пластыр)/iu;

function hasFormFactorSignal(text) {
  return HIGH_CONFIDENCE_FORM_RE.test(String(text || ''));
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

const FORM_FAMILIES = [
  ['gel', /\bgel(?:e|es|u|ul|uri|om|a|i)?\b|гель|геля|гелю|гелем|геле|гели|гел\b/iu],
  ['capsule', /capsul|kapsul|kapsyl|капсул/iu],
  ['tablet', /tablet|tabletk|comprim|pastill|\bpills?\b|таблет/iu],
  ['cream', /cream|crem|creme|krem|крем/iu],
  ['ointment', /ointment|unguent|pomad|masc|mazil|маз[ьи]/iu],
  ['suppository', /suppos|supoz|cipek|svec|свеч/iu],
  ['sachet', /sachet|saszet|саше/iu],
  ['powder', /powder|proszek|pulber|por\b|порош/iu],
  ['drops', /\bdrops?\b|kropl|picatur|капл/iu],
  ['spray', /spray|спре/iu],
  ['syrup', /syrup|sirop|jarabe|сироп/iu],
  ['patch', /patch|plaster|plasture|пластыр/iu],
  ['tea', /herbal\s+tea|\btea\b|ceai|чай|сбор/iu],
];

function formFamily(value) {
  const text = clean(value).normalize('NFKD').replace(/\p{M}/gu, '');
  if (!text) return '';
  const match = FORM_FAMILIES.find(([, re]) => re.test(text));
  return match ? match[0] : '';
}

function requiresFormConsensus(requestedForm) {
  return !formFamily(requestedForm);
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
  const variantFamilies = unique(source.targetProductFormVariants).map(formFamily).filter(Boolean);
  return !variantFamilies.length || variantFamilies.every(family => family === requestedFamily);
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

function normalizeFormArtifact(raw, requestedForm, options = {}) {
  const requested = clean(requestedForm);
  if (!requested) return { enabled: false };

  const source = raw && typeof raw === 'object' ? raw : {};
  const compatible = options.consensusConfirmed === true || isFormArtifactCompatible(source, requested);
  const artifactMismatch = source.artifactMismatch === true || !compatible;
  const targetProductForm = compatible ? clean(source.targetProductForm) : requested;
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
    sourceUsagePhrases: unique(source.sourceUsagePhrases),
    sourcePackagePhrases: unique(source.sourcePackagePhrases),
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

  const artifact = normalizeFormArtifact(brief && brief.formFactor, requested);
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

function verifyFormFactor(translations, brief, params) {
  const requested = clean(params && params.offerForm);
  if (!requested) return { enabled: false, checked: 0, violations: [] };

  const artifact = normalizeFormArtifact(brief && brief.formFactor, requested);
  const targetKeys = new Set(artifact.targetProductFormVariants.map(v => v.toLocaleLowerCase()));
  const checks = unique([
    ...artifact.sourceUsagePhrases,
    ...artifact.sourcePackagePhrases,
    ...artifact.sourceProductForms,
    ...artifact.oldFormTargetVariants,
  ])
    .filter(term => !targetKeys.has(term.toLocaleLowerCase()))
    .map(term => ({ term, re: literalBoundary(term) }))
    .filter(item => item.re);

  const violations = [];
  const values = translations && typeof translations === 'object' ? translations : {};
  const targetChecks = artifact.targetProductFormVariants
    .map(term => literalBoundary(term))
    .filter(Boolean);
  let targetMentions = 0;
  for (const id of Object.keys(values)) {
    const text = values[id];
    if (typeof text !== 'string' || !text) continue;
    const matches = [];
    let firstOffset = Number.POSITIVE_INFINITY;
    for (const item of checks) {
      const found = item.re.exec(text);
      if (!found) continue;
      matches.push(item.term);
      firstOffset = Math.min(firstOffset, found.index);
    }
    if (matches.length) {
      const start = Math.max(0, firstOffset - 100);
      const excerpt = text.slice(start, Math.min(text.length, firstOffset + 160));
      violations.push({ id, matches: unique(matches), text: excerpt, offset: firstOffset });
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

function verifyRawFormFactorFiles(fileTexts, brief, params) {
  return verifyFormFactor(fileTexts, brief, params);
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
  const unresolvedItems = after.violations.filter(v => !ignored.has(v.id));
  if (after.targetMissing && !unresolvedItems.length) {
    unresolvedItems.push({
      id: '__target_form_missing__',
      matches: ['target form missing'],
      text: '',
    });
  }
  const artifact = normalizeFormArtifact(brief && brief.formFactor, params && params.offerForm);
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
  };
}

function mergePostflightFormReport(previous, finalScan, pass = {}) {
  const base = previous && typeof previous === 'object' ? { ...previous } : {};
  if (!finalScan || !finalScan.enabled) return base;
  const violations = Array.isArray(finalScan.violations) ? [...finalScan.violations] : [];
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
    // decisions. If a lexical match remains in the shipped files, the result is
    // review-labelled instead of silently green.
    unresolved: violations.length,
    unresolvedItems: violations,
  };
}

module.exports = {
  normalizeFormArtifact,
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
