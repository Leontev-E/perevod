'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ui = require('../src/ui');

test('upload page exposes an optional offer form-factor input with common suggestions', () => {
  const html = ui.uploadPage({ hasKey: true });

  assert.match(html, /name="offerForm"/);
  // The datalist id is per-form ("tr-"/"ad-"): the translation form and the
  // offer-adaptation form both render this field on their own pages.
  assert.match(html, /list="[a-z]+-offer-form-options"/);
  assert.match(html, /value="гель"/i);
  assert.match(html, /value="капсулы"/i);
  assert.match(html, /value="свечи"/i);
  assert.match(html, /если не выбран[^<]*сохраним исходный/i);
});

test('job page shows the requested form factor only when it is set', () => {
  const base = {
    id: 'job-1',
    status: 'queued',
    params: {
      offerName: 'TestOffer',
      country: 'UZ',
      language: 'Uzbek',
      newPrice: '299000',
      oldPrice: '598000',
      currency: 'UZS',
      discount: '50%',
    },
  };

  const withForm = ui.jobPage({
    ...base,
    params: { ...base.params, offerForm: 'гель' },
  });
  assert.match(withForm, /Форм-фактор:\s*гель/i);

  const withoutForm = ui.jobPage(base);
  assert.doesNotMatch(withoutForm, /Форм-фактор:/i);
});

test('shared layout references animated SVG and static PNG favicons', () => {
  const html = ui.layout('Test', '<main>ok</main>');

  assert.match(html, /rel="icon"[^>]+type="image\/svg\+xml"[^>]+href="\/favicon\.svg"/);
  assert.match(html, /rel="alternate icon"[^>]+type="image\/png"[^>]+href="\/favicon\.png"/);
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'src', 'public', 'favicon.svg')));
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'src', 'public', 'favicon.png')));
});

test('result renderer exposes form-factor QA counts', () => {
  const html = ui.jobPage({
    id: 'job-2',
    status: 'running',
    params: {
      offerName: 'TestOffer',
      offerForm: 'гель',
      country: 'ES',
      language: 'Spanish',
      newPrice: '49',
      oldPrice: '98',
      currency: 'EUR',
      discount: '50%',
    },
  });

  assert.match(html, /r\.report&&r\.report\.formFactor/);
  assert.match(html, /Проверка форм-фактора/);
  assert.match(html, /Нерешённых упоминаний/);
  assert.match(html, /imageUnverified/);
});

test('review sign-off is visibly different from a clean completed job', () => {
  const html = ui.jobPage({
    id: 'job-review',
    status: 'running',
    params: {
      offerName: 'TestOffer',
      offerForm: 'гель',
      country: 'ES',
      language: 'Spanish',
      newPrice: '49',
      oldPrice: '98',
      currency: 'EUR',
      discount: '50%',
    },
  });

  assert.match(html, /signoff\.verdict==='review'/);
  assert.match(html, /нужна проверка/i);
  assert.match(html, /setStatus\([^)]*review/);
});
