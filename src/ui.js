'use strict';
// Server-rendered pages. Modern light "3D / glassmorphism" look: soft aurora
// gradient backdrop with floating blurred orbs (mouse-parallax), frosted glass
// cards that float on layered shadows, gradient glowing buttons, 3D-tilt logo.
const { MAP, LANGUAGES, langCode } = require('./util/lang');
const languageNames = new Intl.DisplayNames(['ru'], { type: 'language', fallback: 'none' });
const englishRegions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
const extraLanguageNames = { Kyrgyz: 'Киргизский', Tajik: 'Таджикский', Urdu: 'Урду', Bengali: 'Бенгальский', Sinhala: 'Сингальский', Nepali: 'Непальский', Khmer: 'Кхмерский', Burmese: 'Бирманский' };
const EXTRA_COUNTRY_ALIASES = { KG: 'Киргизия Кыргызская Республика Kirghizia', US: 'USA Америка' };
const EXTRA_LANGUAGE_ALIASES = { Kyrgyz: 'кыргызский кыргызча кыргыз тили kirghiz ky' };

const FONTS = `<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">`;

const CSS = `
:root{--bg:#eaeefb;--ink:#181b2c;--muted:#6a7090;--line:rgba(24,27,44,.08);
--glass:rgba(255,255,255,.62);--glassbrd:rgba(255,255,255,.85);
--grad:linear-gradient(135deg,#6366f1 0%,#8b5cf6 48%,#ec4899 100%);
--grad2:linear-gradient(135deg,#06b6d4,#3b82f6);
--grad3:linear-gradient(135deg,#10b981,#06b6d4);
--ring:rgba(124,92,246,.28);
--shadow:0 24px 50px -18px rgba(46,42,120,.42),0 10px 24px -16px rgba(46,42,120,.30)}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;color:var(--ink);font:16px/1.55 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;
background:radial-gradient(60vw 55vh at 82% -12%,rgba(139,92,246,.30),transparent 60%),radial-gradient(52vw 48vh at -12% 18%,rgba(6,182,212,.24),transparent 60%),radial-gradient(58vw 55vh at 50% 122%,rgba(236,72,153,.22),transparent 60%),var(--bg);min-height:100vh;overflow-x:hidden}
.orbw{position:fixed;z-index:0;pointer-events:none}
#ow1{top:-140px;right:-90px}#ow2{bottom:-160px;left:-110px}#ow3{top:42%;left:56%}
.orb{border-radius:50%;filter:blur(40px);opacity:.45}
.o1{width:440px;height:440px;background:radial-gradient(circle at 32% 30%,#8b5cf6,#6366f1 70%)}
.o2{width:380px;height:380px;background:radial-gradient(circle at 32% 30%,#22d3ee,#3b82f6 70%)}
.o3{width:320px;height:320px;background:radial-gradient(circle at 32% 30%,#f472b6,#f43f5e 70%)}
.wrap{position:relative;z-index:1;max-width:940px;margin:0 auto;padding:26px 18px 76px}
a{color:#6d5cf6;text-decoration:none;font-weight:600}a:hover{color:#8b5cf6}
h1,h2,.disp{font-family:"Space Grotesk",Inter,system-ui,sans-serif;letter-spacing:-.02em;line-height:1.04;margin:0}
h1{font-size:clamp(26px,4.6vw,34px);font-weight:700}
h2{font-size:22px;font-weight:600;margin:0 0 8px}
.grad-text{background:var(--grad);-webkit-background-clip:text;background-clip:text;color:transparent}
.top{display:flex;align-items:center;justify-content:space-between;gap:16px;margin:6px 0 30px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:16px;color:inherit}
.logo{width:56px;height:56px;flex:none;display:flex;align-items:center;justify-content:center;background:var(--grad);color:#fff;font:700 26px "Space Grotesk",sans-serif;border-radius:18px;box-shadow:0 16px 32px -10px rgba(99,102,241,.75),inset 0 1px 0 rgba(255,255,255,.55);transition:transform .12s ease-out;will-change:transform}
.sub{font-size:13.5px;font-weight:500;color:var(--muted);margin-top:5px;max-width:540px}
.card{position:relative;background:var(--glass);-webkit-backdrop-filter:blur(26px) saturate(165%);backdrop-filter:blur(26px) saturate(165%);border:1px solid var(--glassbrd);border-radius:24px;padding:30px;box-shadow:var(--shadow),inset 0 1px 0 rgba(255,255,255,.9);transition:transform .2s ease,box-shadow .2s ease}
.card+.card{margin-top:20px}
.lift:hover{transform:translateY(-3px);box-shadow:0 30px 60px -18px rgba(46,42,120,.5),inset 0 1px 0 rgba(255,255,255,.9)}
label{display:block;font-weight:600;font-size:12.5px;color:#464c66;margin:0 0 8px;letter-spacing:.01em}
.hint{display:block;font-weight:500;color:var(--muted);font-size:12px;margin-top:5px}
input[type=text],input[type=password],input[type=number],input[type=file],select,textarea{width:100%;padding:13px 15px;border:1px solid var(--glassbrd);border-radius:13px;background:rgba(255,255,255,.72);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);color:var(--ink);font:500 15px Inter,system-ui,sans-serif;box-shadow:inset 0 1px 2px rgba(46,42,120,.06);transition:border-color .15s,box-shadow .15s}
input[type=file]{padding:10px 13px;font-weight:500}
textarea{min-height:116px;resize:vertical;line-height:1.5}
input:focus,select:focus,textarea:focus{outline:none;border-color:rgba(139,92,246,.75);box-shadow:0 0 0 4px var(--ring),inset 0 1px 2px rgba(46,42,120,.06)}
::placeholder{color:#9aa0bd;font-weight:500}
.grid3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:16px}
.field{margin-bottom:16px}
.btn{display:inline-flex;align-items:center;gap:8px;background:var(--grad);color:#fff;border:0;border-radius:14px;padding:13px 22px;font:700 14.5px Inter,system-ui,sans-serif;cursor:pointer;box-shadow:0 12px 26px -10px rgba(99,102,241,.65),inset 0 1px 0 rgba(255,255,255,.4);transition:transform .14s ease,box-shadow .14s ease,filter .14s}
.btn:hover{transform:translateY(-2px);box-shadow:0 18px 34px -10px rgba(99,102,241,.7),inset 0 1px 0 rgba(255,255,255,.45);filter:brightness(1.05)}
.btn:active{transform:translateY(0);box-shadow:0 8px 18px -10px rgba(99,102,241,.6)}
.btn[disabled]{opacity:.6;cursor:not-allowed;transform:none;filter:grayscale(.2)}
.btn.blue{background:var(--grad2);box-shadow:0 12px 26px -10px rgba(59,130,246,.6),inset 0 1px 0 rgba(255,255,255,.4)}
.btn.green{background:var(--grad3);box-shadow:0 12px 26px -10px rgba(16,185,129,.6),inset 0 1px 0 rgba(255,255,255,.4)}
.btn.ghost{background:rgba(255,255,255,.7);color:#3d4260;border:1px solid var(--glassbrd);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);box-shadow:0 10px 22px -12px rgba(46,42,120,.35)}
.btn.ghost:hover{filter:none;background:rgba(255,255,255,.9)}
.big{font-size:15.5px;padding:15px 28px;border-radius:16px}
.drop{border:2px dashed rgba(124,92,246,.4);border-radius:18px;padding:38px 20px;text-align:center;color:var(--muted);background:rgba(255,255,255,.42);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);cursor:pointer;transition:.15s}
.drop:hover{border-color:rgba(124,92,246,.6);background:rgba(255,255,255,.6)}
.drop.drag{border-color:#8b5cf6;border-style:solid;background:rgba(139,92,246,.12)}
.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.pill{display:inline-flex;align-items:center;gap:6px;padding:6px 13px;border-radius:999px;font-weight:600;font-size:12px;-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);border:1px solid rgba(255,255,255,.6)}
.pill::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor;box-shadow:0 0 8px currentColor}
.pill.ok{background:rgba(16,185,129,.14);color:#059669}.pill.run{background:rgba(99,102,241,.14);color:#5b52e6}.pill.err{background:rgba(239,68,68,.14);color:#dc2626}.pill.warn{background:rgba(245,158,11,.16);color:#b45309}
.log{background:rgba(255,255,255,.58);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);color:#3a3f57;border:1px solid var(--glassbrd);border-radius:16px;box-shadow:var(--shadow);padding:18px;font:12.5px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;max-height:440px;overflow:auto;white-space:pre-wrap}
.log .l-step{color:#6d28d9;font-weight:700}
.log .l-file{color:#047857}.log .l-image{color:#be185d}.log .l-warn{color:#b45309}.log .l-error{color:#dc2626}.log .l-done{color:#047857;font-weight:700}
.muted{color:var(--muted);font-weight:500}
.kv{display:flex;justify-content:space-between;gap:12px;border-bottom:1px solid var(--line);padding:11px 2px;font-weight:600}
.imgcmp{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:12px 0}
.imgcmp figure{margin:0}.imgcmp img{width:100%;border-radius:12px;border:1px solid var(--glassbrd);box-shadow:0 10px 24px -14px rgba(46,42,120,.4);background:#fff}
.imgcmp figcaption{font-size:12px;font-weight:600;color:var(--muted);margin-top:6px;text-align:center}
.note{font-size:13px;font-weight:500;color:var(--muted);margin-top:12px}
.foot{margin-top:32px;text-align:center;font-size:12.5px;font-weight:500;color:var(--muted)}
.alert{background:rgba(255,251,235,.82);border:1px solid rgba(251,191,36,.5);border-radius:14px;padding:14px 16px;font-weight:500;font-size:13.5px;color:#92400e;-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);box-shadow:0 10px 24px -14px rgba(180,83,9,.4)}
.alert.ok{background:rgba(236,253,245,.85);border-color:rgba(16,185,129,.4);color:#065f46;box-shadow:0 10px 24px -14px rgba(5,150,105,.4)}
.tag{display:inline-flex;align-items:center;gap:7px;background:rgba(255,255,255,.72);border:1px solid var(--glassbrd);color:#6d28d9;font-weight:600;font-size:12px;padding:6px 13px;border-radius:999px;-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);box-shadow:0 8px 18px -12px rgba(46,42,120,.4)}
.tag::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--grad);box-shadow:0 0 10px rgba(139,92,246,.7)}
.service-tabs{display:flex;gap:8px;padding:6px;margin:-10px 0 22px;background:rgba(255,255,255,.38);border:1px solid rgba(255,255,255,.62);border-radius:16px;width:max-content;max-width:100%;-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);box-shadow:0 12px 26px -20px rgba(46,42,120,.5)}
.service-tabs a{display:inline-flex;align-items:center;gap:7px;padding:9px 15px;border-radius:11px;color:#626985;font-size:13px;font-weight:700;white-space:nowrap}
.service-tabs a.active{background:rgba(255,255,255,.88);color:#5b52e6;box-shadow:0 8px 20px -14px rgba(46,42,120,.65)}
.mode-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:18px}
.mode-card{display:block;margin:0;padding:16px;border:1px solid var(--glassbrd);border-radius:16px;background:rgba(255,255,255,.48);cursor:pointer;transition:border-color .15s,background .15s,transform .15s}
.mode-card:has(input:checked){border-color:rgba(124,92,246,.56);background:rgba(139,92,246,.10);transform:translateY(-1px)}
.mode-title{display:flex;align-items:center;gap:9px;color:var(--ink);font-size:14px;font-weight:700}
.mode-fields{margin-top:13px}
input[type=range]{width:100%;accent-color:#7c5cf6}
.range-value{display:inline-flex;min-width:54px;justify-content:center;padding:5px 10px;border-radius:999px;background:rgba(139,92,246,.12);color:#5b52e6;font-weight:700}
@media(max-width:640px){.grid3{grid-template-columns:1fr}.card{padding:22px;border-radius:20px}}
@media(max-width:640px){.mode-grid{grid-template-columns:1fr}.service-tabs{width:100%}.service-tabs a{flex:1;min-width:0;min-height:44px;justify-content:center;padding:6px 3px;white-space:normal;text-align:center;font-size:12px}}
.locale-panel{min-width:0;margin:22px 0 18px;padding:16px;border:1px solid #dbdaf1;border-radius:18px;background:#f7f6ff}
.locale-panel legend{padding:0 8px;color:#38316b;font-size:14px;font-weight:700}
.locale-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.locale-grid .field{margin:0;min-width:0}
.locale-grid .hint{color:#565c76}
.locale-trigger,.locale-option,.locale-close{font:inherit;color:inherit;cursor:pointer}
.locale-trigger{display:flex;align-items:center;gap:12px;width:100%;min-height:56px;padding:9px 14px;text-align:left;border:1px solid #a8a5c4;border-radius:12px;background:#fff}
.locale-trigger[hidden],.locale-search-clear[hidden]{display:none}
.locale-trigger:hover,.locale-close:hover{background:#f0eeff;border-color:#7564be}
.locale-trigger[aria-invalid=true]{border-color:#a82442}
.locale-trigger::after{content:"";flex:none;width:7px;height:7px;margin-left:auto;border:solid #605781;border-width:0 2px 2px 0;transform:rotate(45deg) translateY(-2px)}
.locale-mark{display:grid;place-items:center;flex:none;min-width:34px;height:30px;padding:0 5px;border-radius:7px;background:#eeeaff;color:#463487;font-size:11px;font-weight:700;letter-spacing:.04em}
.locale-value{overflow-wrap:anywhere;font-size:15px;font-weight:650}
.locale-value.empty{color:#595d74}
.locale-error{color:#a82442;font-size:13px;margin:0}.locale-error:not(:empty){margin-top:6px}
.locale-dialog{width:min(480px,calc(100% - 24px));max-height:calc(92dvh - 12px);margin:min(8dvh,64px) auto auto;overflow:auto;overscroll-behavior:contain;padding:18px;border:1px solid #dbdaf1;border-radius:20px;background:#fff;color:var(--ink);box-shadow:0 24px 64px #25145c40}
.locale-dialog[open]{display:flex;flex-direction:column}
.locale-dialog::backdrop{background:#21183e70}
.locale-dialog-header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px}
.locale-dialog-header h2{margin:0;line-height:1.18}
.locale-close{display:grid;place-items:center;flex:none;min-width:44px;min-height:44px;padding:0;border:1px solid #dbdaf1;border-radius:10px;background:#f7f6ff;font-size:24px;line-height:1}
.locale-search-row{display:flex;gap:8px}
.locale-search-row input[type=text]{min-width:0;min-height:46px;border:1px solid #a8a5c4;background:#fff;font-size:16px}
.locale-search-row input::placeholder{color:#656881}
.locale-status{font-size:13px;color:#565c76;margin:10px 0 6px;min-height:20px}
.locale-results{margin:0;padding:3px;list-style:none;overflow:auto;overscroll-behavior:contain;min-height:50px;max-height:min(45dvh,22rem);scroll-padding:3px}
.locale-option{display:flex;align-items:center;gap:10px;width:100%;min-height:48px;padding:8px 10px;border:0;border-bottom:1px solid #eeedf4;border-radius:8px;background:#fff;text-align:left;overflow-wrap:anywhere}
.locale-option:hover{background:#f7f6ff}
.locale-option[aria-current=true]{background:#eeeaff;color:#403078;font-weight:700}
.locale-option strong{font-weight:650}
.locale-option small{display:block;color:#565c76;font-size:12px}
.locale-check{margin-left:auto;color:#463487}
.locale-trigger:focus-visible,.locale-close:focus-visible,.locale-option:focus-visible,.locale-search-row input:focus-visible{outline:2px solid #5940a6;outline-offset:1px}
@media(max-width:640px){.locale-grid{grid-template-columns:1fr}.locale-panel{padding:12px}.locale-dialog{padding:14px}}
@media(prefers-reduced-motion:reduce){.orb{animation:none}.orbw{transition:none}}
`;

const PARALLAX = `<script>
(function(){var rm=matchMedia('(prefers-reduced-motion:reduce)').matches;if(rm)return;
var logo=document.getElementById('heroLogo');if(!logo)return;
var raf=0,cx=0,cy=0;
addEventListener('mousemove',function(e){cx=e.clientX/innerWidth-.5;cy=e.clientY/innerHeight-.5;if(!raf){raf=requestAnimationFrame(function(){raf=0;logo.style.transform='perspective(520px) rotateX('+(cy*-12).toFixed(1)+'deg) rotateY('+(cx*12).toFixed(1)+'deg)';});}},{passive:true});
addEventListener('mouseleave',function(){logo.style.transform='';});})();
</script>`;

function layout(title, body, opts) {
  const o = opts || {};
  const active = ['shorten', 'adapt'].includes(o.active) ? o.active : 'translate';
  const HOME = { translate: '/', shorten: '/shorten', adapt: '/adapt' };
  const NEW = { translate: '＋ Новый перевод', shorten: '＋ Новое сокращение', adapt: '＋ Новая адаптация' };
  const newHref = o.newHref || HOME[active];
  const newLabel = o.newLabel || NEW[active];
  const action = o.home === false ? `<a class="btn blue" href="${newHref}">${newLabel}</a>` : '';
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · AI‑редактор лендингов</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="alternate icon" type="image/png" href="/favicon.png">
${FONTS}<style>${CSS}</style></head><body>
<div class="orbw" id="ow1"><div class="orb o1"></div></div><div class="orbw" id="ow2"><div class="orb o2"></div></div><div class="orbw" id="ow3"><div class="orb o3"></div></div>
<div class="wrap">
<div class="top">
  <a class="brand" href="/">
    <div class="logo" id="heroLogo">П</div>
    <div><h1><span class="grad-text">AI‑редактор лендингов</span></h1><div class="sub">Переводите сайты под новое ГЕО, сокращайте текст без потери смысла или меняйте сам оффер: название, фото товара, вертикаль и форм-фактор. Формы, код и вёрстка защищены на каждом шаге.</div></div>
  </a>
  <div class="row">${action}<a class="btn ghost" href="/settings">⚙ Настройки</a></div>
</div>
<nav class="service-tabs" aria-label="Инструменты">
  <a href="/"${active === 'translate' ? ' class="active" aria-current="page"' : ''}>🌍 Перевод</a>
  <a href="/shorten"${active === 'shorten' ? ' class="active" aria-current="page"' : ''}>✂ Сокращение</a>
  <a href="/adapt"${active === 'adapt' ? ' class="active" aria-current="page"' : ''}>🧬 Смена оффера</a>
</nav>
${body}
<div class="foot">AI‑обработка лендингов с защитой структуры · <a href="/settings">ключи ИИ</a> · <a href="/logout" onclick="return confirm('Выйти?')">выйти</a></div>
</div>${PARALLAX}</body></html>`;
}

function loginPage(err) {
  return layout('Вход', `<div class="card lift" style="max-width:430px;margin:9vh auto">
<div class="tag" style="margin-bottom:16px">Личный доступ</div>
<h2>С возвращением</h2>
<div class="note" style="margin:0 0 18px">Введите пароль, чтобы продолжить.</div>
<form method="post" action="/login">
<div class="field"><label>Пароль</label><input type="password" name="password" autofocus required></div>
${err ? `<div class="alert" style="margin-bottom:16px">Неверный пароль. Попробуйте ещё раз.</div>` : ''}
<button class="btn big" type="submit">Войти →</button></form></div>`);
}

// Provider banners shared by both forms: no key at all, or the text provider
// ran dry. An empty balance is indistinguishable from "the translator is
// broken" once a job has already run, so it is said up front.
function providerBanner(opts, what) {
  const o = opts || {};
  if (o.hasKey === false) {
    return `<div class="alert" style="margin-bottom:18px">Ключ ИИ-провайдера не задан — без него ${what} не запустится. <a href="/settings"><b>Указать ключ closerouter.dev →</b></a></div>`;
  }
  const broke = typeof o.balance === 'number' && o.balance <= 0;
  if (broke) {
    const isCr = o.provider !== 'kie';
    const where = isCr ? 'closerouter.dev' : 'kie.ai';
    const link = isCr ? 'https://closerouter.dev' : 'https://kie.ai?ref=f5a044e67d35962c997eed6db4e5aa75';
    return `<div class="alert" style="margin-bottom:18px">На ${where} закончились кредиты (остаток <b>${o.balance.toFixed(2)}</b>) — ${what} не выполнится. <a href="${link}" target="_blank" rel="noopener"><b>Пополнить →</b></a></div>`;
  }
  let note = '';
  if (o.provider === 'kie') note += `<div class="alert" style="margin-bottom:18px">Ключ closerouter.dev не задан — тексты идут через kie.ai (старый маршрут, качество ниже). <a href="/settings"><b>Добавить ключ →</b></a></div>`;
  return note;
}

const VERTICALS = ['суставы', 'гипертония', 'диабет', 'похудение', 'простатит', 'потенция', 'зрение', 'слух', 'паразиты', 'грибок', 'варикоз', 'печень', 'сердце', 'память и мозг', 'псориаз', 'геморрой', 'курение', 'алкоголизм', 'волосы', 'кожа и морщины', 'щитовидная железа', 'почки', 'иммунитет', 'сон и нервы'];

// "Change the vertical" section — identical on the translation and shortening forms.
function verticalSection(idPrefix, what) {
  const p = idPrefix;
  return `<div class="field">
    <label class="row" style="font-weight:600;font-size:14px;color:var(--ink)"><input type="checkbox" name="verticalToggle" id="${p}-vertical-toggle" style="width:auto;height:18px"> Изменить вертикаль</label>
    <div id="${p}-vertical-wrap" style="margin-top:10px;display:none">
      <div class="grid3">
        <div class="field"><label>Текущая вертикаль <span class="hint" style="display:inline">(по желанию)</span></label>
          <input type="text" name="verticalFrom" list="${p}-vertical-options" placeholder="Например: суставы" autocomplete="off">
          <span class="hint">Если пусто, определим по тексту.</span></div>
        <div class="field" style="grid-column:span 2"><label>Новая вертикаль</label>
          <input type="text" name="verticalTo" id="${p}-vertical-to" list="${p}-vertical-options" placeholder="Например: гипертония" autocomplete="off">
          <span class="hint">Под какую тему переписать лендинг: проблема, симптомы, механизм, отзывы, эксперт.</span></div>
      </div>
      <datalist id="${p}-vertical-options">${VERTICALS.map(v => `<option value="${esc(v)}">`).join('')}</datalist>
      <div class="field"><label>Про новый продукт <span class="hint" style="display:inline">(по желанию)</span></label>
        <textarea name="verticalNotes" maxlength="3000" placeholder="Что это за продукт, из чего, какие обещания важны, какие нельзя давать. Например: капсулы на экстракте боярышника, нормализует давление за 2 недели, без клинических цифр"></textarea>
        <span class="hint">Структура, цены, формы, имена и кнопки остаются. Переписывается только смысловой текст: заголовки, проблема, механизм, преимущества, отзывы, слова эксперта, подписи к картинкам${what ? ', ' + what : ''}.</span></div>
    </div>
  </div>
  <script>(function(){var t=document.getElementById('${p}-vertical-toggle'),w=document.getElementById('${p}-vertical-wrap'),to=document.getElementById('${p}-vertical-to');function sync(){w.style.display=t.checked?'block':'none';to.required=t.checked;}t.addEventListener('change',sync);sync();})();</script>`;
}

const FORM_FACTORS = ['гель', 'крем', 'мазь', 'капсулы', 'таблетки', 'свечи', 'саше', 'порошок', 'капли', 'спрей', 'сироп', 'пластырь', 'чай / сбор'];

// Shared by the translation form and the offer-adaptation form.
function formFactorField(idPrefix, { required = false } = {}) {
  return `<div class="field">
    <label>Новый форм-фактор ${required ? '' : '<span class="hint" style="display:inline">(по желанию)</span>'}</label>
    <input type="text" name="offerForm" id="${idPrefix}-offer-form" list="${idPrefix}-offer-form-options" placeholder="Например: гель" autocomplete="off">
    <datalist id="${idPrefix}-offer-form-options">${FORM_FACTORS.map(v => `<option value="${esc(v)}">`).join('')}</datalist>
    <span class="hint">Если не выбран новый форм-фактор, сохраним исходный. При замене перепишем связанные инструкции и упаковку без выдумывания дозировки.</span>
  </div>`;
}

function optionList(selected, includeEnglishName = false) {
  return Object.keys(MAP)
    .sort((a, b) => MAP[a].name.localeCompare(MAP[b].name, 'ru'))
    .map(cc => {
      const alias = [englishRegions.of(cc) || '', EXTRA_COUNTRY_ALIASES[cc] || ''].filter(Boolean).join(' ');
      return `<option value="${cc}"${includeEnglishName ? ` data-alias="${esc(alias)}"` : ''}${cc === selected ? ' selected' : ''}>${esc(MAP[cc].name)} (${cc})</option>`;
    })
    .join('');
}

function languageLabel(language) {
  const code = langCode(language);
  const label = extraLanguageNames[language] || (code && languageNames.of(code)) || language;
  return label[0].toLocaleUpperCase('ru') + label.slice(1);
}

function languageOption(language) {
  const code = langCode(language);
  const native = code ? new Intl.DisplayNames([code], { type: 'language' }).of(code) : '';
  const alias = EXTRA_LANGUAGE_ALIASES[language] || '';
  return `<option value="${esc(language)}" label="${esc(languageLabel(language))}" data-code="${code}" data-native="${esc(native)}"${alias ? ` data-alias="${esc(alias)}"` : ''}>`;
}

function localeTrigger(field) {
  return `<button type="button" class="locale-trigger" id="${field}-trigger" hidden aria-haspopup="dialog"
    aria-controls="locale-picker" aria-labelledby="${field}-label ${field}-value" aria-describedby="${field}-hint">
    <span class="locale-mark" aria-hidden="true"></span><span class="locale-value" id="${field}-value"></span>
  </button>`;
}

function uploadPage(opts) {
  const banner = providerBanner(opts, 'перевод')
    + (opts && opts.hasImageKey === false ? `<div class="alert" style="margin-bottom:18px">Ключ kie.ai не задан — картинки останутся без изменений, тексты переведутся полностью. <a href="/settings"><b>Добавить →</b></a></div>` : '');
  return layout('Новый перевод', `${banner}<div class="card">
<div class="tag" style="margin-bottom:18px">Новый перевод</div>
<form method="post" action="/upload" enctype="multipart/form-data" id="f">
  <div class="field">
    <label>Лендинг (.zip)</label>
    <div class="drop" id="drop"><input type="file" name="archive" id="file" accept=".zip" style="display:none">
      <div id="dropmsg" class="disp" style="font-size:19px;font-weight:600;color:var(--ink)">Перетащите ZIP сюда</div>
      <div style="margin-top:6px">или <a href="#" id="pick">выберите файл</a></div></div>
    <span class="hint">Загрузите архив целиком. Файлы api.php, error.php, success.php и папки success/ error/ не трогаем — это рабочая механика лендинга.</span>
  </div>
  <fieldset class="locale-panel">
    <legend>Страна и язык</legend>
    <div class="locale-grid">
      <div class="field">
        <label for="country" id="country-label">Страна (ГЕО)</label>
        <select name="country" id="country" aria-describedby="country-hint"><option value="auto" data-alias="авто автоматически auto">По тексту лендинга</option>${optionList(undefined, true)}</select>
        ${localeTrigger('country')}
        <span class="hint" id="country-hint">Определим по тексту, если в нём явно указана одна страна.</span>
      </div>
      <div class="field">
        <label for="language" id="language-label">Язык перевода</label>
        <input type="text" name="language" id="language" list="langs" placeholder="Выберите или введите язык" required autocomplete="off" aria-describedby="language-hint">
        ${localeTrigger('language')}
        <datalist id="langs">${LANGUAGES.map(languageOption).join('')}</datalist>
        <span class="hint" id="language-hint">Выбирается независимо от страны.</span>
        <p class="locale-error" id="language-error" aria-live="polite"></p>
      </div>
    </div>
  </fieldset>
  <div class="grid3">
    <div class="field"><label for="currency">Валюта</label><input type="text" name="currency" id="currency" placeholder="По стране"></div>
    <div class="field"><label for="script">Алфавит</label>
      <select name="script" id="script"><option value="auto">Авто (как принято в языке)</option><option value="cyrillic">Кириллица</option><option value="latin">Латиница</option><option value="arabic">Арабская вязь</option></select>
      <span class="hint">Если у языка их несколько: узбекский, казахский, сербский…</span></div>
    <div class="field"><label for="offer-name">Название оффера</label><input type="text" name="offerName" id="offer-name" placeholder="Например: ArtroFlex" required>
      <span class="hint">Как назвать продукт в переводе — подставим везде: в текст, формы и на картинки.</span></div>
  </div>
  ${formFactorField('tr')}
  <div class="grid3">
    <div class="field"><label>Цена сейчас</label><input type="text" name="newPrice" placeholder="49" required></div>
    <div class="field"><label>Цена до скидки</label><input type="text" name="oldPrice" placeholder="98" required></div>
    <div class="field"><label>Скидка</label><input type="text" name="discount" placeholder="50%" required></div>
  </div>
  <div class="field">
    <label>Фото оффера <span class="hint" style="display:inline">(по желанию)</span></label>
    <input type="file" name="offerPhotos" accept="image/*" multiple>
    <span class="hint">Реальные фото нового продукта — ими заменим товар на лендинге (баннеры с текстом переводим отдельно). Без них продуктовые фото останутся как есть.</span>
  </div>
  ${verticalSection('tr', 'затем всё переводится на выбранный язык')}
  <div class="field"><label class="row" style="font-weight:600;font-size:14px;color:var(--ink)"><input type="checkbox" name="translateImages" checked style="width:auto;height:18px"> Переводить и адаптировать картинки</label></div>
  <div class="field"><label class="row" style="font-weight:600;font-size:14px;color:var(--ink)"><input type="checkbox" name="qualityMode" style="width:auto;height:18px"> Максимальное качество: вторая вычитка сильной моделью (дольше и дороже)</label>
    <span class="hint">Перевод и первую редакторскую вычитку носителем языка делаем всегда; здесь добавляется независимая вторая вычитка каждого файла.</span></div>
  <div class="field">
    <label class="row" style="font-weight:600;font-size:14px;color:var(--ink)"><input type="checkbox" name="formKitToggle" id="formkit-toggle" style="width:auto;height:18px"> Заменить форму заказа на игру-воронку</label>
    <div id="formkit-select-wrap" style="margin-top:10px;display:none;">
      <label>Тип формы</label>
      <select name="formKit" id="formkit-select">
        <option value="door">Двери (Pick a door)</option>
        <option value="wheel">Колесо фортуны (Wheel)</option>
        <option value="medboxes">Коробки (Medboxes)</option>
      </select>
      <span class="hint">Сервис найдёт форму заказа на сайте и заменит её вместе с предшествующей воронкой на выбранную. Стили изолированы, скрытые поля трекинга (sub1–sub5, price, country…) сохраняются. Форма пройдёт перевод под язык и проверку вёрстки.</span>
    </div>
  </div>
  <button class="btn big" type="submit" id="go">Перевести лендинг →</button>
  <div class="note">Дальше всё в фоне: переведём на выбранный язык, адаптируем под страну и соберём готовый ZIP. Прогресс — на следующем экране.</div>
</form></div>
<dialog class="locale-dialog" id="locale-picker" aria-labelledby="locale-title">
  <div class="locale-dialog-header">
    <h2 id="locale-title"></h2>
    <button type="button" class="locale-close" id="locale-close" autofocus aria-label="Закрыть">×</button>
  </div>
  <div class="locale-search-row">
    <input type="text" inputmode="search" id="locale-search" aria-label="Поиск" autocomplete="off">
    <button type="button" class="locale-close locale-search-clear" id="locale-clear" aria-label="Очистить поиск" hidden>×</button>
  </div>
  <p class="locale-status" id="locale-status" role="status"></p>
  <ul class="locale-results" id="locale-results" aria-labelledby="locale-title"></ul>
</dialog>
<script src="/locale-picker.js" defer></script>
<script>
var DEF=${JSON.stringify(MAP)};
var country=document.getElementById('country'),cur=document.getElementById('currency');
function showCurrencyDefault(){var d=DEF[country.value];cur.placeholder=d?d.currency:'По стране';}
country.addEventListener('change',showCurrencyDefault);
showCurrencyDefault();
var drop=document.getElementById('drop'),file=document.getElementById('file'),msg=document.getElementById('dropmsg');
document.getElementById('pick').onclick=function(e){e.preventDefault();file.click();};
file.onchange=function(){if(file.files[0])msg.textContent='📦 '+file.files[0].name+' ('+Math.round(file.files[0].size/1024)+' КБ)';};
['dragover','dragenter'].forEach(function(ev){drop.addEventListener(ev,function(e){e.preventDefault();drop.classList.add('drag');});});
['dragleave','drop'].forEach(function(ev){drop.addEventListener(ev,function(e){e.preventDefault();drop.classList.remove('drag');});});
drop.addEventListener('drop',function(e){e.preventDefault();if(e.dataTransfer&&e.dataTransfer.files&&e.dataTransfer.files[0]){file.files=e.dataTransfer.files;file.onchange();}});
var trForm=document.getElementById('f'),trGo=document.getElementById('go'),trGoText=trGo.textContent;
trForm.addEventListener('submit',function(e){
  if(!file.files||!file.files[0]){e.preventDefault();drop.style.borderColor='#dc2626';msg.textContent='⚠ Выберите или перетащите ZIP-архив лендинга';drop.scrollIntoView({behavior:'smooth',block:'center'});return;}
  drop.style.borderColor='';trGo.disabled=true;trGo.textContent='Загружаем…';
});
window.addEventListener('pageshow',function(){if(trGo){trGo.disabled=false;trGo.textContent=trGoText;}});
var fkt=document.getElementById('formkit-toggle'),fkw=document.getElementById('formkit-select-wrap');
if(fkt)fkt.addEventListener('change',function(){fkw.style.display=fkt.checked?'block':'none';});
</script>`, { active: 'translate' });
}

function shortenPage(opts) {
  const banner = providerBanner(opts, 'сокращение');
  return layout('Новое сокращение', `${banner}<div class="card">
<div class="tag" style="margin-bottom:18px">Умное сокращение текста</div>
<h2>Сделать лендинг короче — не слабее</h2>
<div class="note" style="margin:6px 0 22px">Главный редактор сначала вычитывает весь сайт, затем сокращает повторы и тяжёлые формулировки, а независимый агент сверяет результат с оригиналом. Смысл, аргументация и сила оффера остаются.</div>
<form method="post" action="/shorten-upload" enctype="multipart/form-data" id="shorten-form">
  <div class="field">
    <label>Лендинг (.zip)</label>
    <div class="drop" id="shorten-drop"><input type="file" name="archive" id="shorten-file" accept=".zip" style="display:none">
      <div id="shorten-dropmsg" class="disp" style="font-size:19px;font-weight:600;color:var(--ink)">Перетащите ZIP сюда</div>
      <div style="margin-top:6px">или <a href="#" id="shorten-pick">выберите файл</a></div></div>
    <span class="hint">Архив обрабатывается целиком. Изображения, формы, кнопки, цены, скидки, таймеры, код, а также api.php, error.php, success.php и папки success/ error/ не изменяются.</span>
  </div>

  <label style="margin-top:20px">Как задать объём основного текста</label>
  <div class="mode-grid">
    <label class="mode-card" id="target-card">
      <span class="mode-title"><input type="radio" name="shortenMode" value="target" checked style="width:auto"> Примерное число слов</span>
      <span class="hint">Считается только рекламный и смысловой текст.</span>
      <span class="mode-fields"><input name="targetWords" type="number" min="100" max="20000" step="50" value="700" inputmode="numeric"></span>
    </label>
    <label class="mode-card" id="percent-card">
      <span class="mode-title"><input type="radio" name="shortenMode" value="percent" style="width:auto"> Сократить на процент</span>
      <span class="hint">От исходного объёма основного текста.</span>
      <span class="mode-fields">
        <span class="row" style="justify-content:space-between;margin-bottom:7px"><span class="muted">Сокращение</span><span class="range-value" id="percent-value">40%</span></span>
        <input name="reductionPercent" type="range" min="5" max="85" step="5" value="40">
      </span>
    </label>
  </div>

  <div class="field">
    <label>Что обязательно сохранить <span class="hint" style="display:inline">— необязательно</span></label>
    <textarea name="mustPreserve" maxlength="2000" placeholder="Например: сохранить квалификацию врача, гарантию возврата и историю клиента Анны"></textarea>
    <span class="hint">Если есть критически важный аргумент, факт, оговорка или фраза — укажите здесь. Числа, имена, ссылки и технические плейсхолдеры защищаются автоматически.</span>
  </div>

  ${verticalSection('sh', 'затем текст сокращается до заданного объёма')}
  <div class="alert ok" style="margin:18px 0">
    <b>Что входит в объём:</b> история, проблема, решение, преимущества, экспертные блоки, доказательства, отзывы и работа с возражениями.<br>
    <b>Что не входит:</b> меню, кнопки, формы, цены, таймеры, остатки, юридический и системный текст.
  </div>
  <button class="btn big" type="submit" id="shorten-go">Сократить лендинг →</button>
  <div class="note">На выходе — превью, отчёт «было / стало» и готовый ZIP. Если любой агент или браузерная проверка сомневается, архив честно помечается «нужна проверка».</div>
</form></div>
<script>
(function(){
var file=document.getElementById('shorten-file'),drop=document.getElementById('shorten-drop'),msg=document.getElementById('shorten-dropmsg');
document.getElementById('shorten-pick').onclick=function(e){e.preventDefault();file.click();};
file.onchange=function(){if(file.files[0])msg.textContent='📦 '+file.files[0].name+' ('+Math.round(file.files[0].size/1024)+' КБ)';};
['dragover','dragenter'].forEach(function(ev){drop.addEventListener(ev,function(e){e.preventDefault();drop.classList.add('drag');});});
['dragleave','drop'].forEach(function(ev){drop.addEventListener(ev,function(e){e.preventDefault();drop.classList.remove('drag');});});
drop.addEventListener('drop',function(e){e.preventDefault();if(e.dataTransfer&&e.dataTransfer.files&&e.dataTransfer.files[0]){file.files=e.dataTransfer.files;file.onchange();}});
var radios=document.querySelectorAll('input[name=shortenMode]'),target=document.querySelector('input[name=targetWords]'),range=document.querySelector('input[name=reductionPercent]'),out=document.getElementById('percent-value');
function sync(){var exact=document.querySelector('input[name=shortenMode]:checked').value==='target';target.disabled=!exact;range.disabled=exact;document.getElementById('target-card').style.opacity=exact?'1':'.66';document.getElementById('percent-card').style.opacity=exact?'.66':'1';}
radios.forEach(function(r){r.addEventListener('change',sync);});
range.addEventListener('input',function(){out.textContent=range.value+'%';});
sync();
var shGo=document.getElementById('shorten-go'),shGoText=shGo.textContent;
document.getElementById('shorten-form').addEventListener('submit',function(e){
  if(!file.files||!file.files[0]){e.preventDefault();drop.style.borderColor='#dc2626';msg.textContent='⚠ Выберите или перетащите ZIP-архив лендинга';drop.scrollIntoView({behavior:'smooth',block:'center'});return;}
  drop.style.borderColor='';shGo.disabled=true;shGo.textContent='Загружаем…';
});
window.addEventListener('pageshow',function(){if(shGo){shGo.disabled=false;shGo.textContent=shGoText;}});
})();
</script>`, { active: 'shorten' });
}

function adaptPage(opts) {
  const banner = providerBanner(opts, 'адаптация');
  return layout('Смена оффера', `${banner}<div class="card">
<div class="tag" style="margin-bottom:18px">Смена оффера без перевода</div>
<h2>Тот же лендинг, другой оффер</h2>
<div class="note" style="margin:6px 0 22px">Язык страницы, объём текста, цены, формы и вёрстка остаются как есть. Меняется сам оффер: название, фото товара, вертикаль (суставы → гипертония) и/или форм-фактор (крем → капсулы). Ничего не переводим и не сокращаем.</div>
<form method="post" action="/adapt-upload" enctype="multipart/form-data" id="adapt-form">
  <div class="field">
    <label>Лендинг (.zip)</label>
    <div class="drop" id="adapt-drop"><input type="file" name="archive" id="adapt-file" accept=".zip" style="display:none">
      <div id="adapt-dropmsg" class="disp" style="font-size:19px;font-weight:600;color:var(--ink)">Перетащите ZIP сюда</div>
      <div style="margin-top:6px">или <a href="#" id="adapt-pick">выберите файл</a></div></div>
    <span class="hint">Язык лендинга и старое название оффера определим сами по тексту. Файлы api.php, error.php, success.php и папки success/ error/ не трогаем.</span>
  </div>

  <div class="field">
    <label>Название нового оффера <span class="hint" style="display:inline">(по желанию)</span></label>
    <input type="text" name="newOfferName" id="ad-new-name" maxlength="120" placeholder="Например: Normoton" autocomplete="off">
    <span class="hint">Заменим старое название везде: в тексте, заголовках, отзывах и на картинках, буква в букву как написано здесь. Оставьте пустым, если название не меняется.</span>
  </div>

  <div class="field">
    <label>Фото нового оффера <span class="hint" style="display:inline">(по желанию, до 8)</span></label>
    <div class="drop" id="ad-photo-drop" style="padding:22px"><input type="file" name="offerPhotos" id="ad-photos" accept="image/*" multiple style="display:none">
      <div id="ad-photo-msg" class="disp" style="font-size:17px;font-weight:600;color:var(--ink)">Перетащите фото товара сюда</div>
      <div style="margin-top:6px">или <a href="#" id="ad-photo-pick">выберите файлы</a> <a href="#" id="ad-photo-clear" style="display:none;margin-left:10px">убрать</a></div></div>
    <div id="ad-photo-thumbs" style="display:flex;flex-wrap:wrap;gap:10px;margin-top:10px"></div>
    <div id="ad-photo-noname" class="alert" style="display:none;margin-top:10px">Если у нового товара другое название, впишите его выше: иначе в тексте останется старое.</div>
    <span class="hint">Реальные фото упаковки нового товара: PNG без фона или фото на белом фоне (белый фон уберём сами). Первое фото главное: им заменим товар на продуктовых картинках и подставим новую упаковку в руки людей на фото из отзывов. Лица, позы и фон при этом не меняются, каждую правку сверяем с оригиналом.</span>
  </div>

  ${verticalSection('ad', 'язык страницы при этом не меняется')}
  ${formFactorField('ad')}
  <div class="field">
    <label class="row" style="font-weight:600;font-size:14px;color:var(--ink)"><input type="checkbox" name="adaptImages" id="ad-images" checked style="width:auto;height:18px"> Адаптировать картинки под новый оффер</label>
    <span class="hint">Товар на картинках меняем на фото нового оффера. Картинки со старой темой (больной сустав, схема органа, «до/после») перерисовываем под новую с той же композицией, цветами и размером. Надписи на картинках правим только там, где стоит старое название, форма или тема, язык остаётся. Если правка испортила лицо или буквы, остаётся оригинал. Иконки, логотипы и платёжные значки не трогаем. Работает на ключе kie.ai; без него тексты всё равно адаптируются.</span>
  </div>

  <div class="alert ok" style="margin:18px 0">
    <b>Что меняем:</b> название, товар на фото, проблему и симптомы, механизм действия, преимущества, слова эксперта, отзывы, заголовки, подписи и надписи на картинках, упаковку и способ применения.<br>
    <b>Что не трогаем:</b> язык, объём текста, цены и скидки, формы и скрытые поля, таймеры, имена людей, ссылки и код.
  </div>
  <button class="btn big" type="submit" id="adapt-go">Адаптировать оффер →</button>
  <div class="note">На выходе: превью, отчёт с картинками «до/после» и готовый ZIP. Если где-то осталась старая тема, старое название или старый форм-фактор, архив честно помечается «нужна проверка».</div>
</form></div>
<script>
(function(){
var file=document.getElementById('adapt-file'),drop=document.getElementById('adapt-drop'),msg=document.getElementById('adapt-dropmsg');
document.getElementById('adapt-pick').onclick=function(e){e.preventDefault();file.click();};
file.onchange=function(){if(file.files[0])msg.textContent='📦 '+file.files[0].name+' ('+Math.round(file.files[0].size/1024)+' КБ)';};
['dragover','dragenter'].forEach(function(ev){drop.addEventListener(ev,function(e){e.preventDefault();drop.classList.add('drag');});});
['dragleave','drop'].forEach(function(ev){drop.addEventListener(ev,function(e){e.preventDefault();drop.classList.remove('drag');});});
drop.addEventListener('drop',function(e){e.preventDefault();if(e.dataTransfer&&e.dataTransfer.files&&e.dataTransfer.files[0]){file.files=e.dataTransfer.files;file.onchange();}});
var photos=document.getElementById('ad-photos'),pdrop=document.getElementById('ad-photo-drop'),pmsg=document.getElementById('ad-photo-msg'),thumbs=document.getElementById('ad-photo-thumbs'),clear=document.getElementById('ad-photo-clear'),nameInput=document.getElementById('ad-new-name'),noname=document.getElementById('ad-photo-noname');
function syncHint(){noname.style.display=(photos.files.length&&!nameInput.value.trim())?'block':'none';}
function showPhotos(){thumbs.innerHTML='';var n=photos.files.length;clear.style.display=n?'inline':'none';pmsg.textContent=n?('🖼 Фото: '+n+(n>8?' (больше 8, лишние не примем)':'')):'Перетащите фото товара сюда';
for(var i=0;i<n&&i<8;i++){var f=photos.files[i];var box=document.createElement('div');box.style.cssText='width:88px;text-align:center;font-size:11px;color:var(--muted)';var im=document.createElement('img');im.style.cssText='width:88px;height:88px;object-fit:contain;border:1px solid var(--line);border-radius:10px;background:#fff';im.src=URL.createObjectURL(f);box.appendChild(im);var cap=document.createElement('div');cap.textContent=i===0?'главное':('фото '+(i+1));box.appendChild(cap);thumbs.appendChild(box);}
if(n)document.getElementById('ad-images').checked=true;syncHint();}
document.getElementById('ad-photo-pick').onclick=function(e){e.preventDefault();photos.click();};
clear.onclick=function(e){e.preventDefault();photos.value='';showPhotos();};
photos.onchange=showPhotos;nameInput.addEventListener('input',syncHint);
['dragover','dragenter'].forEach(function(ev){pdrop.addEventListener(ev,function(e){e.preventDefault();pdrop.classList.add('drag');});});
['dragleave','drop'].forEach(function(ev){pdrop.addEventListener(ev,function(e){e.preventDefault();pdrop.classList.remove('drag');});});
pdrop.addEventListener('drop',function(e){e.preventDefault();if(e.dataTransfer&&e.dataTransfer.files&&e.dataTransfer.files.length){photos.files=e.dataTransfer.files;showPhotos();}});
var adGo=document.getElementById('adapt-go'),adGoText=adGo.textContent;
document.getElementById('adapt-form').addEventListener('submit',function(e){
  if(!file.files||!file.files[0]){e.preventDefault();drop.style.borderColor='#dc2626';msg.textContent='⚠ Выберите или перетащите ZIP-архив лендинга';drop.scrollIntoView({behavior:'smooth',block:'center'});return;}
  drop.style.borderColor='';
  var v=document.getElementById('ad-vertical-toggle').checked&&document.getElementById('ad-vertical-to').value.trim();
  var f=document.getElementById('ad-offer-form').value.trim();
  var n=nameInput.value.trim(),ph=photos.files.length;
  if(!v&&!f&&!n&&!ph){e.preventDefault();alert('Выберите хотя бы одно изменение: новое название, фото оффера, новую вертикаль или новый форм-фактор.');return;}
  if(ph>8){e.preventDefault();alert('Фото оффера можно загрузить не больше 8.');return;}
  adGo.disabled=true;adGo.textContent='Загружаем…';
});
window.addEventListener('pageshow',function(){if(adGo){adGo.disabled=false;adGo.textContent=adGoText;}});
})();
</script>`, { active: 'adapt' });
}

function jobPage(job) {
  const p = job.params || {};
  const isShorten = p.operation === 'shorten';
  const isAdapt = p.operation === 'adapt';
  const formSummary = (p.offerForm ? ` · <span class="muted">Форм-фактор: ${esc(p.offerForm)}</span>` : '')
    + (p.verticalChange && p.verticalTo ? ` · <span class="muted">Вертикаль: ${esc(p.verticalFrom || 'авто')} → ${esc(p.verticalTo)}</span>` : '');
  const shortenTarget = p.shortenMode === 'percent'
    ? `сократить примерно на <b>${esc(p.reductionPercent)}%</b>`
    : `цель около <b>${esc(p.targetWords)} слов</b>`;
  const adaptSummary = (p.newOfferName ? ` · <span class="muted">Новое название: ${esc(p.newOfferName)}</span>` : '')
    + (p.offerPhotos ? ` · <span class="muted">Фото оффера: ${esc(p.offerPhotos)}</span>` : '');
  const summary = isAdapt
    ? `<b>Смена оффера</b><span class="muted"> · без перевода и сокращения; язык, цены и формы сохраняются</span>${adaptSummary}${formSummary}`
    : (isShorten
      ? `<b>Сокращение лендинга</b> · ${shortenTarget}<span class="muted"> · формы, код и изображения защищены</span>${formSummary}`
      : `<b>${esc(p.offerName)}</b> → <b>${esc(p.country === 'auto' ? 'По тексту лендинга' : p.country)} / ${esc(p.language)}</b> · ${esc(p.newPrice)} ${esc(p.currency)} <span class="muted">(было ${esc(p.oldPrice)}, скидка ${esc(p.discount)})</span>${formSummary}`);
  const active = isAdapt ? 'adapt' : (isShorten ? 'shorten' : 'translate');
  const newHref = isAdapt ? '/adapt' : (isShorten ? '/shorten' : '/');
  const newLabel = isAdapt ? '＋ Новая адаптация' : (isShorten ? '＋ Новое сокращение' : '＋ Новый перевод');
  return layout(isAdapt ? 'Смена оффера' : (isShorten ? 'Сокращение' : 'Перевод'), `<div class="card">
  <div class="row" style="justify-content:space-between">
    <div style="font-weight:600">${summary}</div>
    <span class="pill run" id="status">${esc(job.status)}</span>
  </div>
  <div id="result" style="margin-top:16px"></div>
  <div class="log" id="log" style="margin-top:16px"></div>
</div>
<script>
var JOB=${JSON.stringify(job.id)};
var IS_SHORTEN=${JSON.stringify(isShorten)};
var IS_ADAPT=${JSON.stringify(isAdapt)};
var logEl=document.getElementById('log'),statusEl=document.getElementById('status'),resEl=document.getElementById('result');
function line(ev){var cls='l-'+(ev.type||'');var pre=ev.type==='step'?'▶ ':(ev.type==='warn'?'⚠ ':(ev.type==='error'?'✖ ':(ev.type==='file'?'':(ev.type==='image'?'':(ev.type==='done'?'✔ ':'· ')))));var d=document.createElement('div');d.className=cls;d.textContent=pre+(ev.msg||'');logEl.appendChild(d);logEl.scrollTop=logEl.scrollHeight;}
function setStatus(s){var m={done:'готово',review:'нужна проверка',error:'ошибка',running:'в работе',queued:'в очереди'};statusEl.textContent=m[s]||s;statusEl.className='pill '+(s==='done'?'ok':(s==='review'?'warn':(s==='error'?'err':'run')));}
function russianAuditSummary(summary,qa){var s=String(summary||'');var letters=s.match(/[A-Za-zА-Яа-яЁё]/g)||[];var cyr=s.match(/[А-Яа-яЁё]/g)||[];if(cyr.length>=6&&cyr.length/Math.max(1,letters.length)>=.45)return s;return qa&&qa.verdict==='ok'?'Смысл, факты и сила аргументации сохранены; существенных потерь не обнаружено.':'Независимый аудит не подтвердил сохранение всех значимых смыслов и аргументов; требуется проверка результата.';}
function showResult(r){if(!r)return;var needsReview=!!(r.signoff&&r.signoff.verdict==='review');var title=needsReview?'Нужна проверка':'Готово';var icon=needsReview?'⚠':'🎉';var color=needsReview?'#b45309':'#059669';var shadow=needsReview?'rgba(180,83,9,.35)':'rgba(5,150,105,.4)';var h='<div class="card lift" style="box-shadow:0 24px 50px -18px '+shadow+',inset 0 1px 0 rgba(255,255,255,.9)"><div class="tag" style="margin-bottom:14px;color:'+color+'">'+title+'</div><h2>'+title+' '+icon+'</h2><div class="row" style="margin-top:14px"><a class="btn green" href="'+r.zip+'">⬇ Скачать ZIP</a> <a class="btn blue" href="'+r.preview+'" target="_blank">👁 Превью</a> <a class="btn ghost" href="${newHref}">${newLabel}</a></div>';if(r.signoff&&r.signoff.message){h+='<div class="alert'+(needsReview?'':' ok')+'" style="margin-top:16px">'+esc(r.signoff.message)+'</div>';}
if(r.report&&r.report.vertical&&r.report.vertical.enabled){var vt=r.report.vertical;h+='<div style="margin-top:18px"><b>Смена вертикали</b><div class="kv"><span>Тема</span><b>'+esc(vt.from||'—')+' → '+esc(vt.to||'—')+'</b></div>'+(vt.unavailable?'<div class="alert" style="margin-top:12px">ИИ-анализ страницы не ответил — вертикаль не изменена, проверьте текст.</div>':'<div class="kv"><span>Переписано фрагментов</span><b>'+(vt.rewritten||0)+'</b></div><div class="kv"><span>Без изменений</span><b>'+(vt.kept||0)+'</b></div><div class="kv"><span>Отклонено защитой</span><b>'+(vt.rejected||0)+'</b></div><div class="kv"><span>Остаток старой темы</span><b>'+(vt.unresolved||0)+'</b></div>'+(vt.expertSpecialty?'<div class="kv"><span>Эксперт</span><b>'+esc(vt.expertSpecialty)+'</b></div>':''))+'</div>';if(vt.unresolved){h+='<div class="alert" style="margin-top:12px">Остались упоминания старой вертикали — проверьте их в превью.</div>';}}
if(r.report&&r.report.render&&r.report.render.verdict){var rv=r.report.render;if(rv.verdict==='regression'){h+='<div class="alert" style="margin-top:16px">Возможно, где-то поехал элемент — на всякий случай откройте превью и проверьте глазами.</div>';}else if(rv.verdict==='ok'){h+='<div class="alert ok" style="margin-top:16px">Проверили в настоящем браузере — вёрстка и форма на месте.</div>';}}
if(IS_ADAPT&&r.report){var ar=r.report;var at=ar.totals||{};
h+='<div style="margin-top:18px"><b>Что изменилось</b><div class="kv"><span>Изменено фрагментов</span><b>'+(at.changed||0)+' из '+(at.units||0)+'</b></div><div class="kv"><span>Файлов обработано</span><b>'+(at.textFiles||0)+'</b></div><div class="kv"><span>Откатов (защита вёрстки)</span><b>'+(at.filesRolledBack||0)+'</b></div><div class="kv"><span>Картинок изменено</span><b>'+(at.imagesChanged||0)+' из '+(at.imagesTotal||0)+'</b></div></div>';
if(ar.detected){h+='<div style="margin-top:18px"><b>Определено по странице</b><div class="kv"><span>Язык</span><b>'+esc(ar.detected.language||'—')+'</b></div>'+(ar.detected.offerNames&&ar.detected.offerNames.length?'<div class="kv"><span>Оффер</span><b>'+esc(ar.detected.offerNames.join(', '))+'</b></div>':'')+'</div>';}
if(ar.rename){var rn=ar.rename;h+='<div style="margin-top:18px"><b>Название</b><div class="kv"><span>Было → стало</span><b>'+esc((rn.from||[]).join(', ')||'не найдено')+' → '+esc(rn.to)+'</b></div><div class="kv"><span>Фрагментов с новым названием</span><b>'+(rn.units||0)+'</b></div><div class="kv"><span>Старое название осталось</span><b>'+(rn.residue||0)+'</b></div></div>';if(rn.residue){h+='<div class="alert" style="margin-top:12px">Старое название осталось: '+(rn.residueItems||[]).slice(0,5).map(function(x){return '«'+esc(x.found)+'»';}).join(', ')+'. Проверьте эти места в превью.</div>';}}
else if(ar.vertical&&ar.vertical.renamedOffer&&ar.vertical.renamedOffer.hits){h+='<div class="kv"><span>Оффер переименован</span><b>'+esc((ar.vertical.renamedOffer.from||[]).join(', '))+' → '+esc(ar.vertical.renamedOffer.to)+'</b></div>';}
if(ar.imagesSummary){var im=ar.imagesSummary;h+='<div style="margin-top:18px"><b>Картинки</b><div class="kv"><span>Изменено</span><b>'+(im.edited||0)+' из '+(im.total||0)+'</b></div>'+(im.replaced?'<div class="kv"><span>Товар заменён на фото оффера</span><b>'+im.replaced+'</b></div>':'')+'<div class="kv"><span>Оставлено как есть</span><b>'+(im.left||0)+'</b></div></div>';
var qf=(ar.imageQa&&ar.imageQa.failed)||[];if(qf.length){h+='<div class="alert" style="margin-top:12px">Правка не прошла проверку, оставлен оригинал: '+qf.map(function(x){return esc(x.relpath);}).join(', ')+'.</div>';}
var kp=(ar.images||[]).filter(function(i){return i.kind==='left-no-offer-photo'||i.kind==='left-composite-failed'||i.kind==='left-composite-unavailable';});if(kp.length){h+='<div class="alert" style="margin-top:12px">Товар на этих фото остался прежним: '+kp.map(function(i){return esc(i.relpath);}).join(', ')+'. Чтобы заменить его, загрузите «Фото нового оффера» и запустите заново.</div>';}}
else if(ar.imagesEnabled===false){h+='<div class="note" style="margin-top:12px">Картинки не адаптировались.</div>';}
var chg=(ar.images||[]).filter(function(i){return i.changed;});
if(chg.length){h+='<div style="margin-top:18px"><b>Картинки: до / после</b>';chg.forEach(function(i){h+='<div class="imgcmp"><figure><img src="'+i.original+'"><figcaption>до'+(i.subject?' · '+esc(i.subject):'')+'</figcaption></figure><figure><img src="'+i.preview+'"><figcaption>после'+(i.kind==='topic-redrawn'?' · новая вертикаль':((i.kind==='form-package'||i.kind==='form-package-synthesized')?' · новый форм-фактор':(i.kind==='product-replaced'?' · фото оффера':'')))+'</figcaption></figure></div>';});h+='</div>';}
}else if(IS_SHORTEN&&r.report){var sr=r.report;h+='<div style="margin-top:18px"><b>Основной текст</b><div class="kv"><span>Было</span><b>'+(sr.sourceWords||0)+' слов</b></div><div class="kv"><span>Стало</span><b>'+(sr.finalWords||0)+' слов</b></div><div class="kv"><span>Сокращение</span><b>−'+(sr.reductionPercent||0)+'%</b></div><div class="kv"><span>Рабочая цель</span><b>≈'+(sr.effectiveTarget||0)+' слов</b></div></div>';
if(sr.safetyAdjusted){h+='<div class="alert" style="margin-top:12px">Запрошенный объём был ниже безопасного минимума: редактор сохранил больше текста, чтобы не потерять смысл и аргументацию.</div>';}
if(sr.audit){var qa=sr.audit;h+='<div style="margin-top:18px"><b>Независимый смысловой аудит</b><div class="kv"><span>Смысл и факты</span><b>'+(qa.coverageOk&&qa.factualFidelity?'сохранены':'нужна проверка')+'</b></div><div class="kv"><span>Сила аргументации</span><b>'+(qa.persuasionPreserved?'сохранена':'нужна проверка')+'</b></div><div class="kv"><span>Замечаний</span><b>'+((qa.issues&&qa.issues.length)||0)+'</b></div></div>';if(qa.summary){h+='<div class="note">'+esc(russianAuditSummary(qa.summary,qa))+'</div>';}}
var prn=0;(sr.files||[]).forEach(function(f){var p=f.prunedElements||{};Object.keys(p).forEach(function(k){prn+=p[k]||0;});});h+='<div style="margin-top:18px"><b>Защита сайта</b><div class="kv"><span>Фрагментов вне сокращения</span><b>'+(sr.protectedUnits||0)+'</b></div>'+(prn?'<div class="kv"><span>Убрано опустевшей разметки</span><b>'+prn+'</b></div>':'')+'<div class="kv"><span>Откатов файлов</span><b>'+((sr.totals&&sr.totals.filesRolledBack)||0)+'</b></div><div class="kv"><span>Изображений изменено</span><b>0</b></div><div class="kv"><span>Защищённых файлов и картинок сверено</span><b>'+((sr.integrity&&sr.integrity.checked)||0)+'</b></div></div>';
}else{
if(r.report&&r.report.totals){var t=r.report.totals;h+='<div style="margin-top:16px"><div class="kv"><span>Переведено фрагментов</span><b>'+(t.units-(t.missing||0))+' / '+t.units+'</b></div><div class="kv"><span>Откатов (защита вёрстки)</span><b>'+(t.filesRolledBack||0)+'</b></div><div class="kv"><span>Картинок обновлено</span><b>'+(t.imagesChanged||0)+' / '+(t.imagesTotal||0)+'</b></div></div>';}
if(r.report&&r.report.formFactor&&r.report.formFactor.enabled){var ff=r.report.formFactor;h+='<div style="margin-top:18px"><b>Проверка форм-фактора</b><div class="kv"><span>Целевой форм-фактор</span><b>'+esc(ff.target||ff.requested||'—')+'</b></div><div class="kv"><span>Исправлено упоминаний</span><b>'+(ff.corrected||0)+'</b></div><div class="kv"><span>Нерешённых упоминаний</span><b>'+(ff.unresolved||0)+'</b></div><div class="kv"><span>Картинок требуют проверки</span><b>'+(ff.imageUnverified||0)+'</b></div></div>';if(ff.unresolved){h+='<div class="alert" style="margin-top:12px">Остались сомнительные упоминания старого форм-фактора — проверьте их в превью.</div>';}if(ff.imageUnverified){h+='<div class="alert" style="margin-top:12px">На части изображений форм-фактор не удалось подтвердить автоматически — проверьте их в превью.</div>';}if(ff.softResidue){h+='<div class="note" style="margin-top:10px">Упоминаний других форм выпуска (например, сравнение с кремами и гелями): '+ff.softResidue+'. Это не ошибка, но стоит взглянуть.</div>';}}
if(r.report&&r.report.persons&&r.report.persons.length){var pp=r.report.persons;h+='<div style="margin-top:18px"><b>Имена в тексте</b><div class="muted" style="margin:4px 0 8px">Одно имя на человека во всём лендинге; разные люди — разные имена.</div>';pp.slice(0,12).forEach(function(x){h+='<div class="kv"><span>'+esc((x.mentions||[])[0]||'—')+'</span><b>'+esc(x.target||'')+'</b></div>';});if(pp.length>12){h+='<div class="muted">…и ещё '+(pp.length-12)+'</div>';}if(r.report.personFixes&&r.report.personFixes.length){h+='<div class="muted" style="margin-top:6px">Исправлено автоматически: '+r.report.personFixes.length+' (транслитерация или одно имя у разных людей)</div>';}h+='</div>';}
if(r.report&&r.report.images){var imgs=r.report.images.filter(function(i){return i.changed;});if(imgs.length){h+='<div style="margin-top:18px"><b>Картинки: до / после</b>';imgs.forEach(function(i){h+='<div class="imgcmp"><figure><img src="'+i.original+'"><figcaption>до'+(i.kind==='product-replaced'?' · продукт':'')+'</figcaption></figure><figure><img src="'+i.preview+'"><figcaption>после</figcaption></figure></div>';});h+='</div>';}
var kept=r.report.images.filter(function(i){return i.kind==='product-kept'||i.kind==='left-no-offer-photo'||i.kind==='left-composite-failed'||i.kind==='left-composite-unavailable';});if(kept.length){h+='<div class="alert" style="margin-top:16px">Продуктовые фото оставили без изменений ('+kept.map(function(i){return esc(i.relpath);}).join(', ')+'). Чтобы заменить их на реальный товар — загрузите «Фото оффера» и запустите заново.</div>';}}
}
h+='</div>';resEl.innerHTML=h;}
function esc(s){return String(s).replace(/[&<>]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;'}[c];});}
var seenSeq=0,finished=false,reconnecting=false;
var es=new EventSource('/events/'+JOB);
es.onopen=function(){if(reconnecting){reconnecting=false;line({type:'progress',msg:'Связь с сервером восстановлена.'});}};
es.onmessage=function(e){
  var ev=JSON.parse(e.data);
  if(ev.seq){if(ev.seq<=seenSeq)return;seenSeq=ev.seq;}
  if(ev.type==='status'){setStatus(ev.status);}else{line(ev);}
  if(ev.type==='done'&&ev.result){finished=true;setStatus(ev.result.signoff&&ev.result.signoff.verdict==='review'?'review':'done');showResult(ev.result);es.close();}
  if(ev.type==='error'){finished=true;setStatus('error');es.close();}
};
es.onerror=function(){if(!finished&&!reconnecting&&es.readyState===EventSource.CONNECTING){reconnecting=true;line({type:'warn',msg:'Потеряна связь с сервером, переподключаемся…'});}};
</script>`, { home: false, active, newHref, newLabel });
}

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function balanceRows(rows, unit) {
  if (!Array.isArray(rows) || !rows.length) return '';
  return `<div style="margin:0 0 14px">${rows.map(r => `<div class="kv"><span>${esc(r.masked)}</span><b>${
    typeof r.balance === 'number' ? (unit === '$' ? '$' : '') + r.balance.toFixed(2) + (unit === '$' && typeof r.total === 'number' ? ` <span class="muted">из $${r.total.toFixed(2)}</span>` : '') : '—'
  }</b></div>`).join('')}</div>`;
}

function settingsPage(o) {
  o = o || {};
  const msg = o.saved ? `<div class="alert ok" style="margin-bottom:16px">✔ Готово, ключ сохранён.</div>`
    : (o.nokey ? `<div class="alert" style="margin-bottom:16px">Сначала укажите ключ closerouter.dev — без него перевод и сокращение не запустятся.</div>` : '');
  const crRows = Array.isArray(o.closerouterBalances) ? o.closerouterBalances : [];
  const crFunded = crRows.some(r => typeof r.balance === 'number' && r.balance > 0);
  const crBal = balanceRows(crRows, '$') + (crRows.length && !crFunded
    ? `<div class="alert" style="margin:0 0 14px">Кредитов нет ни на одном ключе — тексты обрабатываться не будут. <a href="https://closerouter.dev" target="_blank" rel="noopener">Пополнить</a>.</div>` : '');
  const crCur = o.closerouterMasked
    ? `<div class="note" style="margin:0 0 14px">Сейчас установлен: <b>${esc(o.closerouterMasked)}</b> — введите новый, чтобы заменить. Пустое поле = оставить как есть.</div>`
    : `<div class="note" style="margin:0 0 14px">Ключ ещё не задан.</div>`;
  const kieRows = Array.isArray(o.kieBalances) ? o.kieBalances : [];
  const kieFunded = kieRows.some(r => typeof r.balance === 'number' && r.balance > 0);
  const kieBal = balanceRows(kieRows, '') + (kieRows.length && !kieFunded
    ? `<div class="alert" style="margin:0 0 14px">Кредитов нет ни на одном ключе — картинки редактироваться не будут. <a href="https://kie.ai?ref=f5a044e67d35962c997eed6db4e5aa75" target="_blank" rel="noopener">Пополнить</a>.</div>` : '');
  const kieCur = o.kieMasked
    ? `<div class="note" style="margin:0 0 14px">Сейчас установлен: <b>${esc(o.kieMasked)}</b> — введите новый, чтобы заменить. Пустое поле = оставить как есть.</div>`
    : `<div class="note" style="margin:0 0 14px">Ключ ещё не задан.</div>`;
  return layout('Настройки', `${msg}<form method="post" action="/settings"><div class="card lift" style="max-width:660px">
  <div class="tag" style="margin-bottom:16px">Тексты и анализ</div>
  <h2>Ключ closerouter.dev</h2>
  <div class="note" style="margin:0 0 18px">Через него работают все текстовые модели: перевод, редакторская вычитка, смена вертикали, сокращение, анализ картинок. Получить или пополнить: <a href="https://closerouter.dev" target="_blank" rel="noopener">closerouter.dev</a>.</div>
  ${crBal}
  ${crCur}
  <div class="field"><label>Ключи closerouter.dev (по одному в строке)</label>
    <textarea name="closerouterKey" rows="2" placeholder="closerouter_…" autocomplete="off" spellcheck="false" style="width:100%;font-family:ui-monospace,SFMono-Regular,Menlo,monospace" ${o.closerouterMasked ? '' : 'autofocus'}></textarea>
    <div class="muted" style="margin-top:6px">Можно указать несколько: пока на первом есть кредиты, работает он; когда кончатся — задания уйдут на следующий.</div>
  </div>
</div>
<div class="card lift" style="max-width:660px">
  <div class="tag" style="margin-bottom:16px">Картинки</div>
  <h2>Ключ kie.ai</h2>
  <div class="note" style="margin:0 0 18px">Нужен только для перерисовки баннеров и подмены продукта на фото (GPT Image 2, Grok, Flux). Без него тексты переводятся полностью, картинки остаются как есть. Получить или пополнить: <a href="https://kie.ai?ref=f5a044e67d35962c997eed6db4e5aa75" target="_blank" rel="noopener">kie.ai</a> → API Keys.</div>
  ${kieBal}
  ${kieCur}
  <div class="field"><label>Ключи kie.ai (по одному в строке)</label>
    <textarea name="kieKey" rows="2" placeholder="вставьте ключ" autocomplete="off" spellcheck="false" style="width:100%;font-family:ui-monospace,SFMono-Regular,Menlo,monospace"></textarea>
  </div>
  <button class="btn big" type="submit">Сохранить</button>
</div></form>`);
}

module.exports = { layout, loginPage, uploadPage, shortenPage, adaptPage, jobPage, settingsPage, formFactorField, verticalSection };
