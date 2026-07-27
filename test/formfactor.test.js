'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

let ff = null;
try { ff = require('../src/formfactor'); } catch { /* RED: module is not implemented yet */ }

function api() {
  assert.ok(ff, 'src/formfactor.js must implement the form-factor contract');
  return ff;
}

test('empty offerForm disables every form-factor transformation', () => {
  const { normalizeFormArtifact, formFactorDirective, verifyFormFactor } = api();
  const artifact = normalizeFormArtifact({ sourceProductForms: ['capsules'] }, '');

  assert.deepEqual(artifact, { enabled: false });
  assert.equal(formFactorDirective({ offerForm: '' }, { formFactor: artifact }), '');
  assert.deepEqual(
    verifyFormFactor({ a: 'Take two capsules' }, { formFactor: artifact }, { offerForm: '' }),
    { enabled: false, checked: 0, violations: [] },
  );
});

test('normalization keeps a canonical target and de-duplicates source and target variants', () => {
  const { normalizeFormArtifact } = api();
  const artifact = normalizeFormArtifact({
    sourceProductForms: [' capsules ', 'Capsules', '', 'softgel'],
    sourceUsagePhrases: ['take two capsules', 'take two capsules'],
    sourcePackagePhrases: ['60 capsules'],
    targetProductForm: 'gel',
    targetProductFormVariants: ['gel', 'gels', ' gel '],
    usageGuidance: 'Apply according to the instructions.',
    packageGuidance: 'Use a neutral package reference.',
  }, 'гель');

  assert.equal(artifact.enabled, true);
  assert.equal(artifact.requested, 'гель');
  assert.equal(artifact.targetProductForm, 'gel');
  assert.deepEqual(artifact.sourceProductForms, ['capsules', 'softgel']);
  assert.deepEqual(artifact.targetProductFormVariants, ['gel', 'gels', 'гель']);
  assert.deepEqual(artifact.sourceUsagePhrases, ['take two capsules']);
});

test('normalization rejects a target that belongs to a different physical-form family', () => {
  const { normalizeFormArtifact, isFormArtifactCompatible } = api();
  const raw = {
    sourceProductForms: ['cápsulas'],
    oldFormTargetVariants: ['cápsulas'],
    targetProductForm: 'comprimidos',
    targetProductFormVariants: ['comprimido', 'comprimidos'],
  };

  assert.equal(isFormArtifactCompatible(raw, 'гель'), false);
  const artifact = normalizeFormArtifact(raw, 'гель');
  assert.equal(artifact.artifactMismatch, true);
  assert.equal(artifact.targetProductForm, 'гель');
  assert.deepEqual(artifact.targetProductFormVariants, ['гель']);
});

test('unknown cross-language form pairs require independent confirmation', () => {
  const { isFormArtifactCompatible } = api();
  assert.equal(isFormArtifactCompatible({ targetProductForm: 'tablets' }, 'эмульсия'), false);
  assert.equal(isFormArtifactCompatible({ targetProductForm: 'эмульсия' }, 'эмульсия'), true);
});

test('normalization rejects model-invented administration and package details', () => {
  const { normalizeFormArtifact } = api();
  const artifact = normalizeFormArtifact({
    targetProductForm: 'gel',
    usageGuidance: 'Apply 50 ml directly to the skin twice daily.',
    packageGuidance: 'Use a 50 ml tube.',
  }, 'гель');

  assert.doesNotMatch(artifact.usageGuidance, /50|skin|twice/i);
  assert.doesNotMatch(artifact.packageGuidance, /50|tube|ml/i);
  assert.match(artifact.usageGuidance, /according to the supplied instructions/i);
  assert.match(artifact.packageGuidance, /neutral package reference/i);
});

test('failed form analysis is explicit and cannot receive a clean sign-off', () => {
  const { normalizeFormArtifact, enforceFormFactorSignoff } = api();
  const artifact = normalizeFormArtifact({}, 'гель', { artifactUnavailable: true });

  assert.equal(artifact.enabled, true);
  assert.equal(artifact.artifactUnavailable, true);
  const result = enforceFormFactorSignoff(
    { verdict: 'ok', message: 'Ready' },
    { ...artifact, unresolved: 0 },
  );
  assert.equal(result.verdict, 'review');
  assert.match(result.message, /анализ|analysis/i);
});

test('directive requires contextual rewriting and forbids invented dosage', () => {
  const { normalizeFormArtifact, formFactorDirective } = api();
  const formFactor = normalizeFormArtifact({
    sourceProductForms: ['capsules'],
    targetProductForm: 'gel',
    targetProductFormVariants: ['gel'],
    usageGuidance: 'Use according to the instructions.',
    packageGuidance: 'Use a neutral package reference.',
  }, 'гель');

  const directive = formFactorDirective(
    { offerForm: 'гель', language: 'English', country: 'GB' },
    { formFactor },
  );

  assert.match(directive, /required product form factor/i);
  assert.match(directive, /gel/i);
  assert.match(directive, /capsules/i);
  assert.match(directive, /do not invent/i);
  assert.match(directive, /context/i);
});

test('verifier reports whole-token source-form residue without substring false positives', () => {
  const { normalizeFormArtifact, verifyFormFactor } = api();
  const formFactor = normalizeFormArtifact({
    sourceProductForms: ['capsule'],
    sourceUsagePhrases: ['take two capsules'],
    targetProductForm: 'gel',
    targetProductFormVariants: ['gel'],
  }, 'гель');

  const result = verifyFormFactor({
    a: 'Use the gel according to the instructions.',
    b: 'Take one capsule daily.',
    c: 'The product uses encapsulated technology.',
  }, { formFactor }, { offerForm: 'гель' });

  assert.equal(result.enabled, true);
  assert.equal(result.checked, 3);
  assert.deepEqual(result.violations.map(v => v.id), ['b']);
  assert.match(result.violations[0].matches.join(' '), /capsule/i);
});

test('verifier catches the old form after it was translated into the target language', () => {
  const { normalizeFormArtifact, verifyFormFactor } = api();
  const formFactor = normalizeFormArtifact({
    sourceProductForms: ['kapsułki'],
    oldFormTargetVariants: ['cápsula', 'cápsulas'],
    targetProductForm: 'gel',
    targetProductFormVariants: ['gel', 'geles'],
  }, 'гель');

  const result = verifyFormFactor(
    { a: 'Tome dos cápsulas al día.', b: 'Aplique el gel según las instrucciones.' },
    { formFactor },
    { offerForm: 'гель' },
  );

  assert.deepEqual(result.violations.map(v => v.id), ['a']);
  assert.match(result.violations[0].matches.join(' '), /cápsulas/i);
});

test('verifier requires at least one target-form mention after source form was removed', () => {
  const { normalizeFormArtifact, verifyFormFactor } = api();
  const formFactor = normalizeFormArtifact({
    sourceProductForms: ['capsules'],
    targetProductForm: 'gel',
    targetProductFormVariants: ['gel', 'gels'],
  }, 'гель');

  const missing = verifyFormFactor(
    { a: 'Use the product according to the supplied instructions.' },
    { formFactor },
    { offerForm: 'гель' },
  );
  assert.equal(missing.targetMissing, true);
  assert.equal(missing.targetMentions, 0);

  const present = verifyFormFactor(
    { a: 'Use the gel according to the supplied instructions.' },
    { formFactor },
    { offerForm: 'гель' },
  );
  assert.equal(present.targetMissing, false);
  assert.equal(present.targetMentions, 1);
});

test('QA resolves product-context residue and ignores unrelated lexical matches', async () => {
  const { normalizeFormArtifact, resolveFormFactorConsistency } = api();
  assert.equal(typeof resolveFormFactorConsistency, 'function');

  const brief = {
    formFactor: normalizeFormArtifact({
      sourceProductForms: ['cream'],
      targetProductForm: 'gel',
      targetProductFormVariants: ['gel'],
    }, 'гель'),
  };
  const units = [
    { gid: 'a', text: 'Apply the cream every morning.' },
    { gid: 'b', text: 'A cream-colored background.' },
  ];
  const translations = {
    a: 'Apply the cream every morning.',
    b: 'A cream-colored background.',
  };

  const report = await resolveFormFactorConsistency(
    units,
    translations,
    brief,
    { offerForm: 'гель' },
    async fragments => {
      assert.equal(fragments.length, 2);
      return {
        improved: { a: 'Use the gel according to the instructions.' },
        ignored: ['b'],
      };
    },
  );

  assert.equal(translations.a, 'Use the gel according to the instructions.');
  assert.equal(translations.b, 'A cream-colored background.');
  assert.equal(report.initialViolations, 2);
  assert.equal(report.corrected, 1);
  assert.equal(report.ignored, 1);
  assert.equal(report.unresolved, 0);
});

test('QA sends the complete fragment and rejects a repair that drops its protected tail', async () => {
  const { normalizeFormArtifact, resolveFormFactorConsistency } = api();
  const brief = {
    formFactor: normalizeFormArtifact({
      sourceProductForms: ['capsule'],
      targetProductForm: 'gel',
      targetProductFormVariants: ['gel'],
    }, 'гель'),
  };
  const tail = ' Z'.repeat(500) + ' {{order_id}} https://example.test/submit';
  const original = `Take one capsule.${tail}`;
  const translations = { a: original };
  let observedSource = '';
  let observedCurrent = '';

  const report = await resolveFormFactorConsistency(
    [{ gid: 'a', text: original, ctx: 'js string' }],
    translations,
    brief,
    { offerForm: 'гель' },
    async fragments => {
      observedSource = fragments[0].source;
      observedCurrent = fragments[0].current;
      return { improved: { a: 'Use the gel according to the supplied instructions.' }, ignored: [] };
    },
  );

  assert.equal(observedSource, original);
  assert.equal(observedCurrent, original);
  assert.equal(translations.a, original);
  assert.equal(report.corrected, 0);
  assert.equal(report.rejectedUnsafe, 1);
  assert.equal(report.unresolved, 1);
});

test('QA accepts a full safe repair while preserving placeholders, tags and URLs', async () => {
  const { safeApplyRepair } = api();
  const before = '<b>Take one capsule</b> {{order_id}} https://example.test/submit';
  const after = '<b>Use the gel according to the supplied instructions</b> {{order_id}} https://example.test/submit';

  assert.equal(safeApplyRepair(before, after).ok, true);
  assert.equal(safeApplyRepair(before, '<b>Use the gel</b>').ok, false);
});

test('safe repair preserves common landing and template placeholders', () => {
  const { safeApplyRepair } = api();
  const before = 'Use capsule :price [[customer_name]] __ORDER_ID__ <% locale %> [% campaign %]';
  const after = 'Use gel :price [[customer_name]] __ORDER_ID__ <% locale %> [% campaign %]';
  const broken = 'Use gel :price [[customer_name]] <% locale %>';

  assert.equal(safeApplyRepair(before, after).ok, true);
  assert.equal(safeApplyRepair(before, broken).ok, false);
});

test('raw-file verification catches hidden residue and keeps only a bounded excerpt', () => {
  const { normalizeFormArtifact, verifyRawFormFactorFiles } = api();
  const formFactor = normalizeFormArtifact({
    sourceProductForms: ['capsules'],
    targetProductForm: 'gel',
    targetProductFormVariants: ['gel'],
  }, 'гель');
  const raw = '<main>Use the gel.</main>' + 'x'.repeat(2000) +
    '<input type="hidden" value="capsules">' + 'y'.repeat(2000);

  const result = verifyRawFormFactorFiles(
    { 'index.html': raw },
    { formFactor },
    { offerForm: 'гель' },
  );
  assert.equal(result.violations.length, 1);
  assert.equal(result.violations[0].id, 'index.html');
  assert.ok(result.violations[0].text.length <= 260);
  assert.ok(result.violations[0].offset > 1000);
});

test('independent postflight scan reopens residue that an earlier model ignored', () => {
  const { mergePostflightFormReport } = api();
  const earlier = {
    enabled: true,
    target: 'gel',
    checked: 2,
    corrected: 1,
    ignored: 1,
    unresolved: 0,
    unresolvedItems: [],
  };
  const finalScan = {
    enabled: true,
    checked: 2,
    violations: [{ id: 'index.html#1', matches: ['cream'], text: 'A cream-colored background.' }],
  };

  const merged = mergePostflightFormReport(earlier, finalScan, { corrected: 0, structureRejected: 0 });
  assert.equal(merged.unresolved, 1);
  assert.equal(merged.postflightChecked, 2);
  assert.equal(merged.postflightViolations, 1);
  assert.deepEqual(merged.unresolvedItems, finalScan.violations);
});

test('pre-scan recognizes common product-form words in otherwise non-translatable files', () => {
  const { hasFormFactorSignal } = api();
  assert.equal(typeof hasFormFactorSignal, 'function');
  assert.equal(hasFormFactorSignal('const productForm = "capsules";'), true);
  assert.equal(hasFormFactorSignal('window.kind = "свечи";'), true);
  assert.equal(hasFormFactorSignal('body { display:block; color:cream; }'), false);
});

test('unresolved form-factor contradictions cannot receive a clean sign-off', () => {
  const { enforceFormFactorSignoff } = api();
  assert.equal(typeof enforceFormFactorSignoff, 'function');

  const clean = enforceFormFactorSignoff(
    { verdict: 'ok', message: 'Ready' },
    { enabled: true, unresolved: 0 },
  );
  assert.equal(clean.verdict, 'ok');

  const blocked = enforceFormFactorSignoff(
    { verdict: 'ok', message: 'Ready' },
    { enabled: true, target: 'gel', unresolved: 2 },
  );
  assert.equal(blocked.verdict, 'review');
  assert.match(blocked.message, /2/);
  assert.match(blocked.message, /gel/i);

  const imageBlocked = enforceFormFactorSignoff(
    { verdict: 'ok', message: 'Ready' },
    { enabled: true, target: 'gel', unresolved: 0, imageUnverified: 2 },
  );
  assert.equal(imageBlocked.verdict, 'review');
  assert.match(imageBlocked.message, /изображ|image/i);
});
