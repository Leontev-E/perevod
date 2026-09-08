'use strict';

const { isRefusal } = require('./refusal');

const CATEGORIES = new Set(['product_hero', 'lifestyle', 'text_graphic', 'leave']);

function normalizeImageAnalysis(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!CATEGORIES.has(raw.category)) return null;
  if (typeof raw.hasText !== 'boolean' || typeof raw.brandOnImage !== 'boolean') return null;
  if (!Array.isArray(raw.textItems) || raw.textItems.some(item => typeof item !== 'string')) return null;
  if (raw.hasText !== (raw.textItems.length > 0)) return null;
  const note = typeof raw.note === 'string' ? raw.note : '';
  if (isRefusal(note) || raw.textItems.some(isRefusal)) return null;
  const subject = typeof raw.subject === 'string' ? raw.subject : '';
  return {
    category: raw.category,
    hasText: raw.hasText,
    textItems: raw.textItems.slice(0, 100),
    brandOnImage: raw.brandOnImage,
    note: note.slice(0, 300),
    // Only asked for (and only meaningful) when the page changes vertical: does
    // this picture SHOW the old topic — the affected body part, the symptom,
    // a before/after, a diagram of the old condition?
    oldTopicImage: raw.oldTopicImage === true,
    subject: isRefusal(subject) ? '' : subject.slice(0, 200),
  };
}

module.exports = { normalizeImageAnalysis };
