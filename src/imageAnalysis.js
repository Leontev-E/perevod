'use strict';

const { isRefusal } = require('./refusal');

const CATEGORIES = new Set(['product_hero', 'lifestyle', 'text_graphic', 'leave']);

function stringList(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) return null;
  return value.map(item => item.trim()).filter(Boolean).slice(0, 30);
}

function normalizeImageAnalysis(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!CATEGORIES.has(raw.category)) return null;
  if (typeof raw.hasText !== 'boolean' || typeof raw.brandOnImage !== 'boolean') return null;
  if (!Array.isArray(raw.textItems) || raw.textItems.some(item => typeof item !== 'string')) return null;
  if (raw.hasText !== (raw.textItems.length > 0)) return null;
  const note = typeof raw.note === 'string' ? raw.note : '';
  if (isRefusal(note) || raw.textItems.some(isRefusal)) return null;
  const subject = typeof raw.subject === 'string' ? raw.subject : '';
  const brandTexts = stringList(raw.brandTexts);
  const mediaLabels = stringList(raw.mediaLabels);
  if (brandTexts === null || mediaLabels === null) return null;
  return {
    category: raw.category,
    hasText: raw.hasText,
    textItems: raw.textItems.slice(0, 100),
    // A news-programme label ("HÍRADÓ") read as "a brand" and was overwritten
    // with the offer name (job sjXPbZh7IJgY). When the classifier lists what
    // the product name on the picture actually is, "a brand is on it" means
    // exactly that list; an old answer without the list keeps its flag.
    brandOnImage: Array.isArray(raw.brandTexts) ? raw.brandOnImage && brandTexts.length > 0 : raw.brandOnImage,
    brandTexts,
    mediaLabels,
    // Only an explicit "no" counts: an older answer without the field keeps
    // the previous behaviour.
    productVisible: raw.productVisible !== false,
    note: note.slice(0, 300),
    // Only asked for (and only meaningful) when the page changes vertical: does
    // this picture SHOW the old topic — the affected body part, the symptom,
    // a before/after, a diagram of the old condition?
    oldTopicImage: raw.oldTopicImage === true,
    subject: isRefusal(subject) ? '' : subject.slice(0, 200),
  };
}

module.exports = { normalizeImageAnalysis };
