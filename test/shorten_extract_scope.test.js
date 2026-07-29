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
