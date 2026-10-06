'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeFileProcessor } = require('../src/extract');

test('HTML extraction records semantic ancestry without changing unit text', () => {
  const html = `<!doctype html><html><body>
    <nav class="primary"><a href="/">Главная</a></nav>
    <main id="content"><article class="story"><p>Большая история клиента.</p></article>
      <form class="order"><input placeholder="Ваш телефон"><button>Заказать</button></form>
    </main>
    <footer><section class="privacy-policy"><p>Политика обработки данных.</p></section></footer>
  </body></html>`;
  const processor = makeFileProcessor('index.html', html);
  const byText = (text) => processor.units.find((u) => u.text.trim() === text);

  assert.match(byText('Главная').scope, /\bnav\.primary\b/);
  assert.match(byText('Большая история клиента.').scope, /\bmain#content\b.*\barticle\.story\b/);
  assert.match(byText('Ваш телефон').scope, /\bform\.order\b.*\binput\b/);
  assert.match(byText('Заказать').scope, /\bform\.order\b.*\bbutton\b/);
  assert.match(byText('Политика обработки данных.').scope, /\bfooter\b.*\bsection\.privacy-policy\b/);
});

test('code identifier lists inside scripts are not copy (jQuery event names, class lists)', () => {
  const { looksLikeText } = require('../src/extract/js');
  // jQuery keeps these as space-separated strings and split(' ')s them at runtime.
  assert.equal(looksLikeText('altKey bubbles cancelable ctrlKey currentTarget eventPhase metaKey relatedTarget shiftKey target timeStamp view which'), false);
  assert.equal(looksLikeText('blur focus focusin focusout load resize scroll unload click dblclick mousedown mouseup'), false);
  assert.equal(looksLikeText('data-lazy data-srcset data-sizes'), false);
  assert.equal(looksLikeText('iPad Simulator'), false);
  // Real copy stays copy.
  assert.equal(looksLikeText('Please enter your phone number'), true);
  assert.equal(looksLikeText('read more'), true);
  assert.equal(looksLikeText('fast delivery guaranteed today'), true);
  assert.equal(looksLikeText('Geben Sie die richtige Telefonnummer ein'), true);
});

test('third-party libraries are never copy, renamed or not', () => {
  const { makeFileProcessor, isVendorLibrary } = require('../src/extract');
  const jq = '/*! jQuery v2.1.3 | (c) 2005, 2014 jQuery Foundation, Inc. | jquery.org/license */ !function(a){throw new Error("Syntax error, unrecognized expression: "+a)}(1);';
  assert.equal(isVendorLibrary('scripts/68.js', jq), true);
  assert.deepEqual(makeFileProcessor('scripts/68.js', jq).units, []);
  assert.equal(isVendorLibrary('js/jquery-3.6.0.min.js', 'x'), true);
  assert.equal(isVendorLibrary('js/bootstrap.bundle.min.js', 'x'), true);
  // The landing's own scripts are still read.
  assert.equal(isVendorLibrary('js/reactions.js', 'var t = "Order now and get a discount";'), false);
  assert.equal(isVendorLibrary('scripts/69.js', 'var months = ["Január", "Február"]; $(".x").html("Rendelje meg most");'), false);
  const own = makeFileProcessor('js/createcomment.js', 'var r = ["Great product, it really helped me a lot"];');
  assert.equal(own.units.length, 1);
});

test('markup-only strings and control characters are not copy', () => {
  const { looksLikeText } = require('../src/extract/js');
  assert.equal(looksLikeText("-\f]' msallowcapture=''><option selected=''></option></select>"), false);
  assert.equal(looksLikeText("'></a><select id='"), false);
  assert.equal(looksLikeText('<b>Order now</b> and save 50 percent'), true);
  assert.equal(looksLikeText('<span class="x">Отличный препарат</span>'), true);
});
