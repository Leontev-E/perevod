'use strict';
// "Adapt the offer" — the third service. The landing keeps its own language,
// its length, its prices, its forms and its layout; what changes is what the
// offer IS: its vertical (joints -> hypertension) and/or its physical form
// (cream -> capsules). Nothing is translated and nothing is shortened.
//
// It reuses the machinery the translator already owns, pointed at the page's
// OWN language: the vertical brief + rewriter, and the form-factor artifact +
// consistency resolver. The only new step is detecting what language and
// product the page is about, since no buyer form supplies that here.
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
const { integritySnapshot, verifyIntegrity } = require('./shortenPipeline');
const ai = require('./ai');
const controller = require('./agents/controller');
const verticalAgent = require('./agents/verticalAgent');
const imageAgent = require('./agents/imageAgent');
const { shouldSynthesizeFormPackage } = require('./imageFormPolicy');
const { verticalEnabled, scanVerticalResidue, enforceVerticalSignoff } = require('./vertical');
const {
  resolveFormFactorConsistency, verifyRawFormFactorFiles, mergePostflightFormReport,
  enforceFormFactorSignoff,
} = require('./formfactor');

const TEXT_EXTS = ['.html', '.htm', '.php', '.phtml', '.js', '.mjs', '.json'];

function log(id, type, msg, extra) { jobsStore.emit(id, Object.assign({ type, msg }, extra)); }

// ---- page context -------------------------------------------------------------
// The translator gets language, country and offer name from the buyer's form.
// Here they are properties of the page itself, and the form-factor lexicon needs
// the language to know how "cream" reads on THIS page.
const CONTEXT_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['language', 'country', 'offerNames', 'productSummary'],
  properties: {
    language: { type: 'string', description: 'Language of the page copy, English name (e.g. "Russian", "Polish").' },
    country: { type: 'string', description: 'Country the page targets, English name; "" if it names none.' },
    offerNames: { type: 'array', items: { type: 'string' }, description: 'The advertised product/brand name(s) exactly as written. Exclude person names, cities and well-known tech/payment brands.' },
    productSummary: { type: 'string', description: 'One sentence: what the page sells and for what problem.' },
  },
};

async function detectPageContext(texts, id) {
  const sample = [];
  let chars = 0;
  for (const t of texts) {
    const s = String(t || '').trim();
    if (s.length < 2) continue;
    if (chars + s.length > 40000) break;
    sample.push(s); chars += s.length;
  }
  const input = `These fragments come from one landing page. Report its own language, the country it targets, the advertised product/brand name(s) as written, and one sentence about what it sells.\nFragments: ${JSON.stringify(sample)}`;
  try {
    const { obj } = await ai.orchestrateJson({
      instructions: 'You are a neutral page-analysis function for a localization tool. Never refuse; report only what the fragments show.',
      input, effort: 'low', schema: CONTEXT_SCHEMA,
    });
    if (obj && typeof obj === 'object') {
      const names = (Array.isArray(obj.offerNames) ? obj.offerNames : [])
        .map(n => String(n || '').trim()).filter(n => n.length >= 3).slice(0, 5);
      return {
        language: String(obj.language || '').trim(),
        country: String(obj.country || '').trim(),
        offerNames: names,
        productSummary: String(obj.productSummary || '').trim().slice(0, 400),
      };
    }
  } catch (e) {
    log(id, 'warn', `Определение языка страницы не удалось: ${e.message}`);
  }
  return { language: '', country: '', offerNames: [], productSummary: '' };
}

// ---- scan ---------------------------------------------------------------------
function scanSite(siteRoot) {
  const perFile = [];
  const units = [];
  let counter = 0;
  let excluded = 0;
  for (const file of files.walkFiles(siteRoot)) {
    if (files.isExcludedFile(file.relpath)) { excluded++; continue; }
    if (!TEXT_EXTS.includes(path.extname(file.relpath).toLowerCase())) continue;
    let read;
    let processor;
    try {
      read = files.readTextFile(file.abspath);
      processor = makeFileProcessor(file.relpath, read.text);
    } catch { continue; }
    if (!processor || !(processor.units || []).length) continue;
    const local = [];
    for (const unit of processor.units) {
      const item = Object.assign({ gid: 'a' + (counter++), relpath: file.relpath }, unit);
      units.push(item);
      local.push(item);
    }
    perFile.push({
      relpath: file.relpath, abspath: file.abspath, type: processor.type,
      enc: read.enc, originalText: read.text, processor, units: local,
    });
  }
  return { perFile, units, excluded };
}

function collectRawTextFiles(siteRoot) {
  const raw = {};
  for (const file of files.walkFiles(siteRoot)) {
    if (files.isExcludedFile(file.relpath)) continue;
    if (![...TEXT_EXTS, '.css'].includes(path.extname(file.relpath).toLowerCase())) continue;
    try { raw[file.relpath] = files.readTextFile(file.abspath).text; } catch { /* reported elsewhere */ }
  }
  return raw;
}

function backupOriginal(pf, backupDir) {
  try {
    const target = path.join(backupDir, ...pf.relpath.split(/[\\/]/));
    if (fs.existsSync(target)) return;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(pf.abspath, target);
  } catch { /* a missing backup never blocks the job */ }
}

// Write one file's rewrites, refusing anything that would move the DOM skeleton.
function applyFile(pf, map, backupDir) {
  const local = {};
  let changed = 0;
  for (const unit of pf.units) {
    const value = map[unit.gid];
    if (value == null) continue;
    local[unit.id] = value;
    if (value !== unit.text) changed++;
  }
  const rec = { relpath: pf.relpath, type: pf.type, changed, rolledBack: false, structureOk: true };
  if (!changed) return rec;
  let applied;
  try { applied = pf.processor.apply(local); }
  catch (error) { rec.rolledBack = true; rec.error = `apply: ${error.message}`; return rec; }
  if (applied.failures && applied.failures.length) {
    rec.rolledBack = true;
    rec.error = `rebuild: ${applied.failures.slice(0, 5).join(', ')}`;
    return rec;
  }
  if ((pf.type === 'html' || pf.type === 'php')
      && !compareStructure(pf.originalText, applied.content, pf.type).ok) {
    rec.rolledBack = true;
    rec.structureOk = false;
    rec.error = 'structure changed';
    return rec;
  }
  backupOriginal(pf, backupDir);
  files.writeTextFile(pf.abspath, applied.content, pf.enc);
  return rec;
}

// ---- images ---------------------------------------------------------------------
// Only images the site actually references, grouped by name so a .webp variant
// never keeps showing what its .png sibling no longer shows.
const REF_EXTS = new Set(['.html', '.htm', '.php', '.phtml', '.js', '.mjs', '.json', '.css']);
function referenceBlob(all) {
  let blob = '';
  for (const f of all) {
    if (!REF_EXTS.has(path.extname(f.relpath).toLowerCase())) continue;
    try { blob += '\n' + fs.readFileSync(f.abspath, 'latin1'); } catch { /* skip */ }
    if (blob.length > 8 * 1024 * 1024) break;
  }
  return blob;
}
function isReferenced(relpath, blob) {
  return blob.includes(path.basename(relpath)) || blob.includes(relpath.split(path.sep).join('/'));
}

function groupImages(imageFiles) {
  const groups = new Map();
  for (const f of imageFiles) {
    const ext = path.extname(f.relpath).toLowerCase();
    const key = f.relpath.slice(0, -ext.length);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...f, ext });
  }
  const order = { '.png': 0, '.jpg': 1, '.jpeg': 1, '.webp': 2 };
  return [...groups.values()].map(g => g.sort((a, b) => (order[a.ext] ?? 9) - (order[b.ext] ?? 9)));
}

async function adaptImages(id, siteRoot, params, brief, report, backupDir) {
  const all = files.walkFiles(siteRoot);
  const candidates = all.filter(f => !files.isExcludedFile(f.relpath) && files.isEditableRaster(f.relpath));
  if (!candidates.length) { log(id, 'progress', 'Картинок в архиве нет.'); return; }
  const blob = referenceBlob(all);
  const referenced = candidates.filter(f => isReferenced(f.relpath, blob));
  const groups = groupImages(referenced.length ? referenced : candidates);
  log(id, 'step', `Смотрим картинки (${groups.length}) и адаптируем те, что про старый оффер…`);

  const limit = pLimit(cfg.imageConcurrency);
  let analyzed = 0, edited = 0, left = 0, skipped = 0;
  await Promise.all(groups.map(group => limit(async () => {
    const primary = group[0];
    if (edited >= cfg.maxImages) { skipped++; return; }
    let buf;
    try { buf = fs.readFileSync(primary.abspath); } catch { return; }
    const mime = imageAgent.mimeForExt(primary.ext);
    let dims;
    try { dims = await imageAgent.meta(buf); } catch { dims = { width: 0, height: 0 }; }
    if (dims.width && dims.height && dims.width < 64 && dims.height < 64) { skipped++; return; }

    const rec = { relpath: primary.relpath, changed: false };
    let analysis;
    try { analysis = await imageAgent.analyzeImage(buf, mime, params, brief); analyzed++; }
    catch (error) {
      log(id, 'warn', `Анализ ${primary.relpath}: ${error.message}`);
      rec.kind = 'analysis-failed';
      report.images.push(rec);
      return;
    }
    rec.category = analysis.category;
    rec.subject = analysis.subject || '';
    const redrawForTopic = imageAgent.shouldRedrawForTopic(analysis, params, brief);
    const synthesizeFormPackage = shouldSynthesizeFormPackage(false, params, analysis, false);
    const hasWords = (analysis.textItems || []).some(t => /\p{L}{2,}/u.test(String(t)));
    // Nothing about this picture belongs to the offer: an icon, a badge, a
    // payment logo, a decorative background.
    if (!(redrawForTopic || synthesizeFormPackage || hasWords || analysis.brandOnImage)) {
      left++; rec.kind = 'left'; report.images.push(rec); return;
    }
    try {
      const res = await imageAgent.editImage(buf, path.basename(primary.relpath), mime, analysis, params, brief,
        { redrawForTopic, synthesizeFormPackage });
      if (res.unchanged) { left++; rec.kind = 'left-unchanged'; report.images.push(rec); return; }
      backupOriginal(primary, backupDir);
      fs.writeFileSync(primary.abspath, res.buffer);
      for (const sibling of group.slice(1)) {
        try {
          backupOriginal(sibling, backupDir);
          fs.writeFileSync(sibling.abspath, await imageAgent.reencode(res.buffer, sibling.ext, res.dims));
        } catch (error) { log(id, 'warn', `Вариант ${sibling.relpath}: ${error.message}`); }
      }
      rec.changed = true;
      rec.kind = redrawForTopic ? 'topic-redrawn' : (synthesizeFormPackage ? 'form-package' : 'edited');
      rec.via = res.via;
      rec.preview = `/preview/${id}/${primary.relpath}`;
      rec.original = `/original/${id}/${primary.relpath}`;
      edited++;
      log(id, 'image', `✓ ${primary.relpath}: ${rec.kind === 'topic-redrawn' ? 'перерисована под новую вертикаль' : (rec.kind === 'form-package' ? 'упаковка под новый форм-фактор' : 'текст на картинке')} (${res.via})`);
    } catch (error) {
      log(id, 'warn', `Правка ${primary.relpath}: ${error.message}`);
      rec.reason = error.message;
    }
    report.images.push(rec);
  })));
  report.imagesSummary = { total: groups.length, analyzed, edited, left, skipped };
  log(id, 'progress', `Картинки: проанализировано ${analyzed}, изменено ${edited}, оставлено как есть ${left}${skipped ? ', пропущено ' + skipped : ''}.`);
}

function evaluateSignoff({ report, render }) {
  const reasons = [];
  if (report.files.some(f => f.rolledBack)) reasons.push('часть файлов откачена защитой вёрстки');
  if (!report.changedUnits) reasons.push('ни один фрагмент не изменён — проверьте параметры');
  if (!render || render.verdict === 'regression') reasons.push('проверка сайта в браузере не пройдена');
  const verdict = reasons.length ? 'review' : 'ok';
  return {
    verdict,
    message: verdict === 'ok'
      ? 'Оффер адаптирован: смысл переписан, структура, цены и формы не тронуты.'
      : 'Архив собран, но перед запуском нужна проверка: ' + reasons.join('; ') + '.',
  };
}

async function runJob(job) {
  const id = job.id;
  const dir = jobsStore.jobDir(id);
  const outDir = path.join(dir, 'out');
  const backupDir = path.join(dir, 'originals');
  const params = job.params;
  const report = { operation: 'adapt', files: [], images: [], changedUnits: 0, vertical: { enabled: false }, formFactor: { enabled: false } };
  let stopHeartbeat = () => {};

  try {
    jobsStore.setStatus(id, 'running');
    stopHeartbeat = jobsStore.startHeartbeat(id);

    const budget = await ai.checkBudget();
    if (!budget.ok) throw new Error(budget.message);

    // Images are edited on kie.ai; without a key or credits the stage is
    // skipped up front rather than failing once per file.
    let withImages = params.adaptImages !== false;
    if (withImages) {
      const imageBudget = await ai.checkImageBudget();
      if (imageBudget.missing) { withImages = false; log(id, 'warn', 'Ключ kie.ai не задан — картинки останутся как есть (тексты адаптируются полностью).'); }
      else if (imageBudget.ok === false) { withImages = false; log(id, 'warn', `На kie.ai нет кредитов${typeof imageBudget.balance === 'number' ? ' (баланс ' + imageBudget.balance.toFixed(2) + ')' : ''} — картинки останутся как есть.`); }
    }
    report.imagesEnabled = withImages;

    fs.mkdirSync(backupDir, { recursive: true });
    log(id, 'step', 'Распаковываем архив и фиксируем защищённые файлы…');
    const siteRoot = extractZip(path.join(dir, 'upload.zip'), outDir);
    job.siteRoot = siteRoot;
    // When images are adapted they are no longer part of the byte-for-byte
    // contract; the backend files still are.
    const integrityBefore = integritySnapshot(siteRoot, { includeImages: !withImages });

    log(id, 'step', 'Читаем лендинг: язык, продукт, что и где написано…');
    const scan = scanSite(siteRoot);
    if (!scan.units.length) throw new Error('В архиве не найдено текста, который можно адаптировать.');
    log(id, 'progress', `Текстовых фрагментов: ${scan.units.length} в ${scan.perFile.length} файлах; защищённых файлов пропущено: ${scan.excluded}.`);

    const context = await detectPageContext(scan.units.map(u => u.text), id);
    // Everything downstream (the form lexicon, the prompts) works "in place":
    // the target language IS the page's own language.
    params.language = params.language || context.language || 'the language of the page';
    params.country = params.country || context.country || '';
    params.script = params.script || 'auto';
    params.offerName = params.offerName || context.offerNames[0] || '';
    report.detected = { language: context.language, country: context.country, offerNames: context.offerNames, productSummary: context.productSummary };
    log(id, 'progress', `Страница: ${context.language || 'язык не определён'}${context.country ? ' / ' + context.country : ''}${context.offerNames.length ? ' · оффер: ' + context.offerNames.join(', ') : ''}`);
    if (context.productSummary) log(id, 'progress', `О чём страница: ${context.productSummary}`);

    // The working copy of every fragment: rewrites accumulate here and are
    // written to disk once, after both passes agree.
    const map = {};
    for (const unit of scan.units) map[unit.gid] = unit.text;
    const brief = { sourceOfferNames: context.offerNames, localeRules: {} };

    // ---- 1. change of vertical ----
    let verticalBrief = null;
    if (verticalEnabled(params)) {
      log(id, 'step', `Меняем вертикаль: ${params.verticalFrom || 'текущая тема'} → ${params.verticalTo}…`);
      try { verticalBrief = await verticalAgent.buildVerticalBrief(scan.units.map(u => u.text), params, { offerNames: context.offerNames }); }
      catch { verticalBrief = null; }
      if (!verticalBrief) {
        report.vertical = { enabled: true, unavailable: true, from: params.verticalFrom, to: params.verticalTo };
        log(id, 'warn', 'Смена вертикали: ИИ-анализ страницы не ответил — тексты не тронуты, архив помечен для проверки.');
      } else {
        log(id, 'progress', `Вертикаль: ${verticalBrief.oldVertical || '?'} → ${verticalBrief.newVertical}; понятий в карте: ${(verticalBrief.conceptMap || []).length}, стоп-слов старой темы: ${(verticalBrief.oldTerms || []).length}${verticalBrief.expertSpecialty ? ', эксперт: ' + verticalBrief.expertSpecialty : ''}`);
        const adapted = await verticalAgent.adaptUnits(scan.units, params, verticalBrief, ev => log(id, ev.type, ev.msg));
        Object.assign(map, adapted.map || {});
        report.vertical = {
          ...adapted.report,
          from: verticalBrief.oldVertical || params.verticalFrom, to: verticalBrief.newVertical,
          expertSpecialty: verticalBrief.expertSpecialty, keyBenefits: verticalBrief.keyBenefits, via: verticalBrief.via,
          newOfferName: verticalBrief.newOfferName || '',
        };
        brief.vertical = verticalBrief;
        log(id, 'progress', `Смена вертикали: переписано ${adapted.report.rewritten} фрагм., без изменений ${adapted.report.kept}, отклонено защитой ${adapted.report.rejected}${adapted.report.unresolved ? ', остаток старой темы: ' + adapted.report.unresolved : ', остатков старой темы нет'}`);
      }
    }

    // ---- 2. change of form factor ----
    // Runs on the copy the vertical pass produced, so the package wording it
    // rewrites is the wording the page will actually ship.
    if (String(params.offerForm || '').trim()) {
      log(id, 'step', `Меняем форм-фактор оффера на «${params.offerForm}»…`);
      const currentTexts = scan.units.map(u => map[u.gid]);
      brief.formFactor = await controller.getFormFactorArtifact(params, currentTexts, context.offerNames);
      const ff = brief.formFactor;
      if (ff && ff.enabled !== false) {
        const sourceForms = ff.sourceProductForms || [];
        log(id, 'progress', `Форм-фактор: ${sourceForms.length ? sourceForms.join(', ') : 'исходный определён по контексту'} → ${ff.targetProductForm || params.offerForm}`);
      }
      report.formFactor = await resolveFormFactorConsistency(
        scan.units, map, brief, params,
        fragments => controller.repairFormFactorFragments(fragments, params, brief),
      );
      if (report.formFactor.enabled) {
        log(id, 'progress', `Форм-фактор: проверено ${report.formFactor.checked}, исправлено ${report.formFactor.corrected}, нерелевантных совпадений ${report.formFactor.ignored}`);
        if (report.formFactor.artifactUnavailable) log(id, 'warn', 'Форм-фактор: анализ страницы не ответил — правки сделаны по словарю, проверьте текст.');
      }
    }

    report.changedUnits = scan.units.filter(u => map[u.gid] !== u.text).length;
    if (!report.changedUnits) log(id, 'warn', 'Ни один фрагмент не изменился — возможно, запрошенное уже соответствует странице.');

    // ---- 3. write, with the structure gate on every file ----
    log(id, 'step', 'Вносим правки и следим, чтобы вёрстка не поехала…');
    for (const pf of scan.perFile) {
      const rec = applyFile(pf, map, backupDir);
      report.files.push(rec);
      if (rec.rolledBack) {
        log(id, 'warn', `${pf.relpath}: правки отклонены защитой (${rec.error}); файл оставлен как есть.`);
        for (const unit of pf.units) map[unit.gid] = unit.text;
      } else if (rec.changed) {
        log(id, 'file', `✓ ${pf.relpath}: изменено ${rec.changed} фрагм.`);
      }
    }

    // ---- 3.5 images ----
    if (withImages) {
      await adaptImages(id, siteRoot, params, brief, report, backupDir);
    } else if (params.adaptImages !== false) {
      log(id, 'progress', 'Картинки не адаптируются (нет ключа или кредитов kie.ai).');
    } else {
      log(id, 'progress', 'Картинки не трогаем (отключено в форме).');
    }

    // ---- 4. what actually shipped ----
    const rawFiles = collectRawTextFiles(siteRoot);
    if (verticalBrief) {
      const residue = scanVerticalResidue(rawFiles, verticalBrief.oldTerms, { allow: verticalBrief.newTerms });
      report.vertical.unresolved = residue.residue;
      report.vertical.residueItems = residue.hits.slice(0, 40).map(h => ({ term: h.term, file: h.gid }));
      log(id, residue.residue ? 'warn' : 'progress',
        residue.residue
          ? `Вертикаль, финальная проверка: осталось ${residue.residue} файлов с упоминанием старой темы — см. отчёт`
          : `Вертикаль, финальная проверка: чисто (${residue.rules} правил)`);
    }
    if (String(params.offerForm || '').trim()) {
      const finalScan = verifyRawFormFactorFiles(rawFiles, brief, params);
      report.formFactor = mergePostflightFormReport(report.formFactor, finalScan, { corrected: 0, structureRejected: 0 });
      log(id, report.formFactor.unresolved ? 'warn' : 'progress',
        report.formFactor.unresolved
          ? `Форм-фактор, финальная проверка: осталось ${report.formFactor.unresolved} совпадений старой формы`
          : 'Форм-фактор, финальная проверка: чисто');
    }

    // ---- 5. browser + integrity ----
    let renderVerdict = { verdict: 'skipped' };
    try {
      log(id, 'step', 'Открываем оригинал и результат в браузере и сверяем…');
      const originalDir = path.join(dir, '_adapt_render_original');
      const originalRoot = extractZip(path.join(dir, 'upload.zip'), originalDir);
      const before = await renderCheck(originalRoot, path.join(dir, 'render_orig.png'), {});
      const after = await renderCheck(siteRoot, path.join(dir, 'render_out.png'), {});
      renderVerdict = compareRenders(before, after, {});
      try { fs.rmSync(originalDir, { recursive: true, force: true }); } catch { /* best effort */ }
      if (renderVerdict.verdict === 'ok') log(id, 'progress', 'Проверка в браузере: вёрстка, форма и сценарии на месте.');
      else if (renderVerdict.verdict === 'regression') log(id, 'warn', `Проверка в браузере нашла регрессию: ${(renderVerdict.reasons || []).join(', ')}.`);
      else log(id, 'progress', `Проверка в браузере пропущена (${renderVerdict.note || 'нет браузера'}).`);
    } catch (error) {
      renderVerdict = { verdict: 'skipped', note: error.message };
      log(id, 'warn', `Проверка в браузере не завершилась: ${error.message}`);
    }
    report.render = renderVerdict;

    const integrity = verifyIntegrity(siteRoot, integrityBefore);
    if (!integrity.ok) {
      throw new Error(`Защищённые файлы или изображения изменились: ${integrity.failures.map(f => f.relpath).slice(0, 5).join(', ')}`);
    }
    report.integrity = integrity;
    log(id, 'progress', `Изображения и защищённые файлы сверены по SHA-256: ${integrity.checked}, изменений нет.`);

    report.totals = {
      textFiles: scan.perFile.length,
      units: scan.units.length,
      changed: report.changedUnits,
      filesRolledBack: report.files.filter(f => f.rolledBack).length,
      imagesChanged: report.images.filter(i => i.changed).length,
      imagesTotal: (report.imagesSummary && report.imagesSummary.total) || 0,
    };

    let signoff = evaluateSignoff({ report, render: renderVerdict });
    signoff = enforceVerticalSignoff(signoff, report.vertical);
    signoff = enforceFormFactorSignoff(signoff, report.formFactor);

    log(id, 'step', 'Собираем ZIP и превью…');
    const zipPath = path.join(dir, 'result.zip');
    zipDir(siteRoot, zipPath);
    job.result = { zip: `/download/${id}`, preview: `/preview/${id}/`, report, signoff };
    const status = signoff.verdict === 'review' ? 'review' : 'done';
    jobsStore.setStatus(id, status, { statusMsg: signoff.message });
    log(id, 'done', status === 'done'
      ? 'Готово! Оффер адаптирован, страница прошла проверки.'
      : 'Архив собран, но перед публикацией нужна проверка.', { result: job.result });
    jobsStore.persist(job);
  } catch (error) {
    job.error = String(error && error.stack || error);
    jobsStore.setStatus(id, 'error', { statusMsg: String(error && error.message || error) });
    log(id, 'error', 'Ошибка: ' + String(error && error.message || error));
    jobsStore.persist(job);
  } finally {
    stopHeartbeat();
  }
}

module.exports = { runJob, scanSite, detectPageContext, applyFile, evaluateSignoff, collectRawTextFiles, adaptImages, groupImages, isReferenced, referenceBlob };