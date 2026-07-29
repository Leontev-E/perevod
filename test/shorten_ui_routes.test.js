'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ui = require('../src/ui');

test('shared header exposes separate translation and shortening tabs', () => {
  const html = ui.layout('Test', '<main>ok</main>', { active: 'shorten' });
  assert.match(html, /class="service-tabs"/);
  assert.match(html, /href="\/"[^>]*>[^<]*Перевод/i);
  assert.match(html, /href="\/shorten"[^>]*>[^<]*Сокращение/i);
});

test('shortening page offers exact-word and percentage controls', () => {
  assert.equal(typeof ui.shortenPage, 'function', 'shortenPage must exist');
  const html = ui.shortenPage({ hasKey: true });

  assert.match(html, /action="\/shorten-upload"/);
  assert.match(html, /name="archive"/);
  assert.match(html, /name="shortenMode"[^>]+value="target"/);
  assert.match(html, /name="targetWords"[^>]+min="100"[^>]+max="20000"/);
  assert.match(html, /name="shortenMode"[^>]+value="percent"/);
  assert.match(html, /name="reductionPercent"[^>]+type="range"[^>]+min="5"[^>]+max="85"/);
  assert.match(html, /name="mustPreserve"[^>]+maxlength="2000"/);
  assert.match(html, /api\.php, error\.php, success\.php/i);
});

test('shortening job page and result renderer show copy-specific metrics', () => {
  const html = ui.jobPage({
    id: 'short-job',
    status: 'running',
    params: {
      operation: 'shorten',
      shortenMode: 'target',
      targetWords: 700,
      reductionPercent: null,
      mustPreserve: '',
    },
  });

  assert.match(html, /Сокращение лендинга/i);
  assert.match(html, /700 слов/i);
  assert.match(html, /href="\/shorten"/);
  assert.match(html, /sourceWords/);
  assert.match(html, /finalWords/);
  assert.match(html, /reductionPercent/);
  assert.match(html, /audit/);
  assert.match(html, /function russianAuditSummary/);
  assert.match(html, /russianAuditSummary\(qa\.summary,qa\)/);
});

test('server wires authenticated shortening routes to a separate pipeline', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');

  assert.match(source, /require\(['"]\.\/shortenPipeline['"]\)/);
  assert.match(source, /app\.get\(['"]\/shorten['"]/);
  assert.match(source, /app\.post\(['"]\/shorten-upload['"]/);
  assert.match(source, /shortenPipeline\.runJob/);
  assert.match(source, /parseShortenParams/);
});
