'use strict';

const parse5 = require('parse5');
const { fileType } = require('./extract');
const { stripPhpSafe } = require('./extract/mask');
const { isExcludedFile, readTextFile, walkFiles } = require('./util/files');
const { defaultsFor, LANG_ISO, MAP } = require('./util/lang');

const SKIP_TAGS = new Set(['head', 'script', 'style', 'template', 'noscript', 'select', 'datalist', 'svg']);
const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'br', 'dd', 'div', 'dl', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3',
  'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p',
  'section', 'table', 'td', 'th', 'ul',
]);
const EXTRA_NAMES = {
  US: ['USA', 'U.S.A.', 'U.S.', 'США', 'Соединённые Штаты', 'Соединенных Штатов', 'Соединённых Штатах', 'EE. UU.', 'EEUU'],
  UZ: ['Узбекистана', 'Узбекистане', 'Узбекистану', 'Oʻzbekiston', 'Ўзбекистон'],
  RU: ['России', 'Россию', 'Россией'],
  KZ: ['Казахстана', 'Казахстане', 'Казахстану'],
  KG: ['Киргизия', 'Киргизии', 'Киргизию', 'Киргизией', 'Кыргызстана', 'Кыргызстане', 'Кыргызстану', 'Кыргызская Республика', 'Кыргыз Республикасы', 'Kirghizia'],
  UA: ['Украины', 'Украине', 'Украину'],
  CA: ['Канады', 'Канаде', 'Канаду'],
  ES: ['Испании', 'Испанию'],
};

function normalize(text) {
  return text.normalize('NFKC').toLowerCase().replace(/ё/g, 'е').replace(/[ʻ‘’ʼ]/g, "'").replace(/\s+/g, ' ').trim();
}

function escapePattern(text) { return text.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'); }

function buildCountryNames() {
  const names = new Map();
  const displays = [...new Set([...Object.values(LANG_ISO), 'bn', 'ur', 'ta', 'lo', 'ne', 'my', 'si', 'km', 'tg'])]
    .map(locale => new Intl.DisplayNames([locale], { type: 'region', fallback: 'none' }));
  for (const [country, { name }] of Object.entries(MAP)) {
    const localized = displays.map(display => display.of(country)).filter(Boolean);
    const aliases = [name, ...localized.filter(alias => alias.length > 2 && !/^[a-z]{2}$/i.test(alias)), ...(EXTRA_NAMES[country] || [])];
    for (const alias of aliases) {
      const key = normalize(alias);
      if (!names.has(key)) names.set(key, new Set());
      names.get(key).add(country);
    }
  }
  return names;
}

const countryNames = buildCountryNames();
const alternatives = [...countryNames.keys()].sort((a, b) => b.length - a.length).map(escapePattern);
const countryPattern = new RegExp('(?<![\\p{L}\\p{M}\\p{N}])(?:' + alternatives.join('|') + ')(?![\\p{L}\\p{M}\\p{N}])', 'gu');

function visibleText(html) {
  const fragments = [];
  const nodes = [parse5.parse(html)];
  while (nodes.length) {
    const node = nodes.pop();
    if (!node) {
      fragments.push(' ');
      continue;
    }
    if (node.nodeName === '#text') {
      fragments.push(node.value);
      continue;
    }
    if (SKIP_TAGS.has(node.tagName) || node.attrs?.some(({ name, value }) =>
      name === 'hidden' || (name === 'aria-hidden' && value === 'true') ||
      (name === 'style' && /(?:^|;)\s*(?:display:\s*none|visibility:\s*hidden)\b/i.test(value)))) continue;

    if (BLOCK_TAGS.has(node.tagName)) {
      fragments.push(' ');
      nodes.push(null);
    }
    const children = node.childNodes || [];
    for (let i = children.length - 1; i >= 0; i--) nodes.push(children[i]);
  }
  return normalize(fragments.join(''));
}

function countriesInPages(pages) {
  const countries = new Set();
  for (const { abspath, type } of pages) {
    const { text } = readTextFile(abspath);
    const html = type === 'php' ? stripPhpSafe(text) : text;
    for (const match of visibleText(html).matchAll(countryPattern)) {
      for (const country of countryNames.get(match[0])) countries.add(country);
      if (countries.size > 1) return countries;
    }
  }
  return countries;
}

function resolveTranslationGeo(siteRoot, params) {
  let { country, currency } = params;
  if (country === 'auto') {
    const pages = walkFiles(siteRoot)
      .filter(file => !isExcludedFile(file.relpath))
      .map(file => ({ ...file, type: fileType(file.relpath) }))
      .filter(file => file.type === 'html' || file.type === 'php');
    const entryPages = pages.filter(file => /^index\.(?:html?|php|phtml)$/i.test(file.relpath));
    let countries = countriesInPages(entryPages);
    if (!countries.size) countries = countriesInPages(pages.filter(file => !entryPages.includes(file)));
    if (countries.size !== 1) {
      throw new Error('Не удалось однозначно определить страну по тексту лендинга. Выберите страну вручную и запустите перевод снова.');
    }
    [country] = countries;
  }
  currency ||= defaultsFor(country).currency;
  return { ...params, country, currency };
}

module.exports = { resolveTranslationGeo };
