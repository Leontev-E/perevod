'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'perevod-test-'));

const { parseAdaptParams } = require('../src/adaptParams');
const adapt = require('../src/adaptPipeline');
const ai = require('../src/ai');
const ui = require('../src/ui');

test('an adaptation must request at least one real change', () => {
  assert.throws(() => parseAdaptParams({}), /хотя бы одно/i);
  assert.throws(() => parseAdaptParams({ verticalToggle: 'on' }), /хотя бы одно/i, 'a bare toggle without a target is not a change');

  const both = parseAdaptParams({ verticalToggle: 'on', verticalFrom: ' суставы ', verticalTo: ' гипертония ', offerForm: '  капсулы  ' });
  assert.equal(both.operation, 'adapt');
  assert.equal(both.verticalTo, 'гипертония');
  assert.equal(both.offerForm, 'капсулы');

  const formOnly = parseAdaptParams({ offerForm: 'гель' });
  assert.equal(formOnly.verticalChange, false);
  assert.equal(formOnly.offerForm, 'гель');

  const verticalOnly = parseAdaptParams({ verticalToggle: 'on', verticalTo: 'диабет' });
  assert.equal(verticalOnly.offerForm, '');
  assert.equal(verticalOnly.verticalChange, true);
});

test('the scan collects addressable units per file and skips protected ones', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'perevod-adapt-'));
  fs.writeFileSync(path.join(root, 'index.html'), '<html><body><h1>Крем от боли в суставах</h1><p>Помогает за 3 дня.</p></body></html>');
  fs.writeFileSync(path.join(root, 'api.php'), '<?php echo "leave me"; ?>');
  fs.writeFileSync(path.join(root, 'logo.png'), 'not an image but not text either');
  try {
    const scan = adapt.scanSite(root);
    assert.equal(scan.perFile.length, 1);
    assert.equal(scan.perFile[0].relpath, 'index.html');
    assert.ok(scan.units.length >= 2);
    assert.ok(scan.units.every(u => u.gid && u.relpath === 'index.html'));
    assert.equal(scan.excluded, 1, 'api.php is protected');
    assert.ok(scan.units.some(u => /суставах/.test(u.text)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a rewrite is written only when it survives the structure gate', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'perevod-adapt-'));
  const backup = path.join(root, '_backup');
  fs.mkdirSync(backup, { recursive: true });
  const file = path.join(root, 'index.html');
  const original = '<html><body><h1>Крем от боли в суставах</h1></body></html>';
  fs.writeFileSync(file, original);
  try {
    const scan = adapt.scanSite(root);
    const pf = scan.perFile[0];
    const unit = pf.units.find(u => /суставах/.test(u.text));

    const map = {};
    for (const u of pf.units) map[u.gid] = u.text;
    map[unit.gid] = 'Капсулы от повышенного давления';
    const rec = adapt.applyFile(pf, map, backup);
    assert.equal(rec.rolledBack, false);
    assert.equal(rec.changed, 1);
    assert.match(fs.readFileSync(file, 'utf8'), /Капсулы от повышенного давления/);
    assert.match(fs.readFileSync(path.join(backup, 'index.html'), 'utf8'), /суставах/, 'the original is backed up');

    // A processor whose output moves the DOM skeleton is refused outright.
    const hostile = {
      ...pf,
      originalText: original,
      processor: { apply: () => ({ content: '<html><body><h1>x</h1><div>injected</div></body></html>', failures: [] }) },
    };
    fs.writeFileSync(file, original);
    const refused = adapt.applyFile(hostile, map, backup);
    assert.equal(refused.rolledBack, true);
    assert.equal(refused.structureOk, false);
    assert.equal(fs.readFileSync(file, 'utf8'), original, 'the file on disk is untouched');

    // So is a rebuild that reports failures.
    const broken = { ...pf, processor: { apply: () => ({ content: 'whatever', failures: ['js-rebuild-failed'] }) } };
    const rejected = adapt.applyFile(broken, map, backup);
    assert.equal(rejected.rolledBack, true);
    assert.match(rejected.error, /rebuild/);
    assert.equal(fs.readFileSync(file, 'utf8'), original);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('page context is detected from the copy, and a silent model never breaks the job', async () => {
  const saved = ai.orchestrateJson;
  try {
    ai.orchestrateJson = async ({ input }) => {
      assert.match(input, /Крем/);
      return { obj: { language: 'Russian', country: 'Russia', offerNames: ['Здоровье суставов', 'x'], productSummary: 'Крем от боли в суставах.' }, via: 'test' };
    };
    const ctx = await adapt.detectPageContext(['Крем «Здоровье суставов» от боли'], 'job');
    assert.equal(ctx.language, 'Russian');
    assert.deepEqual(ctx.offerNames, ['Здоровье суставов'], 'names shorter than 3 chars are dropped');
    assert.match(ctx.productSummary, /суставах/);

    ai.orchestrateJson = async () => ({ obj: null, via: 'none' });
    const empty = await adapt.detectPageContext(['x'], 'job');
    assert.deepEqual(empty, { language: '', country: '', offerNames: [], productSummary: '' });
  } finally {
    ai.orchestrateJson = saved;
  }
});

test('the sign-off refuses to call a no-op or a rolled-back archive clean', () => {
  const ok = adapt.evaluateSignoff({ report: { files: [{ rolledBack: false }], changedUnits: 12 }, render: { verdict: 'ok' } });
  assert.equal(ok.verdict, 'ok');

  const nothing = adapt.evaluateSignoff({ report: { files: [], changedUnits: 0 }, render: { verdict: 'ok' } });
  assert.equal(nothing.verdict, 'review');
  assert.match(nothing.message, /ни один фрагмент/i);

  const rolled = adapt.evaluateSignoff({ report: { files: [{ rolledBack: true }], changedUnits: 5 }, render: { verdict: 'ok' } });
  assert.equal(rolled.verdict, 'review');

  const regressed = adapt.evaluateSignoff({ report: { files: [], changedUnits: 5 }, render: { verdict: 'regression' } });
  assert.equal(regressed.verdict, 'review');
  // A skipped browser check is not a failure — it is just unavailable.
  assert.equal(adapt.evaluateSignoff({ report: { files: [], changedUnits: 5 }, render: { verdict: 'skipped' } }).verdict, 'ok');
});

test('the adaptation never touches prices, discounts, geo forms or copy length', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'adaptPipeline.js'), 'utf8');
  for (const forbidden of ['priceConsistency', 'applyDiscount', 'geoforms', 'textAgent', 'shortenAgent']) {
    assert.doesNotMatch(source, new RegExp(forbidden), `an "adapt" job must not run ${forbidden}`);
  }
  // Images ARE adapted here, by the translator's own image stage (offer photo,
  // composites, per-edit quality control): a picture of the old topic or the
  // old product contradicts the copy.
  assert.match(source, /shared\.processImages\(/);
  assert.match(source, /imageAgent\.enforceImageSignoff/);
  // ...and once they are edited they leave the byte-for-byte contract, which
  // must still cover the backend files.
  assert.match(source, /integritySnapshot\(siteRoot, \{ includeImages: !withImages \}\)/);
  // What it must do: both passes, both postflight scans, and the integrity check.
  assert.match(source, /verticalAgent\.adaptUnits/);
  assert.match(source, /resolveFormFactorConsistency/);
  assert.match(source, /scanVerticalResidue/);
  assert.match(source, /verifyRawFormFactorFiles/);
  assert.match(source, /verifyIntegrity/);
});

test('the third service is wired into the UI and the server', () => {
  for (const html of [ui.uploadPage({ hasKey: true }), ui.shortenPage({ hasKey: true }), ui.adaptPage({ hasKey: true })]) {
    assert.match(html, /href="\/adapt"[^>]*>[^<]*Смена оффера/);
  }
  const page = ui.adaptPage({ hasKey: true });
  assert.match(page, /action="\/adapt-upload"/);
  assert.match(page, /name="archive"/);
  assert.match(page, /name="verticalToggle"/);
  assert.match(page, /name="verticalTo"/);
  assert.match(page, /name="offerForm"/);
  assert.match(page, /name="adaptImages"[^>]*checked/);
  assert.match(page, /Ничего не переводим и не сокращаем/);
  assert.doesNotMatch(page, /name="targetWords"|name="newPrice"|name="country"/, 'no translation or shortening controls belong here');

  const job = ui.jobPage({ id: 'a1', status: 'running', params: { operation: 'adapt', offerForm: 'капсулы', verticalChange: true, verticalFrom: 'суставы', verticalTo: 'гипертония' } });
  assert.match(job, /Смена оффера/);
  assert.match(job, /Вертикаль: суставы → гипертония/);
  assert.match(job, /Форм-фактор: капсулы/);
  assert.match(job, /IS_ADAPT/);

  const server = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  assert.match(server, /app\.get\('\/adapt'/);
  assert.match(server, /app\.post\('\/adapt-upload'/);
  assert.match(server, /adaptPipeline\.runJob/);
  assert.match(server, /parseAdaptParams/);
  assert.match(server, /adapt: '_adapted\.zip'/);
});
