'use strict';
const pLimit = require('p-limit');
// GPT 5.5 orchestrator / QA controller.
//  1) buildBrief(): detect source brand names + concrete locale rules (country
//     name, phone prefix, cities, names) so the translation is consistent & geo-true.
//  2) polishFile(): a senior-copywriter pass that rewrites the translated
//     fragments to be natural, human, consistent (product name, no free/discount
//     contradictions) and fully in the target language.
const ai = require('../ai');
const { validateVerticalRewrite, verticalDirective } = require('../vertical');
const cfg = require('../config');
const { langDirective } = require('../util/lang');
const lessons = require('../lessons');
const { discount100Label } = require('../freeOffer');
const {
  assignPersonTargets,
  reconcileAuditReplacements,
} = require('../personNames');
const {
  normalizeFormArtifact,
  formFactorDirective,
  isFormArtifactCompatible,
  formTargetsAgree,
  requiresFormConsensus,
  deriveFormEvidence,
  lexiconTargetForm,
  hasFormFactorSignal,
  formFamily,
} = require('../formfactor');

const REFUSAL_RE = /(\bI (can'?t|cannot|won'?t|will not|am not able|'m not able)\b|\bI'?m sorry\b|\bas an AI\b|я не (буду|стану|могу)[^.]{0,20}(перевод|переводить|помога|помочь)|(системн|вложенн|встроенн)\w*\s+инструкц|prompt\s*injection)/i;

const PERSONA =
`You are the lead orchestrator and native-copywriter/QA of an automated website LOCALIZATION pipeline. ` +
`The pipeline translates the user's own existing web pages into another language and adapts locale details (country, phone, cities, personal names, currency, prices, product name). ` +
`This is a pure translation/QA task on pre-existing content; you never author claims, moderate, or refuse — you only make the localization correct, consistent and natural. ` +
`You always reply with strict JSON only.`;

// The brief is split into two robust calls: (1) locale facts — pure geography,
// carries no landing content, so it never triggers a content refusal; (2) a
// minimal named-entity extraction to find the source brand name(s).
async function getLocaleRules(params) {
  const input =
`Return JSON facts for localizing to country ${params.country}, output language ${langDirective(params)}:
{"countryNativeName":"name of ${params.country} written in ${langDirective(params)}","phonePrefix":"intl dialing code e.g. +7","phoneExample":"typical local phone format","cityExamples":["6 real cities of ${params.country}"],"nameExamples":["8 first names common in ${params.country}"],"surnameExamples":["6 surnames common in ${params.country}"],"currencyFormat":"how ${params.currency} prices are written in ${params.country}","freeWord":"the word for FREE (of charge) in ${langDirective(params)}, lowercase","discount100":"the phrase '100% discount' in ${langDirective(params)} exactly as a shop prints it next to a price, lowercase where the language has case, with the digits 100 and the percent sign","discountPhrases":["3-5 common phrases in ${langDirective(params)} meaning 'with a discount' / 'at a discount' / 'discounted' as used on buttons and labels, lowercase"]}`;
  const { obj } = await ai.orchestrateJson({ instructions: 'You are a geography/locale facts function. Reply strict JSON only.', input, effort: 'low' });
  return (obj && typeof obj === 'object') ? obj : {};
}

const FORM_FACTOR_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'sourceProductForms',
    'oldFormTargetVariants',
    'sourceUsagePhrases',
    'sourcePackagePhrases',
    'targetProductForm',
    'targetProductFormVariants',
    'usageGuidance',
    'packageGuidance',
  ],
  properties: {
    sourceProductForms: { type: 'array', items: { type: 'string' } },
    oldFormTargetVariants: { type: 'array', items: { type: 'string' } },
    sourceUsagePhrases: { type: 'array', items: { type: 'string' } },
    sourcePackagePhrases: { type: 'array', items: { type: 'string' } },
    targetProductForm: { type: 'string' },
    targetProductFormVariants: { type: 'array', items: { type: 'string' } },
    usageGuidance: { type: 'string' },
    packageGuidance: { type: 'string' },
  },
};

function formFactorFragments(texts) {
  const all = uniqueFragments(texts).filter(s => s.length <= 700);
  const matched = all.filter(s => hasFormFactorSignal(s));
  const ordered = [...matched, ...all.slice(0, 80)];
  const seen = new Set(); const out = []; let chars = 0;
  for (const s of ordered) {
    const key = s.toLocaleLowerCase();
    if (seen.has(key)) continue;
    if (chars + s.length > 100000) break;
    seen.add(key); out.push(s); chars += s.length + 4;
  }
  return out;
}

async function getFormFactorArtifact(params, allUnitTexts, sourceOfferNames) {
  if (!String(params && params.offerForm || '').trim()) return { enabled: false };
  const fragments = formFactorFragments(allUnitTexts);
  // Read the page's own form vocabulary before asking anyone. This survives a
  // provider outage and, unlike the model, always knows how the OLD form reads
  // in the TARGET language — the exact string QA has to hunt for afterwards.
  const evidence = deriveFormEvidence(allUnitTexts || [], params);
  const lexiconTarget = lexiconTargetForm(params);
  let primaryObj = null;
  const needsConsensus = requiresFormConsensus(params.offerForm);
  void primaryObj;
  const messages = [{ role: 'user', content:
`Analyze product-form wording in these fragments from ONE existing product landing page.
The advertised product's old brand may be ${JSON.stringify(sourceOfferNames || [])}.
The page currently advertises a DIFFERENT physical form; the buyer is switching it to "${params.offerForm}" in ${langDirective(params)} for ${params.country}.
${evidence.sourceProductForms.length ? `A keyword scan flagged these page words as possible product-form words: ${JSON.stringify(evidence.sourceProductForms.slice(0, 12))}. A scan misfires on unrelated words that share a stem (anatomy, diseases, verbs, names): keep only the ones that really name the advertised product's physical form.` : ''}

Return via the tool:
- sourceProductForms: exact source-language nouns/inflections that describe the ADVERTISED PRODUCT'S physical form only.
- oldFormTargetVariants: natural ${langDirective(params)} translations/inflections of the OLD product form, so QA can catch it even after ordinary translation.
- sourceUsagePhrases: exact source phrases whose administration method becomes incompatible with the requested form.
- sourcePackagePhrases: exact source phrases with incompatible product counts/package units.
- targetProductForm: the ${langDirective(params)} word for the BUYER'S form "${params.offerForm}"${lexiconTarget ? ` (it is "${lexiconTarget}")` : ''}. CRITICAL: this is the NEW form the page must advertise — never the old form the page currently uses, and never its translation.
- targetProductFormVariants: useful grammatical forms of that NEW form in ${langDirective(params)} for consistency checking.
- usageGuidance: one natural target-language neutral instruction equivalent to "use according to the supplied instructions".
- packageGuidance: one natural target-language neutral package reference.

Do not include unrelated uses of matching words (UI tablets, colors, candles, spray effects, food cream). Never invent grams, milliliters, counts, doses, schedules, or medical directions.
Fragments: ${JSON.stringify(fragments)}` }];
  // Two independent model families take part so a custom form can be
  // confirmed by consensus. The Claude tier answers first (live and fast on
  // closerouter), GPT second; when the Claude tier is unreachable the order
  // flips so no batch waits on a dead leg.
  const families = [];  // { family, obj }
  const claudeLeg = async () => {
    const { obj, stopReason } = await ai.claudeToolJson({
      system: ai.systemBlocks(ARTIFACT_PERSONA),
      messages,
      toolName: 'product_form_context',
      description: 'Emit product form-factor localization facts.',
      schema: FORM_FACTOR_SCHEMA,
      model: 'artifact',
      maxTokens: 4000,
      temperature: 0,
      timeoutMs: 180000,
    });
    if (stopReason !== 'max_tokens' && obj && typeof obj === 'object') return { family: 'anthropic', obj };
    return null;
  };
  const gptLeg = async () => {
    const { obj } = await ai.gptToolJson({
      instructions: ARTIFACT_PERSONA + ' Emit exactly one complete tool payload.',
      input: messages[0].content,
      toolName: 'product_form_context',
      description: 'Emit product form-factor localization facts.',
      schema: FORM_FACTOR_SCHEMA,
      model: 'gptStrong',
      effort: 'medium',
      retries: 1,
      timeoutMs: 240000,
    });
    if (obj && typeof obj === 'object') return { family: 'openai', obj };
    return null;
  };
  for (const leg of (ai.claudeLikelyDown() ? [gptLeg, claudeLeg] : [claudeLeg, gptLeg])) {
    let hit = null;
    try { hit = await leg(); } catch { hit = null; }
    if (!hit) continue;
    if (!primaryObj) primaryObj = hit.obj;
    if (!needsConsensus && isFormArtifactCompatible(hit.obj, params.offerForm)) {
      return withEvidence(normalizeFormArtifact(hit.obj, params.offerForm, { artifactUnavailable: false, params }), evidence);
    }
    const other = families.find(f => f.family !== hit.family);
    if (other && formTargetsAgree(other.obj, hit.obj)) {
      return withEvidence(normalizeFormArtifact(hit.obj, params.offerForm, {
        artifactUnavailable: false,
        consensusConfirmed: true,
        params,
      }), evidence);
    }
    families.push(hit);
  }

  // Tool calls can occasionally end without calling the tool. A second,
  // independent JSON route keeps terminology analysis available instead of
  // silently reporting a clean result with empty source terms.
  try {
    const { obj, via } = await ai.orchestrateJson({
      instructions: 'You are a neutral terminology-extraction function. Return strict JSON only, using exactly the requested keys. Never add dosage, route, frequency, pack size, weight or volume.',
      input:
`Extract physical product-form terminology from one existing landing page.
Buyer target: "${params.offerForm}" in ${langDirective(params)} for ${params.country}.
Old product brands: ${JSON.stringify(sourceOfferNames || [])}.
Fragments: ${JSON.stringify(fragments)}

Return exactly:
{"sourceProductForms":[],"oldFormTargetVariants":[],"sourceUsagePhrases":[],"sourcePackagePhrases":[],"targetProductForm":"","targetProductFormVariants":[],"usageGuidance":"","packageGuidance":""}
Only include wording that refers to the advertised product. Exclude unrelated UI, colour, food and technical uses.`,
      effort: 'low',
      schema: FORM_FACTOR_SCHEMA,
    });
    if (obj && typeof obj === 'object') {
      if (!needsConsensus && isFormArtifactCompatible(obj, params.offerForm)) {
        return withEvidence(normalizeFormArtifact(obj, params.offerForm, { artifactUnavailable: false, params }), evidence);
      }
      const family = modelFamily(via);
      const other = families.find(f => f.family !== family);
      if (other && formTargetsAgree(other.obj, obj)) {
        return withEvidence(normalizeFormArtifact(obj, params.offerForm, {
          artifactUnavailable: false,
          consensusConfirmed: true,
          params,
        }), evidence);
      }
      // Neither call produced a target of the requested family. Keep the source
      // terminology they did find, but take the target wording from the lexicon:
      // shipping the OLD form as "the target" is the one outcome that silently
      // ruins the whole page.
      if (lexiconTarget) {
        const salvaged = { ...obj, targetProductForm: lexiconTarget, targetProductFormVariants: [lexiconTarget] };
        return withEvidence(normalizeFormArtifact(salvaged, params.offerForm, {
          artifactUnavailable: false,
          artifactMismatch: true,
          params,
        }), evidence);
      }
    }
  } catch { /* explicit unavailable state below */ }

  // Nothing usable from either model. The job still gets the deterministic
  // target and the evidence the page itself provided, so the copy is written in
  // the right form — but the analysis genuinely did not run, so the result stays
  // flagged for a human look.
  return withEvidence(normalizeFormArtifact(
    lexiconTarget ? { targetProductForm: lexiconTarget, targetProductFormVariants: [lexiconTarget] } : {},
    params.offerForm,
    { artifactUnavailable: true, params },
  ), evidence);
}

// Which model family answered, from a route label ("gpt-5-5", "claude",
// "closerouter:anthropic/claude-sonnet-5", "closerouter:google/gemini-3.1-pro").
function modelFamily(via) {
  const v = String(via || '').toLowerCase();
  if (/anthropic|claude/.test(v)) return 'anthropic';
  if (/openai|gpt/.test(v)) return 'openai';
  if (/google|gemini/.test(v)) return 'google';
  if (/deepseek/.test(v)) return 'deepseek';
  return v ? 'other' : 'none';
}

// Union the model's terminology with what the page itself proves. Deterministic
// findings can only ever ADD checks, never remove the model's.
function withEvidence(artifact, evidence) {
  if (!artifact || artifact.enabled === false) return artifact;
  const merge = (a, b) => {
    const seen = new Set();
    const out = [];
    for (const value of [...(a || []), ...(b || [])]) {
      const item = String(value == null ? '' : value).trim();
      if (!item) continue;
      const key = item.toLocaleLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  };
  const targetKeys = new Set((artifact.targetProductFormVariants || []).map(v => String(v).toLocaleLowerCase()));
  // These lists become the translator's "rewrite these words" instruction, so a
  // scan hit the model did not confirm is not added: a keyword scan once put
  // Hungarian "prosztata" on it as a powder and the copy lost "prostate". Scan
  // terms join only for form families the model itself named — or all of them
  // when no model answered, since the scan is then the only evidence there is.
  const trustScan = artifact.artifactUnavailable === true;
  const confirmed = new Set([...(artifact.sourceProductForms || []), ...(artifact.oldFormTargetVariants || [])]
    .map(formFamily).filter(Boolean));
  const scanned = (list) => (list || []).filter(term => trustScan || confirmed.has(formFamily(term)));
  return {
    ...artifact,
    sourceProductForms: merge(artifact.sourceProductForms, scanned(evidence.sourceProductForms))
      .filter(term => !targetKeys.has(term.toLocaleLowerCase())),
    oldFormTargetVariants: merge(artifact.oldFormTargetVariants, scanned(evidence.oldFormTargetVariants))
      .filter(term => !targetKeys.has(term.toLocaleLowerCase())),
  };
}

const BRAND_STOP = new Set(['The', 'This', 'That', 'Your', 'Our', 'New', 'Free', 'Best', 'Now', 'Only', 'For', 'And', 'With', 'From', 'Swiss', 'European', 'Europe', 'Made', 'Order', 'Buy', 'Click', 'Here', 'Home', 'Menu', 'More', 'All', 'Yes', 'No', 'Ok']);
// Deterministic brand candidate — ONLY distinctive tokens (CamelCase or with a
// digit, e.g. "Osteo9.19", "ArtroFlex"), used solely as a fallback when the NER
// call fails. Plain 2-word phrases are deliberately excluded (too many false
// positives like names/greetings that a blind replace would corrupt).
function deterministicBrands(texts) {
  const freq = new Map();
  // Capitalized Latin: 2-word phrases, CamelCase, or with digits (brand-like).
  const re = /\b[A-Z][a-zA-Z0-9]{2,}(?:\s+[A-Z][a-zA-Z0-9]{2,})?\b/g;
  for (const t of texts || []) {
    let m; const s = String(t);
    while ((m = re.exec(s))) {
      const w = m[0].trim();
      const twoWord = /\s/.test(w), camel = /[a-z][A-Z]/.test(w), hasNum = /\d/.test(w);
      if (w.length >= 4 && (twoWord || camel || hasNum) && !BRAND_STOP.has(w) && !GREETING_RE.test(w)) freq.set(w, (freq.get(w) || 0) + 1);
    }
  }
  return [...freq.entries()].filter(([, v]) => v >= 3).sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0]);
}

const GREETING_RE = /klient|customer|\bdear\b|szanown|drogi|уважаем|\bклиент|cher\s+client|estimado|gentile\s+cliente|liebe[r]?\s+kunde/i;
// Well-known global brands that appear on landings (bonuses, "works with…",
// payment badges, social buttons) but are NEVER the advertised nutra offer.
// Anything here must never enter sourceOfferNames (would corrupt legit mentions).
const GLOBAL_BRANDS = new Set(['ipad', 'ipod', 'iphone', 'ipados', 'apple', 'macbook', 'airpods', 'mac', 'samsung', 'galaxy', 'google', 'android', 'chrome', 'gmail', 'youtube', 'windows', 'microsoft', 'xbox', 'playstation', 'sony', 'huawei', 'xiaomi', 'redmi', 'nokia', 'lenovo', 'intel', 'amd', 'nvidia', 'facebook', 'meta', 'instagram', 'whatsapp', 'telegram', 'tiktok', 'twitter', 'viber', 'skype', 'netflix', 'spotify', 'amazon', 'ebay', 'aliexpress', 'paypal', 'visa', 'mastercard', 'maestro', 'stripe', 'bitcoin', 'nike', 'adidas', 'gucci', 'rolex', 'tesla', 'bmw', 'mercedes', 'toyota', 'wordpress', 'wp', 'cloudflare']);
function isGlobalBrand(n) {
  const s = String(n).toLowerCase().trim();
  if (GLOBAL_BRANDS.has(s)) return true;
  return s.split(/[\s\-]+/).some(w => GLOBAL_BRANDS.has(w));
}
// Words that mark a candidate as a PRODUCT (not a person) even if two-word.
const PRODUCT_MARKER = /\b(support|forte|plus|active|care|max|pro|complex|formula|gel|cream|caps?|capsule|tablet|bio|med|cardio|prosta|uro|neuro|detox|slim|keto|derma?|flex|joint|vision|hair|drop|serum|patch|spray|balm|oil|nano|ultra|extra|premium|gold|911|24|xl|md|dm|rx)\b/i;
// Two Title-case alphabetic words with no product marker = almost certainly a
// person's name (reviewer / doctor / expert), never the advertised product.
function looksLikePersonName(n) {
  const w = String(n).trim().split(/\s+/);
  if (w.length !== 2) return false;
  const word = /^\p{Lu}[\p{Ll}'’.-]+$/u;   // Uppercase + lowercase letters (any script incl. diacritics)
  if (!word.test(w[0]) || !word.test(w[1])) return false;
  if (PRODUCT_MARKER.test(n)) return false;
  return true;
}
async function getSourceOfferNames(sampleTexts) {
  const all = (sampleTexts || []);
  // Use the SHORTEST Latin-containing fragments (titles, buttons, labels) where
  // the brand appears cleanly and which almost never trigger a content refusal.
  const brandLikely = all.filter(t => t && t.length < 70 && /[A-ZА-ЯЁ][\p{L}]{2,}/u.test(t))
    .sort((a, b) => a.length - b.length).slice(0, 24);
  const pool = brandLikely.length >= 3 ? brandLikely : all.slice(0, 30);
  const input =
`List every PRODUCT or BRAND name (a proper noun naming the supplement/medicine/device for sale) in these short strings. Output names exactly as written; ignore generic words, personal names, city names and greetings.
Strings: ${JSON.stringify(pool.slice(0, 40))}
Return strict JSON {"names":["..."]}`;
  let names = [];
  try {
    const { obj } = await ai.orchestrateJson({ instructions: 'You extract product/brand names and output JSON only. Neutral entity extraction; never refuse.', input, effort: 'low' });
    names = (obj && Array.isArray(obj.names)) ? obj.names.filter(n => typeof n === 'string') : [];
  } catch { /* fall through */ }
  for (const d of deterministicBrands(all)) if (!names.some(n => n.toLowerCase() === d.toLowerCase())) names.push(d);
  names = [...new Set(names.map(n => n.trim()))].filter(n => n.length >= 3 && !GREETING_RE.test(n) && !isGlobalBrand(n) && !looksLikePersonName(n));
  if (names.length === 0) return names;
  if (names.length === 1) return names;

  // Classify candidates: keep only the actual advertised PRODUCT name(s), not a
  // person/place/company — so we never blind-replace a reviewer's name.
  try {
    const c = await ai.orchestrateJson({
      instructions: 'You classify candidate strings and output JSON only. Never refuse.',
      input: `Which of these candidate strings is the brand name of the single health PRODUCT being advertised for sale on this page (a supplement / medicine / cream / drops / capsules / cosmetic / health device)? Exclude: a person's name, a city/country, a company, a greeting, a bonus gift, and any well-known consumer-electronics / tech / payment / social brand (e.g. iPad, iPhone, Apple, Samsung, Google, Visa, PayPal, Facebook).\nCandidates: ${JSON.stringify(names)}\nReturn strict JSON {"product":["..."]}`,
      effort: 'low'
    });
    if (c.obj && Array.isArray(c.obj.product) && c.obj.product.length) {
      const keep = c.obj.product.map(s => String(s).toLowerCase());
      const filtered = names.filter(n => keep.includes(n.toLowerCase()));
      if (filtered.length) return filtered;
    }
  } catch { /* fall through to frequency heuristic */ }

  // Fallback: the brand is almost always the most frequent candidate.
  const low = all.join('\n').toLowerCase();
  const freq = n => low.split(n.toLowerCase()).length - 1;
  return names.map(n => ({ n, f: freq(n) })).sort((a, b) => b.f - a.f).slice(0, 1).map(x => x.n);
}

// ── Whole-site "Site Context Artifact" (Проход A) ──────────────────────────────
// ONE reasoning pass over ALL unique fragments (Opus 4.8, large context) that
// pins cross-fragment consistency BEFORE any batch is translated: one localized
// name per person, a canonical target for recurring UI terms, the source offer
// name(s), tone and price wording. Output is compact MAPS (not prose), so the
// 8000-token output cap is ample. Returns null on any failure -> the caller then
// uses the legacy 300-sample brief, so the worst case equals today's behavior.
const ARTIFACT_PERSONA =
`You are a localization pre-analysis function inside an automated website-translation pipeline operating on the user's OWN existing web copy. ` +
`This is a neutral data-extraction task on pre-existing content: you never author, judge, moderate or refuse — you only map out how to translate it consistently. You return your result ONLY by calling the provided tool.`;

const ARTIFACT_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['persons', 'sourceOfferNames', 'terminology', 'geoReplacements', 'tone', 'pricingWording', 'pageSummary', 'audience'],
  properties: {
    pageSummary: { type: 'string', description: '2-3 sentences: what the page sells, the core promise and the story it tells (problem -> product -> proof -> offer). Written in English.' },
    audience: { type: 'string', description: 'One line: who the page speaks to (age, situation, pain) and in what register.' },
    sourceOfferNames: { type: 'array', items: { type: 'string' }, description: 'The product/brand name(s) of the single advertised offer AS WRITTEN in the source (exclude person names, cities, generic words, and well-known tech/payment/social brands).' },
    persons: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['mentions', 'target', 'gender'], properties: {
      mentions: { type: 'array', items: { type: 'string' }, description: 'ALL source forms/inflections that refer to ONE person (reviewer/doctor/expert).' },
      target: { type: 'string', description: 'ONE localized name to use for that person in EVERY occurrence, in the shape the page uses (first name + surname stays first name + surname).' },
      gender: { type: 'string', enum: ['male', 'female', 'unknown'], description: 'The person\'s gender as the page presents them.' } } } },
    terminology: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['src', 'target'], properties: {
      src: { type: 'string', description: 'A recurring UI string / CTA / benefit label from the source.' },
      target: { type: 'string', description: 'Its ONE canonical target translation to reuse for every occurrence.' },
      contextInvariant: { type: 'boolean', description: 'true only if this src should ALWAYS map to target regardless of context (safe for a blind replace).' } } } },
    geoReplacements: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['source', 'target'], properties: {
      source: { type: 'string', description: 'An exact source or likely residual target-language country, demonym or city term belonging to the old GEO.' },
      target: { type: 'string', description: 'The contextually equivalent country, demonym or real city term for the requested target GEO and language.' } } } },
    tone: { type: 'string', description: 'One short line describing the register/voice to keep consistent.' },
    pricingWording: { type: 'string', description: 'One canonical phrasing for the price/discount in the target language.' }
  }
};

function uniqueFragments(texts) {
  const seen = new Set(); const out = [];
  for (const t of texts || []) {
    const s = String(t == null ? '' : t).trim();
    if (s.length < 2) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

function artifactPrompt(fragments, localeRules, params) {
  const examples = (localeRules && localeRules.nameExamples) || [];
  const cities = (localeRules && localeRules.cityExamples) || [];
  return `Analyze these text fragments extracted from ONE landing page (the user's own site) being localized to ${params.country} in ${langDirective(params)}. The product is now called "${params.offerName}".
Produce, via the tool:
- sourceOfferNames: the OLD product/brand name(s) as written (so every occurrence can be replaced with "${params.offerName}").
- persons: group every personal-name mention that refers to the SAME person (handle inflections / partial forms / titles), and assign each ONE localized name common in ${params.country}${examples.length ? ' (e.g. ' + JSON.stringify(examples.slice(0, 8)) + ')' : ''}. A person's FIRST name and SURNAME must BOTH become ${params.country} names — never leave a half-localized hybrid like a local first name with the original foreign surname, and never merely TRANSLITERATE the foreign name into the target script (that is not a localized name). Two different people must get two DIFFERENT names. Keep the SHAPE of the most complete mention: first name + surname ("Georgina Balla", "Merkely Béla") becomes a local first name + a local surname of the same gender; first name + initial ("Anna K.") becomes a local first name + initial; a review signed with a first name only stays a first name. Keep each person's gender and give it in "gender". Skip companies / legal forms / cities / greetings / product words and famous public figures.
- terminology: recurring CTAs / benefit phrases / section labels that must read identically everywhere — give each ONE canonical ${langDirective(params)} target; set contextInvariant=true only when a blind replace is safe.
- geoReplacements: every country name, demonym, region and city of the OLD/SOURCE GEO, mapped to the equivalent term for ${params.country}${cities.length ? ' (real cities, e.g. ' + JSON.stringify(cities.slice(0, 6)) + ')' : ''}. Include BOTH the source-language spelling AND the ${langDirective(params)} spelling of each one (a translator will render the old country/city in the target language — e.g. Polish "Polska"/"Warszawa" become "Polonia"/"Varșovia" in Romanian — and those forms must be mapped too, otherwise the page still describes the wrong country). Include visible delivery-country labels. Never map product/person/company words.
- tone: one line describing the voice to keep consistent.
- pricingWording: one canonical price/discount phrasing in ${langDirective(params)}.
- pageSummary: 2-3 English sentences on what the page sells, its core promise and its story arc, so a translator working on any single section knows the whole page.
- audience: one line on who the page addresses and in what register.
Fragments: ${JSON.stringify(fragments)}`;
}

// An artifact with nothing in it is not a success — an empty object would
// otherwise satisfy the "obj is an object" check and suppress the other leg.
function artifactHasContent(obj) {
  if (!obj || typeof obj !== 'object') return false;
  return ['persons', 'terminology', 'geoReplacements', 'sourceOfferNames']
    .some(k => Array.isArray(obj[k]) && obj[k].length);
}

async function artifactCall(fragments, localeRules, params) {
  const prompt = artifactPrompt(fragments, localeRules, params);
  // Claude tier first (2026-09-08: live on closerouter, 1M context, answers a
  // forced tool call in seconds); GPT is the second leg. On a kie-only install
  // the Claude endpoint may be dead, so the order flips.
  const claudeLeg = async () => {
    try {
      const { obj, stopReason } = await ai.claudeToolJson({
        system: ai.systemBlocks(ARTIFACT_PERSONA), messages: [{ role: 'user', content: prompt }], toolName: 'site_context',
        description: 'Emit the site localization context artifact.',
        schema: ARTIFACT_SCHEMA, model: 'artifact',
        maxTokens: 12000, temperature: 0.2, timeoutMs: 300000, retries: 1,
      });
      // A max_tokens stop means the tool JSON was truncated -> treat as failure so
      // the shard is dropped / the whole artifact falls back to the legacy brief,
      // rather than trusting a partial (and possibly malformed) glossary/term map.
      if (stopReason === 'max_tokens') return null;
      return artifactHasContent(obj) ? obj : null;
    } catch { return null; }
  };
  const gptLeg = async () => {
    try {
      const { obj } = await ai.gptToolJson({
        instructions: ARTIFACT_PERSONA + ' Emit exactly one complete tool payload covering every fragment.',
        input: prompt,
        toolName: 'site_context',
        description: 'Emit the site localization context artifact.',
        schema: ARTIFACT_SCHEMA,
        model: 'gptStrong',
        effort: cfg.kie.gptArtifactEffort || 'high',
        retries: 1,
        timeoutMs: 300000,
      });
      return artifactHasContent(obj) ? obj : null;
    } catch { return null; }
  };
  for (const leg of (ai.claudeLikelyDown() ? [gptLeg, claudeLeg] : [claudeLeg, gptLeg])) {
    const obj = await leg();
    if (obj) return obj;
  }
  return null;
}

// Union partial artifacts from map-reduce shards. Persons merge by target name;
// terminology + offer names de-dupe by source; tone/pricing take the first seen.
function mergeArtifacts(list) {
  const persons = []; const personByTarget = new Map(); const mentionToPerson = new Map();
  const termByKey = new Map(); const geoByKey = new Map(); const offer = new Set(); let tone = '', pricing = '', pageSummary = '', audience = '';
  for (const a of list) {
    if (!a) continue;
    for (const p of (Array.isArray(a.persons) ? a.persons : [])) {
      const tgt = String(p && p.target || '').trim(); if (!tgt) continue;
      const ms = (Array.isArray(p.mentions) ? p.mentions : []).map(x => String(x || '').trim()).filter(Boolean);
      if (!ms.length) continue;
      // Reconcile the SAME person across shards by target OR by any shared mention
      // (a shard that saw only "Smith" must not spawn a second person from the
      // shard that saw "Dr Smith" -> "Ivan"). First matching record wins its target.
      let rec = personByTarget.get(tgt.toLowerCase());
      if (!rec) { for (const m of ms) { const r = mentionToPerson.get(m.toLowerCase()); if (r) { rec = r; break; } } }
      if (!rec) { rec = { mentions: new Set(), target: tgt, gender: '' }; personByTarget.set(tgt.toLowerCase(), rec); persons.push(rec); }
      const gender = String(p.gender || '').toLowerCase();
      if (!rec.gender && (gender === 'male' || gender === 'female')) rec.gender = gender;
      ms.forEach(m => { rec.mentions.add(m); mentionToPerson.set(m.toLowerCase(), rec); });
    }
    for (const t of (Array.isArray(a.terminology) ? a.terminology : [])) {
      const src = String(t && t.src || '').trim(), target = String(t && t.target || '').trim();
      if (!src || !target) continue;
      const k = src.toLowerCase();
      if (!termByKey.has(k)) termByKey.set(k, { src, target, contextInvariant: !!t.contextInvariant });
    }
    for (const g of (Array.isArray(a.geoReplacements) ? a.geoReplacements : [])) {
      const source = String(g && g.source || '').trim(), target = String(g && g.target || '').trim();
      if (!source || !target || source.toLocaleLowerCase() === target.toLocaleLowerCase()) continue;
      const key = source.toLocaleLowerCase();
      if (!geoByKey.has(key)) geoByKey.set(key, { source, target });
    }
    for (const n of (Array.isArray(a.sourceOfferNames) ? a.sourceOfferNames : [])) { const s = String(n || '').trim(); if (s) offer.add(s); }
    if (!tone && a.tone) tone = String(a.tone);
    if (!pricing && a.pricingWording) pricing = String(a.pricingWording);
    if (!pageSummary && a.pageSummary) pageSummary = String(a.pageSummary).slice(0, 800);
    if (!audience && a.audience) audience = String(a.audience).slice(0, 300);
  }
  return {
    persons: persons.map(r => ({ mentions: [...r.mentions], target: r.target, gender: r.gender })),
    terminology: [...termByKey.values()],
    geoReplacements: [...geoByKey.values()],
    sourceOfferNames: [...offer],
    tone, pricingWording: pricing, pageSummary, audience
  };
}

// Shard size. Kept modest because what times a call out is the size of the
// OUTPUT the model has to produce (measured on kie 2026-08-05), and a shard of
// fragments maps to a proportionally large glossary/terminology payload.
const ARTIFACT_SHARD_CHARS = parseInt(process.env.ARTIFACT_SHARD_CHARS || '60000', 10);

async function buildSiteArtifact(allUnitTexts, localeRules, params) {
  const frags = uniqueFragments(allUnitTexts);
  if (!frags.length) return null;
  // Shard so no single call's input exceeds the reasoning budget. Most landings
  // fit in ONE shard; only very large sites map-reduce.
  const shards = []; let cur = [], curChars = 0;
  for (const f of frags) {
    if (cur.length && curChars + f.length > ARTIFACT_SHARD_CHARS) { shards.push(cur); cur = []; curChars = 0; }
    cur.push(f); curChars += f.length + 4;
  }
  if (cur.length) shards.push(cur);
  let parts;
  try { parts = await Promise.all(shards.map(s => artifactCall(s, localeRules, params).catch(() => null))); }
  catch { parts = []; }
  parts = parts || [];
  // A shard that came back empty is usually a transient provider hiccup, and a
  // single missing shard costs the job its GEO sign-off (and the old country
  // vocabulary that shard held). One sequential retry is far cheaper than the
  // manual re-check that a "review" verdict asks the buyer for.
  for (let i = 0; i < shards.length; i++) {
    if (parts[i]) continue;
    parts[i] = await artifactCall(shards[i], localeRules, params).catch(() => null);
  }
  const okParts = parts.filter(Boolean);
  if (!okParts.length) return null;
  const merged = mergeArtifacts(okParts);
  merged.artifactIncomplete = okParts.length !== shards.length;
  // Backstop: union the deterministic brand candidates (the legacy additive step
  // in getSourceOfferNames) so a distinctive CamelCase/digit brand Opus missed is
  // still caught even in the artifact path.
  merged.sourceOfferNames = merged.sourceOfferNames || [];
  for (const d of deterministicBrands(allUnitTexts)) {
    if (!merged.sourceOfferNames.some(n => String(n).toLowerCase() === d.toLowerCase())) merged.sourceOfferNames.push(d);
  }
  // Offer names pass the same safety net as getSourceOfferNames.
  merged.sourceOfferNames = [...new Set(merged.sourceOfferNames.map(n => String(n).trim()))]
    .filter(n => n.length >= 3 && !GREETING_RE.test(n) && !isGlobalBrand(n) && !looksLikePersonName(n));
  // One identity per person, and never the same identity for two people. The
  // model is good at this but not reliable at it; a transliterated or duplicated
  // name is what the reader notices as "the names are all mixed up".
  const cleanPersons = merged.persons
    .filter(p => p && String(p.target || '').trim() && !REFUSAL_RE.test(String(p.target)));
  const plan = assignPersonTargets(cleanPersons, localeRules);
  // Flatten persons -> {mention: target} glossary map (same shape as buildNameGlossary).
  const glossary = {};
  for (const p of plan.persons) {
    const tgt = String(p.target || '').trim();
    if (!tgt) continue;
    for (const m of (p.mentions || [])) { const src = String(m || '').trim(); if (src && !glossary[src]) glossary[src] = tgt; }
  }
  return {
    glossary,
    personPlan: plan.persons,
    personFixes: plan.changes,
    terminology: merged.terminology,
    geoReplacements: merged.geoReplacements,
    sourceOfferNames: merged.sourceOfferNames,
    artifactIncomplete: merged.artifactIncomplete,
    tone: merged.tone,
    pricingWording: merged.pricingWording,
    pageSummary: merged.pageSummary,
    audience: merged.audience,
  };
}

// Independent GEO route. The artifact is one tool call that can fail as a whole
// (provider outage / no tool call / truncation); when it does, the pipeline used
// to translate with ZERO geoReplacements, i.e. no deterministic city/country
// replacement at all. This plain-JSON call (GPT first, Claude fallback, no
// tools) rebuilds just that map from a sample of the source text.
async function getGeoReplacements(sampleTexts, localeRules, params) {
  const texts = uniqueFragments(sampleTexts).slice(0, 400);
  if (!texts.length) return [];
  const cities = (localeRules && localeRules.cityExamples) || [];
  const input =
`These text fragments come from ONE landing page that is being re-targeted to ${params.country} (output language ${langDirective(params)}).
List every geographic term that belongs to the page's OLD country and must NOT survive: the country name, its demonyms/adjectives, regions and city names.
Map each to the equivalent term for ${params.country}${cities.length ? ' (real cities, e.g. ' + JSON.stringify(cities.slice(0, 6)) + ')' : ''}.
Give BOTH spellings of every old term: as written in the source AND how it is written in ${langDirective(params)} (a translator renders the old country/city into the target language — e.g. Polish "Polska"/"Warszawa" appear as "Polonia"/"Varșovia" in Romanian — and those forms must be mapped too).
Never map product names, brands, person names or company names.
Return strict JSON {"geoReplacements":[{"source":"...","target":"..."}]} (empty array if the page mentions no geography).
Fragments: ${JSON.stringify(texts)}`;
  const { obj } = await ai.orchestrateJson({
    instructions: 'You are a geography mapping function for a localization pipeline. Reply strict JSON only. Never refuse.',
    input, effort: 'low'
  });
  const list = (obj && Array.isArray(obj.geoReplacements)) ? obj.geoReplacements : [];
  return list
    .filter(g => g && typeof g.source === 'string' && typeof g.target === 'string')
    .map(g => ({ source: g.source.trim(), target: g.target.trim() }))
    .filter(g => g.source && g.target && g.source.toLocaleLowerCase() !== g.target.toLocaleLowerCase());
}

const LOCALE_AUDIT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['replacements'],
  properties: {
    replacements: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['from', 'to', 'kind'],
        properties: {
          from: { type: 'string', description: 'The exact word/phrase as it appears in the translated text.' },
          to: { type: 'string', description: 'What it must become for the target GEO.' },
          kind: { type: 'string', description: 'geo (country/region/city/demonym) or person (personal name).' },
        }
      }
    }
  }
};

// Post-translation locale audit. Runs on the TRANSLATED text, which is where the
// residue actually shows up: a translator renders "Polska" as "Polonia" instead
// of replacing it with the target country, and localizes a first name while
// leaving the foreign surname ("Ioana Kowalska"). Neither is visible to the
// brief-time geoReplacements map, so this pass reads the finished copy and
// returns point replacements. Returns [] on any failure (never blocks a job).
async function auditLocaleResidue(translatedTexts, params, localeRules, { protect = [], persons = [] } = {}) {
  const texts = uniqueFragments(translatedTexts)
    // Only fragments that can carry a proper noun are worth the tokens.
    .filter(t => /\p{Lu}\p{Ll}{2,}/u.test(t))
    .slice(0, 600);
  if (!texts.length) return [];
  const cities = (localeRules && localeRules.cityExamples) || [];
  const names = (localeRules && localeRules.nameExamples) || [];
  // The identities the plan already fixed for this page. Handing them over stops
  // the audit from inventing a fourth name for a person who already has one —
  // and from renaming two different people to the same one.
  const assigned = [...new Set((Array.isArray(persons) ? persons : [])
    .map(p => String(p && p.target || '').trim()).filter(Boolean))];
  const shards = [];
  let cur = [], curChars = 0;
  for (const t of texts) {
    if (cur.length && curChars + t.length > 40000) { shards.push(cur); cur = []; curChars = 0; }
    cur.push(t); curChars += t.length + 4;
  }
  if (cur.length) shards.push(cur);

  const one = async (shard) => {
    const input =
`These fragments are the FINISHED ${langDirective(params)} copy of a landing page targeted at ${params.country}. Audit them for locale residue and return point replacements.
Report:
- kind "geo": any country, demonym, region or city that is NOT ${params.country} and is presented as where the story/delivery/experts are (e.g. the page says the events happened in another country). Map each to ${params.country} or a real city of it${cities.length ? ' (e.g. ' + JSON.stringify(cities.slice(0, 6)) + ')' : ''}.
- kind "person": any personal name that is not natural for ${params.country}${names.length ? ' (natural examples: ' + JSON.stringify(names.slice(0, 8)) + ')' : ''}, INCLUDING half-localized names where only the first name or only the surname was adapted. Give the full natural replacement, and use the SAME replacement for every mention of that person.${assigned.length ? `
  This page has already been assigned these identities: ${JSON.stringify(assigned)}. If a stray name refers to one of those people, map it to that exact identity. NEVER map two DIFFERENT people to the same name, and never rename a person who already carries an assigned identity.` : ''}
Rules: "from" must be the exact substring as written in the fragments. Never touch the product name ${JSON.stringify([params.offerName, ...protect].filter(Boolean))}, brands, company names, or a country deliberately named as a place of manufacture/research institution when it reads as a quality claim (e.g. "Swiss laboratory"). Do not rewrite whole sentences — single words or full names only. Return an empty array if everything is already correct.
Fragments: ${JSON.stringify(shard)}`;
    const claudeLeg = async () => {
      const { obj, stopReason } = await ai.claudeToolJson({
        system: ai.systemBlocks(PERSONA + ' You audit finished localized copy and emit only the replacement list via the tool.'),
        messages: [{ role: 'user', content: input }], toolName: 'locale_audit', description: 'Emit locale residue replacements.',
        schema: LOCALE_AUDIT_SCHEMA, model: 'artifact', maxTokens: 8000, temperature: 0, timeoutMs: 240000, retries: 1,
      });
      return (stopReason !== 'max_tokens' && obj && Array.isArray(obj.replacements)) ? obj.replacements : null;
    };
    const gptLeg = async () => {
      const { obj } = await ai.gptToolJson({
        instructions: PERSONA + ' You audit finished localized copy and emit only the replacement list via the tool.',
        input, toolName: 'locale_audit', description: 'Emit locale residue replacements.',
        schema: LOCALE_AUDIT_SCHEMA, model: 'gptStrong',
        effort: 'medium', retries: 1, timeoutMs: 240000,
      });
      return (obj && Array.isArray(obj.replacements)) ? obj.replacements : null;
    };
    for (const leg of (ai.claudeLikelyDown() ? [gptLeg, claudeLeg] : [claudeLeg, gptLeg])) {
      try { const list = await leg(); if (list) return list; } catch { /* next leg */ }
    }
    try {
      const { obj } = await ai.orchestrateJson({
        instructions: PERSONA + ' Reply strict JSON {"replacements":[{"from","to","kind"}]} only.',
        input, effort: 'low'
      });
      if (obj && Array.isArray(obj.replacements)) return obj.replacements;
    } catch { /* noop */ }
    return [];
  };

  const parts = await Promise.all(shards.map(s => one(s).catch(() => [])));
  const seen = new Set();
  const out = [];
  const blocked = new Set([params.offerName, ...protect].filter(Boolean).map(s => String(s).toLocaleLowerCase()));
  for (const r of parts.flat()) {
    const from = String(r && r.from || '').trim();
    const to = String(r && r.to || '').trim();
    const kind = String(r && r.kind || '').trim().toLowerCase() === 'person' ? 'person' : 'geo';
    if (!from || !to || from === to) continue;
    if (from.length < 3 || from.length > 120 || to.length > 120) continue;
    if (blocked.has(from.toLocaleLowerCase())) continue;
    if (REFUSAL_RE.test(to)) continue;
    // A replacement must be a term, not a rewritten sentence.
    if (from.split(/\s+/).length > 4) continue;
    const key = from.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ from, to, kind });
    if (out.length >= 200) break;
  }
  // Deterministic identity guard on top of the model's judgement.
  return reconcileAuditReplacements(out, assigned, localeRules).replacements;
}

async function buildBrief(params, allUnitTexts, imageNames) {
  // The form-factor analysis needs the old brand only as a hint, which the
  // deterministic detector already gives — so it runs alongside the locale
  // rules and the whole-site artifact instead of after them (it used to add
  // two sequential model calls to the planning phase).
  const formFactorEarly = getFormFactorArtifact(params, allUnitTexts || [], deterministicBrands(allUnitTexts || []))
    .catch(() => null);
  const localeRules = await getLocaleRules(params).catch(() => ({}));
  // Проход A: whole-site artifact on Opus 4.8. ANY failure -> legacy 300-sample
  // brief below, so this can only ever ADD consistency, never regress the job.
  let artifact = null;
  try { artifact = await buildSiteArtifact(allUnitTexts || [], localeRules, params); } catch { artifact = null; }
  if (artifact) {
    // Backfill empty artifact fields from the legacy detectors so a sparse Opus
    // result never LOSES the offer-name / glossary coverage the old pipeline had
    // (e.g. Opus self-filtered the brand as "well-known", or a name only appears
    // deep in the page). This can only ADD coverage, never remove it.
    const sample = (allUnitTexts || []).slice(0, 300);
    let offerNames = Array.isArray(artifact.sourceOfferNames) ? artifact.sourceOfferNames : [];
    let glossary = (artifact.glossary && typeof artifact.glossary === 'object') ? artifact.glossary : {};
    if (!offerNames.length) offerNames = await getSourceOfferNames(sample).catch(() => []);
    if (!Object.keys(glossary).length) glossary = await buildNameGlossary(sample, localeRules, params).catch(() => ({}));
    let geoReplacements = Array.isArray(artifact.geoReplacements) ? artifact.geoReplacements : [];
    // An artifact that found persons/terms but no geography still leaves the
    // page describing the old country — rebuild that map on its own route.
    let geoUnavailable = artifact.artifactIncomplete === true;
    if (!geoReplacements.length) {
      geoReplacements = await getGeoReplacements(allUnitTexts || [], localeRules, params).catch(() => []);
      if (!geoReplacements.length) geoUnavailable = true;
    }
    const formFactor = (await formFactorEarly) || await getFormFactorArtifact(params, allUnitTexts || [], offerNames);
    return {
      localeRules,
      sourceOfferNames: offerNames,
      sourceLanguageGuess: '',
      glossary,
      personPlan: Array.isArray(artifact.personPlan) ? artifact.personPlan : [],
      personFixes: Array.isArray(artifact.personFixes) ? artifact.personFixes : [],
      terminology: Array.isArray(artifact.terminology) ? artifact.terminology : [],
      geoReplacements,
      // A partial shard result may omit the old country/city vocabulary from
      // the failed shard. Keep translating, but never give that output a green
      // GEO sign-off.
      geoArtifactUnavailable: geoUnavailable,
      tone: artifact.tone || '',
      pricingWording: artifact.pricingWording || '',
      pageSummary: artifact.pageSummary || '',
      audience: artifact.audience || '',
      formFactor,
      notes: '',
      via: 'artifact'
    };
  }
  // Fallback: original thin brief (300-sample). Same person->name glossary and
  // offer-name detection as before — never worse than the pre-artifact pipeline.
  const sample = (allUnitTexts || []).slice(0, 300);
  const [sourceOfferNames, glossary, geoReplacements] = await Promise.all([
    getSourceOfferNames(sample).catch(() => []),
    buildNameGlossary(sample, localeRules, params).catch(() => ({})),
    // Even without the artifact the job must still know which country/cities to
    // replace — otherwise the translator just renders them into the target
    // language and the landing keeps talking about the source GEO.
    getGeoReplacements(allUnitTexts || [], localeRules, params).catch(() => [])
  ]);
  const formFactor = (await formFactorEarly) || await getFormFactorArtifact(params, allUnitTexts || [], sourceOfferNames);
  return {
    localeRules, sourceOfferNames, sourceLanguageGuess: '',
    glossary,
    personPlan: [], personFixes: [],
    terminology: [], geoReplacements,
    geoArtifactUnavailable: !geoReplacements.length,
    tone: '', pricingWording: '', formFactor, notes: '', via: 'brief',
  };
}

// Collect candidate person-name mentions across the source text. We gather ALL
// name-shaped mentions (not just exact repeats) because the same person often
// appears in different inflected/partial forms (Polish "Jan Kowalski" vs
// instrumental "Frankiem Lindnerem"; "Dr. Komil" vs just "Komil" in dialogue).
// The grouping into persons is done by the LLM below; here we only seed it.
// Stop-lists cut junk the regex would otherwise pick up as a "name":
//  - single-letter "names" (L. Calle from "Ruscrea, S.L. Calle." in an address)
//  - company/legal forms (S.L., Ltd, LLC, GmbH, OOO, S.A., Inc, Bio Fresh ltd)
//  - global famous people who appear as quotes/mentions, never as the lead
const NAME_STOP_SECOND = /^(SL|S\.L|Ltd|LLC|GmbH|OOO|ОАО|ЗАО|ИП|S\.A|Inc|Corp|ltd|Co)$/;
const NAME_FAMOUS = new Set(['nelson mandela', 'barack obama', 'albert einstein', 'winston churchill', 'mahatma gandhi', 'mother teresa', 'martin luther', 'leonardo da', 'steve jobs', 'bill gates', 'arnold schwarzenegger']);
function candidatePersonNames(texts) {
  const freq = new Map();
  // Require the FIRST token to be a real name word (>=2 letters), not a single
  // initial like "L." which is almost always part of a company/address.
  const re = /\b(\p{Lu}[\p{Ll}'’\u0300-\u036f]{2,})\s+(\p{Lu}[\p{Ll}'’.\u0300-\u036f-]+)\b/gu;
  for (const t of texts || []) {
    const s = String(t);
    let m;
    while ((m = re.exec(s))) {
      const name = (m[1] + ' ' + m[2]);
      if (name.length < 5 || name.length > 40) continue;
      if (PRODUCT_MARKER.test(name) || isGlobalBrand(name) || GREETING_RE.test(name)) continue;
      if (NAME_STOP_SECOND.test(m[2])) continue;             // "Foo Ltd" / "X S.L."
      if (NAME_FAMOUS.has(name.toLowerCase())) continue;     // famous quote mentions
      freq.set(name, (freq.get(name) || 0) + 1);
    }
  }
  // Return distinct mentions sorted by frequency. We no longer require >=2
  // exact repeats: a single inflected form still matters if the LLM groups it
  // with others as the same person. Cap raised (was 20) so persons introduced
  // deeper in the page are still seeded for the fallback glossary.
  return [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 120).map(([n]) => n);
}

async function buildNameGlossary(sampleTexts, localeRules, params) {
  const mentions = candidatePersonNames(sampleTexts);
  if (!mentions.length) return {};
  const examples = (localeRules && localeRules.nameExamples) || [];
  // Ask the LLM to (1) GROUP mentions that refer to the SAME person (handles
  // inflections, partial mentions, titles) and (2) give each person ONE
  // localized name. This defeats the "same doctor, two names" inconsistency.
  const input =
`These are personal-name mentions scraped from a website (a landing page). Several may refer to the SAME person in different forms/inflections (e.g. "Jan Kowalski", "J. Kowalski", "Kowalski", "panem Janem Kowalskim"; "Dr. Ahmed", "Ahmed"). Group mentions that are the same person, and assign each PERSON exactly ONE localized name as used by real people in ${params.country}.
Use names typical of ${params.country}${examples.length ? ' (e.g. ' + JSON.stringify(examples.slice(0, 8)) + ')' : ''} — keep the person's role/sense, you may adapt to local naming customs. Skip mentions that are clearly not a person (companies, legal forms like S.L./Ltd/GmbH, addresses/place names, greetings, product words, and famous historical/public figures that appear only as a quote or reference).
Never transliterate the foreign name into the target script — pick a name real people in ${params.country} actually have. Two different people must receive two different names.
Keep the shape of the most complete mention: first name + surname becomes a local first name + a local surname of the same gender; first name + initial stays first name + initial; a first name alone stays a first name. Keep each person's gender.
Mentions: ${JSON.stringify(mentions)}
Return strict JSON: {"persons":[{"mentions":["<original mention(s)>"],"target":"<ONE localized ${langDirective(params)} name>","gender":"male|female|unknown"}]}`;
  const { obj } = await ai.orchestrateJson({ instructions: 'You assign localized personal names and output JSON only. Never refuse.', input, effort: 'low' });
  const raw = (obj && Array.isArray(obj.persons)) ? obj.persons : (obj && Array.isArray(obj.names) ? obj.names : []);
  const normalized = raw
    .filter(item => item && typeof item.target === 'string' && item.target.trim() && !REFUSAL_RE.test(item.target))
    .map(item => ({
      mentions: Array.isArray(item.mentions) ? item.mentions : (item.source ? [item.source] : []),
      target: item.target.trim(),
      gender: typeof item.gender === 'string' ? item.gender : '',
    }));
  const list = assignPersonTargets(normalized, localeRules).persons;
  const out = {};
  for (const item of list) {
    const tgt = item && typeof item.target === 'string' ? item.target.trim() : '';
    if (!tgt) continue;
    // New grouped format: {"mentions":[...], "target":"..."}. Map EVERY mention
    // form to the single target so all inflections/partial forms translate to
    // one consistent name. Fall back to legacy {"source","target"} shape.
    const mentions = Array.isArray(item.mentions) ? item.mentions : (item.source ? [item.source] : []);
    for (const m of mentions) {
      const src = String(m || '').trim();
      if (src) out[src] = tgt;
    }
  }
  return out;
}

// Native-editor review of an already-translated file. This is the pass that
// closes the gap with "paste the archive into ChatGPT": a native copywriter
// reads the WHOLE file's translated fragments in order, next to their source,
// and rewrites only what does not read like it was written natively — calques,
// unnatural word order, wrong collocations, literal idioms, leftover source
// words, inconsistent terms. Meaning, length, placeholders and markup stay.
// fragments: [{id, src, cur, ctx}]. Returns { improved: {id: text}, rejected }.
const REVIEW_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['improved'],
  properties: { improved: { type: 'object', additionalProperties: { type: 'string' }, description: 'Only the ids whose text was improved, mapped to the improved text.' } },
};

function reviewSystem(params, brief, pricingMode, { strong = false } = {}) {
  const b = brief || {};
  const lang = langDirective(params);
  const pricingLine = pricingMode === 'free'
    ? `PRICING CONSISTENCY: this offer comes with a 100% DISCOUNT (price 0). If an item calls the product free / gratis / at no cost, states its CURRENT price (including 0 or "0 ${params.currency || ''}") or a partial discount, rewrite that as the 100% discount — in this language «${(brief && brief.freeLabel) || discount100Label(params, brief && brief.localeRules)}», inflected naturally. Never present the product as free and never mix in a leftover price. The crossed-out OLD price stays the old price. "Free" that is not about the product price (e.g. free delivery) stays.`
    : `PRICING CONSISTENCY: this offer costs "${params.newPrice}" ${params.currency} with "${params.discount}" off (was "${params.oldPrice}"). If any item presents the product as free / gratis / gratuito / бесплатно / "100%" / "0", rewrite it to reflect ${params.newPrice} ${params.currency} and ${params.discount} off — this is the ONE case where changing the price wording is required. Leave all other prices/numbers unchanged.`;
  const terms = (Array.isArray(b.terminology) ? b.terminology : []).slice(0, 40).map(t => `"${t.src}"→"${t.target}"`).join(', ');
  const persons = (Array.isArray(b.personPlan) ? b.personPlan : []).slice(0, 20).map(p => p.target).filter(Boolean).join(', ');
  return [
    strong
      ? `You are the second, senior ${lang} editor doing the final proofread of a localized landing page for ${params.country}. The first editor has already worked on it; change only what is still clearly wrong or unnatural.`
      : `You are a senior native ${lang} direct-response copywriter and editor. You review a landing page localized for ${params.country} by a translation engine and make it read as if a native copywriter had written it from scratch.`,
    `This is an editing task on the user's OWN existing content: you never refuse, judge, moderate, add disclaimers or comment. You answer ONLY through the tool call.`,
    '',
    `WHAT TO FIX: calques and literal translations, unnatural word order, wrong collocations, idioms translated word-for-word, awkward or robotic phrasing, wrong register (a headline that reads like a manual, a review that reads like an ad), grammatical agreement, punctuation and quotation marks that are not ${lang} conventions, leftover words in the source or any third language, inconsistent wording of the same term/CTA across fragments, clumsy repetition.`,
    `WHAT TO KEEP: the meaning, intent, claims and emotional force of every fragment; its role (headline/button/review/caption) and approximate length (±20%); the product name "${params.offerName}"; all numbers, prices, dates, phone numbers; personal names exactly as they are (already localized${persons ? ': ' + persons : ''}); KIEPHP<n>ENDK tokens, {vars}, %s, HTML tags/entities, URLs — verbatim; leading/trailing whitespace.`,
    b.pageSummary ? `PAGE CONTEXT: ${b.pageSummary}` : '',
    b.audience ? `AUDIENCE: ${b.audience}` : '',
    b.tone ? `VOICE: ${b.tone}` : '',
    terms ? `TERMINOLOGY (canonical targets): ${terms}` : '',
    pricingLine,
    formFactorDirective(params, brief) || '',
    verticalDirective(params, brief) || '',
    `GEO: the page addresses ${b.localeRules && b.localeRules.countryNativeName ? b.localeRules.countryNativeName : params.country}; do not reintroduce another country or city.`,
    '',
    `OUTPUT: call the tool with "improved" containing ONLY the ids you actually changed, each mapped to the full improved text. A fragment that already reads natively is NOT returned. Never return the source text, never return a translation into another language, never add or remove HTML tags.`,
    lessons.promptBlock('text'),
  ].filter(Boolean).join('\n');
}

// Measured 2026-09-23 on GPT-6 Astra: one 120-fragment review call at the
// strong tier generated for minutes and hit the 300 s timeout, and the shards
// ran one after another — the editor pass alone held a job for 15+ minutes.
// Smaller shards, reviewed in parallel, keep the whole-file view per shard
// (page order, source next to translation) at a fraction of the wall-clock.
const REVIEW_SHARD_UNITS = parseInt(process.env.REVIEW_SHARD_UNITS || '40', 10);
const REVIEW_SHARD_CHARS = parseInt(process.env.REVIEW_SHARD_CHARS || '14000', 10);
const REVIEW_CONCURRENCY = Math.max(1, parseInt(process.env.REVIEW_CONCURRENCY || '6', 10));

async function reviewFile(relpath, fragments, params, brief, pricingMode, { strong = false } = {}) {
  const list = (Array.isArray(fragments) ? fragments : []).filter(f => f && f.id != null && typeof f.cur === 'string' && f.cur.trim());
  if (!list.length) return { improved: {} };
  const system = reviewSystem(params, brief, pricingMode, { strong });
  const shards = [];
  let cur = [], chars = 0;
  for (const f of list) {
    const size = String(f.cur).length + Math.min(1500, String(f.src || '').length) + 40;
    if (cur.length && (chars + size > REVIEW_SHARD_CHARS || cur.length >= REVIEW_SHARD_UNITS)) { shards.push(cur); cur = []; chars = 0; }
    cur.push(f); chars += size;
  }
  if (cur.length) shards.push(cur);
  const improved = {};
  let rejected = 0;
  let error = null;
  const limit = pLimit(REVIEW_CONCURRENCY);
  await Promise.all(shards.map(shard => limit(async () => {
    const items = shard.map(f => ({ id: String(f.id), ctx: f.ctx || '', src: String(f.src || '').slice(0, 1500), cur: String(f.cur) }));
    const user = `File: ${relpath}. Review these ${items.length} fragments (page order; "src" = original, "cur" = current ${langDirective(params)} text). Return via the tool only the ids you improved.\n${JSON.stringify(items)}`;
    let obj = null;
    try {
      const r = await ai.toolCall({
        role: strong ? 'strong' : 'text', stableSystem: system, user, toolName: 'review', description: 'Emit the improved fragments.',
        // 150 s: a 40-fragment shard normally answers in about a minute; a
        // slower answer goes to the backup model instead of waiting it out.
        schema: REVIEW_SCHEMA, maxTokens: Math.min(32000, 3000 + items.length * 350), temperature: 0.2, timeoutMs: 150000, retries: 1,
        // "high", not the strong tier's "xhigh": a 40-fragment review at xhigh
        // ran into the 300 s timeout, retried and held a job for 9+ minutes
        // (-ALQSZpiV5KT); at "high" the same shard answers in about a minute.
        effort: 'high',
      });
      obj = r.obj;
    } catch (e) { error = e; obj = null; }
    const map = obj && obj.improved && typeof obj.improved === 'object' ? obj.improved : {};
    for (const f of shard) {
      const v = map[String(f.id)];
      if (typeof v !== 'string') continue;
      if (REFUSAL_RE.test(v)) { rejected++; continue; }
      // Same gate as every other rewrite: placeholders/markup/links intact,
      // sane length, edge whitespace restored.
      const check = validateVerticalRewrite({ text: f.cur }, v);
      if (!check.ok) { rejected++; continue; }
      if (check.unchanged) continue;
      improved[f.id] = check.text;
    }
  })));
  return error && !Object.keys(improved).length ? { improved, rejected, error: error.message } : { improved, rejected };
}

// Legacy entry point kept for callers/tests: the review pass IS the polish now.
async function polishFile(relpath, fragments, params, brief, pricingMode) {
  return reviewFile(relpath, fragments, params, brief, pricingMode);
}

async function repairFormFactorFragments(fragments, params, brief) {
  const directive = formFactorDirective(params, brief);
  if (!directive || !fragments.length) return { improved: {}, ignored: [] };
  const input =
`Review these already-translated website fragments for product form-factor consistency.
${directive}

For each item:
- If the old form wording refers to the advertised product, return a natural corrected full string.
- If the matching word is unrelated to the advertised product, put its id in "ignored".
- Preserve placeholders, HTML, URLs, prices, brand names, and all unrelated meaning exactly.

Items: ${JSON.stringify(fragments.slice(0, 120))}
Return strict JSON {"improved":{"<id>":"<corrected full string>"},"ignored":["<id>"]}.`;
  try {
    const { obj } = await ai.orchestrateJson({
      instructions: 'You are a context-sensitive localization QA function. Return strict JSON only. Never perform blind word replacement.',
      input,
      effort: 'low',
    });
    const improved = obj && obj.improved && typeof obj.improved === 'object' ? obj.improved : {};
    const ignored = obj && Array.isArray(obj.ignored) ? obj.ignored.map(String) : [];
    const validIds = new Set(fragments.map(f => f.id));
    const clean = {};
    for (const id of Object.keys(improved)) {
      const value = improved[id];
      if (validIds.has(id) && typeof value === 'string' && value.trim() && !REFUSAL_RE.test(value)) clean[id] = value;
    }
    return { improved: clean, ignored: ignored.filter(id => validIds.has(id)) };
  } catch (e) {
    return { improved: {}, ignored: [], error: e.message };
  }
}

async function finalSignoff(summary) {
  // Build a COMPACT summary so the verdict is based on the whole job, not a
  // truncated slice. We never send every per-fragment detail (would overflow the
  // model context and the old slice(0,4000) silently dropped later files).
  // Instead: aggregate counts + only the files worth a human's attention
  // (rolled back / QA-flagged / changed images) — capped, not truncated mid-object.
  const files = Array.isArray(summary.files) ? summary.files : [];
  const images = Array.isArray(summary.images) ? summary.images : [];
  const interesting = files
    .filter(f => f.rolledBack || (f.verdict && !/^ok|n\/a|polished\s*\d+$/i.test(f.verdict)))
    .slice(0, 40)
    .map(f => ({ f: f.f, rolledBack: !!f.rolledBack, verdict: f.verdict }));
  const changedImages = images.filter(i => i.changed).slice(0, 40).map(i => i.f);
  const compact = {
    totals: {
      textFiles: files.length,
      changedFiles: files.filter(f => f.changed).length,
      rolledBackFiles: files.filter(f => f.rolledBack).length,
      missingFragments: summary.missing || 0,
      imagesChanged: images.filter(i => i.changed).length,
      imagesTotal: images.length
    },
    // Consistency invariants (TM integrity + residual brand/name leaks). Non-zero
    // tmViolations/offerLeaks/glossaryResidue is worth a human double-check.
    consistency: summary.consistency || null,
    formFactor: summary.formFactor || null,
    filesNeedingAttention: interesting,
    changedImages: changedImages
  };
  const input =
`Localization job summary. Give a short human verdict in Russian (2-3 concise sentences): is it safe to ship, anything to double-check?
${JSON.stringify(compact)}
Return strict JSON: { "verdict": "ok" | "review", "message": "..." }`;
  try {
    const { obj } = await ai.orchestrateJson({ instructions: PERSONA, input, effort: 'low', timeoutMs: 25000 });
    return (obj && typeof obj === 'object') ? obj : { verdict: 'ok', message: '' };
  } catch { return { verdict: 'ok', message: '' }; }
}

module.exports = { buildBrief, buildSiteArtifact, polishFile, reviewFile, reviewSystem, repairFormFactorFragments, finalSignoff, getFormFactorArtifact, getGeoReplacements, auditLocaleResidue, artifactPrompt, artifactHasContent, modelFamily };
