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
const fs = require('fs');
const path = require('path');

const kie = require('../src/ai');
const cfg = require('../src/config');
const textAgent = require('../src/agents/textAgent');

const params = {
  country: 'RO', language: 'Romanian', currency: 'RON', offerName: 'Venoxin',
  newPrice: '149', oldPrice: '298', discount: '50',
};
const brief = { localeRules: { countryNativeName: 'România', cityExamples: ['București'] }, sourceOfferNames: ['Fleboxin'] };
const units = [
  { gid: 'a', text: 'Cała Polska drży', ctx: '', kind: 'text' },
  { gid: 'b', text: 'Zamów teraz', ctx: '', kind: 'text' },
];

async function withMockedKie(run) {
  const saved = {
    claudeLikelyDown: kie.claudeLikelyDown,
    claudeToolJson: kie.claudeToolJson,
    claude: kie.claude,
    gptToolJson: kie.gptToolJson,
    gptJson: kie.gptJson,
    chatCompletion: kie.chatCompletion,
  };
  // Claude is unreachable in this scenario — that is the whole point of the tier.
  kie.claudeLikelyDown = () => true;
  kie.claudeToolJson = async () => { throw new Error('claude down'); };
  kie.claude = async () => { throw new Error('claude down'); };
  kie.chatCompletion = async () => { throw new Error('chat unsupported'); };
  try { return await run(); } finally { Object.assign(kie, saved); }
}

test('quality mode moves the main translation onto the strong GPT tier', async () => {
  const seen = [];
  await withMockedKie(async () => {
    kie.gptToolJson = async (args) => {
      seen.push(args);
      return { obj: { translations: { a: 'Toată România tremură', b: 'Comandă acum' } }, via: 'tool' };
    };
    kie.gptJson = async () => ({ obj: null });

    const quality = { ...params, qualityGptModel: 'gpt-5-6-sol', qualityEffort: 'high' };
    const { translations, missing } = await textAgent.translateUnits(units, quality, brief);

    assert.equal(missing.length, 0);
    assert.equal(translations.a, 'Toată România tremură');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].model, 'gpt-5-6-sol');
    assert.equal(seen[0].effort, 'high');
  });
});

test('without quality mode the tier stays on the default model and cheap effort', async () => {
  const seen = [];
  await withMockedKie(async () => {
    kie.gptToolJson = async (args) => {
      seen.push(args);
      return { obj: { translations: { a: 'x', b: 'y' } }, via: 'tool' };
    };
    kie.gptJson = async () => ({ obj: null });

    await textAgent.translateUnits(units, { ...params }, brief);

    assert.equal(seen.length, 1);
    assert.equal(seen[0].model, undefined);
    assert.equal(seen[0].effort, 'low');
  });
});

test('a tool-call failure still falls back to the plain JSON route', async () => {
  await withMockedKie(async () => {
    kie.gptToolJson = async () => { throw new Error('tool route unavailable'); };
    kie.gptJson = async () => ({ obj: { a: 'plain A', b: 'plain B' } });

    const { translations, missing } = await textAgent.translateUnits(units, { ...params }, brief);
    assert.equal(missing.length, 0);
    assert.equal(translations.a, 'plain A');
  });
});

test('quality mode can be switched on from the upload form', () => {
  const { parseUploadParams } = require('../src/uploadParams');
  assert.equal(parseUploadParams({ qualityMode: 'on' }).qualityMode, true);
  assert.equal(parseUploadParams({}).qualityMode, false);

  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui.js'), 'utf8');
  assert.match(ui, /name="qualityMode"/);
});

test('quality mode is wired end to end in the pipeline', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'pipeline.js'), 'utf8');
  assert.match(source, /qualityGptModel\s*=\s*cfg\.kie\.gptQualityModel/);
  assert.match(source, /qualityEffort\s*=\s*cfg\.kie\.gptQualityEffort/);
  // The user-facing log must not name models (house rule for pipeline steps).
  assert.doesNotMatch(source, /Режим качества: основной перевод на Opus/);
  assert.ok(cfg.kie.gptQualityModel, 'a GPT quality model must be configured while Claude is down');
});
