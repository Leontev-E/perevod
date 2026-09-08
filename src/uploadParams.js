'use strict';
const { parseVerticalParams } = require('./vertical');

function value(body, key) {
  return String(body && body[key] != null ? body[key] : '').trim();
}

function parseUploadParams(body) {
  const b = body || {};
  return {
    operation: 'translate',
    country: value(b, 'country'),
    language: value(b, 'language'),
    script: value(b, 'script'),
    currency: value(b, 'currency'),
    offerName: value(b, 'offerName'),
    offerForm: value(b, 'offerForm'),
    newPrice: value(b, 'newPrice'),
    oldPrice: value(b, 'oldPrice'),
    discount: value(b, 'discount'),
    translateImages: b.translateImages != null,
    // Opt-in stronger translation tier. Without this the mode could only be
    // switched on process-wide via QUALITY_MODE, so nobody could actually use it.
    qualityMode: b.qualityMode != null,
    formKit: b.formKitToggle != null && b.formKit ? value(b, 'formKit') : '',
    // "Change the vertical": re-target the copy to another health topic before translating.
    ...parseVerticalParams(b),
  };
}

module.exports = { parseUploadParams };
