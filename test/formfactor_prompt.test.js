'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
{
  const os = require('node:os');
  const fs = require('node:fs');
  const path = require('node:path');
  // Own DATA_DIR per test process: settings.json must not be shared with
  // other test files running in parallel.
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'perevod-test-'));
}
const fs = require('node:fs');
const path = require('node:path');
const { formFactorDirective } = require('../src/formfactor');

function params(overrides) {
  return {
    country: 'GB',
    language: 'English',
    script: 'auto',
    currency: 'GBP',
    offerName: 'FlexGel',
    newPrice: '39',
    oldPrice: '78',
    discount: '50%',
    ...overrides,
  };
}

test('form-factor prompt contains no instruction when field is empty', () => {
  const prompt = formFactorDirective(params({ offerForm: '' }), {
    sourceOfferNames: ['OldCaps'],
    localeRules: {},
    pricingMode: 'discount',
  });

  assert.doesNotMatch(prompt, /REQUIRED PRODUCT FORM FACTOR/i);
});

test('form-factor prompt carries the normalized artifact', () => {
  const prompt = formFactorDirective(params({ offerForm: 'гель' }), {
    sourceOfferNames: ['OldCaps'],
    localeRules: {},
    pricingMode: 'discount',
    formFactor: {
      enabled: true,
      requested: 'гель',
      sourceProductForms: ['capsules'],
      sourceUsagePhrases: ['take two capsules'],
      sourcePackagePhrases: ['60 capsules'],
      targetProductForm: 'gel',
      targetProductFormVariants: ['gel', 'gels'],
      usageGuidance: 'Apply according to the instructions.',
      packageGuidance: 'Use a neutral package reference.',
    },
  });

  assert.match(prompt, /REQUIRED PRODUCT FORM FACTOR/i);
  assert.match(prompt, /capsules/i);
  assert.match(prompt, /gel/i);
  assert.match(prompt, /do not invent/i);
});

test('all agent entry points wire the shared form-factor directive', () => {
  const root = path.join(__dirname, '..', 'src', 'agents');
  const files = ['textAgent.js', 'controller.js', 'jsPromo.js', 'imageAgent.js'];

  for (const file of files) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.match(source, /formFactorDirective/, `${file} must use the shared directive`);
  }
});

test('whole-site artifact explicitly extracts source GEO replacements', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'agents', 'controller.js'), 'utf8');
  assert.match(source, /geoReplacements/);
  // The prompt must still ask for the full geo vocabulary of the old country.
  assert.match(source, /demonyms?/i);
  assert.match(source, /cit(?:y|ies)/i);
});

test('whole-site artifact marks a persistently failing shard as incomplete', async () => {
  const kie = require('../src/ai');
  const oldClaude = kie.claudeToolJson;
  const oldGpt = kie.gptToolJson;
  const controller = require('../src/agents/controller');
  const seen = [];
  // The shard is identified by its content, not by call order: a failing shard
  // is retried once, so a counter-based mock would let the retry "fix" it.
  const answer = (payload) => {
    seen.push(payload);
    if (payload.includes('BBB')) throw new Error('one shard failed');
    return {
      stopReason: 'tool_use',
      obj: {
        persons: [],
        sourceOfferNames: ['OldOffer'],
        terminology: [],
        geoReplacements: [{ source: 'Nigeria', target: 'Spain' }],
        tone: '',
        pricingWording: '',
      },
    };
  };
  try {
    kie.gptToolJson = async ({ input }) => answer(String(input));
    kie.claudeToolJson = async ({ messages }) => answer(String(messages[0].content));
    const artifact = await controller.buildSiteArtifact(
      ['A'.repeat(100000), 'B'.repeat(100000)],
      {},
      params({ country: 'Spain', language: 'Spanish' }),
    );
    // shard 1 ok, shard 2 fails on both legs, then once more on the retry.
    assert.ok(seen.length >= 4, `expected both legs plus a retry, got ${seen.length} calls`);
    assert.equal(artifact.artifactIncomplete, true);
    assert.deepEqual(artifact.geoReplacements, [{ source: 'Nigeria', target: 'Spain' }]);
  } finally {
    kie.claudeToolJson = oldClaude;
    kie.gptToolJson = oldGpt;
  }
});

test('image analysis has a strong-model fallback and reports unverified images', () => {
  const root = path.join(__dirname, '..', 'src');
  const imageSource = fs.readFileSync(path.join(root, 'agents', 'imageAgent.js'), 'utf8');
  const pipelineSource = fs.readFileSync(path.join(root, 'pipeline.js'), 'utf8');

  assert.match(imageSource, /'strong'/);
  assert.match(pipelineSource, /imageUnverified/);
});

test('form-factor analysis falls back to the orchestrator and marks total failure', async () => {
  const kie = require('../src/ai');
  const oldClaude = kie.claudeToolJson;
  const oldOrchestrate = kie.orchestrateJson;
  const oldGpt = kie.gptToolJson;
  kie.gptToolJson = async () => { throw new Error('gpt leg unavailable in this test'); };
  const controller = require('../src/agents/controller');
  try {
    kie.claudeToolJson = async () => { throw new Error('tool did not answer'); };
    kie.orchestrateJson = async () => ({
      obj: {
        sourceProductForms: ['capsules'],
        oldFormTargetVariants: ['capsules'],
        sourceUsagePhrases: ['take two capsules'],
        sourcePackagePhrases: ['60 capsules'],
        targetProductForm: 'gel',
        targetProductFormVariants: ['gel'],
        usageGuidance: '',
        packageGuidance: '',
      },
    });
    const recovered = await controller.getFormFactorArtifact(
      params({ offerForm: 'гель' }),
      ['Take two capsules daily.'],
      ['OldCaps'],
    );
    assert.equal(recovered.artifactUnavailable, false);
    assert.deepEqual(recovered.sourceProductForms, ['capsules']);

    kie.orchestrateJson = async () => { throw new Error('orchestrator unavailable'); };
    const failed = await controller.getFormFactorArtifact(
      params({ offerForm: 'гель' }),
      ['Take two capsules daily.'],
      ['OldCaps'],
    );
    assert.equal(failed.artifactUnavailable, true);
  } finally {
    kie.claudeToolJson = oldClaude;
    kie.orchestrateJson = oldOrchestrate;
    kie.gptToolJson = oldGpt;
  }
});

test('form-factor analysis rejects a semantically wrong primary target before fallback', async () => {
  const kie = require('../src/ai');
  const oldClaude = kie.claudeToolJson;
  const oldOrchestrate = kie.orchestrateJson;
  const oldGpt = kie.gptToolJson;
  kie.gptToolJson = async () => { throw new Error('gpt leg unavailable in this test'); };
  const controller = require('../src/agents/controller');
  try {
    kie.claudeToolJson = async () => ({
      obj: {
        sourceProductForms: ['cápsulas'],
        oldFormTargetVariants: ['cápsulas'],
        sourceUsagePhrases: [],
        sourcePackagePhrases: [],
        targetProductForm: 'comprimidos',
        targetProductFormVariants: ['comprimidos'],
        usageGuidance: '',
        packageGuidance: '',
      },
      stopReason: 'tool_use',
    });
    kie.orchestrateJson = async () => ({
      obj: {
        sourceProductForms: ['cápsulas'],
        oldFormTargetVariants: ['cápsulas'],
        sourceUsagePhrases: [],
        sourcePackagePhrases: [],
        targetProductForm: 'gel',
        targetProductFormVariants: ['gel', 'geles'],
        usageGuidance: '',
        packageGuidance: '',
      },
    });

    const result = await controller.getFormFactorArtifact(
      params({ offerForm: 'гель' }),
      ['Tome dos cápsulas al día.'],
      ['OldCaps'],
    );
    assert.equal(result.artifactUnavailable, false);
    assert.equal(result.targetProductForm, 'gel');
    assert.deepEqual(result.targetProductFormVariants, ['gel', 'geles', 'гель']);
  } finally {
    kie.claudeToolJson = oldClaude;
    kie.orchestrateJson = oldOrchestrate;
    kie.gptToolJson = oldGpt;
  }
});

test('custom form factor is accepted only when two independent agents agree', async () => {
  const kie = require('../src/ai');
  const oldClaude = kie.claudeToolJson;
  const oldOrchestrate = kie.orchestrateJson;
  const oldGpt = kie.gptToolJson;
  kie.gptToolJson = async () => { throw new Error('gpt leg unavailable in this test'); };
  const controller = require('../src/agents/controller');
  const artifact = target => ({
    sourceProductForms: ['capsules'],
    oldFormTargetVariants: ['cápsulas'],
    sourceUsagePhrases: [],
    sourcePackagePhrases: [],
    targetProductForm: target,
    targetProductFormVariants: [target],
    usageGuidance: '',
    packageGuidance: '',
  });
  try {
    kie.claudeToolJson = async () => ({ obj: artifact('emulsión'), stopReason: 'tool_use' });
    kie.orchestrateJson = async () => ({ obj: artifact('emulsión'), via: 'gpt-5-5' });
    const agreed = await controller.getFormFactorArtifact(
      params({ offerForm: 'эмульсия' }),
      ['Take two capsules.'],
      ['OldCaps'],
    );
    assert.equal(agreed.artifactUnavailable, false);
    assert.equal(agreed.consensusConfirmed, true);
    assert.equal(agreed.targetProductForm, 'emulsión');

    kie.claudeToolJson = async () => ({ obj: artifact('эмульсия'), stopReason: 'tool_use' });
    kie.orchestrateJson = async () => ({ obj: artifact('эмульсия'), via: 'claude' });
    const echoedByOneFamily = await controller.getFormFactorArtifact(
      params({ offerForm: 'эмульсия' }),
      ['Take two capsules.'],
      ['OldCaps'],
    );
    assert.equal(echoedByOneFamily.artifactUnavailable, true);

    kie.claudeToolJson = async () => ({ obj: artifact('emulsión'), stopReason: 'tool_use' });
    kie.orchestrateJson = async () => ({ obj: artifact('tabletas'), via: 'gpt-5-5' });
    const disagreed = await controller.getFormFactorArtifact(
      params({ offerForm: 'эмульсия' }),
      ['Take two capsules.'],
      ['OldCaps'],
    );
    assert.equal(disagreed.artifactUnavailable, true);
  } finally {
    kie.claudeToolJson = oldClaude;
    kie.orchestrateJson = oldOrchestrate;
    kie.gptToolJson = oldGpt;
  }
});
