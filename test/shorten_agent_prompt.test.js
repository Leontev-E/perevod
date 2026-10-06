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

test('convergence writer receives a hard measured limit and prior miss context', () => {
  const prompt = prompts.buildRewritePrompt(units, {
    corePromise: 'Core promise',
    readerAction: 'Submit the form',
    repetitionUnitIds: ['index.html::t2'],
  }, {
    sectionId: 'index.html::1',
    targetWords: 80,
    hardTarget: true,
    currentWords: 1905,
    wholeSiteTarget: 1083,
    wholeSiteUpper: 1138,
    convergenceRound: 2,
  });

  assert.match(prompt, /1905/);
  assert.match(prompt, /1083/);
  assert.match(prompt, /1138/);
  assert.match(prompt, /обязател|mandatory|hard limit/i);
  assert.match(prompt, /count|посчитай/i);
  assert.match(prompt, /repetitionUnitIds|повтор/i);
  assert.match(prompt, /keep.*byte-for-byte|keep.*дослов/i);
});

test('writer omit capability matches the deterministic validator for protected tokens', () => {
  const guardedUnits = [
    { gid: 'n', ctx: 'p', kind: 'text', text: 'Результат подтверждён за 30 дней.', sectionId: 's' },
    { gid: 'u', ctx: 'p', kind: 'text', text: 'Подробности доступны на https://example.com/path', sectionId: 's' },
    { gid: 'p', ctx: 'p', kind: 'text', text: 'Персональное предложение для {{name}} уже готово.', sectionId: 's' },
    { gid: 'r', ctx: 'p', kind: 'text', text: 'Это обычный повтор без новых фактов.', sectionId: 's' },
  ];
  const prompt = prompts.buildRewritePrompt(guardedUnits, {}, {
    sectionId: 's',
    targetWords: 10,
  });

  for (const id of ['n', 'u', 'p']) {
    assert.match(prompt, new RegExp(`"id": "${id}"[\\s\\S]{0,180}"canOmit": false`));
  }
  assert.match(prompt, /"id": "r"[\s\S]{0,180}"canOmit": true/);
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
  // Item counts are deliberately NOT pinned on the rewrite schema: a partial
  // answer is applied and the missing units are re-targeted by the tightening
  // rounds, which beats failing the whole batch. Coverage is enforced by
  // normalizeRewrites/applyValidatedRewrites, not by the schema.
  assert.equal(rewrites.minItems, undefined);
  assert.equal(rewrites.maxItems, undefined);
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

test('independent-auditor prompt requires Russian for every human-readable field', () => {
  const prompt = prompts.buildAuditPrompt(
    [{ gid: 'u1', text: 'Исходное утверждение.' }],
    [{ gid: 'u1', text: 'Краткое утверждение.' }],
    { corePromise: 'Обещание' },
    {},
  );

  assert.match(prompt, /русск/i);
  assert.match(prompt, /все человекочитаемые поля/i);
  assert.match(prompt, /summary/);
  assert.match(prompt, /problem/);
  assert.match(prompt, /requiredRepair/);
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

test('audit normalizer replaces a fully English provider summary with a safe Russian summary', () => {
  const audited = prompts.normalizeAudit({
    verdict: 'ok',
    coverageOk: true,
    coreMessagePreserved: true,
    persuasionPreserved: true,
    factualFidelity: true,
    issues: [],
    repairUnitIds: [],
    summary: 'Candidate preserves the material origin story, claims, proof, and offer conditions.',
  }, ['u1']);

  assert.equal(audited.complete, true);
  assert.match(audited.audit.summary, /[А-Яа-яЁё]/);
  assert.doesNotMatch(audited.audit.summary, /Candidate preserves/i);
});

test('audit normalizer rejects a mostly English summary with one Cyrillic token', () => {
  const audited = prompts.normalizeAudit({
    verdict: 'ok',
    coverageOk: true,
    coreMessagePreserved: true,
    persuasionPreserved: true,
    factualFidelity: true,
    issues: [],
    repairUnitIds: [],
    summary: 'Candidate preserves Дильноза origin story, mechanism, claims, proof, and offer conditions.',
  }, ['u1']);

  assert.match(audited.audit.summary, /[А-Яа-яЁё]/);
  assert.doesNotMatch(audited.audit.summary, /Candidate preserves/i);
});

test('forced Claude tool calls do not enable incompatible extended thinking', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'agents', 'shortenAgent.js'), 'utf8');
  assert.doesNotMatch(source, /thinkingFlag\s*:\s*true/);
});

test('planner falls back to a schema-forced GPT tool instead of free-form JSON', { concurrency: false }, async () => {
  const kiePath = require.resolve('../src/ai');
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
      claudeLikelyDown: () => false,
      useCloserouter: () => true,
      systemBlocks: (stable) => stable,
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
    // The writer schema pins WHICH ids may be returned, not how many.
    assert.deepEqual(
      calls[1].schema.properties.rewrites.items.properties.id.enum,
      ['index.html::t1', 'index.html::t2'],
    );
    assert.equal(rewritten.via, 'gpt-tool');
    assert.equal(rewritten.complete, true);
  } finally {
    if (realKie) require.cache[kiePath] = realKie;
    else delete require.cache[kiePath];
    if (realAgent) require.cache[agentPath] = realAgent;
    else delete require.cache[agentPath];
  }
});

test('writer falls back when a structurally complete response fails deterministic content safety', { concurrency: false }, async () => {
  const kiePath = require.resolve('../src/ai');
  const agentPath = require.resolve('../src/agents/shortenAgent');
  const realKie = require.cache[kiePath];
  const realAgent = require.cache[agentPath];
  let gptCalls = 0;

  require.cache[kiePath] = {
    exports: {
      claudeLikelyDown: () => false,
      useCloserouter: () => true,
      systemBlocks: (stable) => stable,
      claudeToolJson: async () => ({
        obj: {
          rewrites: [
            { id: 'index.html::t1', action: 'rewrite', text: 'Shortened text without the protected number.' },
            { id: 'index.html::t2', action: 'omit', text: '' },
          ],
        },
        stopReason: 'tool_use',
      }),
      gptToolJson: async () => {
        gptCalls++;
        return {
          obj: {
            rewrites: [
              { id: 'index.html::t1', action: 'rewrite', text: 'Exact fact: 30 days.' },
              { id: 'index.html::t2', action: 'omit', text: '' },
            ],
          },
          via: 'tool',
        };
      },
      orchestrateJson: async () => ({ obj: null, via: 'none' }),
    },
  };
  delete require.cache[agentPath];

  try {
    const mockedAgent = require(agentPath);
    const result = await mockedAgent.rewriteBatch(units, {
      corePromise: 'Promise',
      readerAction: 'Order',
    }, {
      sectionId: 'index.html::1',
      targetWords: 12,
    });

    assert.equal(gptCalls, 1, 'unsafe Claude output must not bypass the GPT fallback');
    assert.equal(result.via, 'gpt-tool');
    assert.equal(result.complete, true);
  } finally {
    if (realKie) require.cache[kiePath] = realKie;
    else delete require.cache[kiePath];
    if (realAgent) require.cache[agentPath] = realAgent;
    else delete require.cache[agentPath];
  }
});

test('auditor uses the forced audit schema and safely rejects an incomplete tool result', { concurrency: false }, async () => {
  const kiePath = require.resolve('../src/ai');
  const agentPath = require.resolve('../src/agents/shortenAgent');
  const realKie = require.cache[kiePath];
  const realAgent = require.cache[agentPath];
  let forcedArgs = null;
  let freeFormCalls = 0;

  require.cache[kiePath] = {
    exports: {
      claudeLikelyDown: () => false,
      useCloserouter: () => true,
      systemBlocks: (stable) => stable,
      gptToolJson: async (args) => {
        forcedArgs = args;
        return {
          obj: {
            verdict: 'ok',
            coverageOk: true,
            coreMessagePreserved: true,
            persuasionPreserved: true,
            factualFidelity: true,
            summary: 'Looks fine.',
          },
          via: 'tool',
        };
      },
      gptJson: async () => {
        freeFormCalls += 1;
        return { obj: null };
      },
    },
  };
  delete require.cache[agentPath];

  try {
    const mockedAgent = require(agentPath);
    const result = await mockedAgent.auditSite(
      [{ gid: 'u1', text: 'Исходный текст.' }],
      [{ gid: 'u1', text: 'Сокращённый текст.' }],
      { corePromise: 'Обещание' },
      {},
    );

    assert.ok(forcedArgs, 'auditSite must call gptToolJson');
    assert.equal(forcedArgs.toolName, 'emit_shortening_audit');
    assert.deepEqual(forcedArgs.schema, mockedAgent.AUDIT_SCHEMA);
    assert.equal(freeFormCalls, 0, 'an incomplete audit must fail closed, not fall back to free-form JSON');
    assert.equal(result.complete, false);
    assert.equal(result.audit.verdict, 'review');
    assert.equal(result.audit.coverageOk, false);
    assert.match(result.audit.summary, /[А-Яа-яЁё]/);
  } finally {
    if (realKie) require.cache[kiePath] = realKie;
    else delete require.cache[kiePath];
    if (realAgent) require.cache[agentPath] = realAgent;
    else delete require.cache[agentPath];
  }
});

test('auditor rejects schema-shaped JSON returned as plain text instead of a forced tool call', { concurrency: false }, async () => {
  const kiePath = require.resolve('../src/ai');
  const agentPath = require.resolve('../src/agents/shortenAgent');
  const realKie = require.cache[kiePath];
  const realAgent = require.cache[agentPath];

  require.cache[kiePath] = {
    exports: {
      claudeLikelyDown: () => false,
      useCloserouter: () => true,
      systemBlocks: (stable) => stable,
      gptToolJson: async () => ({
        obj: {
          verdict: 'ok',
          coverageOk: true,
          coreMessagePreserved: true,
          persuasionPreserved: true,
          factualFidelity: true,
          issues: [],
          repairUnitIds: [],
          summary: 'Смысл и аргументация полностью сохранены.',
        },
        via: 'text',
      }),
    },
  };
  delete require.cache[agentPath];

  try {
    const mockedAgent = require(agentPath);
    const result = await mockedAgent.auditSite(
      [{ gid: 'u1', text: 'Исходный текст.' }],
      [{ gid: 'u1', text: 'Сокращённый текст.' }],
      { corePromise: 'Обещание' },
      {},
    );

    assert.equal(result.complete, false);
    assert.equal(result.audit.verdict, 'review');
    assert.equal(result.audit.coverageOk, false);
    assert.match(result.via, /rejected|none/i);
  } finally {
    if (realKie) require.cache[kiePath] = realKie;
    else delete require.cache[kiePath];
    if (realAgent) require.cache[agentPath] = realAgent;
    else delete require.cache[agentPath];
  }
});

test('the auditor sees the buyer order and is told that cutting to it is not a loss', () => {
  const { auditOrderBlock } = require('../src/agents/shortenAgent');
  const block = auditOrderBlock({ budget: { sourceWords: 2973, target: 1784, lower: 1694, upper: 1874, candidateWords: 1698 } });
  assert.match(block, /2973 words/);
  assert.match(block, /1694–1874/);
  assert.match(block, /Never ask to restore length/);
  assert.equal(auditOrderBlock({}), '');
});

test('a plan with repairable section slips is still a usable plan', () => {
  const semantic = { narrativeSequence: [], mustPreserveFacts: [], claims: [], qualifications: [], objections: [], proof: [], requiredPhrases: [], repetitionUnitIds: [] };
  const plan = prompts.normalizePlan({
    corePromise: 'Promise', readerAction: 'Order', minimumSafeWords: 100, ...semantic,
    sectionPlans: [{ sectionId: 'index.html::1', role: 'proof', priority: 'high', minimumWords: 50, requiredUnitIds: ['s-hallucinated'], omitCandidates: [] }],
  }, units);
  assert.equal(plan.complete, true);
  assert.ok(plan.warnings.length > 0);
  assert.deepEqual(plan.plan.sectionPlans[0].requiredUnitIds, []);
});

test('the writer keeps the claim of every statistic and the title of an expert', () => {
  const prompts = require('../src/agents/shortenAgent');
  const prompt = prompts.buildRewritePrompt([{ gid: 's1', id: 's1', text: 'Normalizálódott az önkéntesek 98%-ánál.', words: 4 }], { targetWords: 3 });
  assert.match(prompt, /NUMBERS KEEP THEIR CLAIM/);
  assert.match(prompt, /never becomes "inflammation fell by 92%"/);
  assert.match(prompt, /keeps the title and specialty/);
});
