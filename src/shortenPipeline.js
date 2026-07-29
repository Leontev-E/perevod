'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const cfg = require('./config');
const jobsStore = require('./jobs');
const { extractZip, zipDir } = require('./util/ziputil');
const files = require('./util/files');
const { makeFileProcessor } = require('./extract');
const { compareStructure } = require('./verify/structure');
const { renderCheck, compareRenders } = require('./verify/render');
const shortenAgent = require('./agents/shortenAgent');
const {
  countWords,
  resolveWordTarget,
  classifyUnit,
  allocateSectionBudgets,
  applyValidatedRewrites,
  evaluateSignoff,
} = require('./shortenPolicy');

const TEXT_EXTS = new Set(['.html', '.htm', '.php', '.phtml', '.js', '.mjs', '.json']);
const PLAN_CHARS = Math.max(50000, parseInt(process.env.SHORTEN_PLAN_CHARS || '150000', 10));
const WRITE_BATCH_CHARS = Math.max(5000, parseInt(process.env.SHORTEN_BATCH_CHARS || '16000', 10));
const AUDIT_CHARS = Math.max(50000, parseInt(process.env.SHORTEN_AUDIT_CHARS || '140000', 10));

function boundedInteger(value, fallback, minimum, maximum) {
  const parsed = parseInt(value, 10);
  const safe = Number.isFinite(parsed) ? parsed : fallback;
  return Math.max(minimum, Math.min(maximum, safe));
}

const MAX_TIGHTEN_ROUNDS = boundedInteger(process.env.SHORTEN_TIGHTEN_ROUNDS, 4, 1, 6);
const MAX_TIGHTEN_CALLS = boundedInteger(process.env.SHORTEN_TIGHTEN_CALLS, 6, 3, 6);

function tighteningCallLimit() {
  return MAX_TIGHTEN_CALLS;
}

function writerStageComplete(options) {
  const o = options || {};
  return o.responseComplete === true
    && (!Array.isArray(o.validationFailures) || o.validationFailures.length === 0)
    && Number(o.finalWords) <= Number(o.upperTarget);
}

function combineWriterResponses(current, next) {
  return current === true && next === true;
}

function log(id, type, msg, extra) {
  jobsStore.emit(id, Object.assign({ type, msg }, extra));
}

function walkAllFiles(root) {
  const out = [];
  (function visit(dir, rel) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(abs, childRel);
      else if (entry.isFile()) out.push({ relpath: childRel, abspath: abs });
    }
  })(root, '');
  return out;
}

function hashFile(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function integritySnapshot(siteRoot) {
  const snapshot = new Map();
  for (const file of walkAllFiles(siteRoot)) {
    if (files.isExcludedFile(file.relpath) || files.isImage(file.relpath)) {
      snapshot.set(file.relpath, hashFile(file.abspath));
    }
  }
  return snapshot;
}

function verifyIntegrity(siteRoot, before) {
  const failures = [];
  for (const [relpath, hash] of before) {
    const abspath = path.join(siteRoot, ...relpath.split('/'));
    if (!fs.existsSync(abspath)) failures.push({ relpath, reason: 'missing' });
    else if (hashFile(abspath) !== hash) failures.push({ relpath, reason: 'changed' });
  }
  return { ok: failures.length === 0, checked: before.size, failures };
}

function scanSite(siteRoot, id) {
  const perFile = [];
  const eligible = [];
  let gidCounter = 0;
  let protectedUnits = 0;
  let skippedFiles = 0;
  let excludedFiles = 0;

  for (const file of walkAllFiles(siteRoot)) {
    if (files.isExcludedFile(file.relpath)) {
      excludedFiles++;
      continue;
    }
    if (!TEXT_EXTS.has(path.extname(file.relpath).toLowerCase())) continue;

    let read;
    let processor;
    try {
      read = files.readTextFile(file.abspath);
      processor = makeFileProcessor(file.relpath, read.text);
    } catch (error) {
      skippedFiles++;
      if (id) log(id, 'warn', `Не удалось безопасно разобрать ${file.relpath}: ${error.message}`);
      continue;
    }
    if (!processor) continue;

    const localUnits = [];
    for (const unit of processor.units || []) {
      const gid = `s${gidCounter++}`;
      const sectionId = `${file.relpath}::${Number.isFinite(unit.sec) ? unit.sec : 0}`;
      const item = {
        ...unit,
        gid,
        relpath: file.relpath,
        sectionId,
        words: countWords(unit.text),
      };
      const classification = classifyUnit(item);
      item.shortening = classification;
      localUnits.push(item);
      if (classification.action === 'rewrite' && classification.countInBudget) eligible.push(item);
      else protectedUnits++;
    }
    perFile.push({
      relpath: file.relpath,
      abspath: file.abspath,
      type: processor.type,
      enc: read.enc,
      originalText: read.text,
      units: localUnits,
    });
  }

  return { perFile, eligible, protectedUnits, skippedFiles, excludedFiles };
}

function uniqueStrings(values) {
  return [...new Set((values || []).filter(Boolean).map(value => String(value).trim()).filter(Boolean))];
}

function fallbackPlan(units) {
  const sections = [...new Set(units.map(unit => unit.sectionId))];
  return {
    corePromise: '',
    readerAction: '',
    narrativeSequence: [],
    mustPreserveFacts: [],
    claims: [],
    qualifications: [],
    objections: [],
    proof: [],
    requiredPhrases: [],
    repetitionUnitIds: [],
    minimumSafeWords: 0,
    sectionPlans: sections.map(sectionId => ({
      sectionId,
      role: 'main copy',
      priority: 'medium',
      minimumWords: 0,
      requiredUnitIds: [],
      omitCandidates: [],
    })),
  };
}

function splitByChars(units, maxChars) {
  const chunks = [];
  let current = [];
  let chars = 0;
  for (const unit of units) {
    const size = String(unit.text || '').length + 140;
    if (current.length && chars + size > maxChars) {
      chunks.push(current);
      current = [];
      chars = 0;
    }
    current.push(unit);
    chars += size;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

function mergePlannerParts(parts, allUnits) {
  const plans = parts.filter(part => part && part.plan).map(part => part.plan);
  if (!plans.length) return { plan: fallbackPlan(allUnits), complete: false, via: 'none', errors: ['all-plan-shards-failed'] };
  const bySection = new Map();
  for (const plan of plans) {
    for (const section of plan.sectionPlans || []) if (!bySection.has(section.sectionId)) bySection.set(section.sectionId, section);
  }
  const merged = {
    corePromise: uniqueStrings(plans.map(plan => plan.corePromise)).join(' / '),
    readerAction: uniqueStrings(plans.map(plan => plan.readerAction)).join(' / '),
    narrativeSequence: uniqueStrings(plans.flatMap(plan => plan.narrativeSequence || [])),
    mustPreserveFacts: uniqueStrings(plans.flatMap(plan => plan.mustPreserveFacts || [])),
    claims: uniqueStrings(plans.flatMap(plan => plan.claims || [])),
    qualifications: uniqueStrings(plans.flatMap(plan => plan.qualifications || [])),
    objections: uniqueStrings(plans.flatMap(plan => plan.objections || [])),
    proof: uniqueStrings(plans.flatMap(plan => plan.proof || [])),
    requiredPhrases: uniqueStrings(plans.flatMap(plan => plan.requiredPhrases || [])),
    repetitionUnitIds: uniqueStrings(plans.flatMap(plan => plan.repetitionUnitIds || [])),
    minimumSafeWords: plans.reduce((sum, plan) => sum + (Number(plan.minimumSafeWords) || 0), 0),
    sectionPlans: [...bySection.values()],
  };
  const expectedSections = new Set(allUnits.map(unit => unit.sectionId));
  const complete = parts.every(part => part.complete)
    && merged.corePromise
    && merged.readerAction
    && expectedSections.size === merged.sectionPlans.length;
  return {
    plan: merged,
    complete: !!complete,
    via: uniqueStrings(parts.map(part => part.via)).join('+') || 'none',
    errors: parts.flatMap(part => part.errors || []),
  };
}

async function buildWholeSitePlan(units, params, requestedTarget, id) {
  const chars = units.reduce((sum, unit) => sum + String(unit.text || '').length + 140, 0);
  if (chars <= PLAN_CHARS) {
    return shortenAgent.planSite(units, {
      requestedTarget,
      mustPreserve: params.mustPreserve,
    });
  }

  const chunks = splitByChars(units, PLAN_CHARS);
  log(id, 'progress', `Большой лендинг: планируем в ${chunks.length} смысловых частях, затем объединяем общий бриф.`);
  const parts = [];
  const totalWords = units.reduce((sum, unit) => sum + unit.words, 0) || 1;
  for (let i = 0; i < chunks.length; i++) {
    const words = chunks[i].reduce((sum, unit) => sum + unit.words, 0);
    const result = await shortenAgent.planSite(chunks[i], {
      requestedTarget: Math.max(1, Math.round(requestedTarget * words / totalWords)),
      mustPreserve: params.mustPreserve,
    });
    parts.push(result);
    log(id, result.complete ? 'progress' : 'warn', `Планировщик: часть ${i + 1}/${chunks.length} (${result.via || 'нет ответа'}).`);
  }
  return mergePlannerParts(parts, units);
}

function sectionDescriptors(units, plan) {
  const planById = new Map((plan.sectionPlans || []).map(section => [section.sectionId, section]));
  const grouped = new Map();
  for (const unit of units) {
    if (!grouped.has(unit.sectionId)) grouped.set(unit.sectionId, []);
    grouped.get(unit.sectionId).push(unit);
  }
  const sections = [];
  for (const [sectionId, sectionUnits] of grouped) {
    const planned = planById.get(sectionId) || {};
    const sourceWords = sectionUnits.reduce((sum, unit) => sum + unit.words, 0);
    // JS/JSON chat messages cannot be removed entirely because an empty array
    // item can alter funnel timing. Reserve a modest deterministic floor.
    const structuredFloor = sectionUnits
      .filter(unit => unit.shortening && unit.shortening.allowOmit === false)
      .reduce((sum, unit) => sum + Math.ceil(unit.words * 0.3), 0);
    sections.push({
      sectionId,
      units: sectionUnits,
      sourceWords,
      minimumWords: Math.max(structuredFloor, Math.min(sourceWords, Math.round(Number(planned.minimumWords) || 0))),
      priority: ['high', 'medium', 'low'].includes(planned.priority) ? planned.priority : 'medium',
      role: String(planned.role || 'main copy'),
    });
  }
  return sections;
}

function distributeBudget(chunks, totalBudget) {
  const words = chunks.map(chunk => chunk.reduce((sum, unit) => sum + countWords(unit.text), 0));
  const totalWords = words.reduce((sum, value) => sum + value, 0);
  if (!chunks.length) return [];
  if (!totalWords) return chunks.map(() => 0);
  const exact = words.map(value => totalBudget * value / totalWords);
  const budgets = exact.map(value => Math.floor(value));
  let remaining = Math.max(0, totalBudget - budgets.reduce((sum, value) => sum + value, 0));
  const order = exact.map((value, index) => ({ index, frac: value - Math.floor(value) }))
    .sort((a, b) => b.frac - a.frac);
  for (let i = 0; remaining > 0; i++, remaining--) budgets[order[i % order.length].index]++;
  return budgets;
}

function buildWriterBatches(units, sections, budgets) {
  const unitsBySection = new Map();
  for (const unit of units) {
    if (!unitsBySection.has(unit.sectionId)) unitsBySection.set(unit.sectionId, []);
    unitsBySection.get(unit.sectionId).push(unit);
  }
  const sectionById = new Map(sections.map(section => [section.sectionId, section]));
  const batches = [];
  for (const [sectionId, sectionUnits] of unitsBySection) {
    const chunks = splitByChars(sectionUnits, WRITE_BATCH_CHARS);
    const chunkBudgets = distributeBudget(chunks, Math.max(0, Number(budgets[sectionId]) || 0));
    for (let i = 0; i < chunks.length; i++) {
      batches.push({
        sectionId,
        role: (sectionById.get(sectionId) || {}).role || 'main copy',
        priority: (sectionById.get(sectionId) || {}).priority || 'medium',
        targetWords: chunkBudgets[i],
        units: chunks[i],
      });
    }
  }
  return batches;
}

async function runWriter(units, sections, budgets, plan, params, id, label, writerOptions) {
  const extra = typeof writerOptions === 'string'
    ? { auditNotes: writerOptions }
    : (writerOptions || {});
  const allBatches = buildWriterBatches(units, sections, budgets);
  const callLimit = Number.isFinite(Number(extra.maxCalls))
    ? Math.max(0, Math.round(Number(extra.maxCalls)))
    : allBatches.length;
  const batches = allBatches.slice(0, callLimit);
  const attemptedUnits = batches.flatMap(batch => batch.units);
  const agentOptions = { ...extra };
  delete agentOptions.maxCalls;
  const items = [];
  let complete = true;
  const vias = [];
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    let result;
    try {
      result = await shortenAgent.rewriteBatch(batch.units, plan, {
        sectionId: batch.sectionId,
        targetWords: batch.targetWords,
        mustPreserve: params.mustPreserve,
        ...agentOptions,
      });
    } catch (error) {
      result = { rewrites: [], complete: false, via: 'none', errors: [String(error.message || error)] };
    }
    items.push(...(result.rewrites || []));
    complete = complete && result.complete === true;
    vias.push(result.via || 'none');
    log(id, result.complete ? 'progress' : 'warn',
      `${label}: блок ${i + 1}/${batches.length}, цель ≈${batch.targetWords} слов (${result.via || 'нет ответа'}).`);
  }
  const applied = applyValidatedRewrites(attemptedUnits, items);
  return {
    ...applied,
    responseComplete: complete,
    complete: complete && applied.failures.length === 0,
    calls: batches.length,
    attemptedIds: attemptedUnits.map(unit => String(unit.gid)),
    deferredCalls: Math.max(0, allBatches.length - batches.length),
    vias: uniqueStrings(vias),
  };
}

function countCandidateWords(units, translations) {
  return units.reduce((sum, unit) => sum + countWords(
    Object.prototype.hasOwnProperty.call(translations, unit.gid) ? translations[unit.gid] : unit.text,
  ), 0);
}

function chooseTighteningUnits(units, translations, sections, budgets, upperTarget) {
  const bySection = new Map();
  for (const unit of units) {
    if (!bySection.has(unit.sectionId)) bySection.set(unit.sectionId, []);
    bySection.get(unit.sectionId).push({
      ...unit,
      text: Object.prototype.hasOwnProperty.call(translations, unit.gid) ? translations[unit.gid] : unit.text,
      words: countWords(Object.prototype.hasOwnProperty.call(translations, unit.gid) ? translations[unit.gid] : unit.text),
    });
  }
  const order = { low: 0, medium: 1, high: 2 };
  const candidates = sections.map(section => {
    const list = (bySection.get(section.sectionId) || []).filter(unit => unit.text.trim());
    const actual = list.reduce((sum, unit) => sum + unit.words, 0);
    const target = Number(budgets[section.sectionId]) || 0;
    return { section, list, reducible: Math.max(0, actual - target) };
  }).filter(item => item.reducible > 0 && item.list.length)
    .sort((a, b) => order[a.section.priority] - order[b.section.priority] || b.reducible - a.reducible);

  const excess = Math.max(0, countCandidateWords(units, translations) - upperTarget);
  const selected = [];
  let covered = 0;
  for (const candidate of candidates) {
    selected.push(...candidate.list);
    covered += candidate.reducible;
    if (covered >= excess) break;
  }
  return selected;
}

function addWriterStats(left, right) {
  const out = {};
  for (const key of ['rewritten', 'kept', 'omitted', 'rejected', 'missing']) {
    out[key] = (Number(left && left[key]) || 0) + (Number(right && right[key]) || 0);
  }
  return out;
}

/**
 * Re-run only sections that are still above their assigned budgets until the
 * measured whole-site result reaches the accepted upper bound. The callback
 * keeps this coordinator deterministic and unit-testable; production injects
 * runWriter, while tests use a zero-cost fake editor.
 */
async function convergeToTarget(options) {
  const o = options || {};
  const units = Array.isArray(o.units) ? o.units : [];
  const sections = Array.isArray(o.sections) ? o.sections : [];
  const budgets = o.budgets || {};
  const target = o.target || {};
  const upper = Math.max(0, Number(target.upper) || 0);
  const maxRounds = Math.max(1, Math.min(6, Math.round(Number(o.maxRounds) || MAX_TIGHTEN_ROUNDS)));
  const maxCalls = Number.isFinite(Number(o.maxCalls))
    ? Math.max(1, Math.round(Number(o.maxCalls)))
    : Number.POSITIVE_INFINITY;
  const rewriteRound = o.rewriteRound;
  const translations = { ...(o.translations || {}) };
  const knownIds = new Set(units.map(unit => String(unit.gid)));
  const unresolved = new Map();
  const attemptFailures = [];
  for (const failure of o.initialFailures || []) {
    const id = String(failure && failure.id || `initial-${unresolved.size}`);
    if (knownIds.has(id)) unresolved.set(id, failure);
  }

  let finalWords = countCandidateWords(units, translations);
  let totalCalls = 0;
  let stats = { rewritten: 0, kept: 0, omitted: 0, rejected: 0, missing: 0 };
  let responsesComplete = o.initialResponseComplete !== false;
  const vias = [];
  const rounds = [];
  let stopReason = finalWords <= upper ? 'target-met' : 'max-rounds';

  if (typeof rewriteRound !== 'function') {
    return {
      translations,
      finalWords,
      targetMet: finalWords <= upper,
      stopReason: finalWords <= upper ? 'target-met' : 'missing-writer',
      rounds,
      calls: totalCalls,
      stats,
      vias,
      failures: [...unresolved.values()],
      attemptFailures,
      responsesComplete,
      complete: writerStageComplete({
        responseComplete: responsesComplete,
        validationFailures: [...unresolved.values()],
        finalWords,
        upperTarget: upper,
      }),
    };
  }

  for (let round = 1; finalWords > upper && round <= maxRounds; round++) {
    if (totalCalls >= maxCalls) {
      stopReason = 'call-limit';
      break;
    }
    const selected = chooseTighteningUnits(units, translations, sections, budgets, upper);
    if (!selected.length) {
      stopReason = 'no-candidates';
      break;
    }
    const selectedIds = new Set(selected.map(unit => String(unit.gid)));
    const selectedSectionIds = new Set(selected.map(unit => unit.sectionId));
    const currentUnits = selected.map(unit => {
      const text = Object.prototype.hasOwnProperty.call(translations, unit.gid)
        ? translations[unit.gid]
        : unit.text;
      return { ...unit, text, words: countWords(text) };
    }).filter(unit => String(unit.text || '').trim());
    const currentSections = sections.filter(section => selectedSectionIds.has(section.sectionId));
    const beforeWords = finalWords;
    const selectedWords = currentUnits.reduce((sum, unit) => sum + unit.words, 0);
    const unselectedWords = Math.max(0, beforeWords - selectedWords);
    const selectedTarget = Math.max(0, (Number(target.effectiveTarget) || upper) - unselectedWords);
    const currentSectionDescriptors = currentSections.map(section => {
      const currentSourceWords = currentUnits
        .filter(unit => unit.sectionId === section.sectionId)
        .reduce((sum, unit) => sum + unit.words, 0);
      return {
        ...section,
        sourceWords: currentSourceWords,
        minimumWords: Math.min(currentSourceWords, Math.max(0, Number(section.minimumWords) || 0)),
      };
    });
    const currentBudgets = allocateSectionBudgets(currentSectionDescriptors, selectedTarget).budgets;
    const remainingCalls = Number.isFinite(maxCalls) ? Math.max(0, maxCalls - totalCalls) : undefined;
    const result = await rewriteRound({
      round,
      units: currentUnits,
      sections: currentSections,
      budgets: currentBudgets,
      beforeWords,
      target,
      remainingCalls,
    });

    const attemptedIds = new Set(
      Array.isArray(result && result.attemptedIds)
        ? result.attemptedIds.map(String).filter(id => selectedIds.has(id))
        : selectedIds,
    );
    for (const id of attemptedIds) unresolved.delete(id);
    const failedIds = new Set();
    for (const failure of result && result.failures || []) {
      const tagged = { ...failure, round: `tighten-${round}` };
      const failureId = String(tagged.id || `tighten-${round}-${unresolved.size}`);
      failedIds.add(failureId);
      if (knownIds.has(failureId)) unresolved.set(failureId, tagged);
      attemptFailures.push(tagged);
    }
    for (const id of attemptedIds) {
      if (failedIds.has(id)) continue;
      if (!Object.prototype.hasOwnProperty.call(result && result.translations || {}, id)) continue;
      const currentText = Object.prototype.hasOwnProperty.call(translations, id)
        ? translations[id]
        : (units.find(unit => String(unit.gid) === id) || {}).text;
      const proposedText = String(result.translations[id] == null ? '' : result.translations[id]);
      const currentCount = countWords(currentText);
      const proposedCount = countWords(proposedText);
      if (proposedCount < currentCount) {
        translations[id] = proposedText;
      } else if (proposedText !== String(currentText == null ? '' : currentText)) {
        const failure = { id, reasons: ['non-shortening-result'], round: `tighten-${round}` };
        unresolved.set(id, failure);
        attemptFailures.push(failure);
      }
    }

    const usedCalls = Math.max(0, Number(result && result.calls) || 0);
    totalCalls += usedCalls;
    const roundResponseComplete = result && Object.prototype.hasOwnProperty.call(result, 'responseComplete')
      ? result.responseComplete
      : result && result.complete;
    responsesComplete = combineWriterResponses(responsesComplete, roundResponseComplete);
    stats = addWriterStats(stats, result && result.stats);
    vias.push(...(result && result.vias || []));
    finalWords = countCandidateWords(units, translations);
    const removed = Math.max(0, beforeWords - finalWords);
    rounds.push({
      round,
      beforeWords,
      afterWords: finalWords,
      removedWords: removed,
      calls: usedCalls,
      complete: result && result.complete === true,
      failures: (result && result.failures || []).length,
    });

    if (finalWords <= upper) {
      stopReason = 'target-met';
      break;
    }
    if (totalCalls >= maxCalls) {
      stopReason = 'call-limit';
      break;
    }
    const meaningfulProgress = Math.max(5, Math.ceil(beforeWords * 0.01));
    if (removed < meaningfulProgress) {
      stopReason = 'no-progress';
      break;
    }
    if (round === maxRounds) stopReason = 'max-rounds';
  }

  return {
    translations,
    finalWords,
    targetMet: finalWords <= upper,
    stopReason,
    rounds,
    calls: totalCalls,
    stats,
    vias: uniqueStrings(vias),
    failures: [...unresolved.values()],
    attemptFailures,
    responsesComplete,
    complete: writerStageComplete({
      responseComplete: responsesComplete,
      validationFailures: [...unresolved.values()],
      finalWords,
      upperTarget: upper,
    }),
  };
}

function protectedFingerprints(units) {
  const counts = new Map();
  for (const unit of units || []) {
    if (classifyUnit(unit).action !== 'protected') continue;
    const key = JSON.stringify([unit.kind, unit.ctx || '', unit.scope || '', unit.text]);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

function missingProtected(before, after) {
  const missing = [];
  for (const [key, count] of before) {
    const have = after.get(key) || 0;
    if (have < count) missing.push({ fingerprint: key.slice(0, 240), before: count, after: have });
  }
  return missing;
}

function backupOriginal(pf, backupDir) {
  const target = path.join(backupDir, ...pf.relpath.split('/'));
  if (fs.existsSync(target)) return;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(pf.abspath, target);
}

function applyFileCandidate(pf, translations, backupDir, round) {
  const local = {};
  let changed = 0;
  for (const unit of pf.units) {
    if (!unit.shortening || unit.shortening.action !== 'rewrite') continue;
    if (!Object.prototype.hasOwnProperty.call(translations, unit.gid)) continue;
    const text = translations[unit.gid];
    if (text !== unit.text) changed++;
    local[unit.id] = text;
  }
  const rec = {
    relpath: pf.relpath,
    type: pf.type,
    round,
    changed,
    rolledBack: false,
    structureOk: true,
    protectedOk: true,
  };
  if (!changed) return { ok: true, rec };

  let processor;
  let applied;
  try {
    processor = makeFileProcessor(pf.relpath, pf.originalText);
    applied = processor.apply(local);
  } catch (error) {
    rec.rolledBack = true;
    rec.error = `apply: ${error.message}`;
    return { ok: false, rec };
  }
  if (applied.failures && applied.failures.length) {
    rec.rolledBack = true;
    rec.error = `rebuild: ${applied.failures.slice(0, 10).join(', ')}`;
    return { ok: false, rec };
  }

  if (pf.type === 'html' || pf.type === 'php') {
    const structure = compareStructure(pf.originalText, applied.content, pf.type);
    rec.structureOk = structure.ok;
    if (!structure.ok) {
      rec.rolledBack = true;
      rec.error = 'structure changed';
      rec.structure = structure;
      return { ok: false, rec };
    }
  }

  try {
    const outProcessor = makeFileProcessor(pf.relpath, applied.content);
    const lost = missingProtected(protectedFingerprints(pf.units), protectedFingerprints(outProcessor ? outProcessor.units : []));
    if (lost.length) {
      rec.protectedOk = false;
      rec.rolledBack = true;
      rec.error = 'protected copy changed';
      rec.protectedMissing = lost.slice(0, 20);
      return { ok: false, rec };
    }
  } catch (error) {
    rec.protectedOk = false;
    rec.rolledBack = true;
    rec.error = `protected re-scan: ${error.message}`;
    return { ok: false, rec };
  }

  backupOriginal(pf, backupDir);
  files.writeTextFile(pf.abspath, applied.content, pf.enc);
  return { ok: true, rec };
}

function applyCandidates(perFile, translations, backupDir, id, report, round, onlyFiles) {
  const acceptedFiles = new Set();
  const selected = onlyFiles ? new Set(onlyFiles) : null;
  for (const pf of perFile) {
    if (selected && !selected.has(pf.relpath)) continue;
    const result = applyFileCandidate(pf, translations, backupDir, round);
    report.files.push(result.rec);
    if (result.ok) {
      acceptedFiles.add(pf.relpath);
      if (result.rec.changed) log(id, 'file', `${pf.relpath}: сокращено ${result.rec.changed} фрагм.`);
    } else {
      log(id, 'warn', `${pf.relpath}: правки отклонены защитой (${result.rec.error}); сохранена предыдущая безопасная версия.`);
    }
  }
  return acceptedFiles;
}

function candidateUnitsFromMap(units, translations) {
  return units.map(unit => ({
    ...unit,
    text: Object.prototype.hasOwnProperty.call(translations, unit.gid) ? translations[unit.gid] : unit.text,
    words: countWords(Object.prototype.hasOwnProperty.call(translations, unit.gid) ? translations[unit.gid] : unit.text),
  }));
}

function auditChunks(sourceUnits, candidateUnits) {
  const byId = new Map(candidateUnits.map(unit => [unit.gid, unit]));
  const chunks = [];
  let source = [];
  let candidate = [];
  let chars = 0;
  for (const unit of sourceUnits) {
    const out = byId.get(unit.gid) || unit;
    const size = String(unit.text || '').length + String(out.text || '').length + 200;
    if (source.length && chars + size > AUDIT_CHARS) {
      chunks.push({ source, candidate });
      source = [];
      candidate = [];
      chars = 0;
    }
    source.push(unit);
    candidate.push(out);
    chars += size;
  }
  if (source.length) chunks.push({ source, candidate });
  return chunks;
}

function mergeAudits(results) {
  const valid = results.filter(Boolean);
  const complete = valid.length === results.length && valid.every(result => result.complete);
  const audits = valid.map(result => result.audit);
  const audit = {
    verdict: complete && audits.every(item => item.verdict === 'ok') ? 'ok' : 'review',
    coverageOk: complete && audits.every(item => item.coverageOk === true),
    coreMessagePreserved: complete && audits.every(item => item.coreMessagePreserved === true),
    persuasionPreserved: complete && audits.every(item => item.persuasionPreserved === true),
    factualFidelity: complete && audits.every(item => item.factualFidelity === true),
    issues: audits.flatMap(item => item.issues || []),
    repairUnitIds: uniqueStrings(audits.flatMap(item => item.repairUnitIds || [])),
    summary: audits.map(item => item.summary).filter(Boolean).join(' '),
    shards: results.length,
    via: uniqueStrings(valid.map(result => result.via)),
  };
  return { audit, complete };
}

async function runIndependentAudit(sourceUnits, candidateUnits, plan, params, id) {
  const chunks = auditChunks(sourceUnits, candidateUnits);
  const results = [];
  for (let i = 0; i < chunks.length; i++) {
    const result = await shortenAgent.auditSite(
      chunks[i].source,
      chunks[i].candidate,
      plan,
      { mustPreserve: params.mustPreserve },
    );
    results.push(result);
    log(id, result.complete ? 'progress' : 'warn',
      `Независимый аудитор: часть ${i + 1}/${chunks.length} (${result.via || 'нет ответа'}, ${result.audit.verdict}).`);
  }
  return mergeAudits(results);
}

function issueNotes(audit) {
  return (audit.issues || []).map(issue =>
    `${issue.severity}: ${issue.problem}; repair: ${issue.requiredRepair}; units: ${(issue.unitIds || []).join(', ')}`,
  ).join('\n').slice(0, 12000);
}

async function runJob(job) {
  const id = job.id;
  const dir = jobsStore.jobDir(id);
  const outDir = path.join(dir, 'out');
  const backupDir = path.join(dir, 'originals');
  const report = {
    operation: 'shorten',
    files: [],
    stages: { planner: false, writer: false, auditor: false },
    validationFailures: [],
  };

  try {
    jobsStore.setStatus(id, 'running');
    fs.mkdirSync(backupDir, { recursive: true });
    log(id, 'step', 'Распаковываем архив и фиксируем защищённые файлы…');
    const siteRoot = extractZip(path.join(dir, 'upload.zip'), outDir);
    job.siteRoot = siteRoot;
    const integrityBefore = integritySnapshot(siteRoot);

    log(id, 'step', 'Отделяем основной текст от форм, интерфейса, цен, кода и юридических блоков…');
    const scan = scanSite(siteRoot, id);
    const units = scan.eligible;
    const sourceWords = units.reduce((sum, unit) => sum + unit.words, 0);
    if (!units.length || !sourceWords) {
      throw new Error('Не найден основной текст, который можно безопасно сокращать. Формы, код и служебные блоки оставлены нетронутыми.');
    }
    log(id, 'progress', `Основной текст: ${sourceWords} слов в ${units.length} фрагм.; защищено ${scan.protectedUnits} фрагм.; исключено файлов ${scan.excludedFiles}.`);

    const preliminary = resolveWordTarget(job.params, sourceWords, 0);
    let plan = fallbackPlan(units);
    let target = preliminary;
    let translations = Object.fromEntries(units.map(unit => [unit.gid, unit.text]));
    let writerStats = { rewritten: 0, kept: units.length, omitted: 0, rejected: 0, missing: 0 };
    let writerCalls = 0;
    let writerResponsesComplete = true;
    let audit = {
      verdict: 'ok',
      coverageOk: true,
      coreMessagePreserved: true,
      persuasionPreserved: true,
      factualFidelity: true,
      issues: [],
      repairUnitIds: [],
      summary: 'Исходный основной текст уже не превышает заданный объём; смысл сохранён без изменений.',
      shards: 0,
      via: ['deterministic-noop'],
    };
    let sections = sectionDescriptors(units, plan);
    let budgetResult = allocateSectionBudgets(sections, target.effectiveTarget);

    if (preliminary.requestedTarget < sourceWords) {
      log(id, 'step', 'Opus изучает весь лендинг и строит смысловой план сокращения…');
      const planned = await buildWholeSitePlan(units, job.params, preliminary.requestedTarget, id);
      if (planned.plan) plan = planned.plan;
      report.stages.planner = planned.complete === true;
      report.planner = { via: planned.via || 'none', complete: planned.complete === true, errors: planned.errors || [] };
      if (!planned.complete) log(id, 'warn', 'Планировщик вернул неполный бриф — обработка продолжится, но результат будет помечен для проверки.');
      else log(id, 'progress', `Смысловой план готов (${planned.via}); обязательных фактов: ${(plan.mustPreserveFacts || []).length}.`);

      sections = sectionDescriptors(units, plan);
      const sectionMinimum = sections.reduce((sum, section) => sum + section.minimumWords, 0);
      target = resolveWordTarget(job.params, sourceWords, Math.max(plan.minimumSafeWords || 0, sectionMinimum));
      if (target.adjustedForSafety) {
        log(id, 'warn', `Запрошенный объём ${target.requestedTarget} слов ниже безопасного минимума; рабочая цель поднята до ${target.effectiveTarget}.`);
      } else {
        log(id, 'progress', `Рабочая цель: около ${target.effectiveTarget} слов (допуск ${target.lower}–${target.upper}).`);
      }
      budgetResult = allocateSectionBudgets(sections, target.effectiveTarget);

      log(id, 'step', 'Opus сокращает смысловые блоки; каждый ответ проходит детерминированную проверку…');
      const written = await runWriter(
        units,
        sections,
        budgetResult.budgets,
        plan,
        job.params,
        id,
        'Редактор',
        {
          hardTarget: true,
          wholeSiteTarget: target.effectiveTarget,
          wholeSiteUpper: target.upper,
          currentWords: sourceWords,
          convergenceRound: 0,
        },
      );
      translations = written.translations;
      writerStats = written.stats;
      writerCalls += written.calls;
      writerResponsesComplete = combineWriterResponses(writerResponsesComplete, written.responseComplete);
      const initialFailures = written.failures.map(failure => ({ ...failure, round: 'writer' }));
      report.validationAttempts = [...initialFailures];

      let candidateWords = countCandidateWords(units, translations);
      if (candidateWords > target.upper) {
        const callLimit = tighteningCallLimit();
        const convergence = await convergeToTarget({
          units,
          translations,
          sections,
          budgets: budgetResult.budgets,
          target,
          maxRounds: MAX_TIGHTEN_ROUNDS,
          maxCalls: callLimit,
          initialFailures,
          initialResponseComplete: writerResponsesComplete,
          rewriteRound: async ({
            round,
            units: selected,
            sections: selectedSections,
            budgets: roundBudgets,
            beforeWords,
            remainingCalls,
          }) => {
            log(
              id,
              'step',
              `Текст длиннее допуска (${beforeWords} слов). Контрольное уплотнение ${round}/${MAX_TIGHTEN_ROUNDS} до ≤${target.upper} слов…`,
            );
            return runWriter(
              selected,
              selectedSections,
              roundBudgets,
              plan,
              job.params,
              id,
              `Уплотнение ${round}`,
              {
                hardTarget: true,
                wholeSiteTarget: target.effectiveTarget,
                wholeSiteUpper: target.upper,
                currentWords: beforeWords,
                convergenceRound: round,
                maxCalls: remainingCalls,
              },
            );
          },
        });
        translations = convergence.translations;
        candidateWords = convergence.finalWords;
        writerCalls += convergence.calls;
        writerStats = addWriterStats(writerStats, convergence.stats);
        writerResponsesComplete = convergence.responsesComplete;
        report.validationAttempts.push(...convergence.attemptFailures);
        report.validationFailures = convergence.failures;
        report.convergence = {
          targetMet: convergence.targetMet,
          stopReason: convergence.stopReason,
          callLimit,
          calls: convergence.calls,
          rounds: convergence.rounds,
        };
        report.stages.writer = writerStageComplete({
          responseComplete: writerResponsesComplete,
          validationFailures: report.validationFailures,
          finalWords: convergence.finalWords,
          upperTarget: target.upper,
        });
        if (convergence.targetMet) {
          log(id, 'progress', `Целевой диапазон достигнут за ${convergence.rounds.length} контрольных прохода: ${candidateWords} слов.`);
        } else {
          log(id, 'warn', `После ${convergence.rounds.length} контрольных прохода осталось ${candidateWords} слов; причина остановки: ${convergence.stopReason}.`);
        }
      } else {
        report.validationFailures = initialFailures;
        report.convergence = { targetMet: true, stopReason: 'target-met', rounds: [] };
        report.stages.writer = writerStageComplete({
          responseComplete: writerResponsesComplete,
          validationFailures: report.validationFailures,
          finalWords: candidateWords,
          upperTarget: target.upper,
        });
      }
    } else {
      report.stages = { planner: true, writer: true, auditor: true };
      report.planner = { via: 'deterministic-noop', complete: true, errors: [] };
      log(id, 'progress', `В основном тексте ${sourceWords} слов — он уже укладывается в заданный объём, переписывание не требуется.`);
    }

    log(id, 'step', 'Вносим только проверенные текстовые правки и сверяем структуру каждого файла…');
    const initiallyAccepted = applyCandidates(scan.perFile, translations, backupDir, id, report, 'initial');
    for (const pf of scan.perFile) {
      if (initiallyAccepted.has(pf.relpath)) continue;
      for (const unit of pf.units) {
        if (Object.prototype.hasOwnProperty.call(translations, unit.gid)) translations[unit.gid] = unit.text;
      }
      if (pf.units.some(unit => unit.shortening && unit.shortening.action === 'rewrite')) {
        report.validationFailures.push({ id: pf.relpath, reasons: ['file-safety-gate'], round: 'apply' });
      }
    }

    const postApplyWords = countCandidateWords(units, translations);
    if (preliminary.requestedTarget < sourceWords && postApplyWords > target.upper
        && (!report.convergence || report.convergence.targetMet)) {
      report.convergence = {
        ...(report.convergence || {}),
        targetMet: false,
        stopReason: 'post-apply-drift',
        afterApplyWords: postApplyWords,
      };
      report.stages.writer = false;
      log(id, 'warn', `После защитного отката файла объём вырос до ${postApplyWords} слов; результат оставлен для проверки, сайт не ломаем.`);
    }

    let candidateUnits = candidateUnitsFromMap(units, translations);
    if (preliminary.requestedTarget < sourceWords) {
      log(id, 'step', 'GPT‑5.5 независимо сравнивает сокращённый текст с оригиналом…');
      let audited = await runIndependentAudit(units, candidateUnits, plan, job.params, id);
      audit = audited.audit;
      report.stages.auditor = audited.complete;

      if (audited.complete && audit.verdict === 'review' && audit.repairUnitIds.length) {
        const repairIds = new Set(audit.repairUnitIds);
        const affectedSections = new Set(units.filter(unit => repairIds.has(unit.gid)).map(unit => unit.sectionId));
        const repairUnits = units.filter(unit => affectedSections.has(unit.sectionId));
        const repairSections = sections.filter(section => affectedSections.has(section.sectionId));
        if (repairUnits.length) {
          const beforeRepairWords = countCandidateWords(units, translations);
          log(id, 'step', `Аудитор нашёл ${audit.issues.length} смысловых замечаний. Opus исправляет только затронутые блоки…`);
          const repaired = await runWriter(
            repairUnits,
            repairSections,
            budgetResult.budgets,
            plan,
            job.params,
            id,
            'Ремонт по аудиту',
            issueNotes(audit),
          );
          writerCalls += repaired.calls;
          writerResponsesComplete = combineWriterResponses(writerResponsesComplete, repaired.responseComplete);
          const repairAttempted = new Set(repaired.attemptedIds || []);
          const repairFailures = repaired.failures.map(failure => ({ ...failure, round: 'audit-repair' }));
          report.validationFailures = report.validationFailures
            .filter(failure => !repairAttempted.has(String(failure && failure.id)));
          report.validationFailures.push(...repairFailures);
          report.validationAttempts = report.validationAttempts || [];
          report.validationAttempts.push(...repairFailures);

          const proposed = { ...translations, ...repaired.translations };
          const affectedFiles = uniqueStrings(repairUnits.map(unit => unit.relpath));
          const acceptedRepairs = applyCandidates(scan.perFile, proposed, backupDir, id, report, 'audit-repair', affectedFiles);
          for (const relpath of acceptedRepairs) {
            for (const unit of repairUnits.filter(item => item.relpath === relpath)) {
              if (Object.prototype.hasOwnProperty.call(repaired.translations, unit.gid)) {
                translations[unit.gid] = repaired.translations[unit.gid];
              }
            }
          }
          for (const relpath of affectedFiles) {
            if (!acceptedRepairs.has(relpath)) {
              report.validationFailures.push({ id: relpath, reasons: ['repair-safety-gate'], round: 'audit-repair' });
            }
          }
          candidateUnits = candidateUnitsFromMap(units, translations);
          const afterRepairWords = countCandidateWords(units, translations);
          report.stages.writer = writerStageComplete({
            responseComplete: writerResponsesComplete,
            validationFailures: report.validationFailures,
            finalWords: afterRepairWords,
            upperTarget: target.upper,
          });
          if (beforeRepairWords <= target.upper && afterRepairWords > target.upper) {
            report.convergence = {
              ...(report.convergence || {}),
              targetMet: false,
              stopReason: 'audit-target-conflict',
              afterAuditRepairWords: afterRepairWords,
            };
            report.stages.writer = false;
            log(id, 'warn', `Смысловой ремонт увеличил текст до ${afterRepairWords} слов — выше допуска ${target.upper}; требуется проверка.`);
          } else if (afterRepairWords <= target.upper && report.convergence) {
            report.convergence.targetMet = true;
            report.convergence.stopReason = 'target-met-after-audit-repair';
          }
          log(id, 'step', 'GPT‑5.5 повторно проверяет исправленные смысловые блоки…');
          audited = await runIndependentAudit(units, candidateUnits, plan, job.params, id);
          audit = audited.audit;
          report.stages.auditor = audited.complete;
        }
      }
    }

    const finalWords = countCandidateWords(units, translations);
    const removedWords = Math.max(0, sourceWords - finalWords);
    const reductionPercent = sourceWords ? Math.round(removedWords * 1000 / sourceWords) / 10 : 0;
    log(id, 'progress', `Итог основного текста: ${sourceWords} → ${finalWords} слов (−${reductionPercent}%).`);

    let renderVerdict = { verdict: 'skipped' };
    try {
      log(id, 'step', 'Открываем оригинал и результат в Chromium: проверяем форму, JS, вёрстку и изображения…');
      const originalDir = path.join(dir, '_shorten_render_original');
      const originalRoot = extractZip(path.join(dir, 'upload.zip'), originalDir);
      const originalRender = await renderCheck(originalRoot, path.join(dir, 'render_orig.png'), {});
      const resultRender = await renderCheck(siteRoot, path.join(dir, 'render_out.png'), {});
      renderVerdict = compareRenders(originalRender, resultRender, {});
      try { fs.rmSync(originalDir, { recursive: true, force: true }); } catch { /* best effort */ }
      if (renderVerdict.verdict === 'ok') log(id, 'progress', 'Проверка Chromium: форма, сценарии и вёрстка не регрессировали.');
      else if (renderVerdict.verdict === 'regression') log(id, 'warn', `Проверка Chromium обнаружила регрессию: ${(renderVerdict.reasons || []).join(', ')}.`);
      else log(id, 'warn', `Проверка Chromium пропущена: ${renderVerdict.note || 'браузер недоступен'}.`);
    } catch (error) {
      renderVerdict = { verdict: 'skipped', note: error.message };
      log(id, 'warn', `Проверка Chromium не завершилась: ${error.message}`);
    }

    const integrity = verifyIntegrity(siteRoot, integrityBefore);
    if (!integrity.ok) {
      throw new Error(`Защищённые файлы или изображения изменились: ${integrity.failures.map(item => item.relpath).slice(0, 5).join(', ')}`);
    }
    log(id, 'progress', `Изображения и защищённые файлы сверены по SHA‑256: ${integrity.checked}, изменений нет.`);

    report.sourceWords = sourceWords;
    report.requestedTarget = target.requestedTarget;
    report.effectiveTarget = target.effectiveTarget;
    report.targetRange = { lower: target.lower, upper: target.upper };
    report.finalWords = finalWords;
    report.removedWords = removedWords;
    report.reductionPercent = reductionPercent;
    report.safetyAdjusted = target.adjustedForSafety;
    report.protectedUnits = scan.protectedUnits;
    report.eligibleUnits = units.length;
    report.writer = { calls: writerCalls, stats: writerStats };
    report.audit = audit;
    report.render = renderVerdict;
    report.integrity = integrity;
    report.totals = {
      textFiles: scan.perFile.length,
      units: units.length,
      missing: report.validationFailures.length,
      filesRolledBack: report.files.filter(file => file.rolledBack).length,
      imagesChanged: 0,
      imagesTotal: [...integrityBefore.keys()].filter(relpath => files.isImage(relpath)).length,
    };

    const signoff = evaluateSignoff({
      stages: report.stages,
      target,
      finalWords,
      validationFailures: report.validationFailures,
      audit,
      render: renderVerdict,
    });

    log(id, 'step', 'Собираем безопасный ZIP и превью…');
    const zipPath = path.join(dir, 'result.zip');
    zipDir(siteRoot, zipPath);
    job.result = {
      zip: `/download/${id}`,
      preview: `/preview/${id}/`,
      report,
      signoff,
    };
    const status = signoff.verdict === 'review' ? 'review' : 'done';
    jobsStore.setStatus(id, status, { statusMsg: signoff.message });
    log(id, 'done', status === 'done'
      ? 'Готово! Основной текст сокращён и прошёл все проверки.'
      : 'Архив собран, но перед публикацией нужна ручная проверка.', { result: job.result });
    jobsStore.persist(job);
  } catch (error) {
    job.error = String(error && error.stack || error);
    jobsStore.setStatus(id, 'error', { statusMsg: String(error && error.message || error) });
    log(id, 'error', 'Ошибка: ' + String(error && error.message || error));
    jobsStore.persist(job);
  }
}

module.exports = {
  runJob,
  scanSite,
  sectionDescriptors,
  buildWriterBatches,
  distributeBudget,
  convergeToTarget,
  tighteningCallLimit,
  writerStageComplete,
  combineWriterResponses,
  integritySnapshot,
  verifyIntegrity,
};
