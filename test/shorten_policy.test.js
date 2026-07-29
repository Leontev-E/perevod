'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

let policy = {};
try { policy = require('../src/shortenPolicy'); } catch { /* RED: feature not implemented yet */ }

test('word counting is Unicode-aware and ignores template placeholders', () => {
  assert.equal(typeof policy.countWords, 'function', 'countWords must exist');
  assert.equal(policy.countWords('Это очень сильный текст, который работает.'), 6);
  assert.equal(policy.countWords('Buy now — save money!'), 4);
  assert.equal(policy.countWords('Здравствуйте, {{name}}! Цена ${price}.'), 2);
});

test('exact and percentage targets use a five-percent tolerance and a safety floor', () => {
  assert.equal(typeof policy.resolveWordTarget, 'function', 'resolveWordTarget must exist');

  assert.deepEqual(
    policy.resolveWordTarget({ shortenMode: 'target', targetWords: 700 }, 1200, 0),
    {
      mode: 'target',
      sourceWords: 1200,
      requestedTarget: 700,
      effectiveTarget: 700,
      lower: 665,
      upper: 735,
      adjustedForSafety: false,
    },
  );

  assert.deepEqual(
    policy.resolveWordTarget({ shortenMode: 'percent', reductionPercent: 40 }, 1000, 650),
    {
      mode: 'percent',
      sourceWords: 1000,
      requestedTarget: 600,
      effectiveTarget: 650,
      lower: 617,
      upper: 683,
      adjustedForSafety: true,
    },
  );

  assert.deepEqual(
    policy.resolveWordTarget({ shortenMode: 'target', targetWords: 100 }, 500, 0),
    {
      mode: 'target',
      sourceWords: 500,
      requestedTarget: 100,
      effectiveTarget: 100,
      lower: 90,
      upper: 110,
      adjustedForSafety: false,
    },
  );
});

test('classifier includes persuasive copy but protects UI, forms, legal text and code', () => {
  assert.equal(typeof policy.classifyUnit, 'function', 'classifyUnit must exist');

  const story = policy.classifyUnit({
    kind: 'text',
    ctx: 'p',
    scope: 'html>body>main>article.story>p',
    text: 'Долгая история героя и сильное описание проблемы.',
  });
  assert.equal(story.action, 'rewrite');
  assert.equal(story.countInBudget, true);
  assert.equal(story.allowOmit, true);

  const testimonial = policy.classifyUnit({
    kind: 'text',
    ctx: 'p',
    scope: 'html>body>main>section.testimonials>article.review>p',
    text: 'После курса я снова чувствую себя уверенно.',
  });
  assert.equal(testimonial.action, 'rewrite');
  assert.equal(testimonial.countInBudget, true);

  const protectedUnits = [
    { kind: 'text', ctx: 'a', scope: 'html>body>nav.primary>a', text: 'Главная' },
    { kind: 'text', ctx: 'button', scope: 'html>body>main>form.order>button', text: 'Заказать' },
    { kind: 'attr', ctx: 'input[placeholder]', scope: 'html>body>main>form.order>input', text: 'Ваш телефон' },
    { kind: 'text', ctx: 'p', scope: 'html>body>footer>section.privacy>p', text: 'Политика конфиденциальности' },
    { kind: 'js', ctx: 'js-file', scope: 'js-file', text: 'Осталось 10 минут' },
    { kind: 'text', ctx: 'span', scope: 'html>body>main>div.price>span', text: '49 €' },
    { kind: 'text', ctx: 'span', scope: 'html>body>main>div.discount>span', text: 'Скидка 50%' },
    { kind: 'text', ctx: 'div', scope: 'html>body>main>div.btn.primary', text: 'Получить предложение сейчас' },
    { kind: 'text', ctx: 'span', scope: 'html>body>main>div>span', text: '50% скидка' },
    { kind: 'text', ctx: 'div', scope: 'html>body>main>div', text: 'Цена до скидки 98 €' },
    { kind: 'text', ctx: 'div', scope: 'html>body>main>div', text: 'Осталось 7 упаковок' },
    { kind: 'text', ctx: 'div', scope: 'html>body>main>div', text: 'До конца акции 10 минут' },
    { kind: 'json', ctx: 'json:privacy', scope: 'json-file', text: 'Мы обрабатываем персональные данные только для исполнения заказа и не передаём их третьим лицам.' },
  ];
  for (const unit of protectedUnits) {
    const result = policy.classifyUnit(unit);
    assert.equal(result.action, 'protected', JSON.stringify(unit));
    assert.equal(result.countInBudget, false, JSON.stringify(unit));
    assert.equal(result.allowOmit, false, JSON.stringify(unit));
  }

  const chatNarrative = policy.classifyUnit({
    kind: 'js',
    ctx: 'js-file',
    scope: 'js-file',
    text: 'Когда Анна впервые заметила проблему, она перепробовала несколько привычных способов, но ни один из них не дал устойчивого результата.',
  });
  assert.equal(chatNarrative.action, 'rewrite', 'long user-facing chat copy is safe to rewrite through the AST extractor');
  assert.equal(chatNarrative.countInBudget, true);
  assert.equal(chatNarrative.allowOmit, false, 'a chat message stays present so the interaction sequence cannot collapse');

  const shortHeading = policy.classifyUnit({
    kind: 'text',
    ctx: 'h2',
    scope: 'html>body>main>section>h2',
    text: 'Почему?',
  });
  assert.equal(shortHeading.action, 'rewrite');
  assert.equal(shortHeading.countInBudget, true);
  assert.equal(shortHeading.allowOmit, false);
});

test('rewrite validation preserves numbers, URLs and placeholders and rejects markup', () => {
  assert.equal(typeof policy.validateRewrite, 'function', 'validateRewrite must exist');
  const unit = {
    kind: 'text',
    ctx: 'p',
    scope: 'html>body>main>article>p',
    text: 'За 30 дней Анна получила результат. Детали: https://example.com/{{offer}}?price=${price}',
  };

  assert.equal(policy.validateRewrite(unit, {
    action: 'rewrite',
    text: 'Анна получила результат за 30 дней. Детали: https://example.com/{{offer}}?price=${price}',
  }).ok, true);

  const noNumber = policy.validateRewrite(unit, {
    action: 'rewrite',
    text: 'Анна быстро получила результат. Детали: https://example.com/{{offer}}?price=${price}',
  });
  assert.equal(noNumber.ok, false);
  assert.ok(noNumber.reasons.includes('protected-numbers'));

  const noPlaceholder = policy.validateRewrite(unit, {
    action: 'rewrite',
    text: 'Анна получила результат за 30 дней. Детали: https://example.com',
  });
  assert.equal(noPlaceholder.ok, false);
  assert.ok(noPlaceholder.reasons.includes('protected-placeholders'));
  assert.ok(noPlaceholder.reasons.includes('protected-urls'));

  const markup = policy.validateRewrite(unit, {
    action: 'rewrite',
    text: 'Анна получила результат за 30 дней.</p><script>alert(1)</script>',
  });
  assert.equal(markup.ok, false);
  assert.ok(markup.reasons.includes('markup'));

  const twoNumbers = {
    kind: 'text',
    ctx: 'p',
    scope: 'html>body>main>article>p',
    text: 'Через 30 дней показатель вырос на 50 процентов.',
  };
  const swapped = policy.validateRewrite(twoNumbers, {
    action: 'rewrite',
    text: 'Показатель вырос через 50 дней на 30 процентов.',
  });
  assert.equal(swapped.ok, false, 'protected numbers must keep their semantic order');
  assert.ok(swapped.reasons.includes('protected-numbers'));
});

test('omission is explicit and is permitted only for safe main-copy text nodes', () => {
  assert.equal(typeof policy.validateRewrite, 'function', 'validateRewrite must exist');
  const mainCopy = {
    kind: 'text',
    ctx: 'p',
    scope: 'html>body>main>article>p',
    text: 'Повтор уже сказанной мысли без новых фактов.',
  };
  const button = {
    kind: 'text',
    ctx: 'button',
    scope: 'html>body>main>form>button',
    text: 'Отправить',
  };

  assert.equal(policy.validateRewrite(mainCopy, { action: 'omit', text: '' }).ok, true);
  assert.equal(policy.validateRewrite(button, { action: 'omit', text: '' }).ok, false);
});

test('sign-off never reports clean success for incomplete AI stages or unsafe output', () => {
  assert.equal(typeof policy.evaluateSignoff, 'function', 'evaluateSignoff must exist');
  const clean = policy.evaluateSignoff({
    stages: { planner: true, writer: true, auditor: true },
    target: { effectiveTarget: 700, lower: 665, upper: 735 },
    finalWords: 650,
    validationFailures: [],
    audit: {
      verdict: 'ok',
      coverageOk: true,
      coreMessagePreserved: true,
      persuasionPreserved: true,
      factualFidelity: true,
    },
    render: { verdict: 'ok' },
  });
  assert.equal(clean.verdict, 'ok', 'under target is acceptable when coverage is intact');

  for (const patch of [
    { stages: { planner: false, writer: true, auditor: true } },
    { validationFailures: ['u12'] },
    { audit: { verdict: 'review', coverageOk: false } },
    { finalWords: 760 },
    { render: { verdict: 'regression' } },
  ]) {
    const verdict = policy.evaluateSignoff({
      stages: { planner: true, writer: true, auditor: true },
      target: { effectiveTarget: 700, lower: 665, upper: 735 },
      finalWords: 700,
      validationFailures: [],
      audit: {
        verdict: 'ok',
        coverageOk: true,
        coreMessagePreserved: true,
        persuasionPreserved: true,
        factualFidelity: true,
      },
      render: { verdict: 'ok' },
      ...patch,
    });
    assert.equal(verdict.verdict, 'review', JSON.stringify(patch));
    assert.ok(verdict.reasons.length);
  }

  const inconsistentAudit = policy.evaluateSignoff({
    stages: { planner: true, writer: true, auditor: true },
    target: { effectiveTarget: 700, lower: 665, upper: 735 },
    finalWords: 700,
    validationFailures: [],
    audit: {
      verdict: 'ok',
      coverageOk: true,
      coreMessagePreserved: true,
      persuasionPreserved: false,
      factualFidelity: true,
    },
    render: { verdict: 'ok' },
  });
  assert.equal(inconsistentAudit.verdict, 'review', 'an internally inconsistent audit can never produce green sign-off');

  const overTarget = policy.evaluateSignoff({
    stages: { planner: true, writer: true, auditor: true },
    target: { effectiveTarget: 700, lower: 665, upper: 735 },
    finalWords: 760,
    validationFailures: [],
    audit: {
      verdict: 'ok',
      coverageOk: true,
      coreMessagePreserved: true,
      persuasionPreserved: true,
      factualFidelity: true,
    },
    render: { verdict: 'ok' },
  });
  assert.match(overTarget.message, /целев|объём/i);
  assert.doesNotMatch(overTarget.message, /over-target|stage-|unsafe-rewrites/i);
});

test('section budgets meet the whole-site target while respecting safety minima and priorities', () => {
  assert.equal(typeof policy.allocateSectionBudgets, 'function', 'allocateSectionBudgets must exist');
  const result = policy.allocateSectionBudgets([
    { sectionId: 'hero', sourceWords: 500, minimumWords: 250, priority: 'high' },
    { sectionId: 'proof', sourceWords: 300, minimumWords: 100, priority: 'medium' },
    { sectionId: 'repeat', sourceWords: 200, minimumWords: 20, priority: 'low' },
  ], 600);

  assert.equal(result.total, 600);
  assert.equal(result.budgets.hero >= 250, true);
  assert.equal(result.budgets.proof >= 100, true);
  assert.equal(result.budgets.repeat >= 20, true);
  assert.equal(result.budgets.hero / 500 > result.budgets.repeat / 200, true);
});

test('validated rewrite application keeps originals for missing or unsafe agent output', () => {
  assert.equal(typeof policy.applyValidatedRewrites, 'function', 'applyValidatedRewrites must exist');
  const units = [
    { gid: 'u1', kind: 'text', ctx: 'p', scope: 'html>body>main>article>p', text: 'Анна увидела результат за 30 дней.' },
    { gid: 'u2', kind: 'text', ctx: 'p', scope: 'html>body>main>article>p', text: 'Это повтор без новых фактов.' },
    { gid: 'u3', kind: 'text', ctx: 'p', scope: 'html>body>main>article>p', text: 'Важная причина доверять эксперту.' },
  ];
  const applied = policy.applyValidatedRewrites(units, [
    { id: 'u1', action: 'rewrite', text: 'Анна быстро увидела результат.' },
    { id: 'u2', action: 'omit', text: '' },
    { id: 'unknown', action: 'rewrite', text: 'Do not apply me.' },
  ]);

  assert.equal(applied.translations.u1, units[0].text, 'lost number forces the original back');
  assert.equal(applied.translations.u2, '');
  assert.equal(applied.translations.u3, units[2].text, 'missing output forces the original back');
  assert.equal(applied.failures.some((f) => f.id === 'u1' && f.reasons.includes('protected-numbers')), true);
  assert.equal(applied.failures.some((f) => f.id === 'u3' && f.reasons.includes('missing-result')), true);
  assert.equal(applied.failures.some((f) => f.id === 'unknown' && f.reasons.includes('unknown-id')), true);
});

test('a changed text mislabeled as keep is recovered as a validated rewrite', () => {
  const units = [{
    gid: 'u1',
    kind: 'text',
    ctx: 'p',
    scope: 'html>body>main>article>p',
    text: 'Анна получила заметный результат за 30 дней и подробно рассказала о каждом этапе.',
  }];
  const applied = policy.applyValidatedRewrites(units, [{
    id: 'u1',
    action: 'keep',
    text: 'Анна получила результат за 30 дней.',
  }]);

  assert.equal(applied.translations.u1, 'Анна получила результат за 30 дней.');
  assert.equal(applied.stats.rewritten, 1);
  assert.equal(applied.stats.rejected, 0);
  assert.deepEqual(applied.failures, []);
});
