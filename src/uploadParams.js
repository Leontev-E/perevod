'use strict';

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
    formKit: b.formKitToggle != null && b.formKit ? value(b, 'formKit') : '',
  };
}

module.exports = { parseUploadParams };
