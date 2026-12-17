'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pLimit = require('p-limit');
const cfg = require('./config');
const jobsStore = require('./jobs');
const { extractZip, zipDir } = require('./util/ziputil');
const files = require('./util/files');
const { makeFileProcessor } = require('./extract');
const { compareStructure } = require('./verify/structure');
const { renderCheck, compareRenders } = require('./verify/render');
const shortenAgent = require('./agents/shortenAgent');
const ai = require('./ai');
const verticalAgent = require('./agents/verticalAgent');
const { verticalEnabled, isEligibleUnit, enforceVerticalSignoff } = require('./vertical');
const {
  countWords,
  resolveWordTarget,
  classifyUnit,
  allocateSectionBudgets,
  applyValidatedRewrites,
  evaluateSignoff,
  blockingFailures,
} = require('./shortenPolicy');

const TEXT_EXTS = new Set(['.html', '.htm', '.php', '.phtml', '.js', '.mjs', '.json']);
const PLAN_CHARS = Math.max(50000, parseInt(process.env.SHORTEN_PLAN_CHARS || '150000', 10));
// Writer batch sizing. Measured 2026-08-05: a batch of 59 units / 18k prompt
// chars never returned inside the 240s cap (the model must echo one object per
// unit, so OUTPUT size — not input — is the binding constraint). Blocks of
// 46-59 units failed while blocks of 13 passed. Cap BOTH dimensions: chars for
// input, units for output. Smaller batches also parallelise better across the
// SHORTEN_CONCURRENCY workers, so wall-clock drops rather than rising.
// 2026-09-23, GPT-6 Astra: a 7000-char block took up to 3.5 min at high effort and
// the whole stage waited for it; half-size blocks run in parallel instead.
const WRITE_BATCH_CHARS = Math.max(2500, parseInt(process.env.SHORTEN_BATCH_CHARS || '4000', 10));
const WRITE_BATCH_UNITS = Math.max(4, parseInt(process.env.SHORTEN_BATCH_UNITS || '12', 10));
const AUDIT_CHARS = Math.max(50000, parseInt(process.env.SHORTEN_AUDIT_CHARS || '140000', 10));

function boundedInteger(value, fallback, minimum, maximum) {
  const parsed = parseInt(value, 10);
  const safe = Number.isFinite(parsed) ? parsed : fallback;
  return Math.max(minimum, Math.min(maximum, safe));
}

// Tightening converges ~7-10% per round on aggressive targets (measured
// 2026-08-05: 1708 -> 1558 -> 1447 -> 1354 on a 950 target), so 4 rounds was
// not enough to land a 3999 -> 950 cut and the job stopped at `max-rounds`.
// Rounds are cheap now that batches are small and run 8-wide.
const MAX_TIGHTEN_ROUNDS = boundedInteger(process.env.SHORTEN_TIGHTEN_ROUNDS, 10, 1, 14);
// Call budget scales with batch size: with WRITE_BATCH_UNITS=20 a 227-fragment
// site is ~12 batches per round, so the old limit of 10 could not even finish
// round 1. Each call is now small and 8 run in parallel, so a higher ceiling
// costs little wall-clock. kie allows 20 new requests/10s and 100+ concurrent.
const MAX_TIGHTEN_CALLS = boundedInteger(process.env.SHORTEN_TIGHTEN_CALLS, 90, 3, 200);
const SHORTEN_CONCURRENCY = boundedInteger(process.env.SHORTEN_CONCURRENCY, 8, 1, 12);

function tighteningCallLimit() {
  return MAX_TIGHTEN_CALLS;
}

function writerStageComplete(options) {
  const o = options || {};
  return o.responseComplete === true
    && blockingFailures(o.validationFailures).length === 0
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

// Protected files that must come back byte-for-byte. Images are part of that
// contract for shortening (it never edits them); a job that DOES adapt images
// passes includeImages:false and checks only the backend files.
function integritySnapshot(siteRoot, { includeImages = true } = {}) {
  const snapshot = new Map();
  for (const file of walkAllFiles(siteRoot)) {
    if (files.isExcludedFile(file.relpath) || (includeImages && files.isImage(file.relpath))) {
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

    // How many times each exact text appears in this file: a short label that
    // repeats is interface, not copy (see classifyUnit, repeated-label).
    const repeats = new Map();
    for (const unit of processor.units || []) {
      const key = String(unit.text || '').trim();
      if (key) repeats.set(key, (repeats.get(key) || 0) + 1);
    }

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
        repeats: repeats.get(String(unit.text || '').trim()) || 1,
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

function splitByChars(units, maxChars, maxUnits = Infinity) {
  const chunks = [];
  let current = [];
  let chars = 0;
  for (const unit of units) {
    const size = String(unit.text || '').length + 140;
    if (current.length && (chars + size > maxChars || current.length >= maxUnits)) {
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
    const whole = await shortenAgent.planSite(units, {
      requestedTarget,
      mustPreserve: params.mustPreserve,
    });
    // One whole-site call gives the most coherent brief, so it stays the first
    // attempt. But when it comes back empty (kie times out or 500s on the big
    // prompt) the old code just shrugged and ran the writer with a fallback
    // plan — that is exactly the "неполный бриф" case. Retry in halves and
    // merge, same as the sharded path below (2026-08-05).
    if (whole.plan || units.length <= 1) {
      log(id, whole.complete ? 'progress' : 'warn', `Планировщик: общий бриф (${whole.via || 'нет ответа'}).`);
      return whole;
    }
    log(id, 'warn', `Планировщик не ответил (${whole.via || 'нет ответа'}) — повторяем по половинам…`);
    const mid = Math.ceil(units.length / 2);
    const halves = [units.slice(0, mid), units.slice(mid)];
    const totalW = units.reduce((sum, unit) => sum + unit.words, 0) || 1;
    // Halves are half the prompt and get a shorter leash: after a whole-site
    // attempt that ran out of time the job must not wait another seven minutes.
    const retried = await Promise.all(halves.map(half => shortenAgent.planSite(half, {
      requestedTarget: Math.max(1, Math.round(requestedTarget * (half.reduce((s, u) => s + u.words, 0) || 1) / totalW)),
      mustPreserve: params.mustPreserve,
      deadlineMs: 240000,
    })));
    const merged = mergePlannerParts(retried, units);
    log(id, merged.complete ? 'progress' : 'warn',
      `Планировщик: повтор по половинам (${retried.map(r => r.via || 'нет ответа').join('+')}).`);
    return merged;
  }

  const chunks = splitByChars(units, PLAN_CHARS);
  log(id, 'progress', `Большой лендинг: планируем в ${chunks.length} смысловых частях, затем объединяем общий бриф.`);
  const totalWords = units.reduce((sum, unit) => sum + unit.words, 0) || 1;
  const limit = pLimit(SHORTEN_CONCURRENCY);
  const parts = await Promise.all(chunks.map((chunk, i) => limit(async () => {
    const words = chunk.reduce((sum, unit) => sum + unit.words, 0);
    const target = Math.max(1, Math.round(requestedTarget * words / totalWords));
    let result = await shortenAgent.planSite(chunk, {
      requestedTarget: target,
      mustPreserve: params.mustPreserve,
    });
    // A planner shard that returns nothing is retried in halves — a partial
    // plan (some shards) is still far more useful than none at all.
    if (!result.plan && chunk.length > 1) {
      const mid = Math.ceil(chunk.length / 2);
      const left = await shortenAgent.planSite(chunk.slice(0, mid), {
        requestedTarget: target, mustPreserve: params.mustPreserve,
      });
      const right = await shortenAgent.planSite(chunk.slice(mid), {
        requestedTarget: target, mustPreserve: params.mustPreserve,
      });
      if (left.plan || right.plan) {
        result = {
          ...mergePlannerParts([left, right], chunk),
          via: [left.via, right.via].filter(Boolean).join('+') || 'none',
        };
      }
    }
    log(id, result.complete ? 'progress' : 'warn', `Планировщик: часть ${i + 1}/${chunks.length} (${result.via || 'нет ответа'}).`);
    return result;
  })));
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
    // Never budget a section below a small share of its source: with a very
    // aggressive whole-site target (e.g. 950 of 3997 words), a purely
    // proportional allocation gave the short header section a ~0-word budget
    // and the model "honestly" omitted the whole header (2026-08-05).
    // 15% floor keeps every section's opening framing present; high-priority
    // sections (per planner) get 20%.
    const priorityFloorRate = planned.priority === 'high' ? 0.2 : 0.15;
    const priorityFloor = Math.round(sourceWords * priorityFloorRate);
    sections.push({
      sectionId,
      units: sectionUnits,
      sourceWords,
      minimumWords: Math.max(
        structuredFloor,
        priorityFloor,
        Math.min(sourceWords, Math.round(Number(planned.minimumWords) || 0)),
      ),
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
    const chunks = splitByChars(sectionUnits, WRITE_BATCH_CHARS, WRITE_BATCH_UNITS);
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

// Neighbours of every fragment in the ORIGINAL page order, for the moved-copy
// check. Later rounds send only a subset of fragments, with their text
// already shortened, so the neighbours have to come from the whole page.
function pageNeighbours(pageUnits, currentTranslations) {
  const index = new Map(pageUnits.map((unit, i) => [String(unit.gid), i]));
  return (gid) => {
    const i = index.get(String(gid));
    if (i == null) return { own: [], neighbours: [] };
    const unit = pageUnits[i];
    const current = currentTranslations() || {};
    const describe = (n) => {
      if (!n || n.sectionId !== unit.sectionId) return null;
      const now = Object.prototype.hasOwnProperty.call(current, n.gid) ? current[n.gid] : n.text;
      return { gid: String(n.gid), texts: [n.text, now], omitted: !String(now || '').trim() };
    };
    return { own: [unit.text], neighbours: [describe(pageUnits[i - 1]), describe(pageUnits[i + 1])].filter(Boolean) };
  };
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
  delete agentOptions.neighboursOf;
  const limit = pLimit(SHORTEN_CONCURRENCY);
  const results = await Promise.all(batches.map((batch, i) => limit(async () => {
    let result;
    try {
      result = await shortenAgent.rewriteBatchWithRetry(batch.units, plan, {
        sectionId: batch.sectionId,
        targetWords: batch.targetWords,
        mustPreserve: params.mustPreserve,
        ...agentOptions,
      });
    } catch (error) {
      result = { rewrites: [], complete: false, via: 'none', errors: [String(error.message || error)] };
    }
    const tail = result && result.errors && result.errors.length
      ? `; ${result.errors[0].slice(0, 140)}` : '';
    log(id, result.complete ? 'progress' : 'warn',
      `${label}: блок ${i + 1}/${batches.length}, цель ≈${batch.targetWords} слов (${result.via || 'нет ответа'}${tail}).`);
    return result;
  })));
  const items = results.flatMap(result => result.rewrites || []);
  const complete = results.every(result => result.complete === true);
  const vias = results.map(result => result.via || 'none');
  const applied = applyValidatedRewrites(attemptedUnits, items, { neighboursOf: extra.neighboursOf });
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
  // Every section sits inside its own budget yet the whole is still over the
  // ceiling (budgets drawn for a different set of fragments): tighten all of
  // them rather than stop with "no candidates" (job WKAkJ5o9RU1D).
  if (!selected.length && excess > 0) {
    for (const list of bySection.values()) selected.push(...list.filter(unit => unit.text.trim()));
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
  const maxRounds = Math.max(1, Math.min(14, Math.round(Number(o.maxRounds) || MAX_TIGHTEN_ROUNDS)));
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
  // The re-scan of a rebuilt file carries no `repeats`; count them here so a
  // repeated label is protected on both sides of the comparison (without this
  // every file with one rolled back as "protected copy changed").
  const repeats = new Map();
  for (const unit of units || []) {
    const key = String(unit.text || '').trim();
    if (key) repeats.set(key, (repeats.get(key) || 0) + 1);
  }
  const counts = new Map();
  for (const raw of units || []) {
    const unit = { ...raw, repeats: repeats.get(String(raw.text || '').trim()) || 1 };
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
    // Removing a fragment must remove the shell it lived in. Otherwise the page
    // keeps an empty bullet, an empty paragraph, or a table row of numbers whose
    // labels were deleted.
    applied = processor.apply(local, { pruneEmpty: true });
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

  const pruned = (applied && applied.pruned && typeof applied.pruned === 'object') ? applied.pruned : {};
  const prunedTotal = Object.values(pruned).reduce((sum, n) => sum + (Number(n) || 0), 0);
  if (prunedTotal) rec.prunedElements = pruned;

  if (pf.type === 'html' || pf.type === 'php') {
    // The gate stays absolute for everything except the removals this pass made
    // on purpose, in exactly the counts it reports.
    const structure = compareStructure(pf.originalText, applied.content, pf.type, { allowRemoved: pruned });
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

async function runIndependentAudit(sourceUnits, candidateUnits, plan, params, id, budget, { secondOpinion = false } = {}) {
  const chunks = auditChunks(sourceUnits, candidateUnits);
  const limit = pLimit(SHORTEN_CONCURRENCY);
  const auditChunk = chunk => shortenAgent.auditSite(chunk.source, chunk.candidate, plan, { mustPreserve: params.mustPreserve, budget });
  const results = await Promise.all(chunks.map((chunk, i) => limit(async () => {
    const firstP = auditChunk(chunk).catch(() => null);
    const secondP = secondOpinion ? auditChunk(chunk).catch(() => null) : null;
    const result = await firstP;
    // The second reader may not hold the job up: it gets a short grace after
    // the first one answered (an audit took 45 s to 6 min on 2026-09-24).
    let second = null;
    if (secondP) {
      let timer = null;
      second = await Promise.race([secondP, new Promise(resolve => { timer = setTimeout(() => resolve(null), secondOpinionGraceMs()); })]);
      clearTimeout(timer);
    }
    if ((!result || !result.complete) && second && second.complete) {
      log(id, 'progress', `Независимый аудитор: часть ${i + 1}/${chunks.length} (второй читатель, ${second.audit.verdict}).`);
      return second;
    }
    if (!result) return { complete: false, via: 'none', audit: { verdict: 'review', issues: [], repairUnitIds: [], summary: '' } };
    log(id, result.complete ? 'progress' : 'warn',
      `Независимый аудитор: часть ${i + 1}/${chunks.length} (${result.via || 'нет ответа'}, ${result.audit.verdict}).`);
    return withSecondOpinion(result, second, id);
  })));
  return mergeAudits(results);
}

function secondOpinionGraceMs() {
  const v = Number(process.env.SHORTEN_SECOND_AUDIT_GRACE_MS);
  return Number.isFinite(v) && v >= 0 ? v : 60000;
}

// A second, independent reading of the same copy: an auditor misses different
// things on each pass (job lEKvlwj8WH-U, 2026-09-24: 2 issues on the first
// reading, 8 on the next one, a distorted headline among them, and the one
// repair round had already been spent). Its findings are added to the first
// reader's before the repair; a second reader that failed or found nothing
// changes nothing.
function withSecondOpinion(result, second, id) {
  if (!result || !result.complete) return result;
  if (!second || !second.complete || second.audit.verdict !== 'review' || !(second.audit.issues || []).length) return result;
  const merged = mergeAudits([result, second]);
  if (id) log(id, 'progress', `Второй независимый аудитор: ещё ${(second.audit.issues || []).length} замечаний.`);
  return { ...result, audit: merged.audit, complete: merged.complete, via: uniqueStrings([result.via, second.via]).join('+') };
}

function issueNotes(audit) {
  return (audit.issues || []).map(issue =>
    `${issue.severity}: ${issue.problem}; repair: ${issue.requiredRepair}; units: ${(issue.unitIds || []).join(', ')}`,
  ).join('\n').slice(0, 12000);
}

// Re-target the whole site to a new vertical on disk. Returns the report.
async function applyVerticalChange(siteRoot, params, backupDir, id) {
  const pre = scanSite(siteRoot, null);
  const all = pre.perFile.flatMap(pf => pf.units.map(u => ({ ...u, relpath: pf.relpath })));
  let brief = null;
  try { brief = await verticalAgent.buildVerticalBrief(all.map(u => u.text), params, {}); } catch { brief = null; }
  if (!brief) {
    log(id, 'warn', 'Смена вертикали: ИИ-анализ страницы не ответил — сокращаем как есть, архив будет помечен для проверки.');
    return { enabled: true, unavailable: true, from: params.verticalFrom, to: params.verticalTo };
  }
  log(id, 'progress', `Вертикаль: ${brief.oldVertical || '?'} → ${brief.newVertical}; понятий в карте: ${(brief.conceptMap || []).length}, стоп-слов старой темы: ${(brief.oldTerms || []).length}${brief.expertSpecialty ? ', эксперт: ' + brief.expertSpecialty : ''}`);
  const candidates = all.filter(u => isEligibleUnit(u));
  const adapted = await verticalAgent.adaptUnits(candidates, params, brief, (ev) => log(id, ev.type, ev.msg));
  const map = adapted.map || {};
  let written = 0;
  let rejectedFiles = 0;
  for (const pf of pre.perFile) {
    const local = {};
    let changed = 0;
    for (const unit of pf.units) {
      if (map[unit.gid] == null || map[unit.gid] === unit.text) continue;
      local[unit.id] = map[unit.gid];
      changed++;
    }
    if (!changed) continue;
    try {
      const processor = makeFileProcessor(pf.relpath, pf.originalText);
      const applied = processor.apply(local);
      if (applied.failures && applied.failures.length) { rejectedFiles++; continue; }
      if ((pf.type === 'html' || pf.type === 'php') && !compareStructure(pf.originalText, applied.content, pf.type).ok) { rejectedFiles++; continue; }
      backupOriginal(pf, backupDir);
      files.writeTextFile(pf.abspath, applied.content, pf.enc);
      written += changed;
      log(id, 'file', `${pf.relpath}: вертикаль — переписано ${changed} фрагм.`);
    } catch (error) {
      rejectedFiles++;
      log(id, 'warn', `${pf.relpath}: правки вертикали отклонены (${error.message}); файл оставлен как есть.`);
    }
  }
  const report = {
    ...adapted.report, from: brief.oldVertical || params.verticalFrom, to: brief.newVertical,
    expertSpecialty: brief.expertSpecialty, keyBenefits: brief.keyBenefits, via: brief.via,
    writtenUnits: written, rejectedFiles,
  };
  log(id, 'progress', `Смена вертикали: переписано ${adapted.report.rewritten} фрагм. (в файлы записано ${written}), без изменений ${adapted.report.kept}, отклонено защитой ${adapted.report.rejected}${rejectedFiles ? ', файлов откачено ' + rejectedFiles : ''}${adapted.report.unresolved ? ', остаток старой темы: ' + adapted.report.unresolved : ', остатков старой темы нет'}`);
  return report;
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
  let stopHeartbeat = () => {};

  try {
    jobsStore.setStatus(id, 'running');
    stopHeartbeat = jobsStore.startHeartbeat(id);

    // Same preflight as the translator: with no credits the planner and writer
    // return nothing and the "shortened" archive is just the original.
    const budget = await ai.checkBudget();
    if (!budget.ok) throw new Error(budget.message);

    fs.mkdirSync(backupDir, { recursive: true });
    log(id, 'step', 'Распаковываем архив и фиксируем защищённые файлы…');
    const siteRoot = extractZip(path.join(dir, 'upload.zip'), outDir);
    job.siteRoot = siteRoot;
    const integrityBefore = integritySnapshot(siteRoot);

    // ---- change of vertical (optional) ----
    // Done ON DISK before anything else: every eligible fragment (main copy,
    // headings, alt/meta text) is rewritten for the new topic through the same
    // structure gate, then the site is re-scanned so the planner, writer and
    // auditor all see the new-topic page as "the source".
    report.vertical = { enabled: false };
    if (verticalEnabled(job.params)) {
      log(id, 'step', `Меняем вертикаль: ${job.params.verticalFrom || 'текущая тема'} → ${job.params.verticalTo}…`);
      report.vertical = await applyVerticalChange(siteRoot, job.params, backupDir, id);
    }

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
    // Whole-page neighbours for the moved-copy check, shared by the writer,
    // the tightening rounds and the audit repair (all in different blocks).
    const neighboursOf = pageNeighbours(units, () => translations);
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
      log(id, 'step', 'Изучаем весь лендинг и строим смысловой план сокращения…');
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

      log(id, 'step', 'Сокращаем смысловые блоки; каждая правка проходит детерминированную проверку…');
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
          neighboursOf,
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
                neighboursOf,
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
      log(id, 'step', 'Независимо сравниваем сокращённый текст с оригиналом…');
      const auditBudget = () => ({
        sourceWords,
        target: target.effectiveTarget,
        lower: target.lower,
        upper: target.upper,
        candidateWords: countCandidateWords(units, translations),
      });
      let audited = await runIndependentAudit(units, candidateUnits, plan, job.params, id, auditBudget(), { secondOpinion: true });
      audit = audited.audit;
      report.stages.auditor = audited.complete;

      if (audited.complete && audit.verdict === 'review' && audit.repairUnitIds.length) {
        const repairIds = new Set(audit.repairUnitIds);
        const affectedSections = new Set(units.filter(unit => repairIds.has(unit.gid)).map(unit => unit.sectionId));
        // Repair must edit the SHORTENED text, not the original. Passing raw
        // `units` here made the writer rewrite each block from source, which
        // undid the whole convergence: measured 2026-08-05, 1354 -> 2634 words
        // after repair on a 950-word target. Same substitution the tightening
        // rounds already do.
        const repairUnits = units
          .filter(unit => affectedSections.has(unit.sectionId))
          .map(unit => {
            const current = Object.prototype.hasOwnProperty.call(translations, unit.gid)
              ? translations[unit.gid]
              : unit.text;
            // A fragment the writer deleted used to be filtered out of the
            // repair pass entirely — so when the auditor said "you cut the
            // results table, put it back", the repair could not even see those
            // units. Dropped fragments come back in with their SOURCE text, so
            // the editor can restore or re-shorten them.
            const dropped = !String(current || '').trim() && Boolean(String(unit.text || '').trim());
            const text = dropped ? unit.text : current;
            return { ...unit, text, words: countWords(text), wasDropped: dropped };
          })
          .filter(unit => String(unit.text || '').trim());
        const repairSections = sections.filter(section => affectedSections.has(section.sectionId));
        if (repairUnits.length) {
          const beforeRepairWords = countCandidateWords(units, translations);
          log(id, 'step', `Проверка нашла ${audit.issues.length} смысловых замечаний — правим только затронутые блоки…`);
          // Budget the repair against what these sections are ALLOWED to hold
          // now, not their original share: `budgetResult.budgets` was computed
          // for the full site before any tightening, so reusing it handed the
          // writer a budget far above the current text and invited growth.
          // Mirrors the tightening rounds: subtract the untouched sections from
          // the whole-site target, and never budget above what we already have.
          const repairCurrentWords = repairUnits.reduce((sum, unit) => sum + unit.words, 0);
          const untouchedWords = Math.max(0, beforeRepairWords - repairCurrentWords);
          const repairAllowance = Math.max(
            1,
            Math.min(
              repairCurrentWords,
              Math.max(1, (Number(target.effectiveTarget) || target.upper || repairCurrentWords) - untouchedWords),
            ),
          );
          const repairBudgets = allocateSectionBudgets(
            repairSections.map(section => {
              const currentWords = repairUnits
                .filter(unit => unit.sectionId === section.sectionId)
                .reduce((sum, unit) => sum + unit.words, 0);
              return {
                ...section,
                sourceWords: currentWords,
                minimumWords: Math.min(currentWords, Math.max(0, Number(section.minimumWords) || 0)),
              };
            }),
            repairAllowance,
          ).budgets;
          const repaired = await runWriter(
            repairUnits,
            repairSections,
            repairBudgets,
            plan,
            job.params,
            id,
            'Ремонт по аудиту',
            { auditNotes: issueNotes(audit), neighboursOf },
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
          // The repair gave meaning back and pushed the copy over the range
          // the buyer ordered (job 8QCyr-GM7Znl: 1343 words against 1140–1260).
          // The rest of the page is tightened once more; the fragments the
          // auditor asked to repair stay exactly as repaired.
          if (countCandidateWords(units, translations) > target.upper) {
            const repaired = units.filter(unit => repairIds.has(unit.gid));
            const keptWords = repaired.reduce((sum, unit) => sum + countWords(
              Object.prototype.hasOwnProperty.call(translations, unit.gid) ? translations[unit.gid] : unit.text), 0);
            const rest = units.filter(unit => !repairIds.has(unit.gid));
            const restTarget = {
              ...target,
              effectiveTarget: Math.max(1, target.effectiveTarget - keptWords),
              lower: Math.max(0, target.lower - keptWords),
              upper: Math.max(1, target.upper - keptWords),
            };
            log(id, 'step', `После смыслового ремонта ${countCandidateWords(units, translations)} слов — уплотняем остальные блоки до ≤${target.upper}…`);
            // Budgets for the fragments that may still move, drawn against the
            // room left once the repaired ones are counted.
            const restSections = sections
              .map(section => {
                const sourceWords = rest
                  .filter(unit => unit.sectionId === section.sectionId)
                  .reduce((sum, unit) => sum + countWords(Object.prototype.hasOwnProperty.call(translations, unit.gid) ? translations[unit.gid] : unit.text), 0);
                return { ...section, sourceWords, minimumWords: Math.min(sourceWords, Math.max(0, Number(section.minimumWords) || 0)) };
              })
              .filter(section => section.sourceWords > 0);
            const restBudgets = allocateSectionBudgets(restSections, restTarget.effectiveTarget).budgets;
            const post = await convergeToTarget({
              units: rest,
              translations,
              sections: restSections,
              budgets: restBudgets,
              target: restTarget,
              maxRounds: 3,
              maxCalls: tighteningCallLimit(),
              initialFailures: [],
              initialResponseComplete: true,
              rewriteRound: async ({
                round,
                units: selected,
                sections: selectedSections,
                budgets: roundBudgets,
                beforeWords,
                remainingCalls,
              }) => runWriter(
                selected,
                selectedSections,
                roundBudgets,
                plan,
                job.params,
                id,
                `Уплотнение после ремонта ${round}`,
                {
                  hardTarget: true,
                  wholeSiteTarget: target.effectiveTarget,
                  wholeSiteUpper: target.upper,
                  currentWords: beforeWords + keptWords,
                  convergenceRound: round,
                  maxCalls: remainingCalls,
                  neighboursOf,
                },
              ),
            });
            writerCalls += post.calls;
            const tightened = { ...translations, ...post.translations };
            const changedFiles = uniqueStrings(rest
              .filter(unit => tightened[unit.gid] !== translations[unit.gid])
              .map(unit => unit.relpath));
            const acceptedTighten = applyCandidates(scan.perFile, tightened, backupDir, id, report, 'post-repair-tighten', changedFiles);
            for (const unit of rest) {
              if (acceptedTighten.has(unit.relpath)) translations[unit.gid] = tightened[unit.gid];
            }
            candidateUnits = candidateUnitsFromMap(units, translations);
            log(id, 'progress', `После уплотнения: ${countCandidateWords(units, translations)} слов (допуск ${target.lower}–${target.upper}).`);
          }
          // The auditor asks for meaning back, and the writer obliges by adding
          // words — measured 2026-08-05: a converged 976 became 1091 after
          // repair. Keep only the repairs that do NOT grow their unit: a repair
          // that both fixes meaning and stays within the unit's current length
          // is free, while a longer one re-breaks the target the user asked
          // for. Rejected units keep their converged text; the audit issue is
          // still reported, so the job is flagged for review rather than
          // silently shipped over budget.
          if (countCandidateWords(units, translations) > target.upper) {
            const revert = [];
            for (const unit of repairUnits) {
              const gid = unit.gid;
              if (!Object.prototype.hasOwnProperty.call(repaired.translations, gid)) continue;
              const before = unit.text;
              const after = translations[gid];
              if (after === before) continue;
              if (countWords(after) > countWords(before)) revert.push({ gid, before });
            }
            if (revert.length) {
              const trial = { ...translations };
              for (const item of revert) trial[item.gid] = item.before;
              const trialFiles = uniqueStrings(
                repairUnits.filter(unit => revert.some(item => item.gid === unit.gid)).map(unit => unit.relpath),
              );
              const acceptedRevert = applyCandidates(scan.perFile, trial, backupDir, id, report, 'audit-repair-trim', trialFiles);
              for (const item of revert) {
                const unit = repairUnits.find(candidate => candidate.gid === item.gid);
                if (unit && acceptedRevert.has(unit.relpath)) translations[item.gid] = item.before;
              }
              log(id, 'progress',
                `Смысловой ремонт: ${revert.length} правок увеличивали объём — возвращена сокращённая версия (${countCandidateWords(units, translations)} слов).`);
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
          log(id, 'step', 'Повторно проверяем исправленные смысловые блоки…');
          audited = await runIndependentAudit(units, candidateUnits, plan, job.params, id, auditBudget());
          audit = audited.audit;
          report.stages.auditor = audited.complete;
        }
      }
    }

    // Cutting past the floor is as wrong as missing the ceiling: a -40% request
    // that lands at -55% has thrown away a sixth of the page the buyer wanted
    // kept (measured 2026-08-20: 1959 words against a 2496-2760 range). Whole
    // fragments that were dropped are put back verbatim — never invented — from
    // the largest down, until the copy is inside the requested range again.
    if (preliminary.requestedTarget < sourceWords && Number(target.lower) > 0) {
      let current = countCandidateWords(units, translations);
      if (current < target.lower) {
        const dropped = units
          .filter(unit => Object.prototype.hasOwnProperty.call(translations, unit.gid))
          .filter(unit => !String(translations[unit.gid] || '').trim() && String(unit.text || '').trim())
          .map(unit => ({ unit, words: countWords(unit.text) }))
          .sort((a, b) => b.words - a.words);
        const restore = [];
        for (const item of dropped) {
          if (current >= target.lower) break;
          if (current + item.words > target.upper) continue;
          restore.push(item.unit);
          current += item.words;
        }
        if (restore.length) {
          const trial = { ...translations };
          for (const unit of restore) trial[unit.gid] = unit.text;
          const files = uniqueStrings(restore.map(unit => unit.relpath));
          const accepted = applyCandidates(scan.perFile, trial, backupDir, id, report, 'undershoot-restore', files);
          let putBack = 0;
          for (const unit of restore) {
            if (!accepted.has(unit.relpath)) continue;
            translations[unit.gid] = unit.text;
            putBack++;
          }
          if (putBack) {
            candidateUnits = candidateUnitsFromMap(units, translations);
            log(id, 'progress',
              `Сокращено сильнее заказанного — вернули ${putBack} фрагм. в исходном виде: ${countCandidateWords(units, translations)} слов (диапазон ${target.lower}–${target.upper}).`);
          }
        }
      }
    }

    const finalWords = countCandidateWords(units, translations);
    if (preliminary.requestedTarget < sourceWords && Number(target.lower) > 0 && finalWords < target.lower) {
      report.convergence = {
        ...(report.convergence || {}),
        targetMet: false,
        stopReason: 'below-target-range',
        finalWords,
      };
      log(id, 'warn',
        `Итог ${finalWords} слов — ниже запрошенного диапазона ${target.lower}–${target.upper}: вернуть больше текста нечем, проверьте результат.`);
    }
    const removedWords = Math.max(0, sourceWords - finalWords);
    const reductionPercent = sourceWords ? Math.round(removedWords * 1000 / sourceWords) / 10 : 0;
    log(id, 'progress', `Итог основного текста: ${sourceWords} → ${finalWords} слов (−${reductionPercent}%).`);

    let renderVerdict = { verdict: 'skipped' };
    try {
      log(id, 'step', 'Открываем оригинал и результат в Chromium: проверяем форму, JS, вёрстку и изображения…');
      const originalDir = path.join(dir, '_shorten_render_original');
      const originalRoot = extractZip(path.join(dir, 'upload.zip'), originalDir);
      const [originalRender, resultRender] = await Promise.all([
        renderCheck(originalRoot, path.join(dir, 'render_orig.png'), {}),
        renderCheck(siteRoot, path.join(dir, 'render_out.png'), {}),
      ]);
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

    let signoff = evaluateSignoff({
      stages: report.stages,
      target,
      finalWords,
      validationFailures: report.validationFailures,
      audit,
      render: renderVerdict,
    });
    signoff = enforceVerticalSignoff(signoff, report.vertical);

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
  } finally {
    stopHeartbeat();
  }
}

module.exports = {
  runJob,
  withSecondOpinion,
  mergeAudits,
  runIndependentAudit,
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
  protectedFingerprints,
  missingProtected,
};
