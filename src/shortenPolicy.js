'use strict';

const PLACEHOLDER_RE = /(?:\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|\$\{[^}]*\}|<%[\s\S]*?%>|\[\[[^\]]+\]\]|%%?[A-Za-z_][A-Za-z0-9_]*%%?|__[A-Z][A-Z0-9_]*__)/g;
const URL_RE = /(?:https?:\/\/|ftp:\/\/|www\.)[^\s<>"']+/gi;
const MARKUP_RE = /<\s*\/?\s*(?:[a-z][\w:-]*|!doctype)\b[^>]*>/i;
const NUMBER_RE = /[+-]?\d+(?:[.,:/-]\d+)*(?:\s?[%‰])?/g;

const PROTECTED_TAGS = new Set([
  'button', 'input', 'select', 'option', 'textarea', 'label',
]);

const PROTECTED_SCOPE_RE = new RegExp(
  String.raw`(?:^|[>.\s#_:-])(?:` +
  [
    'nav', 'navbar', 'navigation', 'menu', 'breadcrumb',
    'form', 'order-form', 'orderform', 'checkout', 'lead-form',
    'footer', 'cookie', 'consent', 'privacy', 'policy', 'legal', 'terms',
    'price', 'pricing', 'discount', 'sale', 'timer', 'countdown', 'stock',
    'quantity', 'qty', 'counter', 'copyright',
    'btn', 'button', 'cta', 'submit',
    'validation', 'error', 'success', 'system',
    'modal', 'popup',
  ].join('|') +
  String.raw`)(?:$|[>.\s#_:-])`,
  'i',
);

const UI_CONTEXT_RE = /^(?:button|input|select|option|textarea|label)(?:\[|$)/i;

// Fragments whose removal breaks the landing's opening framing: hero/header
// copy, headlines, pull-quotes, captions, leads. They MAY be rewritten shorter,
// but must never be omitted entirely (the 2026-08-05 regression cut the whole
// header because the budget allocator gave the small header section ~0 words).
// Note: h1-h6 are already allowOmit:false in classifyUnit; this extends the
// same protection to scopes that carry the meaning but aren't a heading tag.
const NO_OMIT_SCOPE_RE = new RegExp(
  String.raw`(?:^|[>.#_:-])(?:` +
  [
    'header', 'hero', 'masthead', 'top', 'banner', 'slider', 'carousel',
    'title', 'headline', 'heading', 'subtitle', 'tagline', 'slogan',
    'quote', 'blockquote', 'testimonial', 'lead', 'intro', 'byline',
    'first-paragraph', 'top-block', 'top_block',
  ].join('|') +
  String.raw`)(?:$|[>.#_:-])`,
  'i',
);

// Scope tokens that mark a fragment as part of the "cold open": these are the
// first thing a visitor reads. Omitting them destroys the sales narrative even
// if word count drops. (Also: `footer` is already in PROTECTED_SCOPE_RE.)
function scopeIsStructuralCritical(unit) {
  return NO_OMIT_SCOPE_RE.test(String(unit.scope || ''));
}

// A table is a grid: the meaning of a cell lives in its position, not in the
// sentence. Emptying one cell leaves the row still standing with a number and
// no label — which is exactly what a results table looked like after the
// 2026-08-20 run ("Tendinit, Bursit" gone, "97,0" kept). Cells may be rewritten
// shorter; dropping content is a decision about the whole ROW, made structurally.
const GRID_CTX_RE = /^(?:td|th)(?:\[|$)/i;
const GRID_SCOPE_RE = /(?:^|>)(?:table|thead|tbody|tfoot|tr)(?:[.#>[]|$)/i;
function isGridUnit(unit) {
  const u = unit || {};
  return GRID_CTX_RE.test(String(u.ctx || '')) || GRID_SCOPE_RE.test(String(u.scope || ''));
}

// Human-readable structural role handed to the editor model. Without it the
// model sees a bare sentence and cannot tell a table cell from a paragraph.
function structuralRole(unit) {
  const u = unit || {};
  const ctx = String(u.ctx || '').toLowerCase();
  const tag = (ctx.match(/^([a-z0-9-]+)/i) || [])[1] || '';
  if (isGridUnit(u)) return 'table-cell';
  if (tag === 'li') return 'list-item';
  if (/^h[1-6]$/.test(tag)) return 'heading';
  if (tag === 'blockquote' || /quote|testimonial/i.test(String(u.scope || ''))) return 'quote';
  if (tag === 'figcaption' || /caption/i.test(String(u.scope || ''))) return 'caption';
  if (u.kind === 'attr') return 'attribute';
  if (u.kind === 'js' || u.kind === 'json') return 'script-string';
  return 'paragraph';
}
const PRICE_ONLY_RE = /^\s*(?:от\s+|from\s+)?(?:[$€£¥₽₴₸₺₾₹₫₦₱]\s*)?\d[\d\s.,]*(?:\s*(?:[$€£¥₽₴₸₺₾₹₫₦₱]|USD|EUR|RUB|UAH|KZT|UZS|TRY|PLN|RON|BGN|GEL|AMD|AZN|MDL|KGS|TJS|сом|сум|руб(?:\.|лей)?))?\s*$/iu;
const DISCOUNT_WORD = String.raw`(?:скидк\p{L}*|discount\p{L}*|descuento\p{L}*|desconto\p{L}*|rabatt\p{L}*|sconto\p{L}*|rabat\p{L}*|reducere\p{L}*|indirim\p{L}*|chegirma\p{L}*|жеңілдік\p{L}*|знижк\p{L}*)`;
const DISCOUNT_RE = new RegExp(`(?:${DISCOUNT_WORD}.{0,24}\\d[\\d.,]*\\s?%|\\d[\\d.,]*\\s?%.{0,24}${DISCOUNT_WORD})`, 'iu');
const PRICE_WORD = String.raw`(?<!\p{L})(?:цена|цены|цену|цене|ценой|ценам|ценами|ценах|стоимост\p{L}*|price\p{L}*|precio\p{L}*|preço\p{L}*|preis\p{L}*|prezzo\p{L}*|cena|ceny|cenę|cenie|preț\p{L}*|fiyat\p{L}*|narx\p{L}*|баға\p{L}*)(?!\p{L})`;
const PRICE_LABEL_RE = new RegExp(`(?:${PRICE_WORD}.{0,32}\\d|\\d.{0,20}${PRICE_WORD})`, 'iu');
const STOCK_RE = /(?:остал\p{L}*|в\s+наличи\p{L}*|left\s+in\s+stock|remaining|stock\s+left|quedan|restano|pozosta\p{L}*|kaldı|qoldi|қалды).{0,24}\d|\d.{0,24}(?:упаков\p{L}*|pack\p{L}*|sztuk\p{L}*|adet\p{L}*)/iu;
const TIME_WORD_RE = /(?:до\s+конца|остал\p{L}*|remaining|left|expires?|termina|rimangono|pozosta\p{L}*|kaldı|qoldi).{0,28}\d.{0,18}(?:секунд\p{L}*|минут\p{L}*|час\p{L}*|seconds?|minutes?|hours?|minuti|dakika)/iu;
const TIMER_RE = /^(?:\D{0,24})?\d{1,2}\s*:\s*\d{2}(?:\s*:\s*\d{2})?(?:\D{0,20})?$/u;

function stripPlaceholders(text) {
  return String(text == null ? '' : text).replace(PLACEHOLDER_RE, ' ');
}

function countWords(text) {
  const clean = stripPlaceholders(text).replace(URL_RE, ' ');
  if (!clean.trim()) return 0;

  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
    let count = 0;
    for (const part of segmenter.segment(clean)) if (part.isWordLike) count++;
    return count;
  }

  const words = clean.match(/[\p{L}\p{N}]+(?:['’ʼ-][\p{L}\p{N}]+)*/gu);
  return words ? words.length : 0;
}

function resolveWordTarget(params, sourceWords, plannerMinimum) {
  const source = Math.max(0, Math.round(Number(sourceWords) || 0));
  const mode = params && params.shortenMode === 'percent' ? 'percent' : 'target';
  const rawTarget = mode === 'percent'
    ? Math.round(source * (1 - Math.max(0, Math.min(100, Number(params.reductionPercent) || 0)) / 100))
    : Math.round(Number(params && params.targetWords) || source);
  const requestedTarget = Math.max(0, Math.min(source, rawTarget));
  const safeMinimum = Math.max(0, Math.min(source, Math.round(Number(plannerMinimum) || 0)));
  const effectiveTarget = Math.min(source, Math.max(requestedTarget, safeMinimum));
  const tolerance = Math.max(10, effectiveTarget * 0.05);

  return {
    mode,
    sourceWords: source,
    requestedTarget,
    effectiveTarget,
    lower: Math.max(0, Math.floor(effectiveTarget - tolerance)),
    upper: Math.ceil(effectiveTarget + tolerance),
    adjustedForSafety: effectiveTarget > requestedTarget,
  };
}

// Reviews and comments. A review may be shortened, never emptied: an emptied
// body left an avatar, a name and a date saying nothing, and a dropped name
// left an anonymous review (job 36Xu-ZTVXncX, 2026-09-23).
const REVIEW_SCOPE_RE = /(?:^|[>.#_-])(?:comments?|coments?|commentary|reviews?|otz[iy]vy?|otz[iy]v\w*|testimonials?|feedbacks?|repl(?:y|ies)|fb-comments?|comentarios?|komentarz\w*|kommentar\w*|recenz\w*|opinie|opinions?|vélemény\w*|hozzászólás\w*)(?=$|[>.#_-])/i;
// The element that carries a person's name in a review or a byline.
const NAME_ELEMENT_RE = /(?:^|[.#_-])(?:name|names|author|autor|avtor|user|username|nick|nickname|signature|fio|ime|imya|nombre|nome|nev|név)(?=$|[.#_>-])/i;
const NAME_TEXT_RE = /^(?:[\p{Lu}][\p{L}\p{M}'’-]*\.?)(?:\s+[\p{Lu}][\p{L}\p{M}'’-]*\.?){0,3}\s*,?$/u;

// "Georgina Balla", "Anna K.", "Dr. Kowalski" — a signature, not copy.
function isPersonNameUnit(unit) {
  const text = String(unit && unit.text || '').trim();
  if (!text || countWords(text) > 5 || /\d/.test(text)) return false;
  if (!NAME_TEXT_RE.test(text)) return false;
  const parts = String(unit.scope || '').split('>');
  const near = parts.slice(-2).join('>');   // <h3> inside div.author counts
  return NAME_ELEMENT_RE.test(near) || REVIEW_SCOPE_RE.test(String(unit.scope || ''));
}

// A script string that is a LIST of short items — month or weekday names,
// cities for a "someone just ordered" popup — is data the page code splits
// and indexes, not copy. Shortening "Januari, Februari, Maret, …" (a real
// archive, 309) would shift every date the page prints.
function isDataList(text) {
  const items = String(text || '').split(/\s*[,;|]\s*/).map(item => item.trim()).filter(Boolean);
  if (items.length < 5) return false;
  return items.every(item => item.split(/\s+/).length <= 2 && !/[.!?:]/.test(item));
}

function scopeHas(scope, token) {
  return new RegExp(`(?:^|[>.#_-])${token}(?:$|[>.#_-])`, 'i').test(scope || '');
}

function classifyUnit(unit) {
  const u = unit || {};
  const text = String(u.text || '');
  const ctx = String(u.ctx || '').toLowerCase();
  const scope = String(u.scope || '');
  const semanticScope = `${scope}>${ctx}`;
  const tag = (ctx.match(/^([a-z0-9-]+)/i) || [])[1] || '';

  if (u.protected || UI_CONTEXT_RE.test(ctx) || PROTECTED_TAGS.has(tag)) {
    return { action: 'protected', countInBudget: false, allowOmit: false, reason: 'ui-control' };
  }
  if (scopeHas(scope, 'nav') || ctx === 'a' || PROTECTED_SCOPE_RE.test(semanticScope)) {
    return { action: 'protected', countInBudget: false, allowOmit: false, reason: 'protected-scope' };
  }
  if (PRICE_ONLY_RE.test(text) || PRICE_LABEL_RE.test(text) || DISCOUNT_RE.test(text)
      || STOCK_RE.test(text) || TIME_WORD_RE.test(text) || TIMER_RE.test(text)) {
    return { action: 'protected', countInBudget: false, allowOmit: false, reason: 'commercial-ui-value' };
  }
  if (scopeIsStructuralCritical(unit)) {
    return { action: 'rewrite', countInBudget: true, allowOmit: false, reason: 'structural-critical' };
  }
  if (u.kind === 'text' && isGridUnit(u)) {
    return {
      action: 'rewrite',
      countInBudget: true,
      allowOmit: false,
      reason: 'table-cell',
      words: countWords(text),
    };
  }

  if (u.kind === 'js' || u.kind === 'json') {
    const words = countWords(text);
    if (isDataList(text)) {
      return { action: 'protected', countInBudget: false, allowOmit: false, reason: 'script-data-list' };
    }
    if (words >= 12) {
      return {
        action: 'rewrite',
        countInBudget: true,
        allowOmit: false,
        reason: 'structured-main-copy',
        words,
      };
    }
    return { action: 'protected', countInBudget: false, allowOmit: false, reason: 'structured-ui-or-short-copy' };
  }
  if (u.kind !== 'text') {
    return { action: 'protected', countInBudget: false, allowOmit: false, reason: 'non-text-unit' };
  }

  const words = countWords(text);
  if (words >= 2 && isPersonNameUnit(u)) {
    return { action: 'protected', countInBudget: false, allowOmit: false, reason: 'person-name' };
  }
  // The same short label printed more than once ("User is typing…" in a chat
  // widget, a repeated badge) is interface, and scripts often toggle it: the
  // shortener removed both copies of Bulgarian "Потребител пише съобщение".
  if (Number(u.repeats) >= 2 && words <= 5) {
    return { action: 'protected', countInBudget: false, allowOmit: false, reason: 'repeated-label' };
  }
  if (/^h[1-6]$/i.test(tag) && words >= 1) {
    return {
      action: 'rewrite',
      countInBudget: true,
      allowOmit: false,
      reason: 'persuasive-heading',
      words,
    };
  }
  if (words < 2) {
    return { action: 'protected', countInBudget: false, allowOmit: false, reason: 'too-short-or-label' };
  }
  if (REVIEW_SCOPE_RE.test(scope)) {
    return { action: 'rewrite', countInBudget: true, allowOmit: false, reason: 'review-body', words };
  }

  return {
    action: 'rewrite',
    countInBudget: true,
    allowOmit: true,
    reason: 'main-copy',
    words,
  };
}

// The copy speaks in its own voice. A shortening that narrates it from outside
// ("according to the text…", Hungarian "A szöveg szerint…") or disclaims it
// ("allegedly") turns a sales page into a sceptic's summary — nine fragments
// of job 36Xu-ZTVXncX came back that way. Only rejected when the SOURCE did
// not already say it.
const META_NARRATION_RE = new RegExp([
  String.raw`\baccording to (?:the|this) (?:text|page|article|site|author|landing)\b`,
  String.raw`\bthe (?:text|page|article|author) (?:says|claims|states|suggests|reports)\b`,
  String.raw`\b(?:allegedly|reportedly|purportedly|supposedly)\b`,
  String.raw`(?<!\p{L})(?:a szöveg|a cikk|az oldal|a szerző) (?:szerint|állítja|állítása|azt állítja)`,
  String.raw`(?<!\p{L})állítása szerint`,
  String.raw`(?<!\p{L})(?:по словам (?:текста|автора|статьи)|согласно тексту|в тексте (?:утверждается|говорится)|текст утверждает|как утверждается|якобы)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:за текстом|у тексті стверджується|нібито)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:według (?:tekstu|artykułu|autora)|tekst (?:twierdzi|mówi)|rzekomo)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:potrivit textului|conform textului|textul (?:afirmă|susține)|chipurile)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:según el (?:texto|artículo)|el texto (?:afirma|dice|sostiene)|supuestamente)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:secondo il testo|il testo (?:afferma|sostiene)|presumibilmente)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:segundo o texto|de acordo com o texto|o texto (?:afirma|diz)|supostamente)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:selon le texte|le texte (?:affirme|dit)|prétendument)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:laut (?:dem )?text|der text (?:behauptet|sagt)|angeblich)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:според текста|текстът твърди|твърди се)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:podle textu|podľa textu|text tvrdí|údajně|údajne)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:metne göre|metin (?:iddia ediyor|diyor)|iddiaya göre|güya)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:матнга кўра|матнда айтилишича|гўёки|matnga ko['ʻ‘’]ra)(?!\p{L})`,
].join('|'), 'iu');

// The shortener never translates. A Spanish sidebar left on a Bulgarian page
// came back half Bulgarian, half Spanish. Scripts are cheap to compare: a
// rewrite may not bring in a script its source hardly used (the product name
// and a few letters of noise aside).
const SCRIPT_RES = {
  latin: /[A-Za-z\u00C0-\u024F]/g,
  cyrillic: /[\u0400-\u04FF]/g,
  greek: /[\u0370-\u03FF]/g,
  arabic: /[\u0600-\u06FF]/g,
  hebrew: /[\u0590-\u05FF]/g,
  georgian: /[\u10A0-\u10FF]/g,
  armenian: /[\u0530-\u058F]/g,
  devanagari: /[\u0900-\u097F]/g,
  thai: /[\u0E00-\u0E7F]/g,
  cjk: /[\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/g,
};
function scriptShares(text) {
  // Capitalised words (brands, names: "Adenofrin" in Bulgarian copy) and words
  // with digits are not the language of the sentence.
  const body = String(text || '').split(/\s+/).filter(word => !/^[^\p{L}]*\p{Lu}/u.test(word) && !/\d/.test(word)).join(' ');
  const counts = {};
  let total = 0;
  for (const [name, re] of Object.entries(SCRIPT_RES)) {
    const n = (body.match(re) || []).length;
    counts[name] = n;
    total += n;
  }
  const shares = {};
  for (const [name, n] of Object.entries(counts)) shares[name] = total ? n / total : 0;
  return { shares, total };
}
function changesLanguage(original, output) {
  const a = scriptShares(original);
  const b = scriptShares(output);
  if (a.total < 8 || b.total < 8) return false;
  return Object.keys(SCRIPT_RES).some(name => b.shares[name] >= 0.2 && a.shares[name] < 0.05);
}

// A sentence that started with a capital must still start with one: the
// Bulgarian "– Доколкото ни е известно, е изчезнал…" came back as
// "изчезна от аптеките…", subject cut off mid-sentence.
function firstLetter(text) {
  const m = String(text || '').match(/\p{L}/u);
  return m ? m[0] : '';
}
function startsBroken(original, output) {
  const a = firstLetter(original);
  const b = firstLetter(output);
  if (!a || !b) return false;
  const cased = (ch) => ch.toLowerCase() !== ch.toUpperCase();
  if (!cased(a) || !cased(b)) return false;
  return a === a.toUpperCase() && b === b.toLowerCase();
}

// A shortening keeps the claim's certainty. GPT-6 Astra kept turning "returns"
// into "may return" on health copy. A rewrite that adds a hedge word the
// source did not have is rejected; the fragment keeps its previous text.
const HEDGE_WORDS_RE = new RegExp('(?<!\\p{L})(?:' + [
  'may', 'might', 'can', 'could', 'possibly', 'perhaps', 'potentially',
  'может', 'могут', 'можно', 'возможно', 'способн\\p{L}*',
  'може', 'можуть', 'можливо',
  'może', 'mogą', 'możliwe', 'prawdopodobnie',
  'poate', 'pot', 'posibil',
  'puede', 'pueden', 'podría', 'posiblemente',
  'può', 'possono', 'potrebbe', 'forse',
  'pode', 'podem', 'poderia', 'possivelmente',
  'peut', 'peuvent', 'pourrait', 'peut-être',
  'kann', 'können', 'könnte', 'möglicherweise', 'eventuell',
  'могат', 'би могъл', 'вероятно',
  'může', 'mohou', 'mohl', 'možná', 'môže', 'môžu',
  'olabilir', 'belki',
  'мумкин', 'mumkin', 'эҳтимол', 'ehtimol',
  'lehet', 'talán', 'esetleg', 'képes', 'képesek',
  // "Up to" softens a stated result into a ceiling: "10 évvel fiatalodik"
  // became "akár 10 évvel fiatalodik" in the expert's quote (job irj3_EDrZOEi).
  'akár', 'up to', 'вплоть до',
].join('|') + ')(?!\\p{L})', 'giu');
function countHedges(text) {
  return (String(text || '').match(HEDGE_WORDS_RE) || []).length;
}
// Hungarian glues the hedge onto the verb: "visszatér" -> "visszatérhet".
const HU_POTENTIAL_RE = /(\p{L}{4,}?)(?:hat|het)(?:ja|i|nak|nek|ik|unk|ünk|tok|tek|om|em)?(?!\p{L})/giu;
function addsHungarianPotential(original, output) {
  const src = String(original || '').toLowerCase();
  for (const match of String(output || '').toLowerCase().matchAll(HU_POTENTIAL_RE)) {
    const stem = match[1];
    if (!new RegExp(`(?<!\\p{L})${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').test(src)) continue;
    if (new RegExp(`(?<!\\p{L})${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:hat|het)`, 'u').test(src)) continue;
    return true;
  }
  return false;
}
function hungarianPotentials(text) {
  return (String(text || '').match(HU_POTENTIAL_RE) || []).length;
}
function addsHedge(original, output) {
  // "képes helyettesíteni" (is able to replace) and "helyettesíthet" (can
  // replace) carry the same certainty, so modal words and -hat/-het forms are
  // counted together; only a net gain of hedges is a softened claim.
  const before = countHedges(original) + hungarianPotentials(original);
  const after = countHedges(output) + hungarianPotentials(output);
  return after > before && (countHedges(output) > countHedges(original) || addsHungarianPotential(original, output));
}

function narratesFromOutside(original, output) {
  return META_NARRATION_RE.test(String(output || '')) && !META_NARRATION_RE.test(String(original || ''));
}

// A rewrite must shorten ITS OWN fragment. When the text of a unit is really
// its neighbour's ("Most pedig a költségekről…" became the next paragraph, and
// every following slot shifted by one), the page reads in the wrong order and
// the heading/label elements carry the wrong copy.
function contentStems(text) {
  return new Set((String(text || '').toLowerCase().match(/\p{L}{4,}/gu) || []).map(word => word.slice(0, 5)));
}
function stemOverlap(a, b) {
  if (!a.size) return 0;
  let hits = 0;
  for (const stem of a) if (b.has(stem)) hits++;
  return hits / a.size;
}
// `unit.ownTexts` / `neighbour.texts` carry every version of a fragment the
// check should know (the original and the current shortened one).
function textsOf(item) {
  if (!item) return [];
  const list = Array.isArray(item.texts) ? item.texts : [item.text];
  return list.filter(text => typeof text === 'string' && text.trim());
}
function movedFromNeighbour(unit, output, neighbours) {
  const out = contentStems(output);
  if (out.size < 4) return false;
  const ownTexts = [...textsOf(unit), ...(Array.isArray(unit && unit.ownTexts) ? unit.ownTexts : [])];
  const own = Math.max(0, ...ownTexts.map(text => stemOverlap(out, contentStems(text))));
  const borrowed = Math.max(0, ...(neighbours || []).filter(Boolean)
    .flatMap(n => textsOf(n).map(text => stemOverlap(out, contentStems(text)))));
  return own < 0.25 && borrowed >= 0.5;
}

// Shortening never grows a fragment: a one-word heading "Hozzászólások"
// came back as a ten-word disclaimer ("…not clinical evidence and no
// guarantee of results"), and the same disclaimer was pushed into a
// customer's review (job SVvkiG1ZLBS6, GPT-6 Astra).
function grewTooMuch(original, output, mergedWords = 0) {
  const before = countWords(original) + (Number(mergedWords) || 0);
  const after = countWords(output);
  return after > Math.max(Math.ceil(before * 1.25), before + 3);
}
const DISCLAIMER_RE = new RegExp([
  String.raw`\bnot (?:a )?(?:clinical|medical|scientific) (?:evidence|proof|advice)\b`,
  String.raw`\b(?:results?|effects?) (?:may|can|could) vary\b`,
  String.raw`\bno guarantee\b|\bnot guaranteed\b|\bdoes not guarantee\b`,
  String.raw`\bindividual (?:customer )?(?:reports|experiences|testimonials|results)\b`,
  String.raw`\bconsult (?:your|a) (?:doctor|physician)\b`,
  String.raw`(?<!\p{L})(?:nem klinikai|nem garantál\p{L}*|egyéni (?:vásárlói )?beszámol\p{L}*|eredménygarancia)`,
  String.raw`(?<!\p{L})(?:не (?:является|являются) (?:клиническ|медицинск)\p{L}*|не гарантиру\p{L}*|результаты могут отличаться|индивидуальн\p{L}* (?:отзыв|опыт)\p{L}*|проконсультируйтесь с врачом)`,
  String.raw`(?<!\p{L})(?:nie (?:stanowi|jest) (?:dowod|porad)\p{L}*|nie gwarantuj\p{L}*|wyniki mogą się różnić)`,
  String.raw`(?<!\p{L})(?:nu (?:constituie|reprezintă) (?:dovad|sfat)\p{L}*|nu garantă\p{L}*|rezultatele pot varia)`,
  String.raw`(?<!\p{L})(?:no (?:constituye|es) (?:evidencia|prueba|consejo)\p{L}*|no garantiza\p{L}*|los resultados pueden variar)`,
  String.raw`(?<!\p{L})(?:non (?:costituisce|è) (?:prova|evidenza|consiglio)\p{L}*|non garantisc\p{L}*|i risultati possono variare)`,
  String.raw`(?<!\p{L})(?:ne (?:constitue|sont) pas (?:une )?(?:preuve|avis)\p{L}*|ne garanti\p{L}*|les résultats peuvent varier)`,
  String.raw`(?<!\p{L})(?:keine (?:klinischen|medizinischen) (?:belege|beweise)|keine garantie|ergebnisse können variieren)`,
  String.raw`(?<!\p{L})(?:не (?:е|са) (?:клинично|медицинско) доказател\p{L}*|не гарантира\p{L}*|резултатите може да варират)`,
  String.raw`(?<!\p{L})(?:клиник\p{L}* далил эмас|кафолат бермайди|натижалар фарқ қилиши мумкин)`,
].join('|'), 'iu');
function addsDisclaimer(original, output) {
  return DISCLAIMER_RE.test(String(output || '')) && !DISCLAIMER_RE.test(String(original || ''));
}

function normalizedMatches(text, re) {
  const source = re === NUMBER_RE ? numberText(text) : String(text || '');
  const matches = source.match(re) || [];
  return matches.map((value) => value.trim());
}

// Typography is not a number change: "10–15" is "10-15", "12 000" is "12000".
// Without this every range an editor set with an en dash was rejected as a
// lost number.
function numberText(text) {
  return String(text || '')
    .replace(/(\d)\s*[\u2010-\u2015\u2212]\s*(?=\d)/g, '$1-')
    .replace(/(\d)[ \u00A0\u2009\u202F](?=\d{3}(?!\d))/g, '$1');
}

// A rewrite the gate rejected leaves the fragment's previous, valid text on the
// page: nothing for the buyer to check. Only a file rolled back as a whole
// (its shortening never happened) is a result that needs a human look.
function blockingFailures(failures) {
  return (Array.isArray(failures) ? failures : []).filter(failure => {
    const reasons = failure && Array.isArray(failure.reasons) ? failure.reasons : [];
    return reasons.includes('file-safety-gate');
  });
}

function sameMultiset(a, b) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function validateRewrite(unit, candidate) {
  const c = candidate || {};
  const action = String(c.action || '').toLowerCase();
  const classification = classifyUnit(unit);
  const reasons = [];

  if (!['rewrite', 'keep', 'omit'].includes(action)) reasons.push('invalid-action');
  if (classification.action === 'protected') {
    if (action !== 'keep' || (c.text != null && String(c.text) !== String(unit && unit.text || ''))) {
      reasons.push('protected-unit');
    }
    return { ok: reasons.length === 0, reasons };
  }

  if (action === 'omit') {
    if (!classification.allowOmit) reasons.push('omit-not-allowed');
    const original = String(unit && unit.text || '');
    if (normalizedMatches(original, PLACEHOLDER_RE).length) reasons.push('protected-placeholders');
    if (normalizedMatches(original, URL_RE).length) reasons.push('protected-urls');
    if (normalizedMatches(original, NUMBER_RE).length) reasons.push('protected-numbers');
    if (c.text != null && String(c.text).trim()) reasons.push('omit-must-be-empty');
    return { ok: reasons.length === 0, reasons };
  }

  if (action === 'keep') {
    if (c.text != null && String(c.text) !== String(unit && unit.text || '')) reasons.push('keep-changed-text');
    return { ok: reasons.length === 0, reasons };
  }

  const original = String(unit && unit.text || '');
  const output = String(c.text == null ? '' : c.text);
  if (!output.trim()) reasons.push('empty-rewrite');
  if (MARKUP_RE.test(output)) reasons.push('markup');
  if (!sameMultiset(normalizedMatches(original, PLACEHOLDER_RE), normalizedMatches(output, PLACEHOLDER_RE))) {
    reasons.push('protected-placeholders');
  }
  if (!sameMultiset(normalizedMatches(original, URL_RE), normalizedMatches(output, URL_RE))) {
    reasons.push('protected-urls');
  }
  if (!sameMultiset(normalizedMatches(original, NUMBER_RE), normalizedMatches(output, NUMBER_RE))) {
    reasons.push('protected-numbers');
  }
  if (narratesFromOutside(original, output)) reasons.push('meta-narration');
  if (changesLanguage(original, output)) reasons.push('language-changed');
  if (startsBroken(original, output)) reasons.push('broken-start');
  if (addsDisclaimer(original, output)) reasons.push('added-disclaimer');
  if (addsHedge(original, output)) reasons.push('added-hedge');

  return { ok: reasons.length === 0, reasons };
}

function evaluateSignoff(input) {
  const v = input || {};
  const reasons = [];
  const stages = v.stages || {};
  for (const stage of ['planner', 'writer', 'auditor']) {
    if (stages[stage] !== true) reasons.push(`stage-${stage}-incomplete`);
  }
  if (blockingFailures(v.validationFailures).length) reasons.push('unsafe-rewrites');
  // An audit that never came back is already reported as
  // `stage-auditor-incomplete`; calling it "found problems" on top of that told
  // the buyer to hunt for issues the report does not list.
  const auditRan = stages.auditor === true;
  if (auditRan && (!v.audit
      || v.audit.verdict !== 'ok'
      || v.audit.coverageOk !== true
      || v.audit.coreMessagePreserved !== true
      || v.audit.persuasionPreserved !== true
      || v.audit.factualFidelity !== true)) reasons.push('audit-review');
  if (!v.render || v.render.verdict !== 'ok') reasons.push('render-review');
  if (v.target && Number(v.finalWords) > Number(v.target.upper)) reasons.push('over-target');

  const verdict = reasons.length ? 'review' : 'ok';
  const reasonLabels = {
    'stage-planner-incomplete': 'смысловой план получен не полностью',
    'stage-writer-incomplete': 'редактор не завершил все безопасные правки',
    'stage-auditor-incomplete': 'независимая проверка смысла не завершилась — сверьте текст сами',
    'unsafe-rewrites': 'правки файла отменены защитой — он оставлен без сокращения',
    'audit-review': 'аудит обнаружил смысловые замечания',
    'render-review': 'проверка сайта в браузере не пройдена',
    'over-target': 'итоговый объём выше целевого диапазона',
  };
  return {
    verdict,
    reasons,
    message: verdict === 'ok'
      ? 'Текст сокращён, смысл и структура прошли независимую проверку.'
      : 'Архив собран, но перед запуском нужна ручная проверка: '
        + reasons.map(reason => reasonLabels[reason] || 'непройденная проверка').join('; ')
        + '.',
  };
}

function allocateSectionBudgets(sections, targetWords) {
  const priorityWeight = { high: 1.6, medium: 1, low: 0.45 };
  const normalized = (sections || []).map((section, index) => {
    const sourceWords = Math.max(0, Math.round(Number(section.sourceWords) || 0));
    const minimumWords = Math.min(sourceWords, Math.max(0, Math.round(Number(section.minimumWords) || 0)));
    const priority = ['high', 'medium', 'low'].includes(section.priority) ? section.priority : 'medium';
    return {
      sectionId: String(section.sectionId || `section-${index}`),
      sourceWords,
      minimumWords,
      priority,
      budget: minimumWords,
    };
  });
  const sourceTotal = normalized.reduce((sum, section) => sum + section.sourceWords, 0);
  const minimumTotal = normalized.reduce((sum, section) => sum + section.minimumWords, 0);
  const goal = Math.min(sourceTotal, Math.max(minimumTotal, Math.round(Number(targetWords) || 0)));
  let remaining = goal - minimumTotal;

  while (remaining > 0) {
    const active = normalized.filter(section => section.budget < section.sourceWords);
    if (!active.length) break;
    const weighted = active.map(section => ({
      section,
      weight: Math.max(1, section.sourceWords - section.budget) * priorityWeight[section.priority],
    }));
    const totalWeight = weighted.reduce((sum, item) => sum + item.weight, 0);
    let allocated = 0;
    for (const item of weighted) {
      const capacity = item.section.sourceWords - item.section.budget;
      const share = Math.min(capacity, Math.floor(remaining * item.weight / totalWeight));
      if (share > 0) {
        item.section.budget += share;
        allocated += share;
      }
    }
    remaining -= allocated;
    if (remaining <= 0) break;

    // Fractional remainders can round every share to zero. Give one word to the
    // section with the strongest weighted need, then recalculate.
    weighted.sort((a, b) => b.weight - a.weight);
    const next = weighted.find(item => item.section.budget < item.section.sourceWords);
    if (!next) break;
    next.section.budget++;
    remaining--;
  }

  const budgets = {};
  for (const section of normalized) budgets[section.sectionId] = section.budget;
  return {
    budgets,
    total: normalized.reduce((sum, section) => sum + section.budget, 0),
    requested: Math.round(Number(targetWords) || 0),
    sourceTotal,
    minimumTotal,
    adjustedForMinimum: goal > Math.round(Number(targetWords) || 0),
  };
}

// options.neighboursOf(gid) -> { own: [original text], neighbours: [{ gid, texts, omitted }] }
// from the whole page; without it the neighbours are looked up in `units`.
function applyValidatedRewrites(units, rewriteItems, options = {}) {
  const source = new Map((units || []).map(unit => [String(unit.gid || unit.id || ''), unit]));
  const supplied = new Map();
  const failures = [];
  for (const item of rewriteItems || []) {
    const id = String(item && item.id || '');
    if (!source.has(id)) {
      failures.push({ id, reasons: ['unknown-id'] });
      continue;
    }
    if (supplied.has(id)) {
      failures.push({ id, reasons: ['duplicate-result'] });
      continue;
    }
    supplied.set(id, item);
  }

  const translations = {};
  const candidateUnits = [];
  const stats = { rewritten: 0, kept: 0, omitted: 0, rejected: 0, missing: 0 };
  const ordered = [...source.values()];
  // A neighbour whose own result is "omit" was MERGED into this unit, which is
  // allowed; one that still carries its text means the copy was shifted.
  const omittedNow = (gid) => {
    const item = supplied.get(String(gid || ''));
    return !!(item && item.action === 'omit');
  };
  const neighboursOf = (index) => {
    const unit = ordered[index];
    if (typeof options.neighboursOf === 'function') {
      const page = options.neighboursOf(String(unit.gid || unit.id || '')) || {};
      return {
        own: page.own || [],
        list: (page.neighbours || []).filter(n => n && !n.omitted && !omittedNow(n.gid)),
      };
    }
    const usable = (other) => {
      if (!other || other.sectionId !== unit.sectionId) return null;
      return omittedNow(other.gid || other.id) ? null : other;
    };
    return { own: [], list: [usable(ordered[index - 1]), usable(ordered[index + 1])] };
  };
  let position = -1;
  for (const [id, unit] of source) {
    position++;
    const item = supplied.get(id);
    if (!item) {
      translations[id] = String(unit.text || '');
      failures.push({ id, reasons: ['missing-result'] });
      stats.missing++;
    } else {
      // Models occasionally emit a valid shorter text but label it as "keep".
      // The action is metadata; the candidate text still passes every
      // deterministic safety check before it can be applied.
      const normalizedItem = item.action === 'keep'
        && String(item.text == null ? '' : item.text) !== String(unit.text || '')
        ? { ...item, action: 'rewrite' }
        : item;
      const checked = validateRewrite(unit, normalizedItem);
      const around = checked.ok && normalizedItem.action === 'rewrite' ? neighboursOf(position) : null;
      if (around && movedFromNeighbour({ ...unit, ownTexts: around.own }, normalizedItem.text, around.list)) {
        checked.ok = false;
        checked.reasons = [...checked.reasons, 'moved-from-neighbour'];
      }
      // Growth is judged with merges in mind: an adjacent fragment omitted in
      // this same answer may have been folded into this one.
      if (checked.ok && normalizedItem.action === 'rewrite') {
        const merged = [ordered[position - 1], ordered[position + 1]]
          .filter(other => other && other.sectionId === unit.sectionId && omittedNow(other.gid || other.id))
          .reduce((sum, other) => sum + countWords(other.text), 0);
        // Growth is measured against the fragment's ORIGINAL text when the
        // page is known: an audit repair may give back meaning the first pass
        // cut, up to the original length, but never more.
        const originals = around ? around.own : (typeof options.neighboursOf === 'function'
          ? (options.neighboursOf(String(unit.gid || unit.id || '')) || {}).own || [] : []);
        const base = [unit.text, ...originals].reduce((a, b) => (countWords(b) > countWords(a) ? b : a), '');
        if (grewTooMuch(base, normalizedItem.text, merged)) {
          checked.ok = false;
          checked.reasons = [...checked.reasons, 'grew'];
        }
      }
      if (!checked.ok) {
        translations[id] = String(unit.text || '');
        failures.push({ id, reasons: checked.reasons });
        stats.rejected++;
      } else if (normalizedItem.action === 'omit') {
        translations[id] = '';
        stats.omitted++;
      } else if (normalizedItem.action === 'keep') {
        translations[id] = String(unit.text || '');
        stats.kept++;
      } else {
        translations[id] = String(normalizedItem.text);
        stats.rewritten++;
      }
    }
    candidateUnits.push({ ...unit, text: translations[id] });
  }

  return { translations, candidateUnits, failures, stats };
}

module.exports = {
  isDataList,
  blockingFailures,
  numberText,
  isPersonNameUnit,
  narratesFromOutside,
  changesLanguage,
  startsBroken,
  grewTooMuch,
  addsDisclaimer,
  addsHedge,
  movedFromNeighbour,
  isGridUnit,
  structuralRole,
  countWords,
  resolveWordTarget,
  classifyUnit,
  validateRewrite,
  evaluateSignoff,
  allocateSectionBudgets,
  applyValidatedRewrites,
  stripPlaceholders,
};
