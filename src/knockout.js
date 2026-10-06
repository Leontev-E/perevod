'use strict';
// A buyer's packshot usually comes on a plain white studio background, while
// the landing's product slot is a transparent cutout laid over a photo or a
// coloured panel: dropped in as is, it shows up as a white box (job
// b-So92Ix7aWM, 2026-09-24). A plain light background is cut away here: a
// flood fill from the edges through near-background pixels only, so the pack
// itself (even a white box with its own shading) stays.
const sharp = require('sharp');

const LIGHT_MIN = 232;      // every channel of a "plain light" edge pixel
const EDGE_SHARE = 0.96;    // share of edge pixels that must be plain light
const TOLERANCE = 14;       // max channel distance from the background colour
const FEATHER = 2.2;        // soft edge: pixels up to this x TOLERANCE get partial alpha

// Does the image have a meaningful transparent area (a cutout slot)?
async function hasTransparency(buffer) {
  try {
    const img = sharp(buffer);
    const meta = await img.metadata();
    if (!meta.hasAlpha) return false;
    const { channels } = await img.stats();
    const alpha = channels[channels.length - 1];
    return alpha.min < 16;
  } catch { return false; }
}

// Returns a PNG with the plain background cut out, or null when the picture
// has no plain light background (or already has transparency) and must stay.
async function knockOutPlainBackground(buffer) {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const w = info.width, h = info.height;
  if (!w || !h || w < 16 || h < 16) return null;
  const at = (x, y) => (y * w + x) * 4;

  // 1. The edges must be one plain light colour.
  let edge = 0, light = 0, sr = 0, sg = 0, sb = 0;
  const visitEdge = (x, y) => {
    const i = at(x, y);
    if (data[i + 3] < 250) return false;
    edge++;
    if (Math.min(data[i], data[i + 1], data[i + 2]) >= LIGHT_MIN) { light++; sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; }
    return true;
  };
  for (let x = 0; x < w; x++) { if (!visitEdge(x, 0) || !visitEdge(x, h - 1)) return null; }
  for (let y = 1; y < h - 1; y++) { if (!visitEdge(0, y) || !visitEdge(w - 1, y)) return null; }
  if (!light || light / edge < EDGE_SHARE) return null;
  const bg = [sr / light, sg / light, sb / light];
  const dist = (i) => Math.max(Math.abs(data[i] - bg[0]), Math.abs(data[i + 1] - bg[1]), Math.abs(data[i + 2] - bg[2]));

  // 2. Flood fill from every edge pixel through near-background pixels.
  const mask = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0, tail = 0;
  const push = (p) => { if (!mask[p] && dist(p * 4) <= TOLERANCE) { mask[p] = 1; queue[tail++] = p; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (head < tail) {
    const p = queue[head++];
    const x = p % w, y = (p / w) | 0;
    if (x > 0) push(p - 1);
    if (x < w - 1) push(p + 1);
    if (y > 0) push(p - w);
    if (y < h - 1) push(p + w);
  }
  const removed = tail / (w * h);
  // Nothing to cut, or the "product" would be a speck: keep the picture.
  if (removed < 0.05 || removed > 0.94) return null;

  // 3. Cut, with a soft edge so the pack does not get a jagged white rim.
  const out = Buffer.from(data);
  for (let p = 0; p < w * h; p++) {
    const i = p * 4;
    if (mask[p]) { out[i + 3] = 0; continue; }
    const x = p % w, y = (p / w) | 0;
    const nearCut = (x > 0 && mask[p - 1]) || (x < w - 1 && mask[p + 1]) || (y > 0 && mask[p - w]) || (y < h - 1 && mask[p + w]);
    if (!nearCut) continue;
    const d = dist(i);
    if (d < TOLERANCE * FEATHER) out[i + 3] = Math.round(out[i + 3] * Math.max(0.15, (d - TOLERANCE) / (TOLERANCE * (FEATHER - 1))));
  }
  return sharp(out, { raw: { width: w, height: h, channels: 4 } }).trim({ threshold: 0 }).png().toBuffer()
    .catch(() => sharp(out, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer());
}

// The new pack, cut out, put where the old one stood: a transparent product
// slot (a cutout over a photo or a panel) gets the new pack centred on the old
// one's place, at a comparable size, never a white rectangle. null when the
// slot is not a cutout or the photo has a real background: the caller then
// fits the whole photo as before.
async function fitIntoSlot(offerBuf, slotBuf, dims, fmt) {
  const w0 = dims && dims.width, h0 = dims && dims.height;
  if (!w0 || !h0 || !(await hasTransparency(slotBuf))) return null;
  let cut = await knockOutPlainBackground(offerBuf).catch(() => null);
  if (!cut) {
    if (!(await hasTransparency(offerBuf))) return null;
    cut = await sharp(offerBuf).trim().png().toBuffer().catch(() => offerBuf);
  }
  // Where the old product stood: the opaque part of the slot.
  let box = { left: 0, top: 0, width: w0, height: h0 };
  try {
    const t = await sharp(slotBuf).trim().toBuffer({ resolveWithObject: true });
    if (t.info.width > 8 && t.info.height > 8) {
      box = { left: Math.abs(t.info.trimOffsetLeft || 0), top: Math.abs(t.info.trimOffsetTop || 0), width: t.info.width, height: t.info.height };
    }
  } catch { /* whole slot */ }
  const meta = await sharp(cut).metadata();
  const ratio = (meta.width || 1) / (meta.height || 1);
  // Between "the same area" and "the same height" as the old pack (a squat
  // box next to a tall jar looked small at equal area), centred on it, never
  // outside the slot.
  const byArea = Math.sqrt((box.width * box.height) / ratio);
  let h = Math.sqrt(byArea * box.height);
  let w = h * ratio;
  const shrink = Math.min(1, w0 / w, h0 / h);
  w = Math.max(1, Math.round(w * shrink));
  h = Math.max(1, Math.round(h * shrink));
  const fitted = await sharp(cut).resize(w, h, { fit: 'inside' }).png().toBuffer({ resolveWithObject: true });
  const cx = box.left + box.width / 2, cy = box.top + box.height / 2;
  const left = Math.min(Math.max(0, Math.round(cx - fitted.info.width / 2)), w0 - fitted.info.width);
  const top = Math.min(Math.max(0, Math.round(cy - fitted.info.height / 2)), h0 - fitted.info.height);
  const canvas = sharp({ create: { width: w0, height: h0, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: fitted.data, left, top }]);
  const format = String(fmt || 'png').toLowerCase();
  return format === 'webp' ? canvas.webp({ quality: 90, alphaQuality: 100 }).toBuffer() : canvas.png().toBuffer();
}

module.exports = { knockOutPlainBackground, hasTransparency, fitIntoSlot };
