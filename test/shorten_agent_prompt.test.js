'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let prompts = {};
try { prompts = require('../src/agents/shortenAgent'); } catch { /* RED: feature not implemented yet */ }

const units = [
  { gid: 'index.html::t1', ctx: 'h1', kind: 'text', text: 'Long persuasive opening with one exact fact: 30 days.', words: 9, sectionId: 'index.html::1' },
  { gid: 'index.html::t2', ctx: 'p', kind: 'text', text: 'A repeated paragraph.', words: 3, sectionId: 'index.html::1' },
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
  assert.match(prompt, /canOmit=false/i);
  assert.match(prompt, /"canOmit": false/, 'the writer must see the same omit constraint as the validator');
});

test('tool schemas constrain every supplied section and rewrite ID', () => {
  assert.equal(typeof prompts.buildPlanSchema, 'function');
  assert.equal(typeof prompts.buildRewriteSchema, 'function');

  const planSchema = prompts.buildPlanSchema(units);
  const sectionPlans = planSchema.properties.sectionPlans;
  assert.equal(sectionPlans.minItems, 1);
  assert.equal(sectionPlans.maxItems, 1);
  assert.deepEqual(sectionPlans.items.properties.sectionId.enum, ['index.html::1']);
  assert.equal(
    sectionPlans.items.properties.requiredUnitIds.items.enum,
    undefined,
    'planner unit IDs are validated locally instead of repeated in strict-schema enums',
  );

  const rewriteSchema = prompts.buildRewriteSchema(units);
  const rewrites = rewriteSchema.properties.rewrites;
  assert.equal(rewrites.minItems, 2);
  assert.equal(rewrites.maxItems, 2);
  assert.equal(rewrites.uniqueItems, undefined, 'strict Responses schemas do not support uniqueItems');
  assert.deepEqual(rewrites.items.properties.id.enum, ['index.html::t1', 'index.html::t2']);
  assert.doesNotMatch(JSON.stringify(planSchema), /"uniqueItems"/);
  assert.doesNotMatch(JSON.stringify(rewriteSchema), /"uniqueItems"/);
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

test('planner falls back to a schema-forced GPT tool instead of free-form JSON', { concurrency: false }, async () => {
  const kiePath = require.resolve('../src/kie');
  const agentPath = require.resolve('../src/agents/shortenAgent');
  const realKie = require.cache[kiePath];
  const realAgent = require.cache[agentPath];
  const calls = [];
  const validPlan = {
    corePromise: 'Promise',
    readerAction: 'Order',
    narrativeSequence: ['problem', 'solution'],
    mustPreserveFacts: ['30 days'],
    claims: [],
    qualifications: [],
    objections: [],
    proof: [],
    requiredPhrases: [],
    repetitionUnitIds: [],
    minimumSafeWords: 10,
    sectionPlans: [{
      sectionId: 'index.html::1',
      role: 'opening',
      priority: 'high',
      minimumWords: 10,
      requiredUnitIds: ['index.html::t1'],
      omitCandidates: ['index.html::t2'],
    }],
  };
  const validRewrites = {
    rewrites: [
      { id: 'index.html::t1', action: 'rewrite', text: 'Exact fact: 30 days.' },
      { id: 'index.html::t2', action: 'omit', text: '' },
    ],
  };

  require.cache[kiePath] = {
    exports: {
      // A provider can return a syntactically valid tool block that is still
      // incomplete. That must fall through just like a transport outage.
      claudeToolJson: async () => ({ obj: { corePromise: 'partial only' }, stopReason: 'tool_use' }),
      gptToolJson: async (args) => {
        calls.push(args);
        return {
          obj: args.toolName === 'emit_shortening_plan' ? validPlan : validRewrites,
          via: 'tool',
        };
      },
      orchestrateJson: async () => ({ obj: validPlan, via: 'legacy-free-form' }),
    },
  };
  delete require.cache[agentPath];

  try {
    const mockedAgent = require(agentPath);
    const result = await mockedAgent.planSite(units, { requestedTarget: 20, mustPreserve: '' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].toolName, 'emit_shortening_plan');
    assert.deepEqual(calls[0].schema.properties.sectionPlans.items.properties.sectionId.enum, ['index.html::1']);
    assert.equal(result.via, 'gpt-tool');
    assert.equal(result.complete, true);

    const rewritten = await mockedAgent.rewriteBatch(units, validPlan, {
      sectionId: 'index.html::1',
      targetWords: 12,
      mustPreserve: '',
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].toolName, 'emit_shortened_units');
    assert.equal(calls[1].schema.properties.rewrites.minItems, 2);
    assert.equal(rewritten.via, 'gpt-tool');
    assert.equal(rewritten.complete, true);
  } finally {
    if (realKie) require.cache[kiePath] = realKie;
    else delete require.cache[kiePath];
    if (realAgent) require.cache[agentPath] = realAgent;
    else delete require.cache[agentPath];
  }
});
