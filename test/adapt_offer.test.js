'use strict';

// "Смена оффера" with a new product name and photos of the new offer: the
// form, the parameters, the rename, which pictures are touched and how.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'perevod-adapt-offer-'));

const sharp = require('sharp');
const { parseAdaptParams } = require('../src/adaptParams');
const { renameOffer, scanOfferNameResidue } = require('../src/vertical');
const { normalizeOfferPhotos, writeOfferPhotos } = require('../src/offerPhotos');
const adapt = require('../src/adaptPipeline');
const pipeline = require('../src/pipeline');
const imageAgent = require('../src/agents/imageAgent');
const ui = require('../src/ui');

test('a new name or photos alone are a real change; photos switch the image stage on', () => {
  assert.throws(() => parseAdaptParams({}), /хотя бы одно/i);
  const named = parseAdaptParams({ newOfferName: '  Normoton  ' });
  assert.equal(named.newOfferName, 'Normoton');
  assert.equal(named.adaptImages, false, 'the checkbox was not ticked');
  const photos = parseAdaptParams({}, { offerPhotos: 2 });
  assert.equal(photos.offerPhotos, 2);
  assert.equal(photos.adaptImages, true, 'photos only ever land on pictures');
  assert.equal(parseAdaptParams({ offerForm: 'гель' }).newOfferName, '');
});

test('the rename keeps capitals and a case ending, and leaves what it cannot inflect for the check', () => {
  const units = [
    { gid: '1', text: 'КАРДИОТЕНСИВ: здоровое сердце' },
    { gid: '2', text: 'Закажите Кардиотенсива сегодня' },
    { gid: '3', text: 'A Cardiotensive-et szedtem' },
    { gid: '4', text: 'Cardiotensivet vettem' },
    { gid: '5', text: 'Az Artrosis nem a termék, az Artro igen' },
  ];
  const map = {};
  const r = renameOffer(map, units, ['Кардиотенсив', 'Cardiotensive', 'Artro'], 'Нормотон');
  assert.equal(map['1'], 'НОРМОТОН: здоровое сердце');
  assert.equal(map['2'], 'Закажите Нормотона сегодня');
  assert.equal(map['3'], 'A Нормотон-et szedtem');
  assert.equal(map['4'], undefined, 'a vowel-final name is not glued to its ending');
  assert.equal(map['5'], 'Az Artrosis nem a termék, az Нормотон igen', 'a short name is only ever a whole word');
  assert.equal(r.hits, 4);

  const residue = scanOfferNameResidue(units.map(u => map[u.gid] || u.text), ['Кардиотенсив', 'Cardiotensive', 'Artro'], 'Нормотон');
  assert.equal(residue.residue, 1);
  assert.equal(residue.hits[0].found, 'Cardiotensivet');
});

test('an adapt job re-renders a picture only for the words that name the old offer', () => {
  const params = { operation: 'adapt', newOfferName: 'Normoton', offerName: 'Normoton', offerForm: '' };
  const brief = { sourceOfferNames: ['Cardiotensive'] };
  assert.equal(pipeline.adaptWordsReason({ brandOnImage: true, textItems: ['CARDIOTENSIVE'] }, params, brief), 'brand');
  assert.equal(pipeline.adaptWordsReason({ brandOnImage: false, textItems: ['Akció -50%', 'Rendelje meg most'] }, params, brief), '', 'plain copy already in the page language stays');
  assert.equal(pipeline.adaptWordsReason({ brandOnImage: true, textItems: ['Cardiotensive'] }, { ...params, newOfferName: '', offerName: 'Cardiotensive' }, brief), '', 'no rename, no brand edit');
  assert.equal(pipeline.adaptWordsReason({ textItems: ['Крем для суставов'] }, { ...params, newOfferName: '', offerForm: 'капсулы' }, brief), 'form');
  assert.equal(pipeline.adaptWordsReason({ textItems: ['Капсулы Normoton'] }, { ...params, newOfferName: '', offerForm: 'капсулы' }, brief), '', 'the requested form is already there');
  assert.equal(pipeline.adaptWordsReason({ textItems: ['Боль в суставах уходит'] }, { ...params, newOfferName: '' }, { ...brief, vertical: { oldTerms: ['сустав'], newTerms: ['давлен'] } }), 'topic');
});

test('image instructions in an adapt job never translate, and keep the name unless a new one was given', () => {
  const params = { operation: 'adapt', newOfferName: 'Normoton', offerName: 'Normoton', language: 'Hungarian', country: 'Hungary' };
  const brief = { sourceOfferNames: ['Cardiotensive'] };
  const analysis = { category: 'text_graphic', brandOnImage: true, brandTexts: ['CARDIOTENSIVE'], textItems: ['CARDIOTENSIVE', 'Akció'] };
  const text = imageAgent.adaptTextInstruction(analysis, params, brief, '', '', '', {});
  assert.doesNotMatch(text, /Translate every|into Hungarian/);
  assert.match(text, /never translate or rephrase it/);
  assert.match(text, /stays in Hungarian/);
  assert.match(text, /"CARDIOTENSIVE".*become "Normoton"/);

  const kept = { ...params, newOfferName: '', offerName: 'Cardiotensive' };
  assert.equal(imageAgent.offerRenamed(kept, brief), false);
  assert.match(imageAgent.brandLine(analysis, kept, brief), /Keep the product name on the image exactly as it is/);
  assert.match(imageAgent.editIntent('composite', analysis, kept, brief), /its own name as printed on it/);
  assert.match(imageAgent.editIntent('text', analysis, params, brief), /same language, the product name replaced with "Normoton"/);
  // The translator is untouched by all of this.
  const tr = { offerName: 'Normoton', language: 'Uzbek', country: 'UZ' };
  assert.match(imageAgent.brandLine(analysis, tr, brief), /replace it with "Normoton"/);
  assert.equal(imageAgent.isAdapting(tr), false);
});

test('a photo-only job is clean without text changes, and a rename that left the old name asks for a look', () => {
  const photoOnly = adapt.evaluateSignoff({ report: { files: [], changedUnits: 0, textChangeRequested: false, images: [{ changed: true }] }, render: { verdict: 'ok' } });
  assert.equal(photoOnly.verdict, 'ok');
  assert.match(photoOnly.message, /Фото нового оффера подставлены/);
  const nothing = adapt.evaluateSignoff({ report: { files: [], changedUnits: 0, textChangeRequested: false, images: [] }, render: { verdict: 'ok' } });
  assert.equal(nothing.verdict, 'review');

  const clean = adapt.enforceRenameSignoff({ verdict: 'ok', message: 'ok' }, { from: ['Cardiotensive'], to: 'Normoton', residue: 0 });
  assert.equal(clean.verdict, 'ok');
  const left = adapt.enforceRenameSignoff({ verdict: 'ok', message: '' }, { from: ['Cardiotensive'], to: 'Normoton', residue: 2, residueItems: [{ found: 'Cardiotensivet' }] });
  assert.equal(left.verdict, 'review');
  assert.match(left.message, /Cardiotensivet/);
  assert.equal(adapt.enforceRenameSignoff({ verdict: 'ok' }, { from: [], to: 'Normoton', residue: 0 }).verdict, 'review', 'an old name that was never found is not a clean rename');
});

test('offer photos are turned upright, capped and stored as PNG; an unreadable one is refused', async () => {
  const sideways = await sharp({ create: { width: 300, height: 100, channels: 3, background: { r: 0, g: 0, b: 255 } } })
    .jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const huge = await sharp({ create: { width: 5000, height: 2500, channels: 3, background: { r: 0, g: 255, b: 0 } } }).png().toBuffer();
  const out = await normalizeOfferPhotos([{ buffer: sideways, originalname: 'phone.jpg' }, { buffer: huge, originalname: 'big.png' }, { buffer: Buffer.alloc(0) }]);
  assert.equal(out.length, 2, 'an empty file field is ignored');
  const a = await sharp(out[0]).metadata();
  assert.deepEqual([a.format, a.width, a.height], ['png', 100, 300], 'the EXIF rotation is applied');
  const b = await sharp(out[1]).metadata();
  assert.deepEqual([b.width, b.height], [2048, 1024]);
  await assert.rejects(normalizeOfferPhotos([{ buffer: Buffer.from('not an image'), originalname: 'IMG_1.HEIC' }]), /IMG_1\.HEIC.*JPG, PNG или WebP/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perevod-offer-'));
  assert.equal(writeOfferPhotos(dir, out), 2);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'offer')).sort(), ['offer0.png', 'offer1.png']);
  assert.equal(pipeline.loadOfferPhotos(path.join(dir, 'offer')).length, 2);
});

test('the form asks for the new name and the photos, and the server takes both', () => {
  const page = ui.adaptPage({ hasKey: true });
  assert.match(page, /name="newOfferName"/);
  assert.match(page, /type="file" name="offerPhotos"[^>]*multiple/);
  assert.match(page, /Фото нового оффера/);
  assert.match(page, /новое название, фото оффера, новую вертикаль или новый форм-фактор/);
  assert.doesNotMatch(page, /Что не трогаем:[^<]*картинки/, 'pictures are adapted, so the promise not to touch them is gone');
  const form = page.slice(page.indexOf('Смена оффера без'), page.indexOf('</form>'));
  assert.doesNotMatch(form, /[—–]/, 'no long dashes in the copy');

  const job = ui.jobPage({ id: 'a2', status: 'running', params: { operation: 'adapt', newOfferName: 'Normoton', offerPhotos: 2, offerForm: '' } });
  assert.match(job, /Новое название: Normoton/);
  assert.match(job, /Фото оффера: 2/);

  const server = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  const route = server.slice(server.indexOf("const adaptUpload"), server.indexOf("app.get('/job/:id'"));
  assert.match(route, /upload\.fields\(\[\{ name: 'archive', maxCount: 1 \}, \{ name: 'offerPhotos', maxCount: MAX_PHOTOS \}\]\)/);
  assert.match(route, /normalizeOfferPhotos/);
  assert.match(route, /parseAdaptParams\(req\.body, \{ offerPhotos: photos\.length \}\)/);
  assert.match(route, /writeOfferPhotos\(jd, photos\)/);
  assert.match(server, /err instanceof multer\.MulterError/);
});

test('a promo mechanic listed as packaging is not an old-form residue', () => {
  const ff = require('../src/formfactor');
  const artifact = ff.normalizeFormArtifact({
    targetProductForm: 'cseppek', targetProductFormVariants: ['cseppek'], sourceProductForms: [],
    sourcePackagePhrases: ['melyik dobozban rejtőzik az 50%-os kedvezmény', 'egy doboz kapszula', 'Акция: крем за полцены'],
    sourceUsagePhrases: ['allergiás reakció után'],
  }, 'капли', { consensusConfirmed: true });
  assert.deepEqual(artifact.sourcePackagePhrases, ['egy doboz kapszula']);
  assert.deepEqual(artifact.sourceUsagePhrases, ['allergiás reakció után'], '"reakció" is not "akció"');
  const scan = ff.verifyRawFormFactorFiles({ 'index.html': '<div>Próbálja meg kitalálni, melyik dobozban rejtőzik az 50%-os kedvezmény.</div>' },
    { formFactor: { targetProductForm: 'cseppek', targetProductFormVariants: ['cseppek'], sourcePackagePhrases: ['melyik dobozban rejtőzik az 50%-os kedvezmény'] } },
    { offerForm: 'капли', language: 'Hungarian' });
  assert.equal(scan.violations.filter(v => !v.soft).length, 0, 'the discount game no longer flags a clean page');
});

test('a package phrase that names no form is listed, not a verdict; one that names the old form still is', () => {
  const ff = require('../src/formfactor');
  const brief = { formFactor: { targetProductForm: 'cseppek', targetProductFormVariants: ['cseppek'], sourcePackagePhrases: ['mindössze ennyi csomag maradt', 'egy doboz kapszula'] } };
  const params = { offerForm: 'капли', language: 'Hungarian' };
  const neutral = ff.verifyRawFormFactorFiles({ 'index.html': '<p>A kiemelt mennyiségből jelenleg még mindössze ennyi csomag maradt:</p>' }, brief, params);
  assert.equal(neutral.violations.length, 1);
  assert.equal(neutral.violations[0].soft, true, 'every form comes in a pack');
  const oldForm = ff.verifyRawFormFactorFiles({ 'index.html': '<p>Rendeljen egy doboz kapszula helyett kettőt.</p>' }, brief, params);
  assert.equal(oldForm.violations[0].soft, false, 'a pack of capsules on a drops page is residue');
});
