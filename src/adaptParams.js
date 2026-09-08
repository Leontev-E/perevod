'use strict';
const { parseVerticalParams, NAME_MAX } = require('./vertical');

// Parameters of an "adapt the offer" job: the page keeps its language, its
// length and its layout — only what the offer IS changes (its vertical and/or
// its physical form). At least one of the two must actually be requested,
// otherwise the job would repack the archive unchanged.
function parseAdaptParams(body) {
  const b = body || {};
  const vertical = parseVerticalParams(b);
  const offerForm = String(b.offerForm == null ? '' : b.offerForm).trim().replace(/\s+/g, ' ').slice(0, NAME_MAX);
  if (!vertical.verticalChange && !offerForm) {
    throw new RangeError('Выберите хотя бы одно изменение: новую вертикаль или новый форм-фактор');
  }
  return {
    operation: 'adapt',
    offerForm,
    // Pictures of the old topic contradict the adapted copy, so they are
    // adapted too by default; the image edits run on kie.ai.
    adaptImages: b.adaptImages != null,
    ...vertical,
  };
}

module.exports = { parseAdaptParams };
