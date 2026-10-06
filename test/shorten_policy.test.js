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
    { validationFailures: [{ id: 'index.html', reasons: ['file-safety-gate'], round: 'apply' }] },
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

test('a month list inside a script is data, not copy', () => {
  const { classifyUnit, isDataList } = require('../src/shortenPolicy');
  const months = 'Januari, Februari, Maret, April, Mei, Juni, Juli, Agustus, September, Oktober, November, Desember';
  assert.equal(isDataList(months), true);
  assert.equal(classifyUnit({ kind: 'js', text: months, ctx: 'js-file', scope: 'js-file' }).action, 'protected');
  // A sentence with commas is still copy.
  const copy = 'Hello! I am Dr. Thabo Mokoena, a specialist in men\'s health, and for over 30 years I have helped men.';
  assert.equal(isDataList(copy), false);
  assert.equal(classifyUnit({ kind: 'js', text: copy, ctx: 'js-file', scope: 'js-file' }).action, 'rewrite');
});

test('a review author is protected and a review body may be shortened but not emptied (job 36Xu-ZTVXncX)', () => {
  const { classifyUnit, isPersonNameUnit } = require('../src/shortenPolicy');
  const scope = 'html>body>div.article__text>div#comments>div.row-y-item.mrgn>div.info';
  const name = { kind: 'text', text: 'Georgina Balla ', ctx: 'span', scope: scope + '>span.name' };
  assert.equal(isPersonNameUnit(name), true);
  assert.equal(classifyUnit(name).action, 'protected');
  const body = { kind: 'text', text: 'Nálam is ugyanez! A készítmény egyszerűen lenyűgözött!', ctx: 'div', scope: scope + '>div.pg' };
  const c = classifyUnit(body);
  assert.equal(c.action, 'rewrite');
  assert.equal(c.allowOmit, false);
  // Ordinary article copy may still be omitted.
  assert.equal(classifyUnit({ kind: 'text', text: 'Most pedig a költségekről szólunk röviden.', ctx: 'p', scope: 'html>body>div.article>p' }).allowOmit, true);
});

test('a rewrite that narrates the copy from outside is rejected (any language)', () => {
  const { validateRewrite, narratesFromOutside } = require('../src/shortenPolicy');
  const unit = { kind: 'text', text: 'Visszaáll a prosztata működése (ennek következtében a férfiaknak visszatér a potenciája)', ctx: 'b', scope: 'html>body>div.article>b' };
  const bad = validateRewrite(unit, { action: 'rewrite', text: 'A szöveg szerint helyreállhat a prosztata működése, és visszatérhet a potencia.' });
  assert.equal(bad.ok, false);
  assert.ok(bad.reasons.includes('meta-narration'));
  assert.equal(validateRewrite(unit, { action: 'rewrite', text: 'Visszaáll a prosztata működése és a potencia.' }).ok, true);
  assert.equal(narratesFromOutside('Суставы восстанавливаются.', 'Якобы суставы восстанавливаются.'), true);
  assert.equal(narratesFromOutside('Joints recover.', 'According to the text, joints recover.'), true);
  // Already in the source: not the shortener's doing.
  assert.equal(narratesFromOutside('Allegedly, NASA made it.', 'Allegedly NASA made it.'), false);
});

test('a rewrite filled with the neighbouring fragment is rejected, a merge is not', () => {
  const { applyValidatedRewrites } = require('../src/shortenPolicy');
  const sec = 'index.html::7';
  const units = [
    { gid: 'a', kind: 'text', ctx: 'p', scope: 'html>body>p', sectionId: sec, text: 'Most pedig a költségekről beszélünk részletesen.' },
    { gid: 'b', kind: 'text', ctx: 'p', scope: 'html>body>p', sectionId: sec, text: 'Sajnos a Cardiotensive ára magas, mert a háromértékű fillokin nagyon nehezen nyerhető ki laboratóriumban.' },
  ];
  const moved = applyValidatedRewrites(units, [
    { id: 'a', action: 'rewrite', text: 'Az ár magas: a fillokin nehezen nyerhető ki laboratóriumban.' },
    { id: 'b', action: 'keep', text: units[1].text },
  ]);
  assert.equal(moved.translations.a, units[0].text);
  assert.ok(moved.failures.some(f => f.id === 'a' && f.reasons.includes('moved-from-neighbour')));
  const merged = applyValidatedRewrites(units, [
    { id: 'a', action: 'rewrite', text: 'A költségekről: a Cardiotensive ára magas, a fillokin nehezen nyerhető ki.' },
    { id: 'b', action: 'omit', text: '' },
  ]);
  assert.equal(merged.failures.length, 0);
});

test('a rewrite may not translate its fragment or start mid-sentence (job WqhJImaAIKd-)', () => {
  const { validateRewrite, changesLanguage, startsBroken } = require('../src/shortenPolicy');
  const es = { kind: 'text', ctx: 'div', scope: 'html>body>div.sidebar>div', text: '1. Todos los voluntarios presentaron desaparición de los síntomas de la prostatitis en pocos meses. 2. La micción se normalizó.' };
  const mixed = validateRewrite(es, { action: 'rewrite', text: '1. Todos perdieron los síntomas de prostatitis en pocos meses. 2. Уринирането се нормализира.' });
  assert.ok(mixed.reasons.includes('language-changed'));
  assert.equal(changesLanguage('Членът ми вече не е слаб!', 'Членът ми не е слаб, Adenofrin помогна!'), false);
  assert.equal(startsBroken('– Доколкото ни е известно, е изчезнал от повечето аптеки. Защо?', 'изчезна от аптеките. Защо?'), true);
  assert.equal(startsBroken('– Защо изчезна?', '– Защо изчезна от аптеките?'), false);
});

test('a repeated short label and a name inside an author block are protected', () => {
  const { classifyUnit } = require('../src/shortenPolicy');
  assert.equal(classifyUnit({ kind: 'text', text: 'Потребител пише съобщение', ctx: 'p', scope: 'html>body>div.chat>p', repeats: 2 }).reason, 'repeated-label');
  assert.equal(classifyUnit({ kind: 'text', text: 'Потребител пише съобщение', ctx: 'p', scope: 'html>body>div.chat>p', repeats: 1 }).action, 'rewrite');
  assert.equal(classifyUnit({ kind: 'text', text: 'Ander Astobieta Odriozola', ctx: 'h3', scope: 'html>body>div.sidebar>div.author>h3' }).reason, 'person-name');
  // A real heading stays a heading.
  assert.equal(classifyUnit({ kind: 'text', text: 'КАК БЪЛГАРСКИ УРОЛОГ СПАСЯВА СЕКСУАЛНИЯ ЖИВОТ', ctx: 'h1', scope: 'html>body>div.content>h1' }).reason, 'persuasive-heading');
});

test('a rewrite the gate rejected is not a reason to hold the archive; a rolled-back file is', () => {
  const base = {
    stages: { planner: true, writer: true, auditor: true },
    target: { effectiveTarget: 700, lower: 665, upper: 735 },
    finalWords: 700,
    audit: { verdict: 'ok', coverageOk: true, coreMessagePreserved: true, persuasionPreserved: true, factualFidelity: true },
    render: { verdict: 'ok' },
  };
  assert.equal(policy.evaluateSignoff({ ...base, validationFailures: [{ id: 's75', reasons: ['protected-numbers'] }] }).verdict, 'ok');
  assert.equal(policy.evaluateSignoff({ ...base, validationFailures: [{ id: 'index.php', reasons: ['file-safety-gate'] }] }).verdict, 'review');
});

test('number typography is not a changed number', () => {
  const unit = { kind: 'text', ctx: 'b', scope: 'html>body>b', text: 'Ez a mennyiség kb. 10-15 percre elegendő, 12 000 doboz maradt.' };
  assert.equal(policy.validateRewrite(unit, { action: 'rewrite', text: 'A készlet 10–15 percre elég, 12000 doboz maradt.' }).ok, true);
  assert.ok(policy.validateRewrite(unit, { action: 'rewrite', text: 'A készlet gyorsan fogy, 12 000 doboz maradt.' }).reasons.includes('protected-numbers'));
});

test('a shortening may not grow a fragment or add a disclaimer (job SVvkiG1ZLBS6)', () => {
  const heading = { gid: 'h', sectionId: 'x', kind: 'text', ctx: 'h2', scope: 'html>body>div.list>h2', text: 'Hozzászólások' };
  const grew = policy.applyValidatedRewrites([heading], [{ id: 'h', action: 'rewrite', text: 'Hozzászólások, olvasóink tapasztalatai a készítménnyel kapcsolatban röviden összefoglalva.' }]);
  assert.ok(grew.failures.some(f => f.reasons.includes('grew')));
  const review = { kind: 'text', ctx: 'div', scope: 'html>body>div#comments>div.pg', text: 'Egy éve végeztem el a kurzust. Fiatalabb és egészségesebb lettem! Megszűnt a magas vérnyomásom, lefogytam, a járásom is javult.' };
  const disclaimed = policy.validateRewrite(review, { action: 'rewrite', text: 'Egyéni vásárlói beszámoló, nem klinikai bizonyíték. Fiatalabb lettem, megszűnt a magas vérnyomásom.' });
  assert.ok(disclaimed.reasons.includes('added-disclaimer'));
  assert.equal(policy.validateRewrite(review, { action: 'rewrite', text: 'Egy éve végeztem el a kurzust: fiatalabb lettem, megszűnt a magas vérnyomásom, lefogytam.' }).ok, true);
});

test('copy moved from a neighbour is caught with whole-page neighbours, even for a subset of fragments', () => {
  const sec = 'index.html::0';
  const page = [
    { gid: 's57', sectionId: sec, text: 'Most pedig a költségekről...' },
    { gid: 's58', sectionId: sec, text: 'Sajnos, a Cardiotensive ára jelentős hátrány, mivel meglehetősen magas és nehezen nyerhető ki.' },
    { gid: 's59', sectionId: sec, text: 'Azonban a fent említett program keretében a magyar lakosok számára támogatott áron elérhető.' },
  ];
  const neighboursOf = (gid) => {
    const i = page.findIndex(u => u.gid === gid);
    return { own: [page[i].text], neighbours: [page[i - 1], page[i + 1]].filter(Boolean).map(n => ({ gid: n.gid, texts: [n.text], omitted: false })) };
  };
  // Only s58 is sent (a tightening round), with its text already shortened.
  const subset = [{ ...page[1], kind: 'text', ctx: 'p', scope: 'html>body>p', text: 'A Cardiotensive ára magas, mert nehezen nyerhető ki.' }];
  const result = policy.applyValidatedRewrites(subset, [{ id: 's58', action: 'rewrite', text: 'A program magyar lakosoknak támogatott áron kínálja.' }], { neighboursOf });
  assert.ok(result.failures.some(f => f.id === 's58' && f.reasons.includes('moved-from-neighbour')));
});

test('a shortening may not soften a claim with a hedge the source did not have', () => {
  const { addsHedge } = policy;
  assert.equal(addsHedge('A mirigy egészségének helyreállítása után visszatér a potencia.', 'A mirigy helyreállításával a potencia visszatérhet.'), true);
  assert.equal(addsHedge('Суставы восстанавливаются за месяц.', 'Суставы могут восстановиться за месяц.'), true);
  assert.equal(addsHedge('Joints recover in a month.', 'Joints may recover in a month.'), true);
  // Same certainty, shorter wording: fine.
  assert.equal(addsHedge('A mirigy egészségének helyreállítása után visszatér a potencia.', 'Helyreállítás után visszatér a potencia.'), false);
  assert.equal(addsHedge('Суставы могут восстановиться за месяц.', 'Суставы могут восстановиться.'), false);
  // A Hungarian word that merely ends in -hat is not a hedge.
  assert.equal(addsHedge('Ez a termék hat hónapig tart.', 'A termék hat hónapig tart.'), false);
  // "Up to" turns a stated result into a ceiling (job irj3_EDrZOEi).
  assert.equal(addsHedge('Amikor egy idős ember szó szerint egy hónap alatt 10 évvel fiatalodik, az lenyűgöző.', 'Ha egy idős ember akár egy hónap alatt 10 évvel fiatalodik, az lenyűgöző.'), true);
  assert.equal(addsHedge('You lose 10 kg in a month.', 'You lose up to 10 kg in a month.'), true);
  assert.equal(addsHedge('Akár 10 évvel is fiatalabbnak érzi magát.', 'Akár 10 évvel fiatalabbnak érzi magát.'), false, 'kept from the source');
});

test('an equivalent modal is not a softened claim (Hungarian képes -> -het)', () => {
  assert.equal(policy.addsHedge('Egyedül képes helyettesíteni száz különböző gyógyszert!', 'Száz gyógyszert helyettesíthet!'), false);
});
