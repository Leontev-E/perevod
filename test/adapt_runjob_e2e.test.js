'use strict';

// End-to-end "Смена оффера" with a new name and a photo of the new product, on
// scripted model answers: the product shot becomes the photo, the review photo
// gets the new package composited in, a banner whose words are already right
// is left byte for byte, and the old name is gone from the copy.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'perevod-adapt-e2e-'));
for (const v of ['KIE_API_KEY', 'KIE_API_KEY_BACKUP', 'CLOSEROUTER_API_KEY', 'CLOSEROUTER_API_KEY_BACKUP']) delete process.env[v];

const AdmZip = require('adm-zip');
const sharp = require('sharp');
const jobs = require('../src/jobs');
const ai = require('../src/ai');
const adapt = require('../src/adaptPipeline');
const { parseAdaptParams } = require('../src/adaptParams');
const { normalizeOfferPhotos, writeOfferPhotos } = require('../src/offerPhotos');

const LANDING = '<!doctype html><html><head><title>Cardiotensive - hivatalos oldal</title></head><body>' +
  '<h1>CARDIOTENSIVE: egészséges szív</h1>' +
  '<p>A Cardiotensive segít a szívnek egy hónap alatt, természetes összetevőkkel.</p>' +
  '<img src="img/product.png" alt="Cardiotensive">' +
  '<img src="img/sale.png" alt="Akció">' +
  '<div class="comments"><div class="item"><img src="img/review1.jpg"><span class="name">Anna</span>' +
  '<p>A Cardiotensive-et szedtem egy hónapig, sokkal jobban vagyok.</p></div></div>' +
  '<form><input name="phone" placeholder="Telefonszám"><button>Megrendelem</button></form></body></html>';

const solid = (width, height, background, fmt = 'png') => {
  const img = sharp({ create: { width, height, channels: 3, background } });
  return (fmt === 'jpeg' ? img.jpeg() : img.png()).toBuffer();
};
async function dominant(buf) {
  const { channels } = await sharp(buf).stats();
  const [r, g, b] = channels.map(c => c.mean);
  if (b > r + 60 && b > g + 60) return 'blue';
  if (g > r + 60 && g > b + 60) return 'green';
  if (r > g + 60 && r > b + 60) return 'red';
  return 'other';
}

// What the vision model "sees", told apart by the picture's size.
const ANALYSIS = {
  300: { category: 'product_hero', hasText: true, textItems: ['CARDIOTENSIVE'], brandOnImage: true, brandTexts: ['CARDIOTENSIVE'], mediaLabels: [], productVisible: true, note: 'pack shot' },
  600: { category: 'text_graphic', hasText: true, textItems: ['Akció -50%', 'Rendelje meg most'], brandOnImage: false, brandTexts: [], mediaLabels: [], productVisible: false, note: 'sale banner' },
  400: { category: 'lifestyle', hasText: true, textItems: ['Cardiotensive'], brandOnImage: true, brandTexts: ['Cardiotensive'], mediaLabels: [], productVisible: true, note: 'woman holding the box' },
};

test('a new name and a photo of the new offer go through the whole adapt job', { concurrency: false }, async () => {
  const names = ['checkBudget', 'checkImageBudget', 'orchestrateJson', 'visionJson', 'claudeToolJson', 'toolCall', 'gptToolJson',
    'uploadBase64', 'createImageTask', 'pollImageTask', 'downloadBuffer', 'editImageFallback', 'useCloserouter', 'claudeLikelyDown'];
  const restore = Object.fromEntries(names.map(n => [n, ai[n]]));
  const prompts = [];
  const green = await solid(400, 300, { r: 20, g: 200, b: 30 }, 'jpeg');
  Object.assign(ai, {
    checkBudget: async () => ({ ok: true, balance: 10 }),
    checkImageBudget: async () => ({ ok: true, balance: 10 }),
    useCloserouter: () => true,
    claudeLikelyDown: () => false,
    orchestrateJson: async () => ({ obj: { language: 'Hungarian', country: 'Hungary', offerNames: ['Cardiotensive'], productSummary: 'Szívre ható étrend-kiegészítő.' }, via: 'scripted' }),
    visionJson: async ({ images, imageBase64 }) => {
      if (images) return { obj: { samePeople: true, sameScene: true, textInTargetLanguage: true, brandCorrect: true, garbledText: false, issues: [] } };
      const { width } = await sharp(Buffer.from(imageBase64, 'base64')).metadata();
      return { obj: ANALYSIS[width] };
    },
    claudeToolJson: async () => { throw new Error('not expected'); },
    toolCall: async () => { throw new Error('not expected'); },
    gptToolJson: async () => { throw new Error('not expected'); },
    uploadBase64: async (buf, name) => `https://files.test/${name}`,
    createImageTask: async ({ prompt, inputUrls }) => { prompts.push({ prompt, inputUrls }); return 'task-' + prompts.length; },
    pollImageTask: async () => ({ urls: ['https://files.test/result.jpg'], credits: 1 }),
    downloadBuffer: async () => green,
    editImageFallback: async () => { throw new Error('no fallback in tests'); },
  });
  try {
    const photos = await normalizeOfferPhotos([{ buffer: await solid(500, 500, { r: 10, g: 40, b: 230 }), originalname: 'normoton.png' }]);
    const job = jobs.createJob({ ...parseAdaptParams({ newOfferName: 'Normoton', adaptImages: 'on' }, { offerPhotos: photos.length }), sourceName: 'hu.zip' });
    const dir = jobs.jobDir(job.id);
    const sale = await solid(600, 200, { r: 250, g: 220, b: 0 });
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from(LANDING, 'utf8'));
    zip.addFile('img/product.png', await solid(300, 300, { r: 230, g: 20, b: 20 }));
    zip.addFile('img/sale.png', sale);
    zip.addFile('img/review1.jpg', await solid(400, 300, { r: 128, g: 128, b: 128 }, 'jpeg'));
    zip.writeZip(path.join(dir, 'upload.zip'));
    writeOfferPhotos(dir, photos);

    await adapt.runJob(jobs.getJob(job.id));

    const done = jobs.getJob(job.id);
    const errors = (done.events || []).filter(e => e.type === 'error');
    assert.deepEqual(errors, [], JSON.stringify(errors));
    assert.notEqual(done.status, 'error');
    const out = new AdmZip(path.join(dir, 'result.zip'));
    const file = (name) => out.getEntries().find(e => e.entryName.endsWith(name)).getData();

    const html = file('index.html').toString('utf8');
    assert.doesNotMatch(html, /cardiotensive/i, 'the old name is gone from the copy');
    assert.match(html, /<title>Normoton - hivatalos oldal<\/title>/);
    assert.match(html, /NORMOTON: egészséges szív/, 'a name in capitals stays in capitals');
    assert.match(html, /A Normoton-et szedtem/);

    assert.equal(await dominant(file('img/product.png')), 'blue', 'the product shot is the new offer photo');
    assert.equal(await dominant(file('img/review1.jpg')), 'green', 'the review photo got the new package composited in');
    assert.ok(file('img/sale.png').equals(sale), 'a banner whose words are already right is left byte for byte');

    assert.equal(prompts.length, 1, 'one image edit: the composite');
    assert.match(prompts[0].prompt, /Replace the product\/package shown in the FIRST image/);
    assert.match(prompts[0].prompt, /"Normoton"/);
    assert.match(prompts[0].prompt, /Keep every other visible word exactly as it is/);
    assert.doesNotMatch(prompts[0].prompt, /Translate|Any other visible text must be in/);
    assert.equal(prompts[0].inputUrls.length, 2, 'the scene and the offer photo');

    const report = done.result.report;
    assert.equal(report.rename.residue, 0);
    assert.deepEqual(report.rename.from, ['Cardiotensive']);
    assert.equal(report.imagesSummary.replaced, 1);
    assert.equal(report.imagesSummary.edited, 2);
    assert.equal(report.imagesSummary.left, 1);
    assert.doesNotMatch(done.result.signoff.message, /Название:|Нужно проверить картинки/);
    assert.match(done.result.signoff.message, /название заменено, товар на картинках заменён на фото оффера/);
    assert.ok(fs.existsSync(path.join(dir, 'originals', 'img', 'product.png')), 'the original is kept for the before/after view');
  } finally {
    Object.assign(ai, restore);
  }
});
