'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

let parseUploadParams = null;
try { ({ parseUploadParams } = require('../src/uploadParams')); } catch { /* RED */ }

test('upload parameters trim offerForm and preserve empty as disabled', () => {
  assert.equal(typeof parseUploadParams, 'function', 'parseUploadParams must exist');

  const selected = parseUploadParams({
    country: ' UZ ',
    language: ' Uzbek ',
    offerName: ' Offer ',
    offerForm: '  гель  ',
  });
  assert.equal(selected.offerForm, 'гель');

  const empty = parseUploadParams({ offerForm: '   ' });
  assert.equal(empty.offerForm, '');
});
