'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ui = require('../src/ui');

test('both forms offer the "change the vertical" toggle with its fields', () => {
  for (const html of [ui.uploadPage({ hasKey: true }), ui.shortenPage({ hasKey: true })]) {
    assert.match(html, /name="verticalToggle"/);
    assert.match(html, /name="verticalFrom"/);
    assert.match(html, /name="verticalTo"/);
    assert.match(html, /name="verticalNotes"[^>]+maxlength="3000"/);
    assert.match(html, /Изменить вертикаль/);
    assert.match(html, /гипертония/);
  }
});

test('the job page summarises the vertical change and renders its report block', () => {
  const html = ui.jobPage({ id: 'j1', status: 'running', params: { operation: 'translate', offerName: 'X', country: 'PL', language: 'Polish', newPrice: '1', oldPrice: '2', discount: '50', verticalChange: true, verticalFrom: 'суставы', verticalTo: 'гипертония' } });
  assert.match(html, /Вертикаль: суставы → гипертония/);
  assert.match(html, /Смена вертикали/);
  assert.match(html, /report\.vertical/);
  const shorten = ui.jobPage({ id: 'j2', status: 'running', params: { operation: 'shorten', shortenMode: 'target', targetWords: 700, verticalChange: true, verticalTo: 'зрение' } });
  assert.match(shorten, /Вертикаль: авто → зрение/);
});

test('settings page has a card per provider and the banners name the right provider', () => {
  const html = ui.settingsPage({ closerouterMasked: '', kieMasked: '••••1234', closerouterBalances: [{ masked: 'x', balance: 12.5, total: 20 }], kieBalances: [{ masked: 'y', balance: 0 }] });
  assert.match(html, /name="closerouterKey"/);
  assert.match(html, /name="kieKey"/);
  assert.match(html, /\$12\.50/);
  assert.match(html, /картинки редактироваться не будут/);
  assert.match(ui.uploadPage({ hasKey: false }), /closerouter\.dev/);
  assert.match(ui.uploadPage({ hasKey: true, balance: 0, provider: 'closerouter' }), /На closerouter\.dev закончились кредиты/);
  assert.match(ui.shortenPage({ hasKey: true, balance: 0, provider: 'kie' }), /На kie\.ai закончились кредиты/);
  assert.match(ui.uploadPage({ hasKey: true, provider: 'kie' }), /Ключ closerouter\.dev не задан/);
  assert.match(ui.uploadPage({ hasKey: true, provider: 'closerouter', hasImageKey: false }), /Ключ kie\.ai не задан — картинки/);
});
