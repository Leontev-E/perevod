'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { renderCheck, compareRenders, resolveIndexFile } = require('../src/verify/render');

const chromePath = process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/bin/chromium';
let hasRenderRuntime = fs.existsSync(chromePath);
try { require.resolve('puppeteer-core'); } catch { hasRenderRuntime = false; }

test('render reviewer loads an HTML-only landing and detects its form', {
  timeout: 35000,
  skip: hasRenderRuntime ? false : 'Chromium/puppeteer runtime is not installed',
}, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'render-html-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'index.html'), `<!doctype html>
    <html><body>
      <form action="api.php" method="post">
        <input name="name">
        <input name="phone">
        <button type="submit">Send</button>
      </form>
    </body></html>`);
  fs.writeFileSync(path.join(root, 'api.php'), '<?php http_response_code(204);');

  const result = await renderCheck(root, null, {});

  assert.equal(result.skipped, undefined);
  assert.equal(result.documentLoaded, true);
  assert.equal(result.httpStatus, 200);
  assert.equal(result.formVisible, true);
  assert.equal(result.phoneVisible, true);
  assert.equal(result.submit.hasForm, true);
  assert.equal(result.submit.submitPosts, true);
});

test('index resolver supports all landing entrypoints and keeps PHP priority', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'render-index-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(path.join(root, 'index.htm'), '<p>HTM</p>');
  assert.equal(resolveIndexFile(root), 'index.htm');
  fs.writeFileSync(path.join(root, 'index.html'), '<p>HTML</p>');
  assert.equal(resolveIndexFile(root), 'index.html');
  fs.writeFileSync(path.join(root, 'index.phtml'), '<p>PHTML</p>');
  assert.equal(resolveIndexFile(root), 'index.phtml');
  fs.writeFileSync(path.join(root, 'index.php'), '<p>PHP</p>');
  assert.equal(resolveIndexFile(root), 'index.php');
});

test('two failed document loads can never compare as a green render', () => {
  const failed = {
    available: true,
    documentLoaded: false,
    httpStatus: 404,
    errors: [],
    bubbles: 0,
    formVisible: false,
    submit: { probed: true, hasForm: false, submitPosts: false },
  };

  const result = compareRenders(failed, failed, {});
  assert.equal(result.verdict, 'skipped');
  assert.match(result.note, /http|document|load/i);
});
