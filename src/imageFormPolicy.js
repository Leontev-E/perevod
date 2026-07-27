'use strict';

function clean(value) {
  return String(value == null ? '' : value).trim();
}

function shouldSynthesizeFormPackage(hasOfferPhoto, params, analysis, _isReviewImg) {
  if (hasOfferPhoto || !clean(params && params.offerForm)) return false;
  const category = clean(analysis && analysis.category);
  return category === 'product_hero' || category === 'lifestyle';
}

function buildPackageSynthesisInstruction(params, analysis) {
  const target = clean(params && params.offerForm);
  const offer = clean(params && params.offerName);
  const lifestyle = clean(analysis && analysis.category) === 'lifestyle';
  return [
    `Change the physical package of the advertised product so it is unmistakably a "${target}" product under the brand "${offer}".`,
    'Do not merely relabel the old bottle, jar, blister or box while keeping an incompatible package shape.',
    'Create packaging physically appropriate for the requested form factor: for gel/cream/ointment use a credible tube, pump or suitable container; for capsules/tablets use an appropriate bottle, blister or carton; for suppositories, sachets, drops, spray, syrup or patches use the corresponding real-world package.',
    'Replace only the old product and its package. Preserve its position, scale, perspective, shadows and lighting.',
    lifestyle
      ? 'Preserve the person, face, hands, pose, room and background exactly; naturally place the newly generated package in the same scene.'
      : 'Preserve every surrounding graphic element and the original composition.',
    'Do not invent dosage, quantity, medical claims, seals or certifications.',
  ].join(' ');
}

module.exports = {
  shouldSynthesizeFormPackage,
  buildPackageSynthesisInstruction,
};
