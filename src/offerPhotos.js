'use strict';
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const MAX_SIDE = 2048;
const MAX_PHOTOS = 8;

// Photos of the new offer come straight from a phone: rotated by an EXIF tag,
// 12 MP, or in a format the image tools cannot open. Everything downstream (the
// fit into a product slot, the reference for a composite) wants an upright PNG
// of a sane size, so they are normalised once, at upload, and an unreadable
// file is refused while the buyer is still on the form rather than silently
// skipped halfway through the job.
async function normalizeOfferPhotos(uploads) {
  const list = (uploads || []).filter(f => f && f.buffer && f.buffer.length).slice(0, MAX_PHOTOS);
  const out = [];
  for (const file of list) {
    const name = path.basename(String(file.originalname || 'фото'));
    let meta = null;
    try { meta = await sharp(file.buffer).metadata(); } catch { meta = null; }
    if (!meta || !meta.width || !meta.height) {
      throw new RangeError(`Фото «${name}» не читается. Загрузите его как JPG, PNG или WebP.`);
    }
    out.push(await sharp(file.buffer).rotate()
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .png().toBuffer());
  }
  return out;
}

// The first photo is the main one: it replaces the product shots and goes into
// the composites. The pipelines read them back with loadOfferPhotos.
function writeOfferPhotos(jobDir, buffers) {
  if (!buffers || !buffers.length) return 0;
  const dir = path.join(jobDir, 'offer');
  fs.mkdirSync(dir, { recursive: true });
  buffers.forEach((buf, i) => fs.writeFileSync(path.join(dir, `offer${i}.png`), buf));
  return buffers.length;
}

module.exports = { normalizeOfferPhotos, writeOfferPhotos, MAX_PHOTOS };
