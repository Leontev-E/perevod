'use strict';
// Product form-factor lexicon.
//
// Two jobs, both deterministic:
//  1. RECOGNITION — decide which family a form word belongs to, in ANY of the
//     languages this tool localizes into. Without this the pipeline could not
//     tell that Uzbek "малҳам" is an ointment, so a model answer of "малҳам"
//     for a buyer who asked for capsules was accepted as a valid target and the
//     whole landing shipped as an ointment (job MigsRUbS9-Si, 2026-08-13).
//  2. TARGET TERM — the canonical word for the requested family in the target
//     language, so the target never depends on a model call succeeding.
//
// The recognition patterns are deliberately morphological stems (matched with
// `test`, not equality) because every language here inflects these nouns.
// A stem must start a word, and whole words that merely START like a form word
// are listed in NOT_FORM_WORDS below.
const { langCode } = require('./util/lang');

const RAW_FORM_FAMILY_PATTERNS = [
  ['capsule', /capsul|cápsul|kapsu|kapsl|kapsel|kapszul|kaps[üu]l|капсул|κάψουλ|كبسول|viên\s+nang/iu],
  ['tablet', /tablet|tablett|tableta|tabletk|tabl[eė]t|comprim|pastill|pastyl|\bpills?\b|таблет|δισκί|ταμπλέτ|vi[êe]n\s+n[ée]n/iu],
  // Hungarian "kúp" needs its accent or its plural: a bare "kup" also starts the
  // Polish verb "kupić" ("to buy"), which is not a form factor.
  ['suppository', /suppos|supozit|supposte|czopk|č[ií]pek|cipek|sv[ií]čk|svick|z[äa]pfchen|k[úu]pok|kúp\b|свеч|суппозитор|фитил/iu],
  ['patch', /\bpatch|plaster|plasture|pflaster|parche|cerotto|n[áa]plast|tapasz|пластыр|пластир|ёпишқоқ\s+лента/iu],
  ['sachet', /sachet|saszet|s[áa][čc]ek|s[áa][čc]k|bustin|tasak|саше|пакетик|сашет|плик/iu],
  ['spray', /spray|sprej|spr[üu]h|sprey|espray|спре[йяю]|спрей/iu],
  ['drops', /\bdrops?\b|kropl|pic[ăa]tur|\bgotas\b|gouttes|tropfen|kapky|kvapky|csepp|damla|капл[ияюе]|капк|томчи|тамчы|тамшы|σταγόν/iu],
  ['syrup', /syrup|syrop|sirop|sirup|sciroppo|jarabe|xarope|[şs]urup|szirup|сироп|σιρόπ|шарбат/iu],
  ['ointment', /ointment|unguent|onguent|pomad|pommade|ma[śs](?:[ćc]|ci(?:ą|a|ach|ami|om)?)(?![\p{L}\p{M}\p{N}])|\bmasti?\b|mazilo|ken[őo]cs|merhem|\bsalb|\bsalv[eė]?\b|ziede|tepal|маз[ьияі]|мазе|мехлем|мал[ҳхh]ам|жақпа\s+май|сыйпама\s+май|αλοιφ|مرهم/iu],
  ['gel', /\bgel(?:e|es|u|ul|uri|om|a|i|em|ów)?\b|\b[żz]el(?:e|u|em|i)?\b|\bg[ée]l\b|\bjel\b|гел[ьяюеийi]|\bгел\b|геллар|τζελ/iu],
  ['cream', /cream|cr[èe]me|crema|creme|krem|kr[ée]m|crem[ăa]|крем|κρέμα/iu],
  ['powder', /powder|proszk|proszek|pr[áa][šs]ek|pr[áa][šs]ok|pulber|pulver|poudre|\bpolvo\b|порош|прах\b|кукун|ұнтақ|күкүм|σκόν/iu],
  ['balm', /\bbalms?\b|balsam|balzam|b[áa]lsamo|бальзам/iu],
  ['serum', /\bserum|s[ée]rum|сыворотк|зардоб/iu],
  ['tea', /herbal\s+tea|\btea\b|herbat|tisane|infusi[óo]n|ceai|\btee\b|\bчай\b|\bчой\b|\bшай\b/iu],
];

// JavaScript's \b only knows ASCII letters, so "geležiniu" (Lithuanian: iron)
// had a "boundary" after "gele" and read as gel, "zelżało" (Polish: eased) as
// Polish "żel". Every \b in the patterns becomes a real Unicode word boundary.
const WORD_CHAR = '[\\p{L}\\p{M}\\p{N}]';
const UNICODE_BOUNDARY = `(?:(?<=${WORD_CHAR})(?!${WORD_CHAR})|(?<!${WORD_CHAR})(?=${WORD_CHAR}))`;
const FORM_FAMILY_PATTERNS = RAW_FORM_FAMILY_PATTERNS.map(([family, re]) => [
  family,
  new RegExp(re.source.split('\\b').join(UNICODE_BOUNDARY), re.flags.includes('u') ? re.flags : re.flags + 'u'),
]);

// Whole words that start like a form word but are not one. Matched against the
// full word, diacritics removed. Every entry was a false hit on a real landing:
// the Hungarian "tapasztalták" (they experienced) read as a patch put
// "prostate" on the list of words to rewrite and the copy lost its meaning
// (job sjXPbZh7IJgY, 2026-09-23).
const NOT_FORM_WORDS = new RegExp('^(?:' + [
  'tapasztal',          // hu: experience            (tapasz = patch)
  'tasakaal',           // et: balance               (tasak = sachet)
  'kremzl',             // lt: cartilage             (krem = cream)
  'kremer', 'кремер',   // a surname                 (krem, крем = cream)
  'kreml(?!ar)', 'кремл(?!ар)', // Kremlin, not uz "кремлар" (creams)
  'кремн',              // ru: silicon, flint        (крем = cream)
  'капкан',             // ru: trap                  (капк = bg drops)
  'свечен',             // ru: glow                  (свеч = suppository)
].join('|') + ')', 'iu');

// Families whose words are distinctive enough to scan a whole page for. "tea",
// "balm" and "serum" are left out: they show up in ingredient lists and generic
// marketing copy, where a hit is noise rather than a leftover form factor.
const SCANNABLE_FAMILIES = new Set([
  'capsule', 'tablet', 'suppository', 'patch', 'sachet',
  'spray', 'drops', 'syrup', 'ointment', 'gel', 'cream', 'powder',
]);

// Narrower set for the "is this file worth a form-factor pass at all" pre-scan,
// which also runs over CSS and JS. `color: cream` or a `.gel-box` class is not
// evidence of a product form, so those families stay out of it.
const SIGNAL_FAMILIES = new Set([
  'capsule', 'tablet', 'suppository', 'patch', 'sachet',
  'spray', 'drops', 'syrup', 'ointment', 'powder',
]);

// Canonical target wording per family and language. Keys are ISO language codes;
// languages written in more than one script carry a `-Cyrl` / `-Latn` suffix.
// A language missing here simply falls back to the model's answer (validated by
// the recognizer above), so this table only ever adds certainty.
const FORM_TARGET_TERMS = {
  capsule: {
    en: 'capsules', ru: 'капсулы', uk: 'капсули', be: 'капсулы', bg: 'капсули',
    'uz-Cyrl': 'капсулалар', 'uz-Latn': 'kapsulalar', kk: 'капсулалар', ky: 'капсулалар',
    tg: 'капсулаҳо', az: 'kapsullar', tr: 'kapsül', hy: 'պարկուճներ', ka: 'კაფსულები',
    pl: 'kapsułki', cs: 'kapsle', sk: 'kapsuly', ro: 'capsule', hu: 'kapszulák',
    'sr-Cyrl': 'капсуле', 'sr-Latn': 'kapsule', hr: 'kapsule', bs: 'kapsule', sl: 'kapsule',
    mk: 'капсули', sq: 'kapsula', el: 'κάψουλες', de: 'Kapseln', es: 'cápsulas',
    it: 'capsule', fr: 'gélules', pt: 'cápsulas', nl: 'capsules', lt: 'kapsulės',
    lv: 'kapsulas', et: 'kapslid', fi: 'kapselit', sv: 'kapslar', id: 'kapsul', ms: 'kapsul',
  },
  tablet: {
    en: 'tablets', ru: 'таблетки', uk: 'таблетки', be: 'таблеткі', bg: 'таблетки',
    'uz-Cyrl': 'таблеткалар', 'uz-Latn': 'tabletkalar', kk: 'таблеткалар', ky: 'таблеткалар',
    tg: 'ҳабҳо', az: 'tabletlər', tr: 'tabletler', pl: 'tabletki', cs: 'tablety',
    sk: 'tablety', ro: 'comprimate', hu: 'tabletták', 'sr-Cyrl': 'таблете', 'sr-Latn': 'tablete',
    hr: 'tablete', sl: 'tablete', mk: 'таблети', sq: 'tableta', el: 'δισκία',
    de: 'Tabletten', es: 'comprimidos', it: 'compresse', fr: 'comprimés', pt: 'comprimidos',
    nl: 'tabletten', lt: 'tabletės', lv: 'tabletes', et: 'tabletid', id: 'tablet',
  },
  gel: {
    en: 'gel', ru: 'гель', uk: 'гель', bg: 'гел', 'uz-Cyrl': 'гель', 'uz-Latn': 'gel',
    kk: 'гель', ky: 'гель', az: 'gel', tr: 'jel', pl: 'żel', cs: 'gel', sk: 'gél', ro: 'gel',
    hu: 'gél', 'sr-Cyrl': 'гел', 'sr-Latn': 'gel', hr: 'gel', sl: 'gel', mk: 'гел',
    el: 'τζελ', de: 'Gel', es: 'gel', it: 'gel', fr: 'gel', pt: 'gel', lt: 'gelis',
    lv: 'gēls', et: 'geel', id: 'gel',
  },
  cream: {
    en: 'cream', ru: 'крем', uk: 'крем', bg: 'крем', 'uz-Cyrl': 'крем', 'uz-Latn': 'krem',
    kk: 'крем', ky: 'крем', az: 'krem', tr: 'krem', pl: 'krem', cs: 'krém', sk: 'krém', ro: 'cremă',
    hu: 'krém', 'sr-Cyrl': 'крема', 'sr-Latn': 'krema', hr: 'krema', sl: 'krema',
    el: 'κρέμα', de: 'Creme', es: 'crema', it: 'crema', fr: 'crème', pt: 'creme',
    lt: 'kremas', lv: 'krēms', et: 'kreem', id: 'krim',
  },
  ointment: {
    en: 'ointment', ru: 'мазь', uk: 'мазь', bg: 'мехлем', 'uz-Cyrl': 'малҳам',
    'uz-Latn': 'malham', kk: 'жақпа май', ky: 'мазь', az: 'məlhəm', tr: 'merhem', pl: 'maść',
    cs: 'mast', sk: 'masť', ro: 'unguent', hu: 'kenőcs', 'sr-Cyrl': 'маст', 'sr-Latn': 'mast',
    hr: 'mast', sl: 'mazilo', el: 'αλοιφή', de: 'Salbe', es: 'pomada', it: 'unguento',
    fr: 'pommade', pt: 'pomada', lt: 'tepalas', lv: 'ziede', et: 'salv',
  },
  drops: {
    en: 'drops', ru: 'капли', uk: 'краплі', bg: 'капки', 'uz-Cyrl': 'томчилар',
    'uz-Latn': 'tomchilar', kk: 'тамшылар', ky: 'тамчылар', az: 'damcılar', tr: 'damla', pl: 'krople',
    cs: 'kapky', sk: 'kvapky', ro: 'picături', hu: 'cseppek', 'sr-Cyrl': 'капи',
    'sr-Latn': 'kapi', hr: 'kapi', sl: 'kapljice', el: 'σταγόνες', de: 'Tropfen',
    es: 'gotas', it: 'gocce', fr: 'gouttes', pt: 'gotas', lt: 'lašai', lv: 'pilieni',
  },
  spray: {
    en: 'spray', ru: 'спрей', uk: 'спрей', bg: 'спрей', 'uz-Cyrl': 'спрей',
    'uz-Latn': 'sprey', kk: 'спрей', ky: 'спрей', az: 'sprey', tr: 'sprey', pl: 'spray', cs: 'sprej',
    sk: 'sprej', ro: 'spray', hu: 'spray', 'sr-Cyrl': 'спреј', 'sr-Latn': 'sprej',
    de: 'Spray', es: 'espray', it: 'spray', fr: 'spray', pt: 'spray',
  },
  syrup: {
    en: 'syrup', ru: 'сироп', uk: 'сироп', bg: 'сироп', 'uz-Cyrl': 'сироп',
    'uz-Latn': 'sirop', kk: 'сироп', ky: 'сироп', az: 'şərbət', tr: 'şurup', pl: 'syrop', cs: 'sirup',
    sk: 'sirup', ro: 'sirop', hu: 'szirup', 'sr-Cyrl': 'сируп', 'sr-Latn': 'sirup',
    el: 'σιρόπι', de: 'Sirup', es: 'jarabe', it: 'sciroppo', fr: 'sirop', pt: 'xarope',
  },
  powder: {
    en: 'powder', ru: 'порошок', uk: 'порошок', bg: 'прах', 'uz-Cyrl': 'кукун',
    'uz-Latn': 'kukun', kk: 'ұнтақ', ky: 'порошок', az: 'toz', tr: 'toz', pl: 'proszek', cs: 'prášek',
    sk: 'prášok', ro: 'pulbere', hu: 'por', 'sr-Cyrl': 'прах', 'sr-Latn': 'prah',
    de: 'Pulver', es: 'polvo', it: 'polvere', fr: 'poudre', pt: 'pó',
  },
  sachet: {
    en: 'sachets', ru: 'саше', uk: 'саше', bg: 'сашета', 'uz-Cyrl': 'сашелар',
    'uz-Latn': 'sashelar', kk: 'саше', ky: 'саше', tr: 'saşe', pl: 'saszetki', cs: 'sáčky',
    sk: 'vrecúška', ro: 'plicuri', hu: 'tasakok', de: 'Sachets', es: 'sobres',
    it: 'bustine', fr: 'sachets', pt: 'saquetas',
  },
  patch: {
    en: 'patches', ru: 'пластырь', uk: 'пластир', bg: 'пластир', 'uz-Cyrl': 'пластир',
    'uz-Latn': 'plastir', kk: 'пластырь', ky: 'пластырь', tr: 'bant', pl: 'plastry', cs: 'náplasti',
    sk: 'náplasti', ro: 'plasturi', hu: 'tapaszok', de: 'Pflaster', es: 'parches',
    it: 'cerotti', fr: 'patchs', pt: 'adesivos',
  },
  suppository: {
    en: 'suppositories', ru: 'свечи', uk: 'свічки', bg: 'супозитории',
    'uz-Cyrl': 'свечалар', 'uz-Latn': 'svechalar', kk: 'бал шамдар', ky: 'свечалар', tr: 'fitil',
    pl: 'czopki', cs: 'čípky', sk: 'čapíky', ro: 'supozitoare', hu: 'kúpok',
    de: 'Zäpfchen', es: 'supositorios', it: 'supposte', fr: 'suppositoires', pt: 'supositórios',
  },
};

const SCRIPT_SUFFIX = {
  latin: 'Latn', latinica: 'Latn', 'латиница': 'Latn', latn: 'Latn',
  cyrillic: 'Cyrl', 'кириллица': 'Cyrl', cyrl: 'Cyrl',
};

const MULTISCRIPT = new Set(['uz', 'sr', 'az', 'kk']);

// Which key of FORM_TARGET_TERMS applies to this job: "uz-Cyrl", "ro", ...
function languageKeys(params) {
  const p = params || {};
  const code = String(langCode(p.language) || '').split('-')[0].toLowerCase();
  if (!code) return [];
  const script = SCRIPT_SUFFIX[String(p.script || '').trim().toLowerCase()] || '';
  const keys = [];
  if (script && MULTISCRIPT.has(code)) keys.push(`${code}-${script}`);
  if (MULTISCRIPT.has(code)) {
    // No explicit script choice: Cyrillic is what these landings actually use.
    keys.push(`${code}-Cyrl`, `${code}-Latn`);
  }
  keys.push(code);
  return [...new Set(keys)];
}

function normalizeForMatch(value) {
  return String(value == null ? '' : value).normalize('NFKD').replace(/\p{M}/gu, '');
}

// Family of a single form word/phrase ('' when unknown). Same word rules as
// the page scan: the stem must start a word, and false friends do not count.
function familyOf(value) {
  const text = normalizeForMatch(value);
  if (!text.trim()) return '';
  const hits = familiesInText(text, { families: null });
  return hits.length ? hits[0].family : '';
}

// Canonical target term for a family in this job's language ('' when the
// language is not in the table).
function targetTermFor(family, params) {
  const table = FORM_TARGET_TERMS[family];
  if (!table) return '';
  for (const key of languageKeys(params)) {
    if (table[key]) return table[key];
  }
  return '';
}

// All families present in a text, with the surface word that matched. Used to
// find leftovers of the OLD form in finished copy and to name the source form
// when the model's analysis is unavailable.
const LETTER_RE = /[\p{L}\p{M}\p{N}]/u;

function familiesInText(text, { families = SCANNABLE_FAMILIES } = {}) {
  // Matched against the RAW text so the reported term and offset line up with
  // what the file actually contains (NFKD would shift both).
  const raw = String(text == null ? '' : text);
  const out = [];
  if (!raw) return out;
  for (const [family, re] of FORM_FAMILY_PATTERNS) {
    if (families && !families.has(family)) continue;
    const probe = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    let match;
    let guard = 0;
    while ((match = probe.exec(raw)) !== null && guard++ < 50) {
      const start = match.index;
      if (probe.lastIndex === start) probe.lastIndex++;
      if (!match[0]) continue;
      // The patterns are stems, so a match may start INSIDE another word
      // ("encapsulated" contains "capsul"). A letter to the left means this is a
      // different word, not an inflection of a form-factor noun.
      if (start > 0 && LETTER_RE.test(raw[start - 1])) continue;
      // Grow to the end of the actual word so the report shows "capsules",
      // not the stem the regex happened to stop at.
      let end = start + match[0].length;
      while (end < raw.length && LETTER_RE.test(raw[end])) end++;
      const term = raw.slice(start, end);
      if (NOT_FORM_WORDS.test(normalizeForMatch(term))) continue;
      out.push({ family, term, index: start });
    }
  }
  return out;
}

// Cheap "does this file mention any product form at all" probe.
function hasFormSignal(text) {
  return familiesInText(text, { families: SIGNAL_FAMILIES }).length > 0;
}

// Words in `text` whose family is a form factor OTHER than the requested one.
function foreignFormFamilies(text, requestedFamily) {
  const seen = new Map();
  for (const hit of familiesInText(text)) {
    if (!hit.family || hit.family === requestedFamily) continue;
    if (!seen.has(hit.family)) seen.set(hit.family, hit);
  }
  return [...seen.values()];
}

module.exports = {
  FORM_FAMILY_PATTERNS,
  NOT_FORM_WORDS,
  FORM_TARGET_TERMS,
  SCANNABLE_FAMILIES,
  SIGNAL_FAMILIES,
  hasFormSignal,
  familyOf,
  targetTermFor,
  languageKeys,
  familiesInText,
  foreignFormFamilies,
};
