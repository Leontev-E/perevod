'use strict';

// A packshot on a white studio background goes into a transparent product
// slot without its background, where the old pack stood.

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { knockOutPlainBackground, hasTransparency, fitIntoSlot } = require('../src/knockout');

// White background, a WHITE box with a thin grey outline, a brown bottle.
async function packshot() {
  const box = await sharp({ create: { width: 160, height: 200, channels: 3, background: { r: 250, g: 250, b: 250 } } })
    .extend({ top: 2, bottom: 2, left: 2, right: 2, background: { r: 150, g: 150, b: 150 } }).png().toBuffer();
  const bottle = await sharp({ create: { width: 60, height: 140, channels: 3, background: { r: 110, g: 60, b: 20 } } }).png().toBuffer();
  return sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 255, g: 255, b: 255 } } })
    .composite([{ input: box, left: 80, top: 50 }, { input: bottle, left: 260, top: 110 }]).png().toBuffer();
}
async function alphaAt(buf, x, y) {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return data[(y * info.width + x) * 4 + 3];
}

test('the plain background goes, a white box with its own outline stays', async () => {
  const cut = await knockOutPlainBackground(await packshot());
  assert.ok(cut, 'a plain white background is recognised');
  const m = await sharp(cut).metadata();
  assert.deepEqual([m.width, m.height], [240, 204], 'trimmed to the pack: box + gap + bottle');
  assert.equal(await alphaAt(cut, 60, 100), 255, 'the inside of the white box is kept');
  assert.equal(await alphaAt(cut, 200, 10), 0, 'the background between box and bottle is gone');
  assert.equal(await alphaAt(cut, 210, 100), 255, 'the bottle is kept');
});

test('a photo with a real background, or already transparent, is not touched', async () => {
  const scene = await sharp({ create: { width: 200, height: 200, channels: 3, background: { r: 90, g: 140, b: 60 } } }).png().toBuffer();
  assert.equal(await knockOutPlainBackground(scene), null);
  const cutout = await sharp({ create: { width: 200, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  assert.equal(await knockOutPlainBackground(cutout), null);
  assert.equal(await hasTransparency(cutout), true);
  assert.equal(await hasTransparency(scene), false);
});

test('in a transparent slot the new pack stands where the old one stood; an opaque slot is left to the old fit', async () => {
  // A 600x400 transparent slot with the old pack at x 100..200, y 50..350.
  const oldPack = await sharp({ create: { width: 100, height: 300, channels: 4, background: { r: 200, g: 30, b: 30, alpha: 1 } } }).png().toBuffer();
  const slot = await sharp({ create: { width: 600, height: 400, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: oldPack, left: 100, top: 50 }]).png().toBuffer();
  const out = await fitIntoSlot(await packshot(), slot, { width: 600, height: 400 }, 'png');
  assert.ok(out);
  const m = await sharp(out).metadata();
  assert.deepEqual([m.width, m.height, m.hasAlpha], [600, 400, true], 'the slot keeps its size');
  const t = await sharp(out).trim().toBuffer({ resolveWithObject: true });
  const cx = Math.abs(t.info.trimOffsetLeft) + t.info.width / 2;
  const cy = Math.abs(t.info.trimOffsetTop) + t.info.height / 2;
  assert.ok(Math.abs(cx - 150) <= 3 && Math.abs(cy - 200) <= 3, `centred on the old pack, got ${cx},${cy}`);
  assert.ok(t.info.height > 150 && t.info.height <= 300, `a comparable size, got ${t.info.height}px tall`);
  assert.equal(await alphaAt(out, 5, 5), 0, 'no white rectangle around it');

  const opaque = await sharp({ create: { width: 600, height: 400, channels: 3, background: { r: 240, g: 240, b: 240 } } }).png().toBuffer();
  assert.equal(await fitIntoSlot(await packshot(), opaque, { width: 600, height: 400 }, 'png'), null);
});
