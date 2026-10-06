'use strict';

// End-to-end run of the whole translation job on scripted model answers:
// brief, form factor, batches, editor pass, images (in parallel with the
// text), price pass, GEO postflight and the archive. Unit tests cannot catch a
// variable used outside the block that declares it or a promise that is never
// awaited; a full run does.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'perevod-tr-e2e-'));
for (const v of ['KIE_API_KEY', 'KIE_API_KEY_BACKUP', 'CLOSEROUTER_API_KEY', 'CLOSEROUTER_API_KEY_BACKUP']) delete process.env[v];

const AdmZip = require('adm-zip');
const sharp = require('sharp');
const jobs = require('../src/jobs');
const ai = require('../src/ai');
const pipeline = require('../src/pipeline');

const JQUERY = '/*! jQuery v2.1.3 | (c) 2005, 2014 jQuery Foundation, Inc. | jquery.org/license */\n' +
  '!function(a){var e="blur focus focusin focusout load resize scroll unload click".split(" ");' +
  'function g(b){throw new Error("Syntax error, unrecognized expression: "+b)}a.x=e;a.g=g}(window);\n';

function landing() {
  const paragraphs = Array.from({ length: 6 }, (_, i) =>
    `<p>A Cardiotensive ${i + 1}. bekezdése elmagyarázza, hogyan segít a készítmény Magyarország lakóinak egy hónap alatt.</p>`).join('\n');
  return '<!doctype html><html><head><title>Cardiotensive</title><script src="js/jquery.min.js"></script></head><body>' +
    '<h1>Cardiotensive: egészség egy hónap alatt</h1>' + paragraphs +
    '<img src="images/photo.png" alt="Termék">' +
    '<div id="comments"><div class="item"><span class="name">Georgina Balla</span><div class="pg">Egy hónap után sokkal jobban érzem magam, mindenkinek ajánlom.</div></div></div>' +
    '<s><span class="js_old_price price_old">22,800 HUF</span></s> <b class="new_price js_new_price price_main">11,400 HUF</b>' +
    '<form><input name="phone" placeholder="Telefonszám"><button>Megrendelem</button></form></body></html>';
}

// "Translate" by prefix: keeps every placeholder and number where it was.
function fakeTranslate(text) { return `UZ ${text}`; }
function payloadItems(content) {
  const text = typeof content === 'string' ? content : JSON.stringify(content);
  const start = text.indexOf('[{');
  if (start < 0) return [];
  try { return JSON.parse(text.slice(start)); } catch { return []; }
}
function answer(toolName, content) {
  switch (toolName) {
    case 'translations': {
      const out = {};
      for (const item of payloadItems(content)) if (item && item.id != null) out[item.id] = fakeTranslate(item.text);
      return { translations: out };
    }
    case 'translation': return { translation: fakeTranslate(typeof content === 'string' ? content : '') };
    case 'site_context': return {
      persons: [{ mentions: ['Georgina Balla'], target: 'Мадина Тошпўлатова', gender: 'female' }],
      sourceOfferNames: ['Cardiotensive'], terminology: [],
      geoReplacements: [{ source: 'Magyarország', target: 'Ўзбекистон' }],
      tone: 'warm', pricingWording: 'бепул', pageSummary: 'A supplement landing.', audience: 'adults',
    };
    case 'product_form_context': return {
      sourceProductForms: [], oldFormTargetVariants: [], sourceUsagePhrases: [], sourcePackagePhrases: [],
      targetProductForm: 'томчилар', targetProductFormVariants: ['томчилар'], usageGuidance: '', packageGuidance: '',
    };
    case 'review': {
      // The editor pass hands back the brand with a Cyrillic tail, as GPT-6
      // Astra did on job fBHy-EXZTWaw; the file must not ship it.
      const items = payloadItems(content);
      const first = items.find(item => item && typeof item.cur === 'string' && /UZ /.test(item.cur));
      return { improved: first ? { [first.id]: `${first.cur} Neyrogrинни` } : {} };
    }
    default: return {};
  }
}

test('a whole translation job runs through brief, text, images, prices and packaging without crashing', { concurrency: false }, async () => {
  const names = ['checkBudget', 'checkImageBudget', 'claudeToolJson', 'toolCall', 'gptToolJson', 'gptJson', 'gpt',
    'orchestrateJson', 'visionJson', 'gptVisionJson', 'chatCompletion', 'useCloserouter', 'claudeLikelyDown'];
  const restore = Object.fromEntries(names.map(n => [n, ai[n]]));
  const tool = (toolName, content) => ({ obj: answer(toolName, content), via: 'tool', stopReason: 'tool_use', provider: 'scripted' });
  Object.assign(ai, {
    checkBudget: async () => ({ ok: true, balance: 10 }),
    checkImageBudget: async () => ({ ok: true, balance: 10 }),
    useCloserouter: () => true,
    claudeLikelyDown: () => false,
    claudeToolJson: async ({ toolName, messages }) => tool(toolName, messages && messages[0] && messages[0].content),
    toolCall: async ({ toolName, user, messages }) => tool(toolName, user || (messages && messages[0] && messages[0].content)),
    gptToolJson: async ({ toolName, input }) => tool(toolName, input),
    gptJson: async () => ({ obj: {} }),
    gpt: async () => ({ text: '{}' }),
    orchestrateJson: async () => ({ obj: {}, via: 'scripted' }),
    visionJson: async () => ({ obj: { category: 'leave', hasText: false, textItems: [], brandOnImage: false, brandTexts: [], mediaLabels: [], productVisible: false, note: 'decor' } }),
    gptVisionJson: async () => ({ obj: { category: 'leave', hasText: false, textItems: [], brandOnImage: false, brandTexts: [], mediaLabels: [], productVisible: false, note: 'decor' } }),
    chatCompletion: async () => '{}',
  });
  try {
    const job = jobs.createJob({
      operation: 'translate', country: 'UZ', language: 'Uzbek', script: 'cyrillic', currency: 'UZS',
      offerName: 'Neyrogrin', offerForm: 'капли', newPrice: '0', oldPrice: '880000', discount: '100',
      translateImages: true, qualityMode: true, formKit: '',
    });
    const png = await sharp({ create: { width: 120, height: 90, channels: 3, background: { r: 200, g: 220, b: 240 } } }).png().toBuffer();
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from(landing(), 'utf8'));
    zip.addFile('js/jquery.min.js', Buffer.from(JQUERY, 'utf8'));
    zip.addFile('images/photo.png', png);
    zip.writeZip(path.join(jobs.jobDir(job.id), 'upload.zip'));

    await pipeline.runJob(jobs.getJob(job.id));

    const done = jobs.getJob(job.id);
    const errors = (done.events || []).filter(e => e.type === 'error');
    assert.deepEqual(errors, [], JSON.stringify(errors));
    assert.notEqual(done.status, 'error');
    const zipPath = path.join(jobs.jobDir(job.id), 'result.zip');
    assert.ok(fs.existsSync(zipPath), 'the archive was packed');
    const out = new AdmZip(zipPath);
    const read = (name) => out.getEntries().find(e => e.entryName.endsWith(name)).getData().toString('utf8');
    const html = read('index.html');
    assert.match(html, /UZ /, 'the copy was translated');
    assert.doesNotMatch(html, /Neyrogr[Ѐ-ӿ]/, 'the brand is spelt letter for letter after the editor pass');
    assert.equal(read('jquery.min.js'), JQUERY, 'a library file is never touched');
    assert.match(html, /js_old_price price_old">[^<]*880/, 'the old price slot carries the ordered old price');
    assert.ok((done.events || []).some(e => /параллельно с текстом/.test(String(e.msg || ''))), 'images ran alongside the text');
  } finally {
    Object.assign(ai, restore);
  }
});
