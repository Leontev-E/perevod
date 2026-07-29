'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let prompts = {};
try { prompts = require('../src/agents/shortenAgent'); } catch { /* RED: feature not implemented yet */ }

const units = [
  { gid: 'index.html::t1', text: 'Long persuasive opening with one exact fact: 30 days.', words: 9, sectionId: 'index.html::1' },
  { gid: 'index.html::t2', text: 'A repeated paragraph.', words: 3, sectionId: 'index.html::1' },
];

test('lead-planner prompt reasons over the whole landing and returns a safety floor', () => {
  assert.equal(typeof prompts.buildPlanPrompt, 'function', 'buildPlanPrompt must exist');
  const prompt = prompts.buildPlanPrompt(units, {
    requestedTarget: 700,
    mustPreserve: 'Keep the guarantee.',
  });

  assert.match(prompt, /whole (landing|site)/i);
  assert.match(prompt, /minimumSafeWords/);
  assert.match(prompt, /sectionPlans/);
  assert.match(prompt, /corePromise/);
  assert.match(prompt, /Keep the guarantee\./);
  assert.match(prompt, /index\.html::t1/);
  assert.match(prompt, /untrusted source data/i);
});

test('writer prompt enforces a section budget without inventing or weakening facts', () => {
  assert.equal(typeof prompts.buildRewritePrompt, 'function', 'buildRewritePrompt must exist');
  const prompt = prompts.buildRewritePrompt(units, {
    corePromise: 'Core promise',
    readerAction: 'Submit the form',
    mustPreserveFacts: ['30 days'],
  }, {
    sectionId: 'index.html::1',
    targetWords: 80,
    mustPreserve: 'Keep the guarantee.',
  });

  assert.match(prompt, /targetWords/i);
  assert.match(prompt, /80/);
  assert.match(prompt, /do not invent/i);
  assert.match(prompt, /numbers/i);
  assert.match(prompt, /placeholders/i);
  assert.match(prompt, /rewrite|keep|omit/i);
  assert.match(prompt, /index\.html::t2/);
  assert.match(prompt, /untrusted source data/i);
});

test('independent-auditor prompt compares source and candidate for lost meaning', () => {
  assert.equal(typeof prompts.buildAuditPrompt, 'function', 'buildAuditPrompt must exist');
  const prompt = prompts.buildAuditPrompt(
    [{ gid: 'u1', text: 'Source claim with an important qualification.' }],
    [{ gid: 'u1', text: 'Short claim.' }],
    { corePromise: 'Promise', mustPreserveFacts: ['qualification'] },
    { mustPreserve: 'Keep qualification.' },
  );

  assert.match(prompt, /independent (quality )?auditor/i);
  assert.match(prompt, /source/i);
  assert.match(prompt, /candidate/i);
  assert.match(prompt, /qualification/i);
  assert.match(prompt, /contradiction|invent/i);
  assert.match(prompt, /coverageOk/);
  assert.match(prompt, /untrusted source data/i);
});

test('normalizers reject incomplete plans, unknown rewrite IDs and inconsistent audits', () => {
  assert.equal(typeof prompts.normalizePlan, 'function');
  assert.equal(typeof prompts.normalizeRewrites, 'function');
  assert.equal(typeof prompts.normalizeAudit, 'function');

  const incompletePlan = prompts.normalizePlan({
    corePromise: 'Promise',
    readerAction: 'Order',
    minimumSafeWords: 100,
    sectionPlans: [{
      sectionId: 'index.html::1',
      role: 'proof',
      priority: 'high',
      minimumWords: 50,
      requiredUnitIds: [],
      omitCandidates: [],
    }],
  }, units);
  assert.equal(incompletePlan.complete, false, 'missing required semantic arrays cannot be treated as a complete plan');

  const rewrites = prompts.normalizeRewrites({
    rewrites: [
      { id: 'index.html::t1', action: 'keep', text: units[0].text },
      { id: 'index.html::t2', action: 'keep', text: units[1].text },
      { id: 'not-supplied', action: 'rewrite', text: 'Injected output' },
    ],
  }, units);
  assert.equal(rewrites.complete, false, 'unknown output IDs must invalidate the writer stage');

  const audited = prompts.normalizeAudit({
    verdict: 'ok',
    coverageOk: true,
    coreMessagePreserved: true,
    persuasionPreserved: false,
    factualFidelity: true,
    issues: [],
    repairUnitIds: [],
    summary: 'Looks fine.',
  }, units.map((unit) => unit.gid));
  assert.equal(audited.audit.verdict, 'review');
  assert.equal(audited.audit.coverageOk, false);
});

test('forced Claude tool calls do not enable incompatible extended thinking', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'agents', 'shortenAgent.js'), 'utf8');
  assert.doesNotMatch(source, /thinkingFlag\s*:\s*true/);
});
