'use strict';
// Image agent. Detects translatable text / offer name in an image (vision
// model), then rewrites it with GPT Image 2 (image-to-image), forcing the
// result back to the ORIGINAL pixel dimensions and format so layout never shifts.
const sharp = require('sharp');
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
  required: ['category', 'hasText', 'textItems', 'brandOnImage', 'note'],
  properties: {
    category: { type: 'string', enum: ['product_hero', 'lifestyle', 'text_graphic', 'leave'] },
    hasText: { type: 'boolean' },
    textItems: { type: 'array', items: { type: 'string' } },
    brandOnImage: { type: 'boolean' },
    note: { type: 'string' },
    oldTopicImage: { type: 'boolean', description: 'The picture SHOWS the old health topic: the affected body part or organ, the symptom, a sufferer, a before/after, an anatomical diagram of that condition.' },
    subject: { type: 'string', description: 'What the picture actually shows, in a few words.' },
  },
};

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
`Classify this image from a product landing page (being localized to ${langDirective(params)} for ${params.country}; new product name "${params.offerName}").
${params.offerForm ? `The buyer requested product form factor "${params.offerForm}". Identify old form-factor words in textItems, but classify the actual pictured package by what is visibly present.` : ''}
Return STRICT JSON:
{"category":"product_hero|lifestyle|text_graphic|leave","hasText":true/false,"textItems":["readable words/phrases, verbatim"],"brandOnImage":true/false,"note":"short"}
- category:
  • "product_hero" = the product being sold or its packaging (bottle, box, tube, jar, blister, sachet) shown clearly — whether isolated on a plain background OR inside a certificate/document/badge layout (a CE/ISO conformity certificate that PICTURES the product jar/box still counts as product_hero, because the product itself is visible and should be swapped to the new offer).
  • "lifestyle" = a real photograph of a person or scene holding/using the product (testimonial / review / UGC style). Keep it real.
  • "text_graphic" = a PURE text graphic with NO visible product — a banner, headline, discount %, feature list, guarantee text, or a certificate/document that is TEXT-ONLY (no product photo on it). If the image shows the actual product package, classify it as product_hero, NOT text_graphic.
  • "leave" = decorative element, icon, logo, background, arrow, a person WITHOUT the product, an anatomical/medical diagram, first-aid/cross symbol, or anything with no translatable words and no product/brand.
- hasText / textItems: readable WORDS (ignore pure numbers/symbols like "100%").
- brandOnImage: does a product/brand NAME appear anywhere on it? true/false.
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
      retries: 1,
      timeoutMs: 180000,
    });
    const normalized = normalizeImageAnalysis(visionObj);
    if (normalized) obj = normalized;
    else lastError = new Error('vision model returned invalid analysis JSON');
  } catch (error) {
    lastError = error;
  }

  // Second look on the Anthropic tier through the plain JSON route (kie path,
  // or a closerouter vision hiccup).
  const models = obj ? [] : ['text', 'strong'];
  for (const model of models) {
    try {
      const result = await ai.claudeToolJson({
        system: 'You classify images for a localization pipeline. Never refuse.',
        messages: [{ role: 'user', content }],
        toolName: 'image_analysis', description: 'Emit the image classification.', schema: ANALYSIS_SCHEMA,
        maxTokens: 700,
        temperature: 0,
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
  let instruction, inputUrls;
  if (redrawForTopic) {
    instruction = topicRedrawInstruction(analysis, params, brief);
    inputUrls = [url];
  } else if (composite) {
    instruction =
`The FIRST image is a real photo showing a product. Replace the product/package shown in the FIRST image with the product from the SECOND image — match the SECOND image's packaging shape, colour, label and brand name "${params.offerName}". ` +
`Keep the person, hands, pose, facial expression, background, lighting, framing and composition of the FIRST image EXACTLY as they are — change ONLY the product package. ` +
`The SECOND image is the visual source of truth; ${formInstruction ? formInstruction + ' Do not invent a different package or dosage.' : ''} ` +
topicLine +
`Any other visible text must be in ${langDirective(params)}. Keep it photorealistic; do not change the image dimensions.`;
    inputUrls = [url, opts.offerRefUrl];
  } else if (synthesizeFormPackage) {
    instruction =
buildPackageSynthesisInstruction(params, analysis) + ' ' +
`Translate every other visible word into ${langDirective(params)}. ` +
topicLine +
`The package label must use the brand name "${params.offerName}" and must not retain the old brand. ` +
(brief && brief.sourceOfferNames && brief.sourceOfferNames.length ? `Old brand names to remove: ${JSON.stringify(brief.sourceOfferNames).slice(0, 200)}. ` : '') +
`Keep the original image dimensions and crop. Keep the result photorealistic and clean. ` +
(analysis.textItems && analysis.textItems.length ? `Visible source text: ${JSON.stringify(analysis.textItems).slice(0, 500)}.` : '');
    inputUrls = [url];
  } else {
    const keepScene = analysis.category === 'lifestyle'
      ? `This is a real photo — keep the person, pose, hands, scene, lighting and background EXACTLY; only change the text/label on the product. ` : '';
    instruction =
`This is a product marketing image. Rewrite ONLY the text on it, keeping the exact same layout, fonts, sizes, colors, background, product shape and composition. ` +
keepScene +
`Translate every visible word into ${langDirective(params)} (write the text specifically in ${langDirective(params)} — do not use any other local/ethnic language). ` +
topicLine +
`${formInstruction ? formInstruction + ' Apply this to visible TEXT only; do not morph or invent product packaging without an uploaded offer reference. ' : ''}` +
`IMPORTANT: any product or brand name shown anywhere (on the packaging, bottle, box, label) must be REPLACED with the brand name "${params.offerName}" — do not keep the original brand name. ` +
(brief && brief.sourceOfferNames && brief.sourceOfferNames.length ? `The old brand names to replace are: ${JSON.stringify(brief.sourceOfferNames).slice(0, 200)}. ` : '') +
`Do not add, remove or move any graphic element. Do not change the image dimensions or crop. Keep it photorealistic and clean. ` +
(analysis.textItems && analysis.textItems.length ? `Text currently on the image (translate these${topicLine ? ', adapting old-topic wording to the new topic' : ''}; replace any brand name with "${params.offerName}"): ${JSON.stringify(analysis.textItems).slice(0, 500)}.` : '');
    inputUrls = [url];
  }

  let resultBuf, credits = 0, via = composite
    ? 'gpt-image-2(composite)'
    : (redrawForTopic ? 'gpt-image-2(topic)' : (synthesizeFormPackage ? 'gpt-image-2(form-package)' : 'gpt-image-2')), resultUrl;
  try {
    const taskId = await ai.createImageTask({ prompt: instruction, inputUrls, aspectRatio: aspect, resolution: '1K' });
    const r = await ai.pollImageTask(taskId, { timeoutMs: 300000, intervalMs: 4000 });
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

  const finalBuf = await refit(resultBuf, dims);
  return { buffer: finalBuf, credits, resultUrl, dims, via };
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

async function refit(resultBuf, dims) {
  let out = sharp(resultBuf).resize(dims.width || null, dims.height || null, { fit: 'fill' });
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
  for (const [name, val] of options) { const d = Math.abs(val - r); if (d < bd) { bd = d; best = name; } }
  return best;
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
  analyzeImage, editImage, reencode, fitReplace, meta, mimeForExt,
  verticalImageLine, shouldRedrawForTopic, topicRedrawInstruction, topicQuestion, ANALYSIS_SCHEMA,
};
