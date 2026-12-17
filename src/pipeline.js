'use strict';
const fs = require('fs');
const path = require('path');
const pLimit = require('p-limit');
const cfg = require('./config');
const jobsStore = require('./jobs');
const { extractZip, zipDir } = require('./util/ziputil');
const files = require('./util/files');
const { makeFileProcessor } = require('./extract');
const { compareStructure } = require('./verify/structure');
const { renderCheck, compareRenders } = require('./verify/render');
const geoforms = require('./geoforms');
const { resolveTranslationGeo } = require('./sourceCountry');
const { MAP } = require('./util/lang');
const ai = require('./ai');
const verticalAgent = require('./agents/verticalAgent');
const { verticalEnabled, scanVerticalResidue, enforceVerticalSignoff } = require('./vertical');
const { applyDiscount, normalizePromoFree } = require('./discount');
const { applyPriceConsistency, verifyPriceFiles, enforcePriceSignoff, FREE_WORD_RE, CURRENCY_RE } = require('./priceConsistency');
const { isFreeOffer, discount100Label, capitalizeFirst, labelLike } = require('./freeOffer');
const { adaptJsPromo } = require('./agents/jsPromo');
const textAgent = require('./agents/textAgent');
const controller = require('./agents/controller');
const imageAgent = require('./agents/imageAgent');
const { shouldSynthesizeFormPackage } = require('./imageFormPolicy');
const formLexicon = require('./formLexicon');
const { fitIntoSlot } = require('./knockout');
const lessons = require('./lessons');
const { injectFormKit } = require('./formkits/inject');
const { enforceGeoConsistency, verifyGeoConsistency, enforceGeoSignoff, applyReplacements } = require('./geoConsistency');
const {
  resolveFormFactorConsistency,
  verifyFormFactor,
  verifyRawFormFactorFiles,
  mergePostflightFormReport,
  hasFormFactorSignal,
  enforceFormFactorSignoff,
} = require('./formfactor');
const {
  adaptJsDates,
  adaptInlineScriptDates,
  hasDateLocalizationSignal,
  mergeDateLocalizationReport,
  enforceDateSignoff,
} = require('./dateLocalization');

function log(id, type, msg, extra) { jobsStore.emit(id, Object.assign({ type, msg }, extra)); }

async function runJob(job) {
  const id = job.id;
  const dir = jobsStore.jobDir(id);
  const outDir = path.join(dir, 'out');
  const backupDir = path.join(dir, 'originals');
  fs.mkdirSync(backupDir, { recursive: true });
  const report = { files: [], images: [], totals: {}, credits: 0 };
  let stopHeartbeat = () => {};

  // Optional real product photo(s) of the new offer, uploaded by the buyer.
  const offerPhotos = loadOfferPhotos(path.join(dir, 'offer'));

  try {
    jobsStore.setStatus(id, 'running');
    stopHeartbeat = jobsStore.startHeartbeat(id);

    log(id, 'step', 'Распаковка архива…');
    const siteRoot = extractZip(path.join(dir, 'upload.zip'), outDir);
    job.siteRoot = siteRoot;
    const detectCountry = job.params.country === 'auto';
    Object.assign(job.params, resolveTranslationGeo(siteRoot, job.params));
    if (detectCountry) {
      log(id, 'step', `Страна по тексту: ${MAP[job.params.country].name}. Язык перевода: ${job.params.language}.`);
    }

    // Provider preflight. Every localization step here is a model call; with an
    // empty balance they all come back as "the model said nothing" and the job
    // would spend an hour to hand back the source archive untouched. Costs no
    // tokens, and an unreachable probe never blocks a paid account.
    const budget = await ai.checkBudget();
    if (!budget.ok) throw new Error(budget.message);
    if (budget.balance != null && budget.balance < 1) {
      log(id, 'warn', `Баланс ИИ-провайдера низкий: ${budget.balance.toFixed(2)}. Перевод может оборваться на середине.`);
    }
    // Images are edited on kie.ai. Without a key or credits there the image
    // stage is skipped up front — one honest line instead of a failure per file.
    if (job.params.translateImages !== false) {
      const ib = await ai.checkImageBudget();
      if (ib.missing) { log(id, 'warn', 'Ключ kie.ai не задан — картинки останутся без изменений (текст переводится полностью).'); job.params.translateImages = false; }
      else if (ib.ok === false) { log(id, 'warn', `На kie.ai нет кредитов${typeof ib.balance === 'number' ? ' (баланс ' + ib.balance.toFixed(2) + ')' : ''} — картинки останутся без изменений (текст переводится полностью).`); job.params.translateImages = false; }
    }

    // ---- 0.5 form-kit replacement (optional) ----
    // If the buyer asked to swap the lead form for a kit (door/wheel/medboxes),
    // do it BEFORE the scan so the kit markup is translated + gated + rendered
    // like any other part of the site. Graceful: a miss/throw never aborts the job.
    if (job.params.formKit) {
      try {
        const fk = injectFormKit(siteRoot, job.params, offerPhotos);
        if (fk.ok) {
          log(id, 'progress', `Замена формы: kit «${fk.kit}» вставлен в ${fk.file} (перенесено ${fk.hiddenFieldsCarried} скрытых полей, ${fk.extrasAdded} доп.). Стили/JS изолированы, форма пройдёт через перевод и проверку.`);
          if (fk.assetsFailed) log(id, 'warn', `Замена формы: не скопировано ${fk.assetsFailed} ассет(ов) кита — проверьте картинки кита в браузере.`);
        }
        else log(id, 'warn', `Замена формы пропущена: ${fk.reason}. Сайт переводится как есть.`);
      } catch (e) {
        log(id, 'warn', `Замена формы: ${e.message}. Сайт переводится как есть.`);
      }
    }

    // ---- 1. scan ----
    log(id, 'step', 'Сканирование файлов…');
    const all = files.walkFiles(siteRoot);
    const textFiles = [], imageFiles = [];
    let excludedCount = 0;
    for (const f of all) {
      if (files.isExcludedFile(f.relpath)) { excludedCount++; continue; }
      const ext = path.extname(f.relpath).toLowerCase();
      if (['.html', '.htm', '.php', '.phtml', '.js', '.mjs', '.json'].includes(ext)) textFiles.push(f);
      else if (files.isEditableRaster(f.relpath)) imageFiles.push(f);
    }
    log(id, 'progress', `Файлов всего: ${all.length}; на перевод текста: ${textFiles.length}; картинок: ${imageFiles.length}; исключено (api/error/success): ${excludedCount}`);

    // ---- 2. build processors + collect units ----
    const perFile = [];
    let gidCounter = 0;
    const allUnits = [];
    for (let i = 0; i < textFiles.length; i++) {
      const f = textFiles[i];
      let read;
      try { read = files.readTextFile(f.abspath); } catch (e) { log(id, 'warn', `Не прочитан ${f.relpath}: ${e.message}`); continue; }
      let proc;
      try { proc = makeFileProcessor(f.relpath, read.text); } catch (e) { log(id, 'warn', `Пропуск ${f.relpath}: ${e.message}`); continue; }
      if (!proc) continue;
      const nUnits = (proc.units && proc.units.length) || 0;
      // Keep files even with 0 translatable units IF they may need promo/geo edits
      // (e.g. doors.js holds only `discount="99%"`; a php form with only a country
      // <select>). Skip truly irrelevant zero-unit files to save work.
      const needsPost = /\d\s*%|discount|sale|скидк|rabat|price|цена|initialCountry|country|phone|тел/i.test(read.text)
        || (!!job.params.offerForm && hasFormFactorSignal(read.text))
        || (['js', 'html', 'php'].includes(proc.type) && hasDateLocalizationSignal(read.text));
      if (nUnits === 0 && !needsPost) continue;
      const units = (proc.units || []).map(u => {
        const gid = 'g' + (gidCounter++);
        allUnits.push({ gid, text: u.text, ctx: u.ctx, kind: u.kind, sec: u.sec });
        return Object.assign({ gid }, u);
      });
      perFile.push({ relpath: f.relpath, abspath: f.abspath, type: proc.type, enc: read.enc, originalText: read.text, processor: proc, units });
    }
    log(id, 'progress', `Текстовых фрагментов на перевод: ${allUnits.length} в ${perFile.length} файлах`);

    if (allUnits.length === 0 && imageFiles.length === 0) {
      throw new Error('В архиве не найдено переводимого контента.');
    }

    // ---- 2.5 change of vertical (optional) ----
    // The copy is re-targeted to the new health topic IN THE SOURCE LANGUAGE
    // first, so the translator then works on a page that already tells the new
    // story; consistency comes from one whole-page brief shared by every batch.
    let verticalBrief = null;
    let verticalMap = {};
    report.vertical = { enabled: false };
    if (verticalEnabled(job.params)) {
      log(id, 'step', `Меняем вертикаль: ${job.params.verticalFrom || 'текущая тема'} → ${job.params.verticalTo}…`);
      try { verticalBrief = await verticalAgent.buildVerticalBrief(allUnits.map(u => u.text), job.params, { targetLanguage: job.params.language }); }
      catch { verticalBrief = null; }
      if (!verticalBrief) {
        report.vertical = { enabled: true, unavailable: true, from: job.params.verticalFrom, to: job.params.verticalTo };
        log(id, 'warn', 'Смена вертикали: ИИ-анализ страницы не ответил — переводим как есть, архив будет помечен для проверки.');
      } else {
        log(id, 'progress', `Вертикаль: ${verticalBrief.oldVertical || '?'} → ${verticalBrief.newVertical}; понятий в карте: ${(verticalBrief.conceptMap || []).length}, стоп-слов старой темы: ${(verticalBrief.oldTerms || []).length}${verticalBrief.expertSpecialty ? ', эксперт: ' + verticalBrief.expertSpecialty : ''}`);
        const adapted = await verticalAgent.adaptUnits(allUnits, job.params, verticalBrief, (ev) => log(id, ev.type, ev.msg));
        verticalMap = adapted.map || {};
        for (const u of allUnits) if (verticalMap[u.gid] != null) u.text = verticalMap[u.gid];
        for (const pf of perFile) for (const u of pf.units) if (verticalMap[u.gid] != null) u.text = verticalMap[u.gid];
        report.vertical = {
          ...adapted.report, from: verticalBrief.oldVertical || job.params.verticalFrom, to: verticalBrief.newVertical,
          expertSpecialty: verticalBrief.expertSpecialty, keyBenefits: verticalBrief.keyBenefits, via: verticalBrief.via,
        };
        log(id, 'progress', `Смена вертикали: переписано ${adapted.report.rewritten} фрагм., без изменений ${adapted.report.kept}, отклонено защитой ${adapted.report.rejected}${adapted.report.unresolved ? ', остаток старой темы: ' + adapted.report.unresolved : ', остатков старой темы нет'}`);
        // Stems of the old topic in the TARGET language, for the post-translation check.
        try { verticalBrief.oldTermsTarget = await verticalAgent.oldTermsInLanguage(verticalBrief, job.params.language); } catch { verticalBrief.oldTermsTarget = []; }
      }
    }

    // ---- 3. localization brief + whole-site context artifact ----
    log(id, 'step', 'Изучаем весь лендинг и готовим план перевода…');
    const allUnitTexts = allUnits.map(u => u.text);
    const imageNames = imageFiles.map(f => path.basename(f.relpath));
    const brief = await controller.buildBrief(job.params, allUnitTexts, imageNames);
    if (brief && brief.via) log(id, 'progress', brief.via === 'artifact'
      ? `План: единый контекст по всему сайту (имён в глоссарии: ${Object.keys(brief.glossary || {}).length}, терминов: ${(brief.terminology || []).length})`
      : 'План: базовый бриф (единый контекст недоступен — работаем как раньше)');
    const pricingMode = computePricingMode(job.params);
    brief.pricingMode = pricingMode;
    if (pricingMode === 'free') {
      // One phrase for every slot of the page; the site artifact's own price
      // wording knows nothing about the price and would say "free".
      brief.freeLabel = discount100Label(job.params, brief.localeRules);
      brief.pricingWording = `${brief.freeLabel} (the product is offered with a 100% discount; never "free", never a price of 0)`;
    }
    if (verticalBrief) brief.vertical = verticalBrief;
    if (brief.pageSummary) log(id, 'progress', `О чём страница: ${String(brief.pageSummary).slice(0, 220)}`);
    if (!brief.localeRules) brief.localeRules = {};
    if (!brief.localeRules.phonePrefix) brief.localeRules.phonePrefix = dialCode(job.params.country);
    if (brief.sourceLanguageGuess) log(id, 'progress', `Исходный язык (оценка): ${brief.sourceLanguageGuess}`);
    if (Array.isArray(brief.personPlan) && brief.personPlan.length) {
      const shown = brief.personPlan.slice(0, 8).map(p => `${(p.mentions || [])[0] || '?'} → ${p.target}`).join(', ');
      log(id, 'progress', `Имена (закреплено ${brief.personPlan.length}): ${shown}${brief.personPlan.length > 8 ? '…' : ''}`);
      report.persons = brief.personPlan.map(p => ({ mentions: p.mentions, target: p.target }));
      if (Array.isArray(brief.personFixes) && brief.personFixes.length) {
        report.personFixes = brief.personFixes;
        log(id, 'progress', `Имена: исправлено ${brief.personFixes.length} (транслит/повтор одного имени у разных людей)`);
      }
    }
    if (brief.sourceOfferNames && brief.sourceOfferNames.length) log(id, 'progress', `Имя оффера в источнике: ${brief.sourceOfferNames.join(', ')} → ${job.params.offerName}`);
    if (brief.formFactor && brief.formFactor.enabled) {
      const sourceForms = brief.formFactor.sourceProductForms || [];
      log(id, 'progress', `Форм-фактор: ${sourceForms.length ? sourceForms.join(', ') : 'исходный определён по контексту'} → ${brief.formFactor.targetProductForm || job.params.offerForm}`);
    }
    log(id, 'progress', `Режим цены: ${pricingMode === 'free' ? `скидка 100% («${brief.freeLabel}»)` : 'скидка'} · гео: ${brief.localeRules.countryNativeName || job.params.country}, тел ${brief.localeRules.phonePrefix || ''}`);
    if (brief.notes) log(id, 'progress', `Заметки к переводу: ${brief.notes}`);
    job.brief = brief;

    // ---- 3.9 images, in parallel with the text ----
    // Images need only the plan (brand, form factor, vertical, pricing mode),
    // never the translated copy, and they write only image files. Running them
    // alongside the text hid 4.5 minutes of a 13-minute job (axjztFRBDC91).
    // Only touch images actually referenced by the site (html/php/js/json/css),
    // so we don't spend credits on orphan export artifacts (e.g. _preview.png).
    let imagesToDo = imageFiles;
    if (imageFiles.length) {
      const refBlob = buildReferenceBlob(all);
      const referenced = imageFiles.filter(f => isReferenced(f.relpath, refBlob));
      if (referenced.length) {
        if (referenced.length < imageFiles.length) log(id, 'progress', `Картинок по ссылкам: ${referenced.length}/${imageFiles.length} (orphan-файлы пропущены)`);
        imagesToDo = referenced;
      }
    }
    // Detect images that sit INSIDE a review/testimonial/comments block (by
    // scanning the source HTML for <img> within .comments__item / .review /
    // .otzyv etc.). Such photos must NEVER be flat-replaced with the offer pack
    // — they are user-generated review photos and must stay alive (brand-edit
    // in place). Filename heuristics miss numeric names like 108.jpg.
    const reviewImages = collectReviewImages(all, siteRoot);
    if (offerPhotos.length) log(id, 'progress', `Загружено фото оффера: ${offerPhotos.length} — продуктовые изображения будут заменены`);
    let imagesPromise;
    if (job.params.translateImages !== false && imagesToDo.length) {
      log(id, 'progress', `Картинки (${imagesToDo.length}) обрабатываются параллельно с текстом…`);
      imagesPromise = processImages(id, imagesToDo, siteRoot, backupDir, job.params, brief, report, offerPhotos, reviewImages)
        .catch((error) => {
          log(id, 'warn', `Картинки: ${error.message}`);
          return { unverified: job.params.offerForm ? imagesToDo.map(image => ({ relpath: image.relpath, reason: 'image stage failed' })) : [] };
        });
    } else {
      log(id, 'progress', 'Картинки пропущены (отключено).');
      imagesPromise = Promise.resolve({
        unverified: job.params.offerForm && imagesToDo.length
          ? imagesToDo.map(image => ({ relpath: image.relpath, reason: 'image translation disabled' }))
          : [],
      });
    }

    // ---- 4. translate all text ----
    // Quality mode. On closerouter the main tier is already the best
    // translator available for this content, so the mode adds an independent
    // second review of every file on the strong tier after the native-editor
    // pass. On the kie path it keeps its old meaning: the main batch translation
    // moves to the stronger GPT model with higher reasoning effort.
    if (job.params.qualityMode || cfg.qualityModeDefault) {
      job.params.qualityMode = true;
      if (!ai.useCloserouter()) {
        job.params.qualityModel = cfg.kie.claudeQualityModel;
        job.params.qualityGptModel = cfg.kie.gptQualityModel;
        job.params.qualityEffort = cfg.kie.gptQualityEffort;
      }
      log(id, 'progress', 'Режим качества: вычитка носителем на сильной модели (максимальная глубина)');
    }
    log(id, 'step', 'Переводим и локализуем тексты под ГЕО…');
    const { translations, missing, halted } = await textAgent.translateUnits(allUnits, job.params, brief, (ev) => log(id, ev.type, ev.msg));
    if (missing.length) log(id, 'warn', `Не переведено фрагментов: ${missing.length} (оставлены как есть)`);
    // A fragment the vertical pass rewrote but the translator missed still
    // ships in the NEW topic (source language) rather than the old one.
    for (const gid of Object.keys(verticalMap)) if (translations[gid] == null) translations[gid] = verticalMap[gid];

    // The one invariant this tool exists for: the copy must actually be
    // translated. A few stubborn fragments are normal and get flagged for
    // review; losing a sixth of the page means the provider failed, and shipping
    // that as a finished archive is worse than failing loudly.
    const missRatio = allUnits.length ? missing.length / allUnits.length : 0;
    if (halted === 'credits' || ai.creditsExhausted()) {
      throw new Error(ai.creditsInsufficientMessage(null));
    }
    if (missRatio > 0.15) {
      throw new Error(
        `Перевод не выполнен: ${missing.length} из ${allUnits.length} фрагментов остались на исходном языке — ` +
        'ИИ-провайдер не отвечал или отклонял запросы. Архив НЕ собран, чтобы не отдать вам ' +
        'непереведённый лендинг. Проверьте баланс и статус провайдера в «Настройках» и запустите задание заново.'
      );
    }

    // deterministic safety net: force the old brand -> new offer name everywhere.
    // Only blind-replace brand-like names that actually RECUR in the source (>=3x),
    // so a one-off review author name or stray phrase is never corrupted.
    const srcJoined = allUnits.map(u => u.text).join('\n');
    const brandFreq = (name) => { try { const m = srcJoined.match(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')); return m ? m.length : 0; } catch { return 0; } };
    const brandNames = filterBrandNames(brief.sourceOfferNames || [], job.params.offerName).filter(n => brandFreq(n) >= 3);
    if (brandNames.length) log(id, 'progress', `Замена бренда (детерм.): ${brandNames.join(', ')} → ${job.params.offerName}`);
    if (brandNames.length) {
      let hits = 0;
      for (const gid of Object.keys(translations)) {
        const before = translations[gid];
        const after = replaceBrands(before, brandNames, job.params.offerName);
        if (after !== before) { translations[gid] = after; hits++; }
      }
      if (hits) log(id, 'progress', `Детерминированная замена бренда: ${hits} фрагм.`);
    }

    // Deterministic CONSISTENCY enforcement (model-independent contract). The
    // artifact's person glossary + contextInvariant terminology are prompt hints
    // during translation; here we ENFORCE them — wherever a source name/term
    // survived VERBATIM into a translation, rewrite it to the ONE canonical
    // target so every occurrence matches, whichever tier translated it. This is
    // the deterministic backstop for the "same person, two names" bug.
    {
      const enf = enforceConsistency(translations, brief, job.params);
      if (enf.hits) log(id, 'progress', `Согласованность (детерм.): ${enf.hits} правок имён/терминов`);
      const geoEnf = enforceGeoConsistency(translations, brief);
      if (geoEnf.hits) log(id, 'progress', `GEO (детерм.): ${geoEnf.hits} остаточных упоминаний исходного гео заменено`);

      // GEO/name audit of the FINISHED copy. The brief's map is built from the
      // SOURCE text, so it cannot see residue the translator itself created:
      // the old country rendered into the target language ("Polska" -> Romanian
      // "Polonia") or a half-localized person ("Ioana Kowalska"). This pass reads
      // the translated fragments and applies point corrections.
      try {
        const audit = await controller.auditLocaleResidue(
          Object.values(translations), job.params, brief.localeRules || {},
          { protect: brief.sourceOfferNames || [], persons: brief.personPlan || [] }
        );
        report.localeAudit = { proposed: audit.length, geo: 0, person: 0, applied: 0 };
        if (audit.length) {
          const pairs = audit.map(r => ({ source: r.from, target: r.to }));
          const applied = applyReplacements(translations, pairs, {
            minLength: 3,
            protect: [job.params.offerName, ...(brief.sourceOfferNames || [])],
          });
          report.localeAudit.geo = audit.filter(r => r.kind === 'geo').length;
          report.localeAudit.person = audit.filter(r => r.kind === 'person').length;
          report.localeAudit.applied = applied.hits;
          report.localeAudit.items = audit.slice(0, 60);
          log(id, 'progress', `Гео/имена (проверка результата): ${audit.length} правок (гео ${report.localeAudit.geo}, имена ${report.localeAudit.person}) в ${applied.hits} фрагм.`);
        }
      } catch (e) {
        log(id, 'warn', `Проверка гео/имён в результате не выполнена: ${e.message}`);
      }

      // Consistency VERIFICATION (measured invariant): TM integrity + residual
      // brand/name leaks after enforcement. Reported to the human sign-off.
      const vc = verifyConsistency(allUnits, translations, brief, job.params);
      const geoVc = verifyGeoConsistency(translations, brief);
      vc.geoRules = geoVc.rules;
      vc.geoResidue = geoVc.residue;
      report.consistency = vc;
      if (vc.tmViolations || vc.offerLeaks || vc.glossaryResidue || vc.geoResidue) {
        log(id, 'warn', `Проверка согласованности: TM-расхождений ${vc.tmViolations}, утечек бренда ${vc.offerLeaks}, остаток имён ${vc.glossaryResidue}, GEO ${vc.geoResidue} — см. отчёт`);
      } else {
        log(id, 'progress', `Проверка согласованности: чисто (уник. строк ${vc.uniqueSources}, TM-расхождений 0, утечек бренда 0)`);
      }
    }

    // Vertical residue in the FINISHED copy: the translator may render an
    // old-topic word the adapter kept, or the old topic may hide in a fragment
    // the source-language scan could not see. Point repairs, then a count.
    if (verticalBrief && Array.isArray(verticalBrief.oldTermsTarget) && verticalBrief.oldTermsTarget.length) {
      try {
        const scan = scanVerticalResidue(translations, verticalBrief.oldTermsTarget);
        report.vertical.translatedResidueFound = scan.residue;
        if (scan.hits.length) {
          const frags = scan.hits.slice(0, 240).map(h => ({ id: h.gid, text: translations[h.gid] }));
          const { improved } = await verticalAgent.repairTranslatedResidue(frags, job.params, verticalBrief, job.params.language);
          for (const gid of Object.keys(improved)) translations[gid] = improved[gid];
          const after = scanVerticalResidue(translations, verticalBrief.oldTermsTarget);
          report.vertical.translatedRepaired = Math.max(0, scan.residue - after.residue);
          report.vertical.unresolved = after.residue;
          report.vertical.residueItems = after.hits.slice(0, 40).map(h => ({ term: h.term, text: String(translations[h.gid] || '').slice(0, 160) }));
          log(id, after.residue ? 'warn' : 'progress', `Вертикаль в переводе: найдено ${scan.residue} упоминаний старой темы, исправлено ${report.vertical.translatedRepaired}${after.residue ? ', осталось ' + after.residue + ' — см. отчёт' : ''}`);
        } else {
          report.vertical.unresolved = 0;
          log(id, 'progress', `Вертикаль в переводе: упоминаний старой темы нет (${scan.rules} правил)`);
        }
      } catch (e) {
        log(id, 'warn', `Проверка вертикали в переводе не выполнена: ${e.message}`);
      }
    }

    // Context-sensitive form-factor QA. The deterministic detector finds source
    // and target-language residue of the OLD form; the controller then rewrites
    // only product-context fragments and explicitly ignores unrelated lexical
    // matches. This mutates translations before any file is serialized.
    report.formFactor = await resolveFormFactorConsistency(
      allUnits,
      translations,
      brief,
      job.params,
      fragments => controller.repairFormFactorFragments(fragments, job.params, brief),
    );
    if (report.formFactor.enabled) {
      const ff = report.formFactor;
      if (ff.initialViolations) log(id, 'progress', `Форм-фактор: проверено ${ff.checked}, исправлено ${ff.corrected}, нерелевантных совпадений ${ff.ignored}`);
      if (ff.unresolved) {
        log(id, 'warn', `Форм-фактор: осталось сомнительных фрагментов ${ff.unresolved} — отмечено в отчёте`);
        try {
          lessons.add('text', `A past localization left ${ff.unresolved} unresolved old product-form reference(s) after changing the offer form to "${ff.target}". Always rewrite product form, administration wording, and package units consistently; never invent dosage.`);
        } catch { /* never fail the job for a lesson write */ }
      } else {
        log(id, 'progress', `Форм-фактор: согласованность подтверждена (${ff.target})`);
      }
    }

    // Free offer = "100% discount" wording (owner decision 2026-11-12). The old
    // pass here did the opposite (turned "with a discount" into "free").
    if (pricingMode === 'free') {
      const lr = brief.localeRules || {};
      const fr = applyFreeLabelToFragments(translations, brief.freeLabel, String(lr.freeWord || '').trim(), String(job.params.currency || '').trim());
      if (fr.replaced) log(id, 'progress', `Скидка 100%: «бесплатно» / «0 ${job.params.currency || ''}» → «${brief.freeLabel}» в ${fr.replaced} фрагм.`);
      report.freeWording = { label: brief.freeLabel, replaced: fr.replaced, residual: fr.residual.length, samples: fr.residual.slice(0, 10) };
      if (fr.residual.length) log(id, 'warn', `Скидка 100%: в ${fr.residual.length} фрагм. осталось слово «бесплатно» внутри фразы, проверьте: ${fr.residual.slice(0, 3).map(s => '«' + s + '»').join(', ')}`);
    }

    // ---- 5. apply per file + deterministic structural gate + GPT QA ----
    log(id, 'step', 'Вносим перевод и следим, чтобы вёрстка не поехала…');
    const reviewLimit = pLimit(3);
    await Promise.all(perFile.map((pf) => reviewLimit(async () => {
      await applyAndVerifyFile(id, pf, translations, job.params, brief, backupDir, siteRoot, report);
    })));

    // Re-open the files after polish, JS promo and geo passes. Those downstream
    // agents run after the first terminology QA and can accidentally reintroduce
    // the old form. This pass repairs safe fragments, applies the normal
    // structure gate again, then scans the actual bytes that will be zipped.
    if (job.params.offerForm) {
      report.formFactor = await finalFormFactorPass(
        id,
        perFile,
        job.params,
        brief,
        backupDir,
        report.formFactor,
        siteRoot,
      );
      const ff = report.formFactor;
      if (ff.postflightCorrected) {
        log(id, 'progress', `Форм-фактор, финальная проверка: исправлено ещё ${ff.postflightCorrected}`);
      }
      if (ff.postflightStructureRejected) {
        log(id, 'warn', `Форм-фактор: ${ff.postflightStructureRejected} финальных правок отклонено защитой структуры`);
      }
      if (ff.unresolved) {
        log(id, 'warn', `Форм-фактор, финальная проверка: осталось ${ff.unresolved} совпадений — архив помечен для проверки`);
      } else if (!ff.artifactUnavailable) {
        log(id, 'progress', `Форм-фактор, финальная проверка: чисто (${ff.postflightChecked || 0} фрагментов)`);
      }
    }

    // Independent raw-file GEO scan after every downstream text/JS/polish pass.
    // Protected API/error/success files stay excluded exactly as in the pipeline.
    const finalRawText = collectVisibleText(siteRoot);
    report.geoPostflight = verifyGeoConsistency(finalRawText, brief);
    report.geoPostflight.artifactUnavailable = !!brief.geoArtifactUnavailable;
    if (report.consistency) report.consistency.geoPostflightResidue = report.geoPostflight.residue;
    if (report.geoPostflight.residue) {
      log(id, 'warn', `GEO, финальная проверка: осталось ${report.geoPostflight.residue} упоминаний исходной страны/города`);
    } else if (report.geoPostflight.rules) {
      log(id, 'progress', `GEO, финальная проверка: чисто (${report.geoPostflight.rules} правил)`);
    }

    report.priceConsistency = verifyPriceFiles(finalRawText, {
      ...job.params,
      freeLabel: brief.pricingMode === 'free' ? brief.freeLabel : '',
    });
    if (report.priceConsistency.unresolved) {
      log(id, 'warn', `Цены: осталось полей для проверки: ${report.priceConsistency.unresolved}.`);
    } else if (report.priceConsistency.checked) {
      log(id, 'progress', `Цены: проверено явных ценовых полей: ${report.priceConsistency.checked}, все значения согласованы.`);
    }

    // ---- 6. images: started in parallel with the text (see step 3.9) ----
    const imageQa = await imagesPromise;
    if (job.params.offerForm && report.formFactor && report.formFactor.enabled && imageQa.unverified.length) {
      report.formFactor.imageUnverified = imageQa.unverified.length;
      report.formFactor.imageUnverifiedItems = imageQa.unverified.slice(0, 100);
      log(id, 'warn', `Форм-фактор на изображениях: ${imageQa.unverified.length} файлов требуют проверки в превью`);
    }

    // ---- 6.5 render-reviewer: browser-based regression check (orchestrator helper) ----
    let renderVerdict = { verdict: 'skipped' };
    try {
      log(id, 'step', 'Открываем результат в настоящем браузере и сверяем с оригиналом…');
      const origTmp = path.join(dir, '_render_orig');
      try { fs.rmSync(origTmp, { recursive: true, force: true }); } catch { /* noop */ }
      const oroot = extractZip(path.join(dir, 'upload.zip'), origTmp);
      const [ro, rt] = await Promise.all([
        renderCheck(oroot, path.join(dir, 'render_orig.png'), { geo: job.params.country }),
        renderCheck(siteRoot, path.join(dir, 'render_out.png'), { geo: job.params.country }),
      ]);
      renderVerdict = compareRenders(ro, rt, { formKit: !!job.params.formKit });
      try { fs.rmSync(origTmp, { recursive: true, force: true }); } catch { /* noop */ }
      if (renderVerdict.verdict === 'regression') {
        const summary = {
          reasons: renderVerdict.reasons,
          newErrors: (renderVerdict.newErrors || []).slice(0, 3),
          funnel: renderVerdict.origBubbles + '→' + renderVerdict.outBubbles,
          formLost: renderVerdict.formLost,
          brokenImages: renderVerdict.brokenImages,
          submit: renderVerdict.submit
        };
        if (renderVerdict.kit) summary.kit = renderVerdict.kit;
        log(id, 'warn', `⚠ Проверка в браузере: что-то могло поехать — ${JSON.stringify(summary).slice(0, 280)}`);
        // Self-improving memory: a concrete regression becomes a house rule the
        // agents read on future jobs. Keep the rule generic + actionable.
        try {
          const bits = [];
          if (renderVerdict.newErrors && renderVerdict.newErrors.length) bits.push(`introduced new JS errors: ${renderVerdict.newErrors.slice(0, 3).join('; ')}`);
          if (renderVerdict.funnelRegressed) bits.push(`funnel depth dropped (${renderVerdict.origBubbles}→${renderVerdict.outBubbles})`);
          if (renderVerdict.formLost) bits.push('order form became unreachable');
          if (renderVerdict.reasons && renderVerdict.reasons.includes('kitButtonUnstyled')) bits.push('kit form button rendered with default browser styling (kit CSS not scoped/linked)');
          if (renderVerdict.reasons && renderVerdict.reasons.includes('kitInputUnstyled')) bits.push('kit form input rendered with default browser styling');
          if (renderVerdict.reasons && renderVerdict.reasons.includes('kitPriceEmpty')) bits.push('kit form price block had no digit (agent may have erased the price)');
          if (renderVerdict.reasons && renderVerdict.reasons.includes('kitGameImagesMissing')) bits.push('kit game cells had no background image (kit image assets missing)');
          if (renderVerdict.reasons && renderVerdict.reasons.includes('brokenImages')) bits.push(`${renderVerdict.brokenImages} broken <img> icons (404)`);
          if (renderVerdict.reasons && renderVerdict.reasons.includes('submitDoesNotPost')) bits.push('the lead form no longer posts (submit fired NO fetch/XHR/form POST) — a swap/edit likely detached the original submit handler bound by the old form id/class');
          if (renderVerdict.reasons && renderVerdict.reasons.includes('submitMissingSub')) bits.push('the lead POST no longer carries the sub1..5 tracking fields');
          if (bits.length) lessons.add('structure', `A past localized landing showed a browser regression: ${bits.join('; ')}. When editing similar files, double-check the affected selectors/JS still fire and the form stays reachable.`);
        } catch { /* never let a lesson write break the job */ }
      }
      else if (renderVerdict.verdict === 'ok') {
        const k = renderVerdict.kit && renderVerdict.kit.injected ? ` · kit: ${renderVerdict.kit.class || '?'}${renderVerdict.kit.formFound ? ' форма ок' : ''}${renderVerdict.kit.priceHasDigit ? ' цена ok' : ''}` : '';
        log(id, 'progress', `Проверка в браузере: всё на месте (шаги ${renderVerdict.origBubbles}→${renderVerdict.outBubbles}, форма ${renderVerdict.outForm ? 'видна' : 'нет'}, битых картинок ${renderVerdict.brokenImages || 0}${k})`);
      }
      else log(id, 'progress', `Проверка в браузере пропущена (${renderVerdict.note || 'нет браузера'})`);
    } catch (e) { log(id, 'warn', `Проверка в браузере: ${e.message}`); }
    report.render = renderVerdict;

    // ---- 6.9 pre-flight lint ----
    // Deterministic checks that run right before zipping: drop broken kit
    // <img> tags, flag orphaned old form wrappers, empty kit prices, duplicate
    // images. Cheap (no LLM), catches structural/contract bugs the agents miss.
    try {
      const preflight = require('./verify/preflight').run(siteRoot, job.params);
      report.preflight = preflight;
      if (preflight.fixed) log(id, 'progress', `Pre-flight: авто-починено ${preflight.fixed} (битые kit <img>)`);
      for (const iss of preflight.issues) {
        if (iss.autoFixed) continue; // already counted above
        const tag = iss.sev === 'warn' ? 'warn' : (iss.sev === 'fix' ? 'progress' : 'progress');
        log(id, tag, `Pre-flight ${iss.sev}: ${iss.file}: ${iss.msg}`);
      }
    } catch (e) { log(id, 'warn', `Pre-flight: ${e.message}`); }

    // ---- 7. repack + preview ----
    log(id, 'step', 'Сборка ZIP и превью…');
    const zipPath = path.join(dir, 'result.zip');
    zipDir(siteRoot, zipPath);

    // ---- 8. final sign-off ----
    const summary = {
      files: report.files.map(f => ({ f: f.relpath, changed: f.changed, rolledBack: f.rolledBack, structure: f.structureOk, verdict: f.controllerVerdict })),
      images: report.images.map(i => ({ f: i.relpath, changed: i.changed })),
      missing: missing.length,
      consistency: report.consistency || null,
      formFactor: report.formFactor || null,
      dateLocalization: report.dateLocalization || null,
      priceConsistency: report.priceConsistency || null
    };
    summary.vertical = report.vertical || null;
    let signoff = await controller.finalSignoff(summary);
    signoff = enforceFormFactorSignoff(signoff, report.formFactor);
    signoff = enforceVerticalSignoff(signoff, report.vertical);
    signoff = enforceGeoSignoff(signoff, report.geoPostflight);
    signoff = enforceDateSignoff(signoff, report.dateLocalization);
    signoff = enforcePriceSignoff(signoff, report.priceConsistency);
    signoff = imageAgent.enforceImageSignoff(signoff, report.imageQa);

    report.totals = {
      textFiles: perFile.length,
      units: allUnits.length,
      missing: missing.length,
      filesRolledBack: report.files.filter(f => f.rolledBack).length,
      imagesChanged: report.images.filter(i => i.changed).length,
      imagesTotal: imageFiles.length,
      monthTablesLocalized: (report.dateLocalization && report.dateLocalization.localizedTables) || 0,
      monthTablesUnresolved: (report.dateLocalization && report.dateLocalization.unresolved) || 0
    };
    job.result = {
      zip: `/download/${id}`,
      preview: `/preview/${id}/`,
      report, signoff
    };
    const finalStatus = signoff.verdict === 'review' ? 'review' : 'done';
    jobsStore.setStatus(id, finalStatus, { statusMsg: signoff.message || (finalStatus === 'review' ? 'Нужна проверка' : 'Готово') });
    log(id, 'done', finalStatus === 'review' ? 'Архив собран — перед публикацией нужна проверка.' : 'Готово! Архив собран.', { result: job.result });
    jobsStore.persist(job);
  } catch (e) {
    job.error = String(e && e.stack || e);
    jobsStore.setStatus(id, 'error', { statusMsg: String(e && e.message || e) });
    log(id, 'error', 'Ошибка: ' + (e && e.message || e));
    jobsStore.persist(job);
  } finally {
    stopHeartbeat();
  }
}

function collectFinalFormFactorState(perFile, params) {
  const units = [];
  const translations = {};
  const states = [];
  let counter = 0;

  for (const pf of perFile || []) {
    let read;
    let processor;
    try {
      read = files.readTextFile(pf.abspath);
      processor = makeFileProcessor(pf.relpath, read.text);
    } catch {
      continue;
    }
    if (!processor) continue;
    const local = [];
    for (const unit of processor.units || []) {
      const gid = `ff_final_${counter++}`;
      const item = {
        gid,
        id: unit.id,
        text: unit.text,
        ctx: unit.ctx,
        kind: unit.kind,
        relpath: pf.relpath,
      };
      local.push(item);
      units.push(item);
      translations[gid] = unit.text;
    }
    states.push({ pf, read, processor, units: local });
  }
  return { units, translations, states };
}

function collectRawTextFiles(siteRoot) {
  const rawFiles = {};
  const candidates = files.walkFiles(siteRoot).filter(file => {
    if (files.isExcludedFile(file.relpath)) return false;
    return ['.html', '.htm', '.php', '.phtml', '.js', '.mjs', '.json', '.css']
      .includes(path.extname(file.relpath).toLowerCase());
  });
  for (const file of candidates) {
    try { rawFiles[file.relpath] = files.readTextFile(file.abspath).text; } catch { /* reported elsewhere */ }
  }
  return rawFiles;
}

// What a visitor can actually read: the text the extractor sees (page copy,
// attributes, display strings in scripts). The raw-byte GEO scan flagged "HU"
// inside a tracking id ('SL_HU_61') and "USA" in a JS comment on job
// 1UiXlhFuqWFp and held the archive for review over text nobody sees. A file
// the extractor cannot read is scanned raw, so nothing escapes the check.
function collectVisibleText(siteRoot) {
  const out = {};
  for (const [relpath, text] of Object.entries(collectRawTextFiles(siteRoot))) {
    let proc = null;
    try { proc = makeFileProcessor(relpath, text); } catch { proc = null; }
    if (proc) out[relpath] = (proc.units || []).map(u => String(u.text || '')).join('\n');
    else if (/\.(html?|php|phtml)$/i.test(relpath)) out[relpath] = text;
  }
  return out;
}

async function finalFormFactorPass(id, perFile, params, brief, backupDir, previousReport, siteRoot) {
  const state = collectFinalFormFactorState(perFile, params);
  const repaired = await resolveFormFactorConsistency(
    state.units,
    state.translations,
    brief,
    params,
    fragments => controller.repairFormFactorFragments(fragments, params, brief),
  );
  let corrected = 0;
  let structureRejected = 0;

  for (const fileState of state.states) {
    const map = {};
    let changed = 0;
    for (const unit of fileState.units) {
      if (unit.id == null) continue;
      const value = state.translations[unit.gid];
      if (typeof value === 'string' && value !== unit.text) {
        map[unit.id] = value;
        changed++;
      }
    }
    if (!changed) continue;

    let applied;
    try { applied = fileState.processor.apply(map); } catch {
      structureRejected += changed;
      continue;
    }
    const type = fileState.processor.type;
    if ((type === 'html' || type === 'php') &&
        !compareStructure(fileState.read.text, applied.content, type).ok) {
      structureRejected += changed;
      continue;
    }
    backupFile(fileState.pf.abspath, fileState.pf.relpath, backupDir);
    files.writeTextFile(fileState.pf.abspath, applied.content, fileState.read.enc);
    corrected += changed;
  }

  // A fresh extraction makes this independent from both the repair model's
  // "ignored" list and the in-memory text used before serialization.
  const rawFiles = collectRawTextFiles(siteRoot);
  const scan = verifyRawFormFactorFiles(rawFiles, brief, params);
  const visibleState = collectFinalFormFactorState(perFile, params);
  const visibleScan = verifyFormFactor(visibleState.translations, brief, params);
  scan.targetMentions = visibleScan.targetMentions;
  scan.targetMissing = visibleScan.targetMissing;
  const merged = mergePostflightFormReport(previousReport, scan, { corrected, structureRejected });
  merged.postflightRejectedUnsafe = repaired.rejectedUnsafe || 0;
  merged.postflightSkippedTooLarge = repaired.skippedTooLarge || 0;
  return merged;
}

async function applyAndVerifyFile(id, pf, translations, params, brief, backupDir, siteRoot, report) {
  const rec = { relpath: pf.relpath, type: pf.type, changed: 0, rolledBack: false, structureOk: true, controllerVerdict: 'n/a' };
  // build local map
  const map = {};
  let changed = 0;
  const changes = [];
  for (const u of pf.units) {
    const t = translations[u.gid];
    if (t != null && t !== u.text) { map[u.id] = t; changed++; if (changes.length < 200) changes.push({ id: u.id, before: u.text.slice(0, 120), after: String(t).slice(0, 120) }); }
    else if (t != null) { map[u.id] = t; }
  }
  // Start from the original; only run the (parse5) apply when there are actual
  // translations, so zero-unit files (e.g. doors.js) still reach the promo/geo
  // passes without an unnecessary re-serialization round-trip.
  let applied = { content: pf.originalText, failures: [] };
  if (changed > 0) {
    try { applied = pf.processor.apply(map); }
    catch (e) { log(id, 'warn', `apply ${pf.relpath} упал: ${e.message}`); rec.rolledBack = true; report.files.push(rec); return; }
    // deterministic structural gate (html/php only)
    if (pf.type === 'html' || pf.type === 'php') {
      const cmp = compareStructure(pf.originalText, applied.content, pf.type);
      rec.structureOk = cmp.ok;
      if (!cmp.ok) {
        rec.rolledBack = true;
        log(id, 'warn', `Структура ${pf.relpath} изменилась — файл ОТКАЧЕН к оригиналу (${JSON.stringify(cmp.tagDiffs).slice(0, 120)})`);
        // Record the structural drift so future runs learn what to avoid.
        try {
          const d = cmp.tagDiffs && cmp.tagDiffs[0];
          if (d) lessons.add('structure', `A translated ${pf.type} file changed its DOM skeleton (${d.tag}: ${d.before}→${d.after}) and had to be rolled back. Prefer translations that keep the same tag/attribute structure; if a fragment would change markup, leave it untouched.`);
        } catch { /* noop */ }
        report.files.push(rec);
        return; // leave the original file on disk untouched
      }
    }
  }

  // Native-editor review: a senior native copywriter reads the WHOLE file's
  // translated fragments in order (full text, next to the source) and fixes
  // what does not read natively. Applied only if the structure still holds.
  // Quality mode adds an independent second review on the strong tier.
  if (changes.length && cfg.editorPass) {
    // One review. Quality mode runs it on the strong tier (maximum reasoning)
    // instead of adding a second, sequential pass: on GPT-6 Astra the main
    // translation is already the strong model, and the two passes in a row
    // held a job for 20 minutes (1UiXlhFuqWFp, 2026-09-23).
    const passes = [{ strong: !!params.qualityMode }];
    let total = 0;
    let skipped = false;
    for (const pass of passes) {
      try {
        const fragments = pf.units
          .filter(u => map[u.id] != null)
          .map(u => ({ id: u.id, ctx: u.ctx, src: String(u.text), cur: String(map[u.id]) }));
        const { improved, error } = await controller.reviewFile(pf.relpath, fragments, params, brief, brief.pricingMode, pass);
        if (error) log(id, 'warn', `Редактор ${pf.relpath}: ${error}`);
        const nImproved = Object.keys(improved).length;
        if (!nImproved) continue;
        const trial = Object.assign({}, map);
        for (const k of Object.keys(improved)) trial[k] = improved[k];
        const reApplied = pf.processor.apply(trial);
        let ok = true;
        if (pf.type === 'html' || pf.type === 'php') ok = compareStructure(pf.originalText, reApplied.content, pf.type).ok;
        if (ok) { applied = reApplied; Object.assign(map, improved); total += nImproved; }
        else { skipped = true; log(id, 'warn', `Редактор ${pf.relpath}${pass.strong ? ' (второй)' : ''} сломал бы структуру — правки пропущены`); }
      } catch (e) { log(id, 'warn', `Редактор ${pf.relpath}: ${e.message}`); }
    }
    if (total) { rec.controllerVerdict = `polished ${total}`; log(id, 'file', `✎ ${pf.relpath}: редактор улучшил ${total} фрагм.${params.qualityMode ? ' (сильная вычитка)' : ''}`); }
    else rec.controllerVerdict = skipped ? 'polish-skipped-structure' : 'ok';
  }

  // The editor pass runs after the consistency step, so the brand guard runs
  // again on its output ("Neyrogrинни" came back from the review on job
  // fBHy-EXZTWaw after the consistency step had fixed it).
  if (changes.length && params.offerName) {
    const cyrillic = pageIsCyrillic(params);
    let touched = 0;
    for (const key of Object.keys(map)) {
      if (typeof map[key] !== 'string') continue;
      let value = repairBrandSpelling(map[key], params.offerName);
      if (cyrillic) value = cyrillicBrandSuffix(value, params.offerName);
      if (value !== map[key]) { map[key] = value; touched++; }
    }
    if (touched) {
      const reApplied = pf.processor.apply(map);
      const ok = (pf.type !== 'html' && pf.type !== 'php') || compareStructure(pf.originalText, reApplied.content, pf.type).ok;
      if (ok) applied = reApplied;
    }
  }

  // Apply the buyer's discount to promo values the text pipeline can't see.
  // (1) deterministic regex for common `discount = "99%"` patterns (all files);
  // (2) AI JS-promo agent for .js files — reads the script and adapts discount/
  // prices/brand however THIS landing hard-codes them (safe: re-parsed after).
  if (params.discount) {
    const d = applyDiscount(applied.content, params.discount);
    if (d.hits) { applied.content = d.content; log(id, 'progress', `Скидка → ${params.discount}% в ${pf.relpath} (${d.hits} мест)`); }
  }
  // AI JS-promo: standalone .js files AND inline <script> blocks inside html/php
  // (a pick-a-door / wheel game's discount+prize logic usually lives in an inline
  // script — running it only on .js files missed it entirely).
  if (pf.type === 'js') {
    try {
      const r = await adaptJsPromo(applied.content, params, brief);
      if (r.edits) { applied.content = r.code; rec.promoEdits = r.edits; log(id, 'progress', `Обновили промо в скрипте ${pf.relpath} (${r.edits} правок)`); }
    } catch (e) { log(id, 'warn', `JS-промо ${pf.relpath}: ${e.message}`); }
  } else if (pf.type === 'html' || pf.type === 'php') {
    try {
      const r = await adaptInlineScriptsPromo(applied.content, params, brief);
      if (r.edits) { applied.content = r.content; rec.promoEdits = (rec.promoEdits || 0) + r.edits; log(id, 'progress', `Обновили промо в inline-скриптах ${pf.relpath} (${r.edits} правок)`); }
    } catch (e) { log(id, 'warn', `Inline-промо ${pf.relpath}: ${e.message}`); }
  }
  // FREE-offer normalization: rewrite any leftover "N% discount" (door/wheel prize,
  // fake win-popup, badge) to 100% so it can never contradict a free giveaway.
  {
    const np = normalizePromoFree(applied.content, params);
    if (np.hits) { applied.content = np.content; log(id, 'progress', `Free-режим: промо-скидки → 100% в ${pf.relpath} (${np.hits})`); }
  }

  // Month tables and explicit browser date locales are code, not ordinary
  // translatable prose. Localize them deterministically after promo edits and
  // accept only JavaScript that still parses.
  if (pf.type === 'js') {
    const dates = adaptJsDates(applied.content, params);
    report.dateLocalization = mergeDateLocalizationReport(report.dateLocalization, dates, pf.relpath);
    if (dates.edits) {
      applied.content = dates.code;
      rec.dateEdits = dates.edits;
      log(id, 'progress', `Даты ${pf.relpath}: локализовано таблиц месяцев ${dates.localizedTables}, правок ${dates.edits}`);
    } else if (dates.unresolved) {
      log(id, 'warn', `Даты ${pf.relpath}: не удалось безопасно локализовать календарных блоков ${dates.unresolved}`);
    }
  } else if (pf.type === 'html' || pf.type === 'php') {
    const beforeDates = applied.content;
    const dates = adaptInlineScriptDates(applied.content, params);
    if (dates.edits && compareStructure(beforeDates, dates.content, pf.type).ok) {
      applied.content = dates.content;
      rec.dateEdits = dates.edits;
      log(id, 'progress', `Даты ${pf.relpath}: локализовано inline-таблиц месяцев ${dates.localizedTables}, правок ${dates.edits}`);
    } else if (dates.edits) {
      dates.unresolved += Math.max(1, dates.localizedTables);
      dates.localizedTables = 0;
      dates.localeEdits = 0;
      dates.connectorEdits = 0;
      dates.edits = 0;
      log(id, 'warn', `Даты ${pf.relpath}: правка inline-скрипта отклонена проверкой структуры`);
    } else if (dates.unresolved) {
      log(id, 'warn', `Даты ${pf.relpath}: не удалось безопасно локализовать календарных блоков ${dates.unresolved}`);
    }
    report.dateLocalization = mergeDateLocalizationReport(report.dateLocalization, dates, pf.relpath);
  }

  // geo-adapt the lead form (country <select> default, phone prefix, hidden
  // country) — intentional structural edit, after the translation gate.
  if (pf.type === 'html' || pf.type === 'php') {
    try {
      const geo = geoforms.adaptForms(applied.content, pf.type, params, (brief && brief.localeRules) || {});
      if (geo.changes.length) {
        // structural gate on the geo edit itself — never ship a geo change that
        // alters the DOM skeleton (defends against a bad serialize/round-trip).
        if (compareStructure(applied.content, geo.content, pf.type).ok) {
          applied.content = geo.content; log(id, 'progress', `Гео-форма ${pf.relpath}: ${geo.changes.join('; ')}`);
        } else { log(id, 'warn', `Гео-форма ${pf.relpath} изменила бы структуру — пропущена`); }
      }
    } catch (e) { log(id, 'warn', `Гео-форма ${pf.relpath}: ${e.message}`); }
  }

  // Deterministic price pass runs after translation, promo, date and GEO edits.
  // It only touches explicit price slots and leaves ambiguous numbers for review.
  {
    const prices = applyPriceConsistency(applied.content, {
      ...params,
      currencyFormat: brief && brief.localeRules && brief.localeRules.currencyFormat,
      freeLabel: brief && brief.pricingMode === 'free' ? brief.freeLabel : '',
    });
    // A file whose only finding is a `currency: 'руб.'` key has checked === 0;
    // the old guard skipped writing it, and the final verify then reported that
    // same key as unresolved on every job (measured 2026-09-08).
    if (prices.report.checked || prices.report.currencySlots || prices.report.dynamic) {
      const aggregate = report.priceConsistency || { enabled: true, checked: 0, changed: 0, currencySlots: 0, currencyChanged: 0, dynamic: 0, unresolved: 0, files: [] };
      aggregate.enabled = true;
      aggregate.checked += prices.report.checked;
      aggregate.changed += prices.report.changed;
      aggregate.currencySlots += prices.report.currencySlots;
      aggregate.currencyChanged += prices.report.currencyChanged;
      aggregate.dynamic = (aggregate.dynamic || 0) + prices.report.dynamic;
      // An edit this pass APPLIED is not "unresolved" — only a slot it could not
      // resolve is. The authoritative count is the raw-file verify after every
      // downstream pass; this aggregate is only a per-file trace.
      aggregate.unresolved += prices.report.ambiguous.length;
      if (prices.report.ambiguous.length) aggregate.files.push({ file: pf.relpath, ambiguous: prices.report.ambiguous.slice(0, 10) });
      report.priceConsistency = aggregate;
      rec.priceEdits = prices.report.changed;
      if (prices.changed) {
        const safeStructure = (pf.type !== 'html' && pf.type !== 'php') || compareStructure(applied.content, prices.content, pf.type).ok;
        if (safeStructure) applied.content = prices.content;
        else log(id, 'warn', `Price pass ${pf.relpath}: structural check rejected the change.`);
      }
    }
  }

  // free-mode cleanup: a discount value split from its "%" (e.g. <span>100</span>%)
  // becomes "<freeWord></span>%" after we convert the number to "free" — leaving a
  // nonsensical orphan "%". Strip a "%" that directly follows the free word
  // (optionally across one closing tag / whitespace).
  if (brief && brief.pricingMode === 'free') {
    const fw = ((brief.localeRules && brief.localeRules.freeWord) || 'бесплатно').trim();
    if (fw) {
      const esc = fw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp('(' + esc + ')(\\s*</[^>]{1,40}>)?[\\s\\u00a0]*%', 'gi');
      const nv = applied.content.replace(re, '$1$2');
      if (nv !== applied.content) { applied.content = nv; log(id, 'progress', `Free-режим: убран орфан «%» после «${fw}» в ${pf.relpath}`); }
    }
  }

  // nothing actually changed (no translation, no promo/geo edit) -> leave file as-is
  if (applied.content === pf.originalText) { rec.changed = 0; report.files.push(rec); return; }

  // backup original then write
  try {
    const bpath = path.join(backupDir, pf.relpath);
    fs.mkdirSync(path.dirname(bpath), { recursive: true });
    fs.copyFileSync(pf.abspath, bpath);
  } catch { /* noop */ }
  files.writeTextFile(pf.abspath, applied.content, pf.enc);
  rec.changed = Math.max(changed, 1);
  if (applied.failures && applied.failures.length) log(id, 'warn', `${pf.relpath}: ${applied.failures.length} JS/JSON фрагм. не применены (safety)`);
  log(id, 'file', `✓ ${pf.relpath}: переведено ${changed} фрагм.${rec.promoEdits ? ', промо-правок ' + rec.promoEdits : ''}${rec.dateEdits ? ', правок дат ' + rec.dateEdits : ''}${rec.controllerVerdict !== 'n/a' ? ' · ' + rec.controllerVerdict : ''}`);
  report.files.push(rec);
}

async function processImages(id, imageFiles, siteRoot, backupDir, params, brief, report, offerPhotos, reviewImages) {
  // group png/webp/jpg siblings by dir+basename(no ext)
  const groups = new Map();
  for (const f of imageFiles) {
    const ext = path.extname(f.relpath);
    const key = f.relpath.slice(0, -ext.length);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(Object.assign({ ext: ext.toLowerCase() }, f));
  }

  const limit = pLimit(cfg.imageConcurrency);
  let edited = 0, analyzed = 0, skipped = 0, replaced = 0, left = 0;
  const unverified = new Map();
  const qaFailed = [];
  const qaUnchecked = [];
  const hasOfferPhoto = offerPhotos && offerPhotos.length > 0;
  const groupList = [...groups.values()];
  const markUnverified = (relpath, reason) => {
    if (params.offerForm && relpath) unverified.set(relpath, { relpath, reason });
  };

  // Upload the buyer's offer photo once so lifestyle/review photos can have the
  // NEW offer package composited into the living scene (not just relabeled).
  let offerRefUrl = null;
  if (hasOfferPhoto) {
    try { offerRefUrl = await ai.uploadBase64(offerPhotos[0], 'offerref.png', 'image/png', 'perevod-src'); }
    catch (e) { log(id, 'warn', `Загрузка референс-фото оффера: ${e.message}`); }
  }

  async function writeGroup(grp, primary, buf, dims) {
    backupFile(primary.abspath, primary.relpath, backupDir);
    fs.writeFileSync(primary.abspath, buf);
    for (const sib of grp.slice(1)) {
      try {
        backupFile(sib.abspath, sib.relpath, backupDir);
        const reBuf = await imageAgent.reencode(buf, sib.ext, dims);
        fs.writeFileSync(sib.abspath, reBuf);
      } catch (e) { log(id, 'warn', `Сиблинг ${sib.relpath}: ${e.message}`); }
    }
  }

  await Promise.all(groupList.map((grp) => limit(async () => {
    // The hard cap covers BOTH edited and replaced images, so an offer with many
    // product_hero slots can't burn unlimited credits. analyzed/left/skipped are
    // not billed AI edits, so they don't count toward the cap.
    if ((edited + replaced) >= cfg.maxImages) {
      skipped++;
      markUnverified(grp[0] && grp[0].relpath, 'image edit limit reached before analysis');
      return;
    }
    // pick primary raster to analyze/edit
    const order = { '.png': 0, '.jpg': 1, '.jpeg': 1, '.webp': 2 };
    grp.sort((a, b) => (order[a.ext] ?? 9) - (order[b.ext] ?? 9));
    const primary = grp[0];
    let buf;
    try { buf = fs.readFileSync(primary.abspath); } catch { return; }
    const mime = imageAgent.mimeForExt(primary.ext);

    // skip tiny icons
    let dims;
    try { dims = await imageAgent.meta(buf); } catch { dims = { width: 0, height: 0 }; }
    if ((dims.width && dims.width < 64) && (dims.height && dims.height < 64)) { skipped++; return; }

    let analysis;
    try { analysis = await imageAgent.analyzeImage(buf, mime, params, brief); analyzed++; }
    catch (e) {
      log(id, 'warn', `Анализ ${primary.relpath}: ${e.message}`);
      markUnverified(primary.relpath, 'vision analysis failed');
      report.images.push({ relpath: primary.relpath, changed: false, kind: 'analysis-failed', reason: e.message });
      return;
    }

    const rec = { relpath: primary.relpath, changed: false, reason: analysis.note || '', category: analysis.category };
    if (analysis.subject) rec.subject = analysis.subject;
    const hasWords = (analysis.textItems || []).some(t => /\p{L}{2,}/u.test(String(t)));
    // An "adapt" job keeps the page's language: a picture's words are
    // re-rendered only when they name the old offer (its brand after a rename,
    // its form, its topic), never just because there are words on it.
    const adaptReason = imageAgent.isAdapting(params) ? adaptWordsReason(analysis, params, brief) : '';
    const wordsToEdit = imageAgent.isAdapting(params) ? !!adaptReason : (hasWords || analysis.brandOnImage);
    // Review/testimonial images stay "alive" — always edit in place, never flat-replace.
    // Detect by BOTH filename heuristic AND DOM context (image sits inside a
    // .comments__item / .review / .otzyv block) — the DOM check catches numeric
    // names like 108.jpg that the filename regex misses.
    const reviewSet = reviewImages || new Set();
    const relPosix = primary.relpath.split(path.sep).join('/');
    const isReviewImg = /otz|otziv|otzyv|review|testimon|feedback|foto|photo\d/i.test(primary.relpath)
      || reviewSet.has(relPosix)
      || reviewSet.has(path.basename(relPosix));
    // A review photo of someone who is not holding the product gets no product:
    // the composite put a bottle into an empty hand on job axjztFRBDC91.
    const needsComposite = hasOfferPhoto && analysis.productVisible !== false
      && (analysis.category === 'lifestyle' || isReviewImg);
    // A picture of the OLD condition (a knee diagram, someone clutching their
    // back) contradicts the whole page after a vertical change, and the
    // classifier used to file it under "leave" — so it shipped untouched.
    const redrawForTopic = imageAgent.shouldRedrawForTopic(analysis, params, brief);
    const synthesizeFormPackage = shouldSynthesizeFormPackage(
      hasOfferPhoto,
      params,
      analysis,
      isReviewImg,
    );

    // A review/lifestyle package must be replaced from the actual offer
    // reference. If that reference upload failed, preserve the photo and request
    // review instead of relabelling the old package with the new brand/form.
    if (needsComposite && !offerRefUrl) {
      left++;
      rec.kind = 'left-composite-unavailable';
      rec.reason = 'offer reference upload unavailable';
      markUnverified(primary.relpath, rec.reason);
      report.images.push(rec);
      return;
    }

    // product_hero (clean isolated product shot): replace with the buyer's real
    // offer photo when provided — the only case where flat replacement is right.
    if (analysis.category === 'product_hero' && hasOfferPhoto && !isReviewImg) {
      try {
        const fmt = dims.format || primary.ext.replace('.', '');
        // A cutout slot gets the pack without its studio background, where
        // the old one stood; anything else gets the whole photo fitted in.
        const outBuf = (await fitIntoSlot(offerPhotos[0], buf, dims, fmt).catch(() => null))
          || await imageAgent.fitReplace(offerPhotos[0], dims, fmt);
        await writeGroup(grp, primary, outBuf, dims);
        rec.changed = true; rec.kind = 'product-replaced';
        rec.preview = `/preview/${id}/${primary.relpath}`;
        rec.original = `/original/${id}/${primary.relpath}`;
        replaced++;
        log(id, 'image', `✓ ${primary.relpath}: главный продукт заменён на фото оффера`);
      } catch (e) {
        log(id, 'warn', `Замена продукта ${primary.relpath}: ${e.message}`);
        rec.reason = 'replace failed: ' + e.message;
        markUnverified(primary.relpath, 'offer package replacement failed');
      }
      report.images.push(rec);
      return;
    }

    // Without a new form-factor request there is no reliable package-shape
    // target, so preserve product photos when the buyer supplied no reference.
    // When a new form factor IS requested, synthesize a physically compatible
    // package below instead of merely relabelling the old jar/blister/box.
    if (!hasOfferPhoto && !synthesizeFormPackage && !redrawForTopic
        && (analysis.category === 'product_hero' || analysis.category === 'lifestyle')) {
      left++; rec.kind = 'left-no-offer-photo';
      markUnverified(primary.relpath, 'old product package remains because no offer photo was supplied');
      log(id, 'image', `↩ ${primary.relpath} (${analysis.category}): пропущено — нет фото оффера, продукт оставлен как есть`);
      report.images.push(rec);
      return;
    }

    // A real photo of people whose only words are a news/media label
    // ("HÍRADÓ"): an image model regenerates the whole frame to change one
    // word, and on job 1UiXlhFuqWFp every such edit changed the faces and
    // failed its check twice. A foreign label is the lesser evil — the photo
    // stays as it is and no credits are spent on it.
    const sameWord = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
    const mediaLabels = analysis.mediaLabels || [];
    const labelOnlyPhoto = mediaLabels.length > 0
      && !analysis.brandOnImage
      && (analysis.category === 'leave' || analysis.category === 'lifestyle')
      && !needsComposite && !redrawForTopic && !synthesizeFormPackage
      && (analysis.textItems || []).every(t => !/\p{L}{2,}/u.test(String(t)) || mediaLabels.some(l => sameWord(l, t)));
    if (labelOnlyPhoto) {
      left++; rec.kind = 'left-media-label-photo';
      log(id, 'image', `↩ ${primary.relpath}: на фото только плашка СМИ (${mediaLabels.join(', ')}) — оставлено как есть, чтобы не менять лица`);
      report.images.push(rec);
      return;
    }

    // Everything with words or a brand name (lifestyle/review photos, banners,
    // product shots without an offer photo, labelled diagrams): EDIT in place so
    // the real photo stays alive — never flat-replace. Badges/decor/logos/person-
    // only (no words, no brand) are left untouched.
    if (!(wordsToEdit || synthesizeFormPackage || redrawForTopic)) {
      left++; rec.kind = 'left'; report.images.push(rec); return;
    }

    // DESIGN BANNERS (header/footer/hero/banner/cover): AI regeneration flattens
    // their gradients/3D/design, so PRESERVE the original rather than "translate"
    // it. Product shots and review photos are handled by replace/composite above.
    // A design banner is normally preserved (AI regeneration flattens it), but
    // when the banner itself depicts the old topic, keeping it is worse.
    if (isDesignBanner(relPosix, dims) && analysis.category !== 'product_hero'
        && !isReviewImg && !synthesizeFormPackage && !redrawForTopic) {
      left++; rec.kind = 'left-design-banner';
      if (hasFormFactorSignal((analysis.textItems || []).join(' '))) {
        markUnverified(primary.relpath, 'design banner with product-form wording was preserved');
      }
      log(id, 'image', `↩ ${primary.relpath}: дизайн-баннер (шапка/подвал) — сохранён как есть, чтобы не уплостить дизайн`);
      report.images.push(rec);
      return;
    }
    if ((edited + replaced) >= cfg.maxImages) {
      skipped++;
      markUnverified(primary.relpath, 'image edit limit reached');
      report.images.push(rec);
      return;
    }

    try {
      const willComposite = needsComposite && !!offerRefUrl;
      const what = willComposite
        ? 'живое/отзыв: подставляем новый оффер в сцену'
        : (redrawForTopic
          ? `перерисовываем под новую вертикаль (${analysis.subject || 'старая тема на картинке'})`
          : (synthesizeFormPackage
            ? 'перестраиваем физическую упаковку под новый форм-фактор'
            : (adaptReason ? ADAPT_REASON_LABEL[adaptReason] : (analysis.brandOnImage ? 'текст+бренд' : 'перевод текста'))));
      log(id, 'image', `Картинка ${primary.relpath} (${analysis.category}): ${what}…`);
      const editOpts = { offerRefUrl, isReviewImg, synthesizeFormPackage, redrawForTopic };
      const mode = willComposite ? 'composite' : (redrawForTopic ? 'topic' : (synthesizeFormPackage ? 'form-package' : 'text'));
      let res = await imageAgent.editImage(buf, path.basename(primary.relpath), mime, analysis, params, brief, editOpts);
      report.credits += res.credits || 0;
      // Quality control: the edit is compared with the original. One redo with
      // the inspector's notes; if that fails too, the ORIGINAL ships and the job
      // asks for a human look rather than shipping a changed face or a news
      // label overwritten with the product name.
      if (!res.unchanged) {
        let check = await imageAgent.verifyEdit(buf, res.buffer, analysis, params, brief, mode);
        if (check.checked && !check.ok) {
          log(id, 'warn', `Проверка ${primary.relpath}: ${check.issues.join('; ')} — переделываем`);
          const redo = await imageAgent.editImage(buf, path.basename(primary.relpath), mime, analysis, params, brief, { ...editOpts, fixNotes: check.issues });
          report.credits += redo.credits || 0;
          if (!redo.unchanged) {
            const check2 = await imageAgent.verifyEdit(buf, redo.buffer, analysis, params, brief, mode);
            if (check2.ok || !check2.checked) { res = redo; }
            check = check2;
          }
        }
        rec.qa = { checked: check.checked, ok: check.ok, issues: check.issues };
        if (check.checked && !check.ok) {
          left++; rec.kind = 'left-qa-failed'; rec.reason = check.issues.join('; ');
          qaFailed.push({ relpath: primary.relpath, issues: check.issues });
          markUnverified(primary.relpath, 'edited image failed quality control; original kept');
          log(id, 'warn', `↩ ${primary.relpath}: правка не прошла проверку дважды — оставлен оригинал (${check.issues.join('; ')})`);
          report.images.push(rec);
          return;
        }
        if (!check.checked) qaUnchecked.push({ relpath: primary.relpath });
      }
      if (res.unchanged && res.reason === 'aspect-mismatch') {
        left++; rec.kind = 'left-aspect-mismatch'; rec.reason = res.via;
        markUnverified(primary.relpath, 'edited image came back in another shape; original kept');
        log(id, 'image', `↩ ${primary.relpath}: модель вернула картинку другой пропорции — оставлен оригинал`);
        report.images.push(rec);
        return;
      }
      if (res.unchanged) {
        // Composite could not be produced — the review/lifestyle photo was LEFT as
        // is (NEVER relabeled to the old product with the new name — that was the bug).
        left++; rec.kind = 'left-composite-failed'; rec.reason = res.via;
        markUnverified(primary.relpath, 'offer package composite failed');
        log(id, 'image', `↩ ${primary.relpath}: композит нового оффера не удался — фото оставлено как есть (без релейбла старого продукта)`);
        report.images.push(rec);
        return;
      }
      await writeGroup(grp, primary, res.buffer, res.dims);
      rec.changed = true;
      rec.kind = redrawForTopic ? 'topic-redrawn' : (synthesizeFormPackage ? 'form-package-synthesized' : 'edited');
      rec.via = res.via;
      rec.preview = `/preview/${id}/${primary.relpath}`;
      rec.original = `/original/${id}/${primary.relpath}`;
      edited++;
      log(id, 'image', `✓ ${primary.relpath} адаптирована через ${res.via}${grp.length > 1 ? ' (+' + (grp.length - 1) + ' вариант)' : ''}`);
    } catch (e) {
      log(id, 'warn', `Правка ${primary.relpath}: ${e.message}`);
      rec.reason = 'edit failed: ' + e.message;
      markUnverified(primary.relpath, 'image form-factor edit failed');
    }
    report.images.push(rec);
  })));

  log(id, 'progress', `Картинки: проанализировано ${analyzed}, отредактировано ${edited}, продукт заменён на фото оффера ${replaced}, оставлено без изменений ${left}, пропущено ${skipped}. Кредиты kie.ai: ~${report.credits.toFixed(1)}`);
  report.imageQa = { failed: qaFailed, unchecked: qaUnchecked };
  return { unverified: [...unverified.values()], counts: { total: groupList.length, analyzed, edited, replaced, left, skipped } };
}

// Which words on a picture belong to the OLD offer in an "adapt" job: its
// name (only when a new one was asked for), its form (only when a new form
// was asked for), its topic (only after a change of vertical). '' = none, the
// picture keeps its lettering.
const ADAPT_REASON_LABEL = {
  brand: 'меняем название оффера на картинке',
  form: 'меняем форму выпуска в надписях',
  topic: 'переписываем надписи под новую тему',
};
function adaptWordsReason(analysis, params, brief) {
  const text = ((analysis && analysis.textItems) || []).map(String).join(' \n ');
  if (analysis && analysis.brandOnImage && imageAgent.offerRenamed(params, brief)) return 'brand';
  // Any form other than the requested one, creams and gels included (the
  // narrower CSS-safe signal list leaves them out; a picture has no CSS).
  const form = String(params.offerForm || '').trim();
  if (form && formLexicon.foreignFormFamilies(text, formLexicon.familyOf(form)).length) return 'form';
  const vertical = brief && brief.vertical;
  if (vertical && text.trim() && scanVerticalResidue([text], vertical.oldTerms, { allow: vertical.newTerms }).residue) return 'topic';
  return '';
}

const REF_SCAN_EXT = new Set(['.html', '.htm', '.php', '.phtml', '.js', '.mjs', '.json', '.css']);
function buildReferenceBlob(all) {
  let blob = '';
  for (const f of all) {
    const ext = path.extname(f.relpath).toLowerCase();
    if (!REF_SCAN_EXT.has(ext)) continue;
    try { blob += '\n' + fs.readFileSync(f.abspath, 'latin1'); } catch { /* noop */ }
    if (blob.length > 8 * 1024 * 1024) break;
  }
  return blob;
}
function isReferenced(relpath, blob) {
  const base = path.basename(relpath);
  return blob.includes(base) || blob.includes(relpath.replace(/\\/g, '/'));
}

// A header/footer/hero/banner/cover graphic where AI regeneration would flatten
// the design (gradients/3D/shadows). Detected by filename + a banner-ish shape or
// a large canvas — a small square "header icon" is still fine to edit.
function isDesignBanner(relpath, dims) {
  const base = String(relpath || '').toLowerCase();
  if (!/(header|footer|banner|hero|cover|background|bg[\d_.-])/i.test(base)) return false;
  const w = (dims && dims.width) || 0, h = (dims && dims.height) || 0;
  const wide = w && h && (w / h) > 2.2;   // wide top/bottom banner
  const tall = w && h && (h / w) > 2.2;   // tall side banner
  const big = w >= 900 || h >= 700;       // large design canvas
  return wide || tall || big;
}

// Run the AI JS-promo adapter over each inline <script> block of an HTML/PHP file
// (a pick-a-door / wheel widget hard-codes its discount + prize values in an inline
// script, which the .js-only pass never saw). JSON-LD/template/src scripts skipped.
async function adaptInlineScriptsPromo(content, params, brief) {
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m, edits = 0, out = '', last = 0;
  while ((m = re.exec(content)) !== null) {
    const full = m[0], attrs = m[1], code = m[2];
    out += content.slice(last, m.index);
    last = m.index + full.length;
    const type = (attrs.match(/type\s*=\s*["']?([^"'\s>]+)/i) || [])[1] || '';
    const isJs = !type || /javascript|module|ecmascript|text\/js/i.test(type);
    if (!isJs || !code.trim() || /\bsrc\s*=/i.test(attrs)) { out += full; continue; }
    try {
      const r = await adaptJsPromo(code, params, brief);
      if (r.edits && r.code) { out += `<script${attrs}>${r.code}</script>`; edits += r.edits; continue; }
    } catch { /* leave this script unchanged */ }
    out += full;
  }
  out += content.slice(last);
  return { content: out, edits };
}

function computePricingMode(params) {
  return isFreeOffer(params) ? 'free' : 'discount';
}

// Free offer: a translated fragment that is ONLY the word "free" (a button, a
// badge, a price cell: "Бесплатно", "ZA DARMO") or only "0 <currency>" becomes
// the 100%-discount label. Inside a sentence the wording is the translator's
// (told to say "100% discount"); a word swap there would break grammar, so
// those are only counted for the report.
function applyFreeLabelToFragments(translations, label, extraFreeWord, currencyCode) {
  const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const words = [FREE_WORD_RE.source];
  if (extraFreeWord && /\p{L}/u.test(extraFreeWord)) words.push(`(?<!\\p{L})${esc(extraFreeWord)}(?!\\p{L})`);
  const freeRe = new RegExp(words.join('|'), 'iu');
  const onlyFree = new RegExp(`^([\\s\\p{P}]*)(${words.join('|')})([\\s\\p{P}]*)$`, 'iu');
  // "0 zł", "$0", "0,00 €", "0 PLN": a zero WITH a real currency next to it, so
  // a timer's "00" or "0 days" is never touched.
  const cur = `(?:${CURRENCY_RE.source}${currencyCode && /^[A-Za-z]{3}$/.test(currencyCode) ? '|' + esc(currencyCode) : ''})`;
  const zero = '0+(?:[.,]0+)?';
  const gap = '[\\s\\u00A0]*';
  const onlyZero = new RegExp(`^([\\s\\p{P}]*)(?:${cur}${gap}${zero}|${zero}${gap}${cur})([\\s\\p{P}]*)$`, 'iu');
  let replaced = 0;
  const residual = [];
  for (const gid of Object.keys(translations)) {
    const v = String(translations[gid] || '');
    let m = v.match(onlyFree);
    if (m) { translations[gid] = m[1] + labelLike(m[2], label) + m[3]; replaced++; continue; }
    m = v.match(onlyZero);
    if (m) { translations[gid] = m[1] + capitalizeFirst(label) + m[2]; replaced++; continue; }
    if (freeRe.test(v.replace(/<[^>]*>/g, ' '))) residual.push(v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140));
  }
  return { replaced, residual };
}

const { dialCode } = require('./util/lang');

// Keep only brand-like names (multi-word / has digits / multi-caps), length>=4,
// distinct from the new offer name — safe for a blind case-insensitive replace.
function filterBrandNames(names, offerName) {
  const on = String(offerName || '').trim().toLowerCase();
  const out = [];
  for (const raw of names || []) {
    const n = String(raw || '').trim();
    if (n.length < 4) continue;
    if (n.toLowerCase() === on) continue;
    const brandLike = /\s/.test(n) || /\d/.test(n) || /[A-ZА-Я].*[A-ZА-Я]/.test(n);
    if (brandLike) out.push(n);
  }
  return out.sort((a, b) => b.length - a.length); // longest first
}
function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function replaceBrands(text, names, offerName) {
  let out = String(text);
  for (const n of names) out = out.replace(new RegExp(escapeRe(n), 'gi'), offerName);
  return out;
}

// Deterministic consistency enforcement: rewrite every translation so that any
// SOURCE person-name mention (from the artifact glossary) or contextInvariant
// term that survived VERBATIM into the translation becomes the ONE canonical
// target. Unicode word-boundary matched, longest source first. Mutates
// `translations` in place. Returns { hits }.
// "Neyrogr" + "инни": the translator glued a case ending on and rewrote the
// last letters of the brand in Cyrillic (job 1UiXlhFuqWFp). The brand is put
// back letter for letter; the ending stays ("Neyrogrinни").
const TRANSLIT = {
  a: 'аә', b: 'б', c: 'кцс', d: 'д', e: 'еэё', f: 'ф', g: 'гғ', h: 'хҳ', i: 'иіый', j: 'жй', k: 'кқ', l: 'л',
  m: 'м', n: 'нң', o: 'оўө', p: 'п', q: 'қк', r: 'р', s: 'с', t: 'т', u: 'уүўю', v: 'в', w: 'в', x: 'хкс',
  y: 'йиыю', z: 'з',
};
function repairBrandSpelling(text, brand) {
  const b = String(brand || '').trim();
  if (b.length < 5 || !/^[A-Za-z][A-Za-z0-9 -]*$/.test(b)) return text;
  let out = String(text || '');
  for (let k = b.length - 1; k >= Math.ceil(b.length * 0.5); k--) {
    const head = escapeRe(b.slice(0, k));
    const tail = b.slice(k).toLowerCase().split('').map(ch => (TRANSLIT[ch] ? `[${TRANSLIT[ch]}]` : null));
    if (tail.some(x => !x)) continue;
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${head}${tail.join('')}`, 'giu');
    out = out.replace(re, b);
  }
  return out;
}

// A case ending glued to the Latin brand is written in the page's script: on a
// Cyrillic page "Neyrogrinni" / "Neyrogrinning" become "Neyrogrinни" /
// "Neyrogrinнинг" (the translator mixed both on job moPO1Til7LGA).
const LATIN_SUFFIX_TO_CYRILLIC = [
  ["o'", 'ў'], ['oʻ', 'ў'], ['o‘', 'ў'], ['o’', 'ў'], ["g'", 'ғ'], ['gʻ', 'ғ'], ['g‘', 'ғ'], ['g’', 'ғ'],
  ['sh', 'ш'], ['ch', 'ч'], ['ng', 'нг'], ['ya', 'я'], ['yo', 'ё'], ['yu', 'ю'], ['ye', 'е'],
  ['a', 'а'], ['b', 'б'], ['d', 'д'], ['e', 'е'], ['f', 'ф'], ['g', 'г'], ['h', 'ҳ'], ['i', 'и'], ['j', 'ж'],
  ['k', 'к'], ['l', 'л'], ['m', 'м'], ['n', 'н'], ['o', 'о'], ['p', 'п'], ['q', 'қ'], ['r', 'р'], ['s', 'с'],
  ['t', 'т'], ['u', 'у'], ['v', 'в'], ['x', 'х'], ['y', 'й'], ['z', 'з'],
];
function suffixToCyrillic(suffix) {
  let rest = suffix;
  let out = '';
  while (rest) {
    const hit = LATIN_SUFFIX_TO_CYRILLIC.find(([lat]) => rest.startsWith(lat));
    if (!hit) return null;
    out += hit[1];
    rest = rest.slice(hit[0].length);
  }
  return out;
}
const CYRILLIC_LANGS = new Set(['ru', 'uk', 'be', 'bg', 'kk', 'ky', 'tg', 'mk', 'mn']);
function pageIsCyrillic(params) {
  const p = params || {};
  if (/cyr|кир/i.test(String(p.script || ''))) return true;
  if (/lat/i.test(String(p.script || ''))) return false;
  try { return CYRILLIC_LANGS.has(String(require('./util/lang').langCode(p.language) || '').split('-')[0]); }
  catch { return false; }
}
function cyrillicBrandSuffix(text, brand) {
  const b = String(brand || '').trim();
  if (!b || !/^[A-Za-z][A-Za-z0-9 -]*[A-Za-z0-9]$/.test(b)) return text;
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(${escapeRe(b)})([a-z][a-z'ʻ‘’]{0,6})(?![\\p{L}\\p{N}])`, 'gu');
  return String(text || '').replace(re, (whole, name, suffix) => {
    const cyr = suffixToCyrillic(suffix);
    return cyr ? name + cyr : whole;
  });
}

function enforceConsistency(translations, brief, params) {
  const b = brief || {};
  const gl = (b.glossary && typeof b.glossary === 'object') ? b.glossary : {};
  const rules = [];
  const brandLike = (n) => /\s/.test(n) || /\d/.test(n) || /[A-ZА-Я].*[A-ZА-Я]/.test(n);
  for (const src of Object.keys(gl)) {
    const s = String(src || '').trim(), t = String(gl[src] || '').trim();
    // Only enforce MULTI-WORD person mentions verbatim — a full name is distinctive
    // and won't collide with a common target-language word. A single first name
    // (e.g. "Vera"/"Rosa" — also words in Romance/Slavic targets) relies on the
    // per-batch prompt hint + temperature 0, never a blind replace, so we never
    // corrupt "Vera storia" -> "Giulia storia". Also skip when the target already
    // embeds the source as a word (avoids a no-op + a false verify leak).
    if (/\s/.test(s) && s.length >= 4 && t && s.toLowerCase() !== t.toLowerCase() && !boundaryRe(s).test(t)) rules.push({ s, t });
  }
  for (const term of (Array.isArray(b.terminology) ? b.terminology : [])) {
    if (!term || !term.contextInvariant) continue;
    const s = String(term.src || '').trim(), t = String(term.target || '').trim();
    // Multi-word or clearly distinctive (len>=6) terms only — a short single word
    // ("New") is too collision-prone to blind-replace.
    if ((/\s/.test(s) || s.length >= 6) && t && s.toLowerCase() !== t.toLowerCase() && !boundaryRe(s).test(t)) rules.push({ s, t });
  }
  // Offer-name leaks: replace a source offer name that survived verbatim with the
  // new offer name at any frequency (the freq>=3 replaceBrands guard above misses
  // a brand mentioned once or twice). Guarded to BRAND-LIKE tokens (multi-word /
  // has a digit / multi-caps) & len>=4 — mirroring filterBrandNames — so a generic
  // short word ("Gel"/"Pro"/"Care") is never blind-replaced.
  const offer = String((params && params.offerName) || '').trim();
  if (offer) for (const src of (Array.isArray(b.sourceOfferNames) ? b.sourceOfferNames : [])) {
    const s = String(src || '').trim();
    if (s.length >= 4 && brandLike(s) && s.toLowerCase() !== offer.toLowerCase() && !boundaryRe(s).test(offer)) rules.push({ s, t: offer });
  }
  let hits = 0;
  if (offer) {
    for (const gid of Object.keys(translations)) {
      const v = translations[gid];
      if (typeof v !== 'string' || !v) continue;
      let fixed = repairBrandSpelling(v, offer);
      if (pageIsCyrillic(params)) fixed = cyrillicBrandSuffix(fixed, offer);
      if (fixed !== v) { translations[gid] = fixed; hits++; }
    }
  }
  if (!rules.length) return { hits };
  rules.sort((a, c) => c.s.length - a.s.length); // longest source wins over a substring
  for (const gid of Object.keys(translations)) {
    let v = translations[gid];
    if (typeof v !== 'string' || !v) continue;
    const before = v;
    for (const r of rules) {
      let re;
      // Unicode-aware boundaries so we only replace a standalone token that was
      // left untranslated (never a substring inside another word).
      try { re = new RegExp('(?<![\\p{L}\\p{N}])' + escapeRe(r.s) + '(?![\\p{L}\\p{N}])', 'gu'); }
      catch { re = new RegExp('\\b' + escapeRe(r.s) + '\\b', 'g'); }
      v = v.replace(re, r.t);
    }
    if (v !== before) { translations[gid] = v; hits++; }
  }
  return { hits };
}

// Word-boundary (Unicode) matcher for a literal token; used by the consistency verifier.
function boundaryRe(tok) {
  const esc = escapeRe(tok);
  try { return new RegExp('(?<![\\p{L}\\p{N}])' + esc + '(?![\\p{L}\\p{N}])', 'u'); }
  catch { return new RegExp('\\b' + esc + '\\b'); }
}

// Deterministic consistency VERIFICATION (no mutation): measures the invariants
// after enforcement so the human sign-off knows they held.
//  - tmViolations: identical source strings that ended with DIFFERENT translations
//    (must be 0 — the translation memory guarantees it).
//  - offerLeaks: translations still containing a source offer name verbatim.
//  - glossaryResidue: translations still containing a source person mention verbatim.
function verifyConsistency(allUnits, translations, brief, params) {
  const b = brief || {};
  const bySrc = new Map();
  for (const u of (allUnits || [])) {
    const t = translations[u.gid];
    if (t == null) continue;
    let e = bySrc.get(u.text); if (!e) { e = new Set(); bySrc.set(u.text, e); }
    e.add(t);
  }
  let tmViolations = 0, uniqueSources = 0;
  for (const set of bySrc.values()) { uniqueSources++; if (set.size > 1) tmViolations++; }
  // Exclude a source token that legitimately survives because it is a WORD-part of
  // its own canonical target (offer "Keto Slim" contains source "Keto"; person
  // target "Ivan Petrov" contains mention "Ivan") — otherwise every clean job
  // would report a false leak and cry-wolf the human sign-off.
  const offer = String((params && params.offerName) || '');
  const gl = (b.glossary && typeof b.glossary === 'object') ? b.glossary : {};
  const offerRes = (Array.isArray(b.sourceOfferNames) ? b.sourceOfferNames : [])
    .map(s => String(s || '').trim()).filter(s => s.length >= 3 && !boundaryRe(s).test(offer)).map(boundaryRe);
  const memRes = Object.keys(gl)
    .map(s => String(s || '').trim()).filter(s => s.length >= 3 && !boundaryRe(s).test(String(gl[s] || ''))).map(boundaryRe);
  let offerLeaks = 0, glossaryResidue = 0;
  for (const gid of Object.keys(translations)) {
    const v = translations[gid]; if (typeof v !== 'string') continue;
    if (offerRes.some(re => re.test(v))) offerLeaks++;
    if (memRes.some(re => re.test(v))) glossaryResidue++;
  }
  return { uniqueSources, totalTranslated: Object.keys(translations).length, tmViolations, offerLeaks, glossaryResidue };
}

function loadOfferPhotos(dir) {
  const out = [];
  try {
    for (const name of fs.readdirSync(dir)) {
      const ext = path.extname(name).toLowerCase();
      if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
        try { out.push(fs.readFileSync(path.join(dir, name))); } catch { /* noop */ }
      }
    }
  } catch { /* no offer dir */ }
  return out;
}

function backupFile(abspath, relpath, backupDir) {
  try {
    const bpath = path.join(backupDir, relpath);
    fs.mkdirSync(path.dirname(bpath), { recursive: true });
    if (!fs.existsSync(bpath)) fs.copyFileSync(abspath, bpath);
  } catch { /* noop */ }
}

// Scan the site's HTML/PHP for <img> that lives INSIDE a review/testimonial/
// comments block, and return the set of their relative paths (posix). Such
// photos are user-generated and must NEVER be flat-replaced with the offer
// studio pack — the filename-only heuristic in processImages misses numeric
// names (108.jpg). We detect the enclosing review container by class.
const REVIEW_CONTAINER_RE = /class="[^"]*\b(comments?(?:__\w+)?|reviews?(?:__\w+)?|otzyv\w*|otz\w*|testimon\w*|feedback|recalls?|client[-_]?(?:photo|review|comment))\b[^"]*"/i;
function collectReviewImages(allFiles, siteRoot) {
  const out = new Set();
  const htmlFiles = allFiles.filter(f => /\.(html?|php|phtml)$/i.test(f.relpath));
  for (const f of htmlFiles) {
    let src;
    try { src = fs.readFileSync(f.abspath, 'utf8'); } catch { continue; }
    // Walk: split by review-container opening tags; for each container, grab
    // the imgs up to the matching close (best-effort depth count on the
    // container tag). Cheaper than a full parse and good enough here.
    const re = /<(\w+)[^>]*class="[^"]*\b(?:comments?(?:__\w+)?|reviews?(?:__\w+)?|otzyv\w*|otz\w*|testimon\w*|feedback|recalls?|client[-_]?(?:photo|review|comment))\b[^"]*"[^>]*>/gi;
    let m;
    while ((m = re.exec(src))) {
      const tag = m[1];
      const blockStart = m.index;
      // find matching close by depth counting this tag
      let depth = 1, pos = m.index + m[0].length;
      const openRe = new RegExp('<' + tag + '\\b', 'gi');
      const closeRe = new RegExp('</' + tag + '\\s*>', 'gi');
      while (depth > 0 && pos < src.length) {
        openRe.lastIndex = pos;
        closeRe.lastIndex = pos;
        const o = openRe.exec(src);
        const c = closeRe.exec(src);
        if (c === null) break;
        if (o !== null && o.index < c.index) { depth++; pos = o.index + o[0].length; }
        else { depth--; pos = c.index + c[0].length; }
      }
      const block = src.slice(blockStart, pos);
      // collect img src within this review block
      const imgRe = /<img[^>]+src="([^"]+)"|<img[^>]+src='([^']+)'/gi;
      let im;
      while ((im = imgRe.exec(block))) {
        let p = (im[1] || im[2] || '').trim();
        if (!p || /^data:/i.test(p)) continue;
        // normalise to posix relative (strip leading ./ ../ and query/hash)
        p = p.replace(/[?#].*$/, '');
        out.add(p.split('/').filter(x => x && x !== '.').join('/'));
      }
    }
  }
  return out;
}

module.exports = {
  runJob, enforceConsistency, verifyConsistency, isDesignBanner, adaptInlineScriptsPromo, collectVisibleText, repairBrandSpelling, cyrillicBrandSuffix,
  computePricingMode, applyFreeLabelToFragments,
  // The image stage is shared with the "adapt the offer" service.
  processImages, loadOfferPhotos, collectReviewImages, buildReferenceBlob, isReferenced, adaptWordsReason,
};
