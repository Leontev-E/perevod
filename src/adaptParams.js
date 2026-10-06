'use strict';
const { parseVerticalParams, NAME_MAX } = require('./vertical');

function clean(value) {
  return String(value == null ? '' : value).trim().replace(/\s+/g, ' ').slice(0, NAME_MAX);
}

// Parameters of an "adapt the offer" job: the page keeps its language, its
// length and its layout; what changes is the offer itself: its name, its
// product photos, its vertical and/or its physical form. At least one of them
// must actually be requested, otherwise the job would repack the archive
// unchanged.
function parseAdaptParams(body, { offerPhotos = 0 } = {}) {
  const b = body || {};
  const vertical = parseVerticalParams(b);
  const offerForm = clean(b.offerForm);
  const newOfferName = clean(b.newOfferName);
  const photos = Math.max(0, Math.floor(Number(offerPhotos) || 0));
  if (!vertical.verticalChange && !offerForm && !newOfferName && !photos) {
    throw new RangeError('Выберите хотя бы одно изменение: новое название, фото оффера, новую вертикаль или новый форм-фактор');
  }
  return {
    operation: 'adapt',
    offerForm,
    newOfferName,
    offerPhotos: photos,
    // Pictures of the old topic contradict the adapted copy, so they are
    // adapted too by default; the image edits run on kie.ai. Uploaded offer
    // photos only ever land on the pictures, so they switch the stage on.
    adaptImages: b.adaptImages != null || photos > 0,
    ...vertical,
  };
}

module.exports = { parseAdaptParams };
