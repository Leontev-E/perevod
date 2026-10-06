'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const lexicon = require('../src/formLexicon');
const {
  formFamily,
  lexiconTargetForm,
  isFormArtifactCompatible,
  normalizeFormArtifact,
  deriveFormEvidence,
  verifyFormFactor,
} = require('../src/formfactor');

const UZ = { country: 'UZ', language: 'Uzbek', script: 'cyrillic', offerForm: 'капсулы' };

test('the lexicon recognizes form words beyond Russian and English', () => {
  assert.equal(formFamily('малҳам'), 'ointment');       // Uzbek (Cyrillic)
  assert.equal(formFamily('maść'), 'ointment');          // Polish
  assert.equal(formFamily('kenőcs'), 'ointment');        // Hungarian
  assert.equal(formFamily('капсулалар'), 'capsule');     // Uzbek plural
  assert.equal(formFamily('comprimate'), 'tablet');      // Romanian
  assert.equal(formFamily('czopki'), 'suppository');     // Polish
});

test('the requested form resolves to a canonical target term without a model call', () => {
  assert.equal(lexiconTargetForm(UZ), 'капсулалар');
  assert.equal(lexiconTargetForm({ language: 'Romanian', offerForm: 'капсулы' }), 'capsule');
  assert.equal(lexiconTargetForm({ language: 'Polish', offerForm: 'мазь' }), 'maść');
  // A language outside the table simply yields nothing; the model answer stands.
  assert.equal(lexiconTargetForm({ language: 'Zulu', offerForm: 'капсулы' }), '');
});

test('an analysis target of the OLD form is rejected instead of trusted', () => {
  // This is the exact payload that shipped an Uzbek landing as an ointment:
  // the buyer asked for capsules and the model answered with the source form.
  const raw = {
    sourceProductForms: ['maść'],
    targetProductForm: 'малҳам',
    targetProductFormVariants: ['малҳам'],
  };
  assert.equal(isFormArtifactCompatible(raw, 'капсулы'), false);

  const artifact = normalizeFormArtifact(raw, 'капсулы', { params: UZ });
  assert.equal(artifact.artifactMismatch, true);
  assert.equal(artifact.targetProductForm, 'капсулалар');
});

test('a target of the requested family is still accepted', () => {
  const raw = { targetProductForm: 'капсулалар', targetProductFormVariants: ['капсула'] };
  assert.equal(isFormArtifactCompatible(raw, 'капсулы'), true);
  assert.equal(normalizeFormArtifact(raw, 'капсулы', { params: UZ }).targetProductForm, 'капсулалар');
});

test('page evidence names the old form and how it reads in the target language', () => {
  const evidence = deriveFormEvidence([
    'Wmasuj maść w bolące miejsce.',
    'Maść działa od pierwszego użycia.',
  ], UZ);
  assert.ok(evidence.sourceProductForms.some(term => /ma[śs][ćc]/i.test(term)));
  assert.deepEqual(evidence.sourceFamilies, ['ointment']);
  assert.deepEqual(evidence.oldFormTargetVariants, ['малҳам']);
});

test('translated copy that still sells the old form is reported', () => {
  const formFactor = normalizeFormArtifact({
    sourceProductForms: ['maść'],
    oldFormTargetVariants: ['малҳам'],
    targetProductForm: 'капсулалар',
    targetProductFormVariants: ['капсулалар'],
  }, 'капсулы', { params: UZ });

  const result = verifyFormFactor({
    a: 'Бу малҳам бўғимларингиз учун мўъжизалар яратади.',
    b: 'Капсулаларни йўриқномага мувофиқ қабул қилинг.',
  }, { formFactor }, UZ);

  assert.deepEqual(result.violations.map(v => v.id), ['a']);
  assert.equal(result.violations[0].soft, false);
});

test('a rival form mentioned in passing is soft, not a failed job', () => {
  const formFactor = normalizeFormArtifact({
    targetProductForm: 'капсулалар',
    targetProductFormVariants: ['капсулалар'],
  }, 'капсулы', { params: UZ });

  const result = verifyFormFactor({
    a: 'Кремлар ва гелларга қараганда самаралироқ.',
  }, { formFactor }, UZ);

  assert.equal(result.violations.length, 1);
  assert.equal(result.violations[0].soft, true);
});

test('an ordinary verb that starts like a form word is not a form word', () => {
  // "kupić" (Polish: to buy) once matched the Hungarian suppository "kúp".
  assert.deepEqual(lexicon.familiesInText('Chcesz kupić maść?').map(h => h.family), ['ointment']);
  assert.equal(formFamily('kúpok'), 'suppository');
});

test('a form stem inside another word is not a match', () => {
  assert.deepEqual(lexicon.familiesInText('The product uses encapsulated technology.'), []);
  const hits = lexicon.familiesInText('Take two capsules daily.');
  assert.deepEqual(hits.map(h => h.term), ['capsules']);
});

test('words that only START like a form word are not form words (real landings)', () => {
  // Each of these was a hit on a real offer archive before 2026-09-23.
  const falseFriends = [
    'prosztata', 'prosztatitis', 'prosztatamirigy', // hu: prostate  (pl "prosz(ek)" powder)
    'tapasztalták',                                // hu: they experienced (tapasz = patch)
    'proszę', 'proszą',                            // pl: please / they ask
    'masculina', 'masculino', 'maschile',          // es/it: masculine (pl "maść")
    'kremzlė', 'kremzlių',                         // lt: cartilage (krem = cream)
    'geležiniu', 'zelżało',                        // lt: iron, pl: eased (gel, żel)
    'tasakaalustatud',                             // et: balanced (tasak = sachet)
    'мастопатия', 'маст',                          // mastopathy; uz: drunk
    'Кремер', 'Кремль', 'кремний', 'капкан', 'свечение',
  ];
  for (const word of falseFriends) {
    assert.deepEqual(lexicon.familiesInText(`x ${word} y`, { families: null }), [], word);
    assert.equal(formFamily(word), '', word);
  }
});

test('the real form words next to those false friends still count', () => {
  const cases = {
    tapasz: 'patch', tapaszok: 'patch', proszek: 'powder', proszku: 'powder',
    'maść': 'ointment', 'maści': 'ointment', 'maścią': 'ointment', 'мазі': 'ointment',
    'żel': 'gel', 'żele': 'gel', 'геллар': 'gel', 'кремлар': 'cream', 'kremlar': 'cream',
    tasak: 'sachet', 'капки': 'drops', 'свечи': 'suppository',
  };
  for (const [word, family] of Object.entries(cases)) assert.equal(formFamily(word), family, word);
});

test('the prostate page from job sjXPbZh7IJgY yields no form evidence', () => {
  const evidence = deriveFormEvidence([
    'Visszaáll a prosztata működése (ennek következtében a férfiaknak visszatér a potenciája).',
    'Pontosan a prosztatamirigy öregedése miatt alakul ki a krónikus prosztatitis.',
    'A prosztatitis elmúlik, ezt tapasztalták a betegek is.',
  ], UZ);
  assert.deepEqual(evidence.sourceProductForms, []);
  assert.deepEqual(evidence.sourceFamilies, []);
});

test('the target form counts when case endings are glued on (Uzbek)', () => {
  const formFactor = normalizeFormArtifact({
    sourceProductForms: ['kapszula'],
    targetProductForm: 'томчилар',
    targetProductFormVariants: ['томчилар'],
  }, 'капли', { params: { ...UZ, offerForm: 'капли' } });
  const result = verifyFormFactor({
    a: 'Neyrogrin томчиларини йўриқномага мувофиқ қабул қилинг.',
  }, { formFactor }, { ...UZ, offerForm: 'капли' });
  assert.equal(result.targetMentions, 1);
  assert.equal(result.targetMissing, false);
});
