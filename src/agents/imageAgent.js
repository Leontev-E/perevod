'use strict';
// Image agent. Detects translatable text / offer name in an image (vision
// model), then rewrites it with GPT Image 2 (image-to-image), forcing the
// result back to the ORIGINAL pixel dimensions and format so layout never shifts.
const sharp = require('sharp');
sharp.cache({ memory: 32, files: 10, items: 50 });
const { langDirective } = require('../util/lang');
const { formFactorDirective } = require('../formfactor');
const { verticalDirective, verticalEnabled } = require('../vertical');
const { buildPackageSynthesisInstruction } = require('../imageFormPolicy');
const { normalizeImageAnalysis } = require('../imageAnalysis');
const cfg = require('../config');
const ai = require('../ai');

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
function mimeForExt(ext) { return MIME[ext.toLowerCase()] || 'image/png'; }

async function meta(buffer) {
  try { const m = await sharp(buffer).metadata(); return { width: m.width, height: m.height, format: m.format }; }
  catch { return { width: 0, height: 0, format: null }; }
}

const ANALYSIS_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['category', 'hasText', 'textItems', 'brandOnImage', 'brandTexts', 'mediaLabels', 'note'],
  properties: {
    category: { type: 'string', enum: ['product_hero', 'lifestyle', 'text_graphic', 'leave'] },
    hasText: { type: 'boolean' },
    textItems: { type: 'array', items: { type: 'string' } },
    brandOnImage: { type: 'boolean' },
    productVisible: { type: 'boolean', description: 'The advertised product or its package is physically visible in the picture.' },
    brandTexts: { type: 'array', items: { type: 'string' }, description: 'Verbatim words on the image that are the ADVERTISED PRODUCT\'s own name (package, label, product banner). Empty when none.' },
    mediaLabels: { type: 'array', items: { type: 'string' }, description: 'Verbatim words that name or label a MEDIA source, not the product: a TV channel, news programme, newspaper, magazine, website or publisher, or a section label such as "News", "Breaking", "Live", "Exclusive". Empty when none.' },
    note: { type: 'string' },
    oldTopicImage: { type: 'boolean', description: 'The picture SHOWS the old health topic: the affected body part or organ, the symptom, a sufferer, a before/after, an anatomical diagram of that condition.' },
    subject: { type: 'string', description: 'What the picture actually shows, in a few words.' },
  },
};

// "Смена оффера": the page keeps its own language, so a picture is never
// translated; only what changed about the offer is rewritten on it.
function isAdapting(params) { return !!params && params.operation === 'adapt'; }

// Was a new product name asked for? Only then does the name on a picture
// change; a name that equals the old one is not a rename.
function offerRenamed(params, brief) {
  const next = String((params && params.newOfferName) || '').trim().toLocaleLowerCase();
  if (!next) return false;
  const old = ((brief && brief.sourceOfferNames) || []).map(n => String(n || '').trim().toLocaleLowerCase());
  return !old.includes(next);
}

// When the page changes vertical, a picture of the OLD condition is the loudest
// contradiction on it — a knee diagram on a hypertension page. The classifier
// only ever saw "anatomical diagram -> leave", so such images survived the
// rewrite untouched in every mode (measured 2026-09-08).
function topicQuestion(params, brief) {
  if (!verticalEnabled(params)) return '';
  const v = (brief && brief.vertical) || {};
  const from = v.oldVertical || params.verticalFrom || 'its current health topic';
  const to = v.newVertical || params.verticalTo;
  return `
THE PAGE IS CHANGING TOPIC: from "${from}" to "${to}". Two extra fields are REQUIRED:
- "subject": what the picture actually shows, in a few words (e.g. "knee joint x-ray", "woman holding her lower back", "product box on a table").
- "oldTopicImage": true when the picture SHOWS the OLD topic — the affected body part or organ, a person suffering from it, the symptom, a before/after, or an anatomical/medical diagram of that condition. false for the product package, a neutral portrait, a badge, an icon, a payment logo or decoration.
An anatomical or medical diagram of the OLD topic is NOT "leave" in this case: classify it by what it shows and set oldTopicImage=true.`;
}

// ---- vision: what's on the image? ----
async function analyzeImage(buffer, mime, params, brief) {
  // Downscale big images for the vision call to save tokens.
  let visBuf = buffer, visMime = mime;
  try {
    const m = await sharp(buffer).metadata();
    if ((m.width || 0) > 1024) { visBuf = await sharp(buffer).resize({ width: 1024 }).png().toBuffer(); visMime = 'image/png'; }
  } catch { /* use original */ }

  const prompt =
`Classify this image from a product landing page (${isAdapting(params)
  ? `the page stays in ${langDirective(params)}; the advertised offer is being changed${offerRenamed(params, brief) ? `; new product name "${params.offerName}"` : ''}`
  : `being localized to ${langDirective(params)} for ${params.country}; new product name "${params.offerName}"`}).
${params.offerForm ? `The buyer requested product form factor "${params.offerForm}". Identify old form-factor words in textItems, but classify the actual pictured package by what is visibly present.` : ''}
Return STRICT JSON:
{"category":"product_hero|lifestyle|text_graphic|leave","hasText":true/false,"textItems":["readable words/phrases, verbatim"],"brandOnImage":true/false,"brandTexts":["verbatim product name words"],"mediaLabels":["verbatim media/news labels"],"note":"short"}
- category:
  • "product_hero" = the product being sold or its packaging (bottle, box, tube, jar, blister, sachet) shown clearly — whether isolated on a plain background OR inside a certificate/document/badge layout (a CE/ISO conformity certificate that PICTURES the product jar/box still counts as product_hero, because the product itself is visible and should be swapped to the new offer).
  • "lifestyle" = a real photograph of a person or scene holding/using the product (testimonial / review / UGC style). Keep it real.
  • "text_graphic" = a PURE text graphic with NO visible product — a banner, headline, discount %, feature list, guarantee text, or a certificate/document that is TEXT-ONLY (no product photo on it). If the image shows the actual product package, classify it as product_hero, NOT text_graphic.
  • "leave" = decorative element, icon, logo, background, arrow, a person WITHOUT the product, an anatomical/medical diagram, first-aid/cross symbol, or anything with no translatable words and no product/brand.
- hasText / textItems: readable WORDS (ignore pure numbers/symbols like "100%").
- brandTexts: the exact words that are the ADVERTISED PRODUCT's own name (on its package, label or a product banner). A news or TV label, a newspaper or website name, a doctor's name, a clinic or a certificate authority is NOT the product name.
- mediaLabels: the exact words that name or label a MEDIA source — a TV channel, news programme, newspaper, magazine, website or publisher — or a section label such as "News", "Breaking", "Live", "Exclusive" (news-style landings put these on photos). They are translated, never replaced with the product name.
- brandOnImage: true only when brandTexts is not empty.
- productVisible: true only when the advertised product or its package is physically in the picture (in a hand, on a table, as a pack shot). A person who merely talks about it is false.
${topicQuestion(params, brief)}
Return ONLY the JSON.`;
  const content = [
    { type: 'text', text: prompt },
    { type: 'image', source: { type: 'base64', media_type: visMime, data: visBuf.toString('base64') } }
  ];
  let obj = null;
  let lastError = null;
  // Vision model first (Sonnet 5 on closerouter, ~4s per image; GPT on kie).
  // This classification gates everything visual: whether the uploaded offer
  // photo replaces a product shot, whether a banner gets its text translated,
  // and whether the form factor on the package is verified.
  try {
    const { obj: visionObj } = await ai.visionJson({
      instructions: 'You classify images for a localization pipeline and reply with strict JSON only. Never refuse.',
      prompt,
      imageBase64: visBuf.toString('base64'),
      mime: visMime,
      schema: ANALYSIS_SCHEMA,
      model: 'vision',
      effort: 'low',
      retries: 0,
      timeoutMs: 60000,
    });
    const normalized = normalizeImageAnalysis(visionObj);
    if (normalized) obj = normalized;
    else lastError = new Error('vision model returned invalid analysis JSON');
  } catch (error) {
    lastError = error;
    if (error && (error.credits || error.auth)) throw error;
  }

  // One fallback on the text route if vision returned invalid JSON or failed transiently.
  const models = obj ? [] : ['strong'];
  for (const model of models) {
    try {
      const result = await ai.claudeToolJson({
        system: 'You classify images for a localization pipeline. Never refuse.',
        messages: [{ role: 'user', content }],
        toolName: 'image_analysis', description: 'Emit the image classification.', schema: ANALYSIS_SCHEMA,
        maxTokens: 700,
        temperature: 0,
        retries: 0,
        timeoutMs: 60000,
        effort: 'low',
        model,
      });
      const normalized = normalizeImageAnalysis(result.obj);
      if (normalized) {
        obj = normalized;
        break;
      }
      lastError = new Error(`vision model ${model} returned invalid analysis JSON`);
    } catch (error) {
      lastError = error;
    }
  }
  if (!obj) throw lastError || new Error('image analysis returned no JSON');
  return obj;
}

// The product name is written exactly as the buyer typed it, in its own
// alphabet: the page copy keeps "Neyrogrin", so a picture saying "НЕЙРОГРИН"
// next to one saying "Neyrogrin" reads as two products.
function brandSpelling(params) {
  return `write it exactly "${params.offerName}", letter for letter in that same alphabet — never transliterate it or change a letter`;
}

// Which words on the picture are the product name. Only those are replaced;
// with no product name on the picture, none is added.
function brandLine(analysis, params, brief) {
  const brands = (analysis && analysis.brandTexts) || [];
  if (isAdapting(params) && !offerRenamed(params, brief)) {
    return brands.length || (analysis && analysis.brandOnImage)
      ? 'Keep the product name on the image exactly as it is, letter for letter. '
      : 'No product name is on this image: do not add one. ';
  }
  const old = (brief && brief.sourceOfferNames) || [];
  if (brands.length) {
    return `The advertised product's name on the image is ${JSON.stringify(brands).slice(0, 200)}: replace it with "${params.offerName}"; ${brandSpelling(params)}. `;
  }
  if (analysis && analysis.brandOnImage) {
    return `Replace the advertised product's name on its package or label with "${params.offerName}"${old.length ? ` (old names: ${JSON.stringify(old).slice(0, 200)})` : ''}; ${brandSpelling(params)}. `;
  }
  return `No product name is on this image: do not add "${params.offerName}" or any other brand name anywhere. `;
}

// News-style landings label their photos like a TV report. The label is part
// of the story, not a brand: it is translated, and the product name never
// goes over it.
function mediaLine(analysis, params) {
  const labels = (analysis && analysis.mediaLabels) || [];
  if (!labels.length) return '';
  // Kept exactly as they are: on job axjztFRBDC91 every attempt to translate
  // "HÍRADÓ" into Uzbek Cyrillic came back with garbled letters (ў, қ, ғ, ҳ).
  // A foreign news label reads as an imported report; a misspelt one reads
  // as a fake.
  void params;
  return `These words name a news programme, TV channel, newspaper or website — they are NOT the product: ${JSON.stringify(labels).slice(0, 200)}. Keep each of them exactly as it is, letter for letter, in the same place and style, and never put the product name over them. `;
}

// Notes from a rejected attempt, so the second try fixes exactly them.
function fixLine(opts) {
  const notes = (opts && Array.isArray(opts.fixNotes) ? opts.fixNotes : []).filter(Boolean).slice(0, 8);
  return notes.length ? `A previous attempt was rejected by quality control for: ${notes.join('; ')}. Fix exactly these problems. ` : '';
}

// Generate at least at the original size: a 1600px photo rendered at 1K and
// stretched back looked soft next to the untouched ones.
function pickResolution(dims) {
  const side = Math.max((dims && dims.width) || 0, (dims && dims.height) || 0);
  if (side > 2048) return '4K';
  if (side > 1024) return '2K';
  return '1K';
}

// When the page changed vertical, on-image text about the old topic must be
// rewritten, not just translated. The instruction line is shared by every
// edit mode below.
function verticalImageLine(params, brief) {
  const line = verticalDirective(params, brief);
  if (!line) return '';
  return `TOPIC CHANGE: ${line} Rewrite any on-image wording about the old topic into equivalent wording about the new one (same length, same layout slot). `;
}

// ---- Edit text/brand on an image, keep everything else. ----
// Primary: GPT Image 2 (best text fidelity). Fallback: Grok Imagine
// (nsfw_checker:false — passes medical/health content GPT Image 2 refuses, and
// renders Cyrillic cleanly). Result is forced back to original dims & format.
async function editImage(buffer, fileName, mime, analysis, params, brief, opts = {}) {
  const dims = await meta(buffer);
  const aspect = pickAspect(dims.width, dims.height);
  const uploadName = 'src_' + Math.abs(hashCode(fileName)) + extFromMime(mime);
  const url = await ai.uploadBase64(buffer, uploadName, mime, 'perevod-src');

  // COMPOSITE mode: an offer photo was uploaded and this image shows the product
  // in a real/review scene → put the NEW offer's package INTO the scene (keep the
  // person/scene), instead of relabeling the OLD product. Triggers for lifestyle
  // photos AND review/testimonial images — vision often labels a review shot
  // "product_hero" because the product is prominent, so the pipeline passes an
  // explicit isReviewImg flag.
  const composite = !!opts.offerRefUrl && (analysis.category === 'lifestyle' || !!opts.isReviewImg);
  const synthesizeFormPackage = !!opts.synthesizeFormPackage;
  const redrawForTopic = !!opts.redrawForTopic && !composite;
  const formInstruction = formFactorDirective(params, brief);
  const topicLine = verticalImageLine(params, brief);
  const adapting = isAdapting(params);
  const renamed = offerRenamed(params, brief);
  let instruction, inputUrls;
  if (redrawForTopic) {
    instruction = topicRedrawInstruction(analysis, params, brief);
    inputUrls = [url];
  } else if (composite) {
    instruction =
`The FIRST image is a real photo showing a product. Replace the product/package shown in the FIRST image with the product from the SECOND image — match the SECOND image's packaging shape, colour, label and ${adapting && !renamed ? 'brand name exactly as printed on the SECOND image' : `brand name "${params.offerName}" (${brandSpelling(params)})`}. ` +
`Keep the person, hands, pose, facial expression, background, lighting, framing and composition of the FIRST image EXACTLY as they are — change ONLY the product package. ` +
`The SECOND image is the visual source of truth; ${formInstruction ? formInstruction + ' Do not invent a different package or dosage.' : ''} ` +
topicLine +
mediaLine(analysis, params) +
(adapting ? `Keep every other visible word exactly as it is. ` : `Any other visible text must be in ${langDirective(params)}. `) +
`Keep it photorealistic; do not change the image dimensions. ` +
fixLine(opts);
    inputUrls = [url, opts.offerRefUrl];
  } else if (synthesizeFormPackage) {
    instruction =
buildPackageSynthesisInstruction(params, analysis) + ' ' +
(adapting ? `Keep every other visible word exactly as it is, in ${langDirective(params)}. ` : `Translate every other visible word into ${langDirective(params)}. `) +
topicLine +
`The package label must use the brand name "${params.offerName}" and must not retain the old brand; ${brandSpelling(params)}. ` +
mediaLine(analysis, params) +
(brief && brief.sourceOfferNames && brief.sourceOfferNames.length ? `Old brand names to remove: ${JSON.stringify(brief.sourceOfferNames).slice(0, 200)}. ` : '') +
`Keep the original image dimensions and crop. Keep the result photorealistic and clean. ` +
(analysis.textItems && analysis.textItems.length ? `Visible source text: ${JSON.stringify(analysis.textItems).slice(0, 500)}. ` : '') +
fixLine(opts);
    inputUrls = [url];
  } else {
    const keepScene = (analysis.category === 'lifestyle' || analysis.category === 'leave')
      ? `This is a real photo — keep every person, face, hand, pose, scene, lighting and background EXACTLY as they are; only the pixels of the rewritten text may change. ` : '';
    instruction = adapting
      ? adaptTextInstruction(analysis, params, brief, keepScene, formInstruction, topicLine, opts)
      :
`This is a product marketing image. Rewrite ONLY the text on it, keeping the exact same layout, fonts, sizes, colors, background, product shape and composition. ` +
keepScene +
`Translate every visible word into ${langDirective(params)} (write the text specifically in ${langDirective(params)} — do not use any other local/ethnic language). ` +
topicLine +
`${formInstruction ? formInstruction + ' Apply this to visible TEXT only; do not morph or invent product packaging without an uploaded offer reference. ' : ''}` +
brandLine(analysis, params, brief) +
mediaLine(analysis, params) +
`Do not add, remove or move any graphic element. Do not change the image dimensions or crop. Keep it photorealistic and clean. ` +
(analysis.textItems && analysis.textItems.length ? `Text currently on the image (translate these${topicLine ? ', adapting old-topic wording to the new topic' : ''}): ${JSON.stringify(analysis.textItems).slice(0, 500)}. ` : '') +
fixLine(opts);
    inputUrls = [url];
  }

  let resultBuf, credits = 0, via = composite
    ? 'gpt-image-2(composite)'
    : (redrawForTopic ? 'gpt-image-2(topic)' : (synthesizeFormPackage ? 'gpt-image-2(form-package)' : 'gpt-image-2')), resultUrl;
  try {
    const taskId = await ai.createImageTask({ prompt: instruction, inputUrls, aspectRatio: aspect, resolution: pickResolution(dims) });
    const r = await ai.pollImageTask(taskId, { timeoutMs: 150000, intervalMs: 3500 });
    if (!r.urls || !r.urls.length) throw new Error('no result url');
    resultUrl = r.urls[0]; credits = r.credits || 0;
    resultBuf = await ai.downloadBuffer(resultUrl);
  } catch (e1) {
    // Less-censored fallback chain (Grok → Flux-2 …). For COMPOSITE we pass BOTH
    // images so the fallback can ALSO swap the product to the new offer instead of
    // relabeling the old one.
    const fbPrompt = instruction.replace(/SECOND image/g, 'second reference image');
    const fbInputs = composite ? [url, opts.offerRefUrl] : [url];
    let lastErr = e1, done = false;
    for (const model of cfg.kie.imageFallbacks) {
      try {
        const g = await ai.editImageFallback(model, { prompt: fbPrompt, inputUrls: fbInputs, aspectRatio: aspect });
        resultUrl = g.url; credits = g.credits || 0;
        via = composite ? g.via + '(composite)' : (redrawForTopic ? g.via + '(topic)' : (synthesizeFormPackage ? g.via + '(form-package)' : g.via));
        resultBuf = await ai.downloadBuffer(resultUrl); done = true; break;
      } catch (e2) { lastErr = e2; }
    }
    if (!done) {
      // A COMPOSITE we could not produce must NEVER fall back to relabeling the OLD
      // product — that ships "old product with the new name" (the exact bug). Leave
      // the review/lifestyle image UNCHANGED instead (real photo, old brand stays).
      if (composite) return { buffer, credits: 0, resultUrl: null, dims, via: 'left-composite-failed', unchanged: true };
      throw lastErr;
    }
  }

  if (await aspectMismatch(resultBuf, dims) > 0.12) {
    // Cropping more than ~12% would cut copy or a face off; keep the original.
    return { buffer, credits, resultUrl: null, dims, via: via + '(aspect-rejected)', unchanged: true, reason: 'aspect-mismatch' };
  }
  const finalBuf = await refit(resultBuf, dims);
  return { buffer: finalBuf, credits, resultUrl, dims, via };
}

// The text edit of an "adapt" job: the picture is already in the page's
// language, so only the words that belong to the OLD offer are rewritten (its
// name, its form, its topic) and every other letter stays where it is.
// Re-rendering correct copy only buys a chance of garbled lettering.
function adaptTextInstruction(analysis, params, brief, keepScene, formInstruction, topicLine, opts) {
  const lang = langDirective(params);
  const renamed = offerRenamed(params, brief);
  const old = (brief && brief.sourceOfferNames) || [];
  const brands = (analysis && analysis.brandTexts) || [];
  const brand = renamed && (brands.length || (analysis && analysis.brandOnImage))
    ? `Product name: ${brands.length ? `the words ${JSON.stringify(brands).slice(0, 200)}` : `the old name${old.length ? ' ' + JSON.stringify(old).slice(0, 200) : ''}`} become "${params.offerName}"; ${brandSpelling(params)}. `
    : brandLine(analysis, params, brief);
  return `This is a product marketing image on a page written in ${lang}. The advertised offer changed; rewrite ONLY the words on it that belong to the OLD offer, keeping the exact same layout, fonts, sizes, colors, background, product shape and composition. ` +
    keepScene +
    `The text stays in ${lang}: every word not named below stays exactly as it is, letter for letter; never translate or rephrase it. ` +
    brand +
    (formInstruction ? `Product form: ${formInstruction} Apply this to visible TEXT only; do not morph or invent product packaging without an uploaded offer reference. ` : '') +
    topicLine +
    mediaLine(analysis, params) +
    `Do not add, remove or move any graphic element. Do not change the image dimensions or crop. Keep it photorealistic and clean. ` +
    (analysis && analysis.textItems && analysis.textItems.length ? `Text currently on the image: ${JSON.stringify(analysis.textItems).slice(0, 500)}. ` : '') +
    fixLine(opts);
}

// ---- quality control of an edit: ORIGINAL vs EDIT, side by side ----
// An image model regenerates the whole picture even to change one word, so a
// face can drift, a news label can turn into the product name, lettering can
// come out garbled. Every edit is compared with its original before it ships.
const EDIT_CHECK_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['samePeople', 'sameScene', 'textInTargetLanguage', 'brandCorrect', 'garbledText', 'issues'],
  properties: {
    samePeople: { type: 'boolean', description: 'People in IMAGE 2 look natural and undistorted (faces, eyes, hands, bodies), and they are the same people as in IMAGE 1: same number, same apparent age, gender and ethnicity, similar pose. Small differences in expression or detail are fine. true when there are no people.' },
    sameScene: { type: 'boolean', description: 'IMAGE 2 keeps the layout and composition of IMAGE 1: the same elements in the same places, the same framing. Small rendering differences are fine.' },
    textInTargetLanguage: { type: 'boolean', description: 'All copy in IMAGE 2 is in the target language and script. The product name, numbers, units, and a news/media label left exactly as in IMAGE 1 do not count against this.' },
    brandCorrect: { type: 'boolean', description: 'Where the product name appears it reads exactly as required, and the product name does not appear where it does not belong (over a news or TV label, on an unrelated sign). true when no product name is expected and none is present.' },
    garbledText: { type: 'boolean', description: 'IMAGE 2 has misspelled, garbled, mirrored, broken or nonsense lettering.' },
    issues: { type: 'array', items: { type: 'string' }, description: 'Short, concrete problems to fix, in English. Empty when none.' },
  },
};

function editIntent(mode, analysis, params, brief) {
  const adapting = isAdapting(params);
  const renamed = offerRenamed(params, brief);
  if (mode === 'composite' && adapting && !renamed) return 'the product package was replaced with the new offer\'s package, its own name as printed on it; people and scene must stay the same';
  if (mode === 'composite') return `the product package was replaced with the new offer "${params.offerName}"; people and scene must stay the same`;
  if (mode === 'form-package') return `the product package was rebuilt as "${params.offerForm}" with the name "${params.offerName}"; the scene must stay the same`;
  if (mode === 'topic') return 'the subject was redrawn for the new health topic; composition, framing, palette and style must stay the same (people may change what they do)';
  if (adapting) {
    const name = renamed && analysis && analysis.brandOnImage ? `the product name replaced with "${params.offerName}"` : 'the product name left as it was';
    return `only the words about the old offer (its name, form or topic) were rewritten in the same language, ${name}; every other word, and everything else, must stay the same`;
  }
  const brand = (analysis && analysis.brandOnImage) ? `, the product name replaced with "${params.offerName}"` : ', with no product name added';
  return `only the text was translated${brand}; everything else must stay the same`;
}

async function visionPng(buffer) {
  try {
    const m = await sharp(buffer).metadata();
    const s = sharp(buffer);
    return ((m.width || 0) > 1024 ? s.resize({ width: 1024 }) : s).png().toBuffer();
  } catch { return buffer; }
}

async function verifyEdit(originalBuf, editedBuf, analysis, params, brief, mode = 'text') {
  const lang = langDirective(params);
  const labels = (analysis && analysis.mediaLabels) || [];
  const prompt =
`IMAGE 1 is the ORIGINAL picture from a landing page. IMAGE 2 is the EDIT made for the ${lang} version of the page (${params.country}).
Intended change: ${editIntent(mode, analysis, params, brief)}.
${isAdapting(params) && !offerRenamed(params, brief) ? 'The product name is not being changed: where it was on IMAGE 1 it stays as it was (a replaced package carries its own printed name).' : `The product name, where it belongs, must read exactly "${params.offerName}".`}
${labels.length ? `IMAGE 1 carries these news/media labels, which must stay exactly as they are and must NOT become the product name: ${JSON.stringify(labels).slice(0, 200)}.\n` : ''}Compare the two pictures and report through the tool. A visitor only ever sees IMAGE 2, so judge what they would notice: distorted faces or hands, different people, a changed layout, garbled or foreign lettering, the product name in the wrong place. Small natural rendering differences are not failures. Judge lettering by how it looks: Latin and Cyrillic letters that look the same (a/а, e/е, o/о, p/р, c/с, x/х, y/у, T/Т, H/Н, K/К, M/М, B/В) are not a failure.`;
  const images = [
    { imageBase64: (await visionPng(originalBuf)).toString('base64'), mime: 'image/png' },
    { imageBase64: (await visionPng(editedBuf)).toString('base64'), mime: 'image/png' },
  ];
  let obj = null;
  try {
    const r = await ai.visionJson({
      instructions: 'You are a strict visual quality inspector for localized landing-page images. Judge only what you see. Never refuse.',
      prompt, images, schema: EDIT_CHECK_SCHEMA, model: 'vision', effort: 'low', retries: 0, timeoutMs: 60000,
    });
    obj = r && r.obj;
  } catch { obj = null; }
  const valid = obj && typeof obj === 'object'
    && ['samePeople', 'sameScene', 'textInTargetLanguage', 'brandCorrect', 'garbledText'].every(k => typeof obj[k] === 'boolean');
  if (!valid) return { checked: false, ok: false, issues: ['the edit could not be checked'] };
  const issues = (Array.isArray(obj.issues) ? obj.issues : []).map(String).filter(Boolean).slice(0, 8);
  const topic = mode === 'topic';
  const failed = [];
  if (!topic && !obj.samePeople) failed.push('people or faces changed');
  if (!topic && !obj.sameScene) failed.push('the scene changed');
  if (!obj.textInTargetLanguage) failed.push(`text not fully in ${lang}`);
  if (!obj.brandCorrect) failed.push('product name wrong or misplaced');
  if (obj.garbledText) failed.push('garbled lettering');
  return {
    checked: true,
    ok: failed.length === 0,
    samePeople: obj.samePeople, sameScene: obj.sameScene, textInTargetLanguage: obj.textInTargetLanguage,
    brandCorrect: obj.brandCorrect, garbledText: obj.garbledText,
    issues: failed.length ? [...failed, ...issues].slice(0, 10) : issues,
  };
}

// An edit that failed its check twice ships the ORIGINAL picture; the job then
// needs a human look at those pictures.
function enforceImageSignoff(signoff, imageQa) {
  const out = { ...(signoff || {}) };
  const failed = (imageQa && imageQa.failed) || [];
  const unchecked = (imageQa && imageQa.unchecked) || [];
  if (!failed.length && !unchecked.length) return out;
  out.verdict = 'review';
  const parts = [];
  if (failed.length) parts.push(`картинок оставлено в оригинале после неудачной проверки правки: ${failed.length}`);
  if (unchecked.length) parts.push(`правок картинок не удалось проверить: ${unchecked.length}`);
  const line = `Нужно проверить картинки: ${parts.join('; ')}.`;
  out.message = out.message ? `${out.message} ${line}` : line;
  return out;
}

// Redraw a picture of the OLD condition as the equivalent for the new one.
// Everything that makes the page look like itself — composition, framing,
// palette, lighting, realism — is held fixed; only the subject moves.
function topicRedrawInstruction(analysis, params, brief) {
  const v = (brief && brief.vertical) || {};
  const from = v.oldVertical || params.verticalFrom || 'the previous health topic';
  const to = v.newVertical || params.verticalTo;
  const hints = (Array.isArray(v.conceptMap) ? v.conceptMap : []).slice(0, 8)
    .map(pair => `${pair.from} → ${pair.to}`).join('; ');
  const shows = analysis && analysis.subject ? ` The picture currently shows: ${analysis.subject}.` : '';
  return `This image is on a landing page that now advertises a product for "${to}" instead of "${from}".${shows} ` +
    `Redraw it so that it depicts the equivalent subject for "${to}" — the organ, body part, symptom, measurement or scene that belongs to the NEW topic${hints ? ` (use these equivalences: ${hints})` : ''}. ` +
    `Keep the SAME composition, framing, camera angle, colour palette, lighting, background, style and level of realism, and the SAME image dimensions and crop — only the subject changes. ` +
    `If a person is shown, keep their age, gender, ethnicity, clothing and general pose; change only what they are doing or where the problem is. ` +
    `Translate and adapt every visible word to the new topic in ${langDirective(params)}; never add text, logos or watermarks that were not there. ` +
    `Do not invent medical numbers, scales, certificates or dosages. Keep it photorealistic and clean.`;
}

// The image model answers in a standard aspect ratio; stretching that to the
// original size squashed a banner and left white bands (4.webp on job
// axjztFRBDC91). A small mismatch is cropped from the centre instead; a large
// one is not an edit we can ship.
async function aspectMismatch(buffer, dims) {
  try {
    const m = await sharp(buffer).metadata();
    if (!m.width || !m.height || !dims.width || !dims.height) return 0;
    return Math.abs(m.width / m.height - dims.width / dims.height) / (dims.width / dims.height);
  } catch { return 0; }
}

async function refit(resultBuf, dims) {
  let out = sharp(resultBuf).resize(dims.width || null, dims.height || null, { fit: 'cover', position: 'centre' });
  const fmt = (dims.format || 'png').toLowerCase();
  if (fmt === 'jpeg' || fmt === 'jpg') out = out.jpeg({ quality: 90 });
  else if (fmt === 'webp') out = out.webp({ quality: 90 });
  else out = out.png();
  return out.toBuffer();
}

// Re-encode an edited raster into a sibling format (e.g. png -> webp) so <picture>
// variants stay in sync.
async function reencode(buffer, targetExt, refDims) {
  let s = sharp(buffer);
  if (refDims && refDims.width) s = s.resize(refDims.width, refDims.height, { fit: 'fill' });
  const e = targetExt.toLowerCase();
  if (e === '.webp') return s.webp({ quality: 90 }).toBuffer();
  if (e === '.jpg' || e === '.jpeg') return s.jpeg({ quality: 90 }).toBuffer();
  if (e === '.png') return s.png().toBuffer();
  return buffer;
}

// Replace a product-image slot with the buyer's real offer photo, fitted to the
// original slot's dimensions and format (no distortion — letterboxed to fit).
async function fitReplace(uploadedBuf, refDims, fmt) {
  const w = refDims && refDims.width, h = refDims && refDims.height;
  const format = (fmt || 'png').toLowerCase();
  const transparent = (format === 'png' || format === 'webp');
  let s = sharp(uploadedBuf);
  if (w && h) s = s.resize(w, h, { fit: 'contain', background: transparent ? { r: 0, g: 0, b: 0, alpha: 0 } : { r: 255, g: 255, b: 255, alpha: 1 } });
  if (format === 'jpeg' || format === 'jpg') return s.jpeg({ quality: 90 }).toBuffer();
  if (format === 'webp') return s.webp({ quality: 90 }).toBuffer();
  return s.png().toBuffer();
}

function pickAspect(w, h) {
  if (!w || !h) return 'auto';
  const r = w / h;
  const options = [['1:1', 1], ['3:2', 1.5], ['2:3', 0.666], ['16:9', 1.777], ['9:16', 0.5625], ['4:3', 1.333], ['3:4', 0.75]];
  let best = 'auto', bd = Infinity;
  for (const [name, val] of options) { const d = Math.abs(val - r) / r; if (d < bd) { bd = d; best = name; } }
  // No standard ratio within 4%: let the model keep the input's own shape.
  return bd <= 0.04 ? best : 'auto';
}
function extFromMime(m) { for (const k of Object.keys(MIME)) if (MIME[k] === m) return k; return '.png'; }
function hashCode(s) { let h = 0; for (let i = 0; i < s.length; i++) { h = (h << 5) - h + s.charCodeAt(i); h |= 0; } return h; }

// Should this picture be redrawn because the page changed topic? Only when a
// vertical change was actually requested and the classifier says the picture
// shows the old one. A product package is left to the form-factor path, which
// knows how to rebuild packaging without inventing a new product.
function shouldRedrawForTopic(analysis, params, brief) {
  if (!verticalEnabled(params)) return false;
  if (!analysis || analysis.oldTopicImage !== true) return false;
  if (analysis.category === 'product_hero') return false;
  void brief;
  return true;
}

module.exports = {
  analyzeImage, editImage, verifyEdit, enforceImageSignoff, reencode, fitReplace, meta, mimeForExt, aspectMismatch,
  verticalImageLine, shouldRedrawForTopic, topicRedrawInstruction, topicQuestion, ANALYSIS_SCHEMA,
  brandLine, mediaLine, pickResolution, pickAspect, EDIT_CHECK_SCHEMA,
  isAdapting, offerRenamed, adaptTextInstruction, editIntent,
};
