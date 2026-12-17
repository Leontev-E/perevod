'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { resolveTranslationGeo } = require('../src/sourceCountry');

function landing(t, html) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'source-country-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'index.html'), html);
  return root;
}

test('country from page text never changes the selected language', t => {
  const uz = landing(t, '<p>Доставка по всему Узбекистану.</p>');
  const us = landing(t, '<p>Shipping within the United States.</p>');
  assert.deepEqual(resolveTranslationGeo(uz, { country: 'auto', language: 'Russian', currency: '' }),
    { country: 'UZ', language: 'Russian', currency: 'UZS' });
  assert.deepEqual(resolveTranslationGeo(us, { country: 'auto', language: 'Spanish', currency: '' }),
    { country: 'US', language: 'Spanish', currency: 'USD' });
});

test('manual country and currency override the source country', t => {
  const root = landing(t, '<p>Envíos a España.</p>');
  assert.deepEqual(resolveTranslationGeo(root, { country: 'US', language: 'Spanish', currency: 'EUR' }),
    { country: 'US', language: 'Spanish', currency: 'EUR' });
});

test('country is not guessed from HTML language, script, dropdown, or ambiguous copy', t => {
  const hidden = landing(t, '<html lang="en-US"><body><script>const country = "USA";</script>' +
    '<div hidden>USA</div><select><option>USA</option></select><p>Order today.</p></body></html>');
  const ambiguous = landing(t, '<p>Shipping to the United States and Canada.</p>');
  const auto = { country: 'auto', language: 'Spanish', currency: '' };
  assert.throws(() => resolveTranslationGeo(hidden, auto), /[Вв]ыберите страну вручную/);
  assert.throws(() => resolveTranslationGeo(ambiguous, auto), /[Вв]ыберите страну вручную/);
});

test('PHP copy in a secondary page is read without executing PHP', t => {
  const root = landing(t, '<main>Welcome</main>');
  fs.writeFileSync(path.join(root, 'offer.php'), '<?php echo "Canada"; ?><p>Entrega en <strong>Estados</strong> Unidos</p>');
  const selected = resolveTranslationGeo(root, { country: 'auto', language: 'Spanish', currency: 'EUR' });
  assert.deepEqual(selected, { country: 'US', language: 'Spanish', currency: 'EUR' });
});
