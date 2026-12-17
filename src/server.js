'use strict';
const express = require('express');
const cookieParser = require('cookie-parser');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const cfg = require('./config');
const ui = require('./ui');
const jobsStore = require('./jobs');
const pipeline = require('./pipeline');
const shortenPipeline = require('./shortenPipeline');
const adaptPipeline = require('./adaptPipeline');
const settings = require('./settings');
const ai = require('./ai');
const kie = require('./kie');
const closerouter = require('./closerouter');
const { stripPhpSafe } = require('./extract/mask');
const { parseUploadParams } = require('./uploadParams');
const { parseShortenParams } = require('./shortenParams');
const { parseAdaptParams } = require('./adaptParams');
const { normalizeOfferPhotos, writeOfferPhotos, MAX_PHOTOS } = require('./offerPhotos');

const app = express();
app.disable('x-powered-by');
app.use(cookieParser(cfg.sessionSecret));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public'), {
  fallthrough: true,
  maxAge: '1d',
  immutable: false,
}));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: cfg.maxUploadMb * 1024 * 1024 } });

// ---- auth ----
function isAuthed(req) { return req.signedCookies && req.signedCookies.auth === '1'; }
function requireAuth(req, res, next) {
  if (isAuthed(req)) return next();
  return res.redirect('/login');
}

app.get('/health', (req, res) => res.type('text').send('ok'));

// ---- brute-force throttle on /login ----
// No external dep: a small in-memory per-IP failure tracker. After MAX_FAILS
// within the window, the IP is locked out for a cooldown that grows with
// repeated lockouts. Sufficient for a single-tenant gate on a public domain.
const LOGIN_MAX_FAILS = parseInt(process.env.LOGIN_MAX_FAILS || '5', 10);
const LOGIN_WINDOW_MS = parseInt(process.env.LOGIN_WINDOW_MS || String(10 * 60 * 1000), 10); // 10 min
const LOGIN_BASE_LOCK_MS = parseInt(process.env.LOGIN_BASE_LOCK_MS || String(60 * 1000), 10); // 1 min
const loginFails = new Map(); // ip -> { count: n, first: ts, lockedUntil: ts, locks: n }
function clientIp(req) {
  // Behind Apache reverse-proxy; trust X-Forwarded-For leftmost when present.
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return req.ip || req.socket.remoteAddress || 'unknown';
}
function loginLockState(ip, now) {
  const r = loginFails.get(ip);
  if (!r) return { locked: false };
  if (r.lockedUntil && r.lockedUntil > now) return { locked: true, retryAfterMs: r.lockedUntil - now };
  return { locked: false };
}
function noteLoginFail(ip, now) {
  let r = loginFails.get(ip);
  if (!r || (r.first && now - r.first > LOGIN_WINDOW_MS)) r = { count: 0, first: now, locks: 0 };
  r.count++;
  if (r.count >= LOGIN_MAX_FAILS) {
    // Exponential-ish backoff: 1m, 2m, 4m ... capped at 15m.
    r.locks = (r.locks || 0) + 1;
    const lockMs = Math.min(LOGIN_BASE_LOCK_MS * Math.pow(2, r.locks - 1), 15 * 60 * 1000);
    r.lockedUntil = now + lockMs;
    r.count = 0; // window resets after a lock so a legit user isn't punished forever
  }
  loginFails.set(ip, r);
}
function clearLoginFails(ip) { loginFails.delete(ip); }

app.get('/login', (req, res) => {
  const st = loginLockState(clientIp(req), Date.now());
  if (st.locked) {
    res.setHeader('Retry-After', Math.ceil(st.retryAfterMs / 1000));
    return res.status(429).type('text').send('Слишком много попыток. Попробуйте позже.');
  }
  res.send(ui.loginPage(req.query.e));
});
app.post('/login', (req, res) => {
  const ip = clientIp(req);
  const st = loginLockState(ip, Date.now());
  if (st.locked) {
    res.setHeader('Retry-After', Math.ceil(st.retryAfterMs / 1000));
    return res.status(429).type('text').send('Слишком много попыток. Попробуйте позже.');
  }
  // trim() so a stray space/newline from copy-paste never blocks a correct password
  if ((req.body.password || '').trim() === (cfg.password || '').trim()) {
    clearLoginFails(ip);
    res.cookie('auth', '1', { signed: true, httpOnly: true, sameSite: 'lax', maxAge: 30 * 24 * 3600 * 1000 });
    return res.redirect('/');
  }
  noteLoginFail(ip, Date.now());
  return res.redirect('/login?e=1');
});
app.post('/logout', (req, res) => { res.clearCookie('auth'); res.redirect('/login'); });
app.get('/logout', (req, res) => { res.clearCookie('auth'); res.redirect('/login'); });

// Account balance for the page banners. Cached briefly so opening pages never
// turns into a call per request, and a probe failure just hides the banner.
const balanceCache = { at: 0, value: null, inflight: null };
function refreshBalance() {
  if (balanceCache.inflight) return balanceCache.inflight;
  balanceCache.inflight = ai.getBalance({ timeoutMs: 4000 })
    .then(v => { balanceCache.value = v; balanceCache.at = Date.now(); return v; })
    .catch(() => { balanceCache.at = Date.now(); return balanceCache.value; })
    .finally(() => { balanceCache.inflight = null; });
  return balanceCache.inflight;
}
async function cachedBalance() {
  if (!settings.hasTextProvider()) return null;
  const age = Date.now() - balanceCache.at;
  if (balanceCache.at > 0 && age < 180000) return balanceCache.value;
  const pending = refreshBalance();
  // Stale-while-revalidate: never block page render for 8 seconds.
  if (balanceCache.at > 0) return balanceCache.value;
  return Promise.race([pending, new Promise(r => setTimeout(() => r(balanceCache.value), 1200))]);
}
function pageState(balance) {
  return { hasKey: settings.hasTextProvider(), balance, provider: ai.textProvider(), hasImageKey: settings.hasKieKey() };
}

// ---- settings (API keys) ----
// closerouter.dev pays for every text/vision model; kie.ai for image edits.
app.get('/settings', requireAuth, async (req, res) => {
  const [closerouterBalances, kieBalances] = await Promise.all([
    closerouter.getBalances({ timeoutMs: 10000 }).catch(() => []),
    kie.getBalances({ timeoutMs: 10000 }).catch(() => []),
  ]);
  res.send(ui.settingsPage({
    saved: req.query.saved, nokey: req.query.nokey,
    closerouterMasked: settings.maskedCloserouterKey(), closerouterBalances,
    kieMasked: settings.maskedKieKey(), kieBalances,
    provider: ai.textProvider(),
  }));
});
app.post('/settings', requireAuth, (req, res) => {
  // One key per line (or comma separated): a pool fails over when the first
  // account runs out of credits. An empty field leaves that provider as is.
  const cr = String(req.body.closerouterKey || '').trim();
  if (cr) settings.setCloserouterKeys(cr.split(/[\s,]+/));
  const raw = String(req.body.kieKey || '').trim();
  if (raw) settings.setKieKeys(raw.split(/[\s,]+/));
  if (cr || raw) balanceCache.at = 0;
  res.redirect('/settings?saved=1');
});

// ---- pages ----
app.get('/', requireAuth, async (req, res) => res.send(ui.uploadPage(pageState(await cachedBalance()))));
app.get('/shorten', requireAuth, async (req, res) => res.send(ui.shortenPage(pageState(await cachedBalance()))));
app.get('/adapt', requireAuth, async (req, res) => res.send(ui.adaptPage(pageState(await cachedBalance()))));

const uploadFields = upload.fields([{ name: 'archive', maxCount: 1 }, { name: 'offerPhotos', maxCount: MAX_PHOTOS }]);
app.post('/upload', requireAuth, uploadFields, async (req, res) => {
  if (!settings.hasTextProvider()) return res.redirect('/settings?nokey=1');
  const archive = req.files && req.files.archive && req.files.archive[0];
  if (!archive) return res.status(400).send('Нет файла архива');
  let photos;
  try {
    photos = await normalizeOfferPhotos(req.files && req.files.offerPhotos);
  } catch (error) {
    return res.status(400).type('text').send(String(error.message || error));
  }
  const params = parseUploadParams(req.body);
  if (!params.language) return res.status(400).type('text').send('Укажите язык перевода.');
  const job = jobsStore.createJob(params);
  const jd = jobsStore.jobDir(job.id);
  fs.writeFileSync(path.join(jd, 'upload.zip'), archive.buffer);
  writeOfferPhotos(jd, photos);
  setImmediate(() => pipeline.runJob(jobsStore.getJob(job.id)));
  res.redirect('/job/' + job.id);
});

const shortenUpload = upload.single('archive');
app.post('/shorten-upload', requireAuth, shortenUpload, (req, res) => {
  if (!settings.hasTextProvider()) return res.redirect('/settings?nokey=1');
  if (!req.file) return res.status(400).send('Нет файла архива');
  let params;
  try {
    params = parseShortenParams(req.body);
  } catch (error) {
    return res.status(400).type('text').send('Некорректные параметры: ' + String(error.message || error));
  }
  params.sourceName = path.basename(req.file.originalname || 'landing.zip');
  const job = jobsStore.createJob(params);
  const jd = jobsStore.jobDir(job.id);
  fs.writeFileSync(path.join(jd, 'upload.zip'), req.file.buffer);
  setImmediate(() => shortenPipeline.runJob(jobsStore.getJob(job.id)));
  return res.redirect('/job/' + job.id);
});

// Change the offer (its name, product photos, vertical and/or form factor),
// with no translation and no shortening: the archive comes back in its own
// language, same length.
const adaptUpload = upload.fields([{ name: 'archive', maxCount: 1 }, { name: 'offerPhotos', maxCount: MAX_PHOTOS }]);
app.post('/adapt-upload', requireAuth, adaptUpload, async (req, res) => {
  if (!settings.hasTextProvider()) return res.redirect('/settings?nokey=1');
  const archive = req.files && req.files.archive && req.files.archive[0];
  if (!archive) return res.status(400).send('Нет файла архива');
  let params, photos;
  try {
    photos = await normalizeOfferPhotos(req.files && req.files.offerPhotos);
    params = parseAdaptParams(req.body, { offerPhotos: photos.length });
  } catch (error) {
    return res.status(400).type('text').send('Некорректные параметры: ' + String(error.message || error));
  }
  params.sourceName = path.basename(archive.originalname || 'landing.zip');
  const job = jobsStore.createJob(params);
  const jd = jobsStore.jobDir(job.id);
  fs.writeFileSync(path.join(jd, 'upload.zip'), archive.buffer);
  writeOfferPhotos(jd, photos);
  setImmediate(() => adaptPipeline.runJob(jobsStore.getJob(job.id)));
  return res.redirect('/job/' + job.id);
});

app.get('/job/:id', requireAuth, (req, res) => {
  const job = jobsStore.getJob(req.params.id);
  if (!job) return res.status(404).send('Задача не найдена');
  res.send(ui.jobPage(job));
});

// ---- SSE progress ----
app.get('/events/:id', requireAuth, (req, res) => {
  const job = jobsStore.getJob(req.params.id);
  if (!job) return res.status(404).end();
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  let closed = false;
  let unsub = () => {};
  let hb = null;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (hb) clearInterval(hb);
    unsub();
  };
  const send = (ev) => {
    if (closed) return;
    try {
      const idLine = ev && ev.seq != null ? ('id: ' + ev.seq + '\n') : '';
      res.write(idLine + 'data: ' + JSON.stringify(ev) + '\n\n');
    } catch { cleanup(); }
  };
  const lastId = parseInt(String(req.headers['last-event-id'] || ''), 10);
  const hasLastId = Number.isFinite(lastId) && lastId > 0;
  for (let i = 0; i < job.events.length; i++) {
    const ev = job.events[i];
    const seq = ev && ev.seq != null ? ev.seq : (i + 1);
    if (!hasLastId || seq > lastId) send(ev);
  }
  if ((job.status === 'done' || job.status === 'review') && job.result && !job.events.some(e => e && e.type === 'done' && e.result)) {
    send({ type: 'done', msg: job.status === 'review' ? 'Нужна проверка' : 'Готово', result: job.result });
  }
  unsub = jobsStore.subscribe(job.id, send);
  hb = setInterval(() => {
    if (closed) return;
    try { res.write(': hb\n\n'); } catch { cleanup(); }
  }, 20000);
  req.on('close', cleanup);
});

// ---- download ----
app.get('/download/:id', requireAuth, (req, res) => {
  const zip = path.join(jobsStore.jobDir(req.params.id), 'result.zip');
  if (!fs.existsSync(zip)) return res.status(404).send('Архив не готов');
  const p = jobsStore.getJob(req.params.id);
  const operation = (p && p.params && p.params.operation) || 'translate';
  const suffix = { shorten: '_shortened.zip', adapt: '_adapted.zip' }[operation];
  const originalBase = suffix && p.params.sourceName
    ? path.basename(p.params.sourceName, path.extname(p.params.sourceName))
    : '';
  const name = suffix
    ? (originalBase.replace(/[^\p{L}\p{N}._-]+/gu, '_') || 'landing') + suffix
    : (p && p.params && p.params.offerName ? p.params.offerName.replace(/[^\w.-]+/g, '_') : 'landing') + '_' + (p && p.params && p.params.country || '') + '.zip';
  res.download(zip, name);
});

// ---- live preview (renders .php by stripping PHP for viewing) ----
function safeJoin(base, rel) {
  const target = path.resolve(base, '.' + path.sep + rel.replace(/^[/\\]+/, ''));
  if (target !== base && !target.startsWith(base + path.sep)) return null;
  return target;
}

app.get('/preview/:id/*', requireAuth, (req, res) => {
  const job = jobsStore.getJob(req.params.id);
  if (!job || !job.siteRoot) return res.status(404).send('нет превью');
  const base = path.resolve(job.siteRoot);
  let rel = req.params[0] || '';
  let target = safeJoin(base, rel);
  if (!target) return res.status(403).end();
  if (!rel || rel.endsWith('/') || (fs.existsSync(target) && fs.statSync(target).isDirectory())) {
    for (const idx of ['index.php', 'index.html', 'index.htm']) {
      const cand = path.join(target, idx);
      if (fs.existsSync(cand)) { target = cand; break; }
    }
  }
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) return res.status(404).send('не найдено');
  const ext = path.extname(target).toLowerCase();
  if (ext === '.php' || ext === '.phtml') {
    const html = stripPhpSafe(fs.readFileSync(target, 'utf8'));
    return res.type('html').send(html);
  }
  return res.sendFile(target);
});

// render-reviewer screenshots (full-page) of original vs translated
app.get('/render/:id/:which', requireAuth, (req, res) => {
  const w = req.params.which === 'out' ? 'render_out.png' : 'render_orig.png';
  const p = path.join(jobsStore.jobDir(req.params.id), w);
  if (!fs.existsSync(p)) return res.status(404).end();
  return res.sendFile(p);
});

// original (pre-translation) assets for before/after comparison
app.get('/original/:id/*', requireAuth, (req, res) => {
  const base = path.resolve(path.join(jobsStore.jobDir(req.params.id), 'originals'));
  const target = safeJoin(base, req.params[0] || '');
  if (!target || !fs.existsSync(target)) return res.status(404).end();
  return res.sendFile(target);
});

// An upload over the limits (a huge archive, a ninth photo) is the buyer's to
// fix, so it gets a plain answer instead of a server error page.
app.use((err, req, res, next) => {
  if (!(err instanceof multer.MulterError)) return next(err);
  const text = err.code === 'LIMIT_FILE_SIZE'
    ? `Файл больше ${cfg.maxUploadMb} МБ.`
    : (err.code === 'LIMIT_UNEXPECTED_FILE' ? `Слишком много файлов: фото оффера можно загрузить не больше ${MAX_PHOTOS}.` : `Загрузка не принята: ${err.message}`);
  return res.status(400).type('text').send(text);
});

app.listen(cfg.port, () => {
  const m = cfg.closerouter.models;
  console.log(`[perevod] listening on :${cfg.port}  data=${cfg.dataDir}  text=${ai.textProvider()} model(text)=${m.text} model(strong)=${m.strong} model(gpt)=${m.gpt} model(img)=${cfg.kie.imageModel}`);
  if (!settings.hasCloserouterKey()) console.warn('[perevod] WARNING: no closerouter.dev key — text runs on kie.ai only');
  if (!settings.hasKieKey()) console.warn('[perevod] WARNING: no kie.ai key — images will not be edited');
  jobsStore.startGc();
});
