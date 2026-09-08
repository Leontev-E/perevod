'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
// Settings live in DATA_DIR; every test file gets its own so parallel test
// processes never race on one settings.json.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'perevod-test-'));

const ai = require('../src/ai');
const agent = require('../src/agents/verticalAgent');

const params = { verticalChange: true, verticalFrom: 'суставы', verticalTo: 'гипертония', verticalNotes: '' };

function withAi(overrides, run) {
  const saved = {};
  for (const k of Object.keys(overrides)) { saved[k] = ai[k]; ai[k] = overrides[k]; }
  return Promise.resolve().then(run).finally(() => Object.assign(ai, saved));
}

test('a usable brief needs a target and either a concept map or benefits', () => {
  assert.equal(agent.normalizeBrief(null, params), null);
  assert.equal(agent.normalizeBrief({ newVertical: 'x' }, params), null);
  const b = agent.normalizeBrief({
    oldVertical: 'боли в суставах', newVertical: 'гипертония', sourceLanguage: 'Russian',
    conceptMap: [{ from: 'боль в суставах', to: 'скачки давления' }, { from: 'хрящ', to: 'сосуды' }, { from: 'ревматолог', to: 'кардиолог' }, { from: 'same', to: 'SAME' }],
    oldTerms: ['Сустав', 'артрит', 'ar', 'сустав'], keyBenefits: ['нормализует давление'], cautions: [],
  }, params);
  assert.equal(b.conceptMap.length, 3);
  assert.deepEqual(b.oldTerms, ['сустав', 'артрит']);
  assert.equal(b.sourceLanguage, 'Russian');
});

test('units are rewritten through the tool, validated, and old-topic residue gets one repair pass', async () => {
  const brief = {
    oldVertical: 'боли в суставах', newVertical: 'гипертония', sourceLanguage: 'Russian', productSummary: 'капсулы',
    conceptMap: [{ from: 'сустав', to: 'сосуды' }], oldTerms: ['сустав', 'артрит'], newTerms: ['давлен'], keyBenefits: ['снижает давление'],
    expertSpecialty: 'кардиолог', testimonialOutcomes: [], cautions: [],
  };
  const units = [
    { gid: 'g1', text: 'Суставы перестают болеть за {days} дней', ctx: 'h1', sec: 1 },
    { gid: 'g2', text: 'Заказать', ctx: 'button', sec: 1 },
    { gid: 'g3', text: 'Мария, 58 лет: артрит отступил', ctx: 'p', sec: 2 },
    { gid: 'g4', text: 'Суставы перестают болеть за {days} дней', ctx: 'h2', sec: 2 }, // duplicate -> TM
    { gid: 'g5', text: '-50%', ctx: 'span', sec: 2 },
  ];
  const calls = [];
  await withAi({
    useCloserouter: () => true,
    creditsExhausted: () => false,
    toolCall: async ({ user, toolName }) => {
      calls.push(toolName);
      const ids = [...user.matchAll(/"id":"([^"]+)"/g)].map(m => m[1]);
      const rewrites = ids.map(id => {
        if (id === 'g1') return { id, action: 'rewrite', text: 'Давление приходит в норму за {days} дней' };
        if (id === 'g2') return { id, action: 'keep', text: '' };
        // First pass leaves the old topic in g3; the repair pass fixes it.
        if (id === 'g3') return { id, action: 'rewrite', text: calls.length >= 2 ? 'Мария, 58 лет: давление пришло в норму' : 'Мария, 58 лет: артрит и давление' };
        return { id, action: 'keep', text: '' };
      });
      return { obj: { rewrites } };
    },
  }, async () => {
    const { map, report } = await agent.adaptUnits(units, params, brief, () => {});
    assert.equal(map.g1, 'Давление приходит в норму за {days} дней');
    assert.equal(map.g4, map.g1, 'translation memory fans the rewrite out to the duplicate');
    assert.equal(map.g5, undefined, 'a discount value is never rewritten');
    assert.equal(map.g3, 'Мария, 58 лет: давление пришло в норму');
    assert.equal(report.eligible, 3);
    assert.equal(report.residueFound, 1);
    assert.equal(report.residueRepaired, 1);
    assert.equal(report.unresolved, 0);
    assert.equal(report.changedUnits, 3);
  });
});

test('without a brief the adaptation is reported as unavailable, never silently skipped', async () => {
  const { map, report } = await agent.adaptUnits([{ gid: 'a', text: 'x y' }], params, null);
  assert.deepEqual(map, {});
  assert.equal(report.enabled, true);
  assert.equal(report.unavailable, true);
  const off = await agent.adaptUnits([{ gid: 'a', text: 'x y' }], { verticalChange: false }, null);
  assert.equal(off.report.enabled, false);
});

test('the rewrite system prompt carries the brief, the language and the invariants', () => {
  const sys = agent.rewriteSystem({ oldVertical: 'суставы', newVertical: 'гипертония', sourceLanguage: 'Russian', conceptMap: [], oldTerms: ['сустав'], keyBenefits: [] }, params);
  assert.match(sys, /гипертония/);
  assert.match(sys, /Russian/);
  assert.match(sys, /ALL prices, discounts/);
  assert.match(sys, /KIEPHP<n>ENDK/);
  assert.match(sys, /"doNotUse":\["сустав"\]/);
});

test('a topic-carrying brand is renamed in the fragments the model kept, too', async () => {
  const brief = {
    oldVertical: 'боли в суставах', newVertical: 'варикоз', sourceLanguage: 'Russian', productSummary: 'спрей',
    conceptMap: [{ from: 'сустав', to: 'вена' }], oldTerms: ['сустав'], newTerms: ['вен'], keyBenefits: ['снимает тяжесть в ногах'],
    expertSpecialty: 'флеболог', testimonialOutcomes: [], cautions: [],
    newOfferName: 'Здоровье вен', oldOfferNames: ['Здоровье суставов'],
  };
  const units = [
    { gid: 'g1', text: 'Крем «Здоровье суставов» от боли', ctx: 'h1', sec: 1 },
    { gid: 'g2', text: '«Здоровье суставов» — скидка 50%', ctx: 'title', sec: 1 },
  ];
  await withAi({
    useCloserouter: () => true,
    creditsExhausted: () => false,
    // The model rewrites the first fragment and keeps the title untouched.
    toolCall: async ({ user }) => {
      const ids = [...user.matchAll(/"id":"([^"]+)"/g)].map(m => m[1]);
      return { obj: { rewrites: ids.map(id => (id === 'g1'
        ? { id, action: 'rewrite', text: 'Спрей «Здоровье вен» от варикоза' }
        : { id, action: 'keep', text: '' })) } };
    },
  }, async () => {
    const { map, report } = await agent.adaptUnits(units, params, brief, () => {});
    assert.equal(map.g1, 'Спрей «Здоровье вен» от варикоза');
    assert.equal(map.g2, '«Здоровье вен» — скидка 50%', 'the kept fragment still gets the new brand');
    assert.deepEqual(report.renamedOffer, { from: ['Здоровье суставов'], to: 'Здоровье вен', hits: 1 });
  });
});

test('the brief asks for a new name only when the current one carries the topic', () => {
  const withNames = agent.briefPrompt(['x'], params, { offerNames: ['Здоровье суставов'] });
  assert.match(withNames, /newOfferName/);
  assert.match(withNames, /Здоровье суставов/);
  assert.match(withNames, /topic-neutral, return an empty newOfferName/);

  const renaming = agent.rewriteSystem({ ...{ oldVertical: 'a', newVertical: 'b', sourceLanguage: 'Russian', conceptMap: [], oldTerms: [], keyBenefits: [] }, newOfferName: 'Здоровье вен', oldOfferNames: ['Здоровье суставов'] }, params);
  assert.match(renaming, /renamed to "Здоровье вен"/);
  const keeping = agent.rewriteSystem({ oldVertical: 'a', newVertical: 'b', sourceLanguage: 'Russian', conceptMap: [], oldTerms: [], keyBenefits: [] }, params);
  assert.match(keeping, /the brand stays exactly as it is/);
});
