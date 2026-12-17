'use strict';

// Deterministic localization for calendar code that the generic JS text
// extractor intentionally ignores. Only high-confidence month tables and
// explicit browser date locales are changed. Every edited script is parsed
// again before it is accepted.
const acorn = require('acorn');
const walk = require('acorn-walk');
const MagicString = require('magic-string');
const { langCode, LANG_ISO, MAP } = require('./util/lang');

const PARSE_OPTIONS = {
  ecmaVersion: 'latest',
  allowReturnOutsideFunction: true,
  allowAwaitOutsideFunction: true,
  allowHashBang: true,
  locations: false,
};

const SCRIPT_TAGS = {
  latin: 'Latn',
  latinica: 'Latn',
  'латиница': 'Latn',
  cyrillic: 'Cyrl',
  'кириллица': 'Cyrl',
  arabic: 'Arab',
  'арабская': 'Arab',
  greek: 'Grek',
  devanagari: 'Deva',
};

const EXTRA_SOURCE_LOCALES = [
  'af', 'be', 'bn', 'ca', 'eu', 'ga', 'gl', 'is', 'km', 'ky', 'lo', 'mn',
  'mt', 'my', 'ne', 'si', 'sw', 'ta', 'te', 'tg', 'tk', 'ur',
];

// Eight positionally correct names is strict enough to reject ordinary
// 12-item UI arrays while still accepting hand-edited month tables whose
// abbreviations differ from ICU in a few places.
const MIN_MONTH_POSITION_MATCHES = 8;

const MULTISCRIPT_LANGUAGES = new Set(['az', 'kk', 'mn', 'pa', 'sr', 'uz', 'zh']);

const CONJUNCTION_FALLBACKS = {
  uz: { Latn: ' va ', Cyrl: ' ва ', default: ' va ' },
  kk: { Latn: ' және ', Cyrl: ' және ', default: ' және ' },
  ky: { default: ' жана ' },
  sr: { Latn: ' i ', Cyrl: ' и ', default: ' и ' },
  zh: { Hant: '和', Hans: '和', default: '和' },
  ja: { default: 'と' },
  ko: { default: '과' },
};

let sourceProfilesCache = null;
let sourceConnectorsCache = null;

function maskPhp(code) {
  return String(code || '').replace(/<\?(?:php|=)?[\s\S]*?\?>/gi, match => {
    // Keep offsets and line breaks stable for Acorn/MagicString. A leading zero
    // also leaves a valid expression when PHP emitted a bare JS value.
    let used = false;
    return match.replace(/[^\r\n]/g, () => {
      if (!used) { used = true; return '0'; }
      return ' ';
    });
  });
}

function parseJs(code) {
  const source = maskPhp(code);
  try { return acorn.parse(source, { ...PARSE_OPTIONS, sourceType: 'module' }); }
  catch {
    try { return acorn.parse(source, { ...PARSE_OPTIONS, sourceType: 'script' }); }
    catch { return null; }
  }
}

function languageCode(language) {
  const direct = langCode(language);
  if (direct) return direct;
  const raw = String(language || '').trim();
  if (/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(raw)) return raw;
  const lower = raw.toLowerCase();
  const names = Object.keys(LANG_ISO).sort((a, b) => b.length - a.length);
  const found = names.find(name => lower.includes(name));
  return found ? LANG_ISO[found] : '';
}

function canonicalSupportedLocale(tag) {
  if (!tag) return '';
  try {
    const canonical = Intl.getCanonicalLocales(tag)[0];
    return Intl.DateTimeFormat.supportedLocalesOf([canonical]).length ? canonical : '';
  } catch {
    return '';
  }
}

function localeParts(code) {
  const parts = String(code || '').split('-').filter(Boolean);
  const language = (parts.shift() || '').toLowerCase();
  let script = '';
  let region = '';
  const rest = [];
  for (const part of parts) {
    if (!script && /^[A-Za-z]{4}$/.test(part)) script = part[0].toUpperCase() + part.slice(1).toLowerCase();
    else if (!region && /^(?:[A-Za-z]{2}|\d{3})$/.test(part)) region = part.toUpperCase();
    else rest.push(part);
  }
  return { language, script, region, rest };
}

function targetLocale(params = {}) {
  const code = languageCode(params.language);
  const parsed = localeParts(code);
  if (!parsed.language) return '';

  const explicitScript = SCRIPT_TAGS[String(params.script || '').trim().toLowerCase()] || '';
  const requestedScript = explicitScript && (parsed.script || MULTISCRIPT_LANGUAGES.has(parsed.language))
    ? explicitScript
    : '';
  const country = /^[A-Za-z]{2}$/.test(String(params.country || '').trim())
    ? String(params.country).trim().toUpperCase()
    : '';
  const script = requestedScript || parsed.script;
  const region = country || parsed.region;
  const variants = parsed.rest.length ? '-' + parsed.rest.join('-') : '';
  const candidates = [
    [parsed.language, script, region].filter(Boolean).join('-') + variants,
    [parsed.language, script].filter(Boolean).join('-') + variants,
    [parsed.language, region].filter(Boolean).join('-') + variants,
    parsed.language + variants,
    parsed.language,
  ];
  for (const candidate of [...new Set(candidates)]) {
    const supported = canonicalSupportedLocale(candidate);
    if (supported) return supported;
  }
  return '';
}

function monthProfile(locale, style, context) {
  try {
    const options = {
      month: style,
      calendar: 'gregory',
      timeZone: 'UTC',
    };
    if (context) options.day = 'numeric';
    const formatter = new Intl.DateTimeFormat(locale, options);
    const months = [];
    for (let month = 0; month < 12; month++) {
      const date = new Date(Date.UTC(2020, month, 15, 12));
      const part = formatter.formatToParts(date).find(item => item.type === 'month');
      if (!part || !part.value) return null;
      months.push(part.value);
    }
    return months;
  } catch {
    return null;
  }
}

function normalizeMonth(value) {
  return String(value || '')
    .normalize('NFKD')
    .toLocaleLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/[\p{P}\p{Z}\p{S}]/gu, '');
}

function sourceLocaleTags() {
  const tags = new Set(EXTRA_SOURCE_LOCALES);
  for (const code of Object.values(LANG_ISO)) tags.add(code);
  for (const [country, entry] of Object.entries(MAP)) {
    const code = languageCode(entry.language);
    if (!code) continue;
    const parsed = localeParts(code);
    const regional = [parsed.language, parsed.script, country].filter(Boolean).join('-');
    tags.add(code);
    tags.add(regional);
  }
  return [...tags].map(canonicalSupportedLocale).filter(Boolean);
}

function sourceProfiles() {
  if (sourceProfilesCache) return sourceProfilesCache;
  const profiles = [];
  for (const locale of sourceLocaleTags()) {
    for (const style of ['long', 'short']) {
      for (const context of [false, true]) {
        const months = monthProfile(locale, style, context);
        if (!months) continue;
        profiles.push({
          locale,
          style,
          context,
          months,
          normalized: months.map(normalizeMonth),
        });
      }
    }
  }
  sourceProfilesCache = profiles;
  return profiles;
}

function listConnector(locale) {
  try {
    const formatted = new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' })
      .format(['__CAL_A__', '__CAL_B__']);
    const a = formatted.indexOf('__CAL_A__');
    const b = formatted.indexOf('__CAL_B__');
    if (a < 0 || b < 0 || b <= a) return '';
    return formatted.slice(a + '__CAL_A__'.length, b);
  } catch {
    return '';
  }
}

function targetConnector(locale) {
  const parsed = localeParts(locale);
  const fallback = CONJUNCTION_FALLBACKS[parsed.language];
  if (fallback) return fallback[parsed.script] || fallback.default || '';
  return listConnector(locale);
}

function normalizeConnector(value) {
  return String(value || '').normalize('NFKC').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
}

function sourceConnectors() {
  if (sourceConnectorsCache) return sourceConnectorsCache;
  const connectors = new Set();
  for (const locale of sourceLocaleTags()) {
    const connector = normalizeConnector(listConnector(locale));
    if (connector) connectors.add(connector);
  }
  sourceConnectorsCache = connectors;
  return connectors;
}

function literalStrings(arrayNode) {
  if (!arrayNode || arrayNode.type !== 'ArrayExpression') return null;
  if (arrayNode.elements.length !== 12 && arrayNode.elements.length !== 13) return null;
  const values = [];
  for (const element of arrayNode.elements) {
    if (!element || element.type !== 'Literal' || typeof element.value !== 'string') return null;
    values.push(element.value);
  }
  return values;
}

function arrayName(node, ancestors) {
  const parent = ancestors[ancestors.length - 2];
  if (!parent) return '';
  if (parent.type === 'VariableDeclarator' && parent.init === node && parent.id.type === 'Identifier') {
    return parent.id.name;
  }
  if (parent.type === 'AssignmentExpression' && parent.right === node && parent.left.type === 'Identifier') {
    return parent.left.name;
  }
  if (parent.type === 'Property' && parent.value === node && !parent.computed) {
    return String(parent.key.name || parent.key.value || '');
  }
  return '';
}

function calleePropertyName(call) {
  if (!call || call.type !== 'CallExpression' || !call.callee) return '';
  const callee = call.callee;
  if (callee.type !== 'MemberExpression' || !callee.property) return '';
  return String(callee.property.name || callee.property.value || '');
}

function subtreeHasCall(node, name) {
  let found = false;
  walk.simple(node, {
    CallExpression(call) {
      if (calleePropertyName(call) === name) found = true;
    },
  });
  return found;
}

function topBinaryExpression(ancestors) {
  let index = ancestors.length - 2;
  if (index < 0 || ancestors[index].type !== 'BinaryExpression') return null;
  let root = ancestors[index];
  while (index > 0 && ancestors[index - 1].type === 'BinaryExpression') {
    root = ancestors[--index];
  }
  return root;
}

function expressionHasDaySignal(node) {
  let found = false;
  walk.simple(node, {
    CallExpression(call) {
      if (calleePropertyName(call) === 'getDate') found = true;
    },
    Identifier(identifier) {
      if (/^(?:day|dayOfMonth|dateDay|currentDay)$/i.test(identifier.name)) found = true;
    },
  });
  return found;
}

function findMonthCandidates(ast) {
  const candidates = [];
  const byName = new Map();
  walk.ancestor(ast, {
    ArrayExpression(node, _state, ancestors) {
      const values = literalStrings(node);
      if (!values) return;
      const candidate = {
        node,
        values,
        name: arrayName(node, ancestors),
        usedByGetMonth: false,
        contextHint: false,
      };
      candidates.push(candidate);
      if (candidate.name) byName.set(candidate.name, candidate);
    },
  });

  if (!candidates.length) return candidates;
  walk.ancestor(ast, {
    MemberExpression(node, _state, ancestors) {
      if (!node.computed || !node.object || node.object.type !== 'Identifier') return;
      const candidate = byName.get(node.object.name);
      if (!candidate || !subtreeHasCall(node.property, 'getMonth')) return;
      candidate.usedByGetMonth = true;
      const binary = topBinaryExpression(ancestors);
      if (binary && expressionHasDaySignal(binary)) candidate.contextHint = true;
    },
  });
  return candidates;
}

function recognizeProfile(candidate) {
  const normalized = candidate.values.slice(0, 12).map(normalizeMonth);
  let best = null;
  for (const profile of sourceProfiles()) {
    let score = 0;
    for (let i = 0; i < 12; i++) {
      if (normalized[i] && normalized[i] === profile.normalized[i]) score++;
    }
    if (!best || score > best.score ||
        (score === best.score && profile.context === candidate.contextHint && best.profile.context !== candidate.contextHint)) {
      best = { score, profile };
    }
  }
  if (!best || best.score < MIN_MONTH_POSITION_MATCHES) return null;
  if (candidate.values.length === 13 &&
      normalizeMonth(candidate.values[12]) !== normalizeMonth(candidate.values[0])) return null;
  return best;
}

function findMonthLiteralPositions(code, suppliedAst) {
  const ast = suppliedAst || parseJs(code);
  const positions = new Set();
  if (!ast) return positions;
  for (const candidate of findMonthCandidates(ast)) {
    if (!recognizeProfile(candidate)) continue;
    for (const element of candidate.node.elements) positions.add(element.start);
  }
  return positions;
}

function quoteString(value, raw) {
  const quote = raw && (raw[0] === "'" || raw[0] === '"' || raw[0] === '`') ? raw[0] : '"';
  if (quote === '`') {
    return '`' + String(value).replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${') + '`';
  }
  return quote + String(value)
    .replace(/\\/g, '\\\\')
    .replace(new RegExp(quote, 'g'), '\\' + quote)
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029') + quote;
}

function addReplacement(replacements, source, node, value) {
  if (!node || typeof node.start !== 'number' || typeof node.end !== 'number') return false;
  if (node.value === value) return false;
  const raw = source.slice(node.start, node.end);
  replacements.set(node.start, { start: node.start, end: node.end, text: quoteString(value, raw) });
  return true;
}

function isIntlDateTimeFormat(callee) {
  return !!callee &&
    callee.type === 'MemberExpression' &&
    callee.object && callee.object.type === 'Identifier' && callee.object.name === 'Intl' &&
    String(callee.property && (callee.property.name || callee.property.value)) === 'DateTimeFormat';
}

// Date-only option keys. `toLocaleString` is shared by Date and Number, so the
// locale of a NUMBER format must not be rewritten by a date pass; the presence
// of a calendar option (or a date-shaped receiver) is what proves it is a date.
const DATE_OPTION_KEYS = new Set([
  'weekday', 'era', 'year', 'month', 'day', 'hour', 'minute', 'second',
  'dateStyle', 'timeStyle', 'timeZone', 'timeZoneName', 'hour12', 'hourCycle',
  'fractionalSecondDigits', 'dayPeriod', 'calendar',
]);

function hasDateOptions(node) {
  const options = node && Array.isArray(node.arguments) ? node.arguments[1] : null;
  if (!options || options.type !== 'ObjectExpression') return false;
  return options.properties.some(prop => {
    if (!prop || prop.type !== 'Property' || prop.computed) return false;
    return DATE_OPTION_KEYS.has(String(prop.key.name || prop.key.value || ''));
  });
}

const DATE_WORDS = new Set([
  'date', 'dates', 'day', 'days', 'month', 'year', 'time', 'now', 'dt',
  'deadline', 'expire', 'expires', 'expiry', 'created', 'updated', 'published',
  'today', 'tomorrow', 'yesterday', 'timestamp',
]);

// `deadlineDate`, `order_date`, `d` — identifiers are split on camelCase and
// separators so a compound name still reads as a date.
function isDateName(name) {
  const parts = String(name || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map(part => part.toLowerCase());
  return parts.some(part => DATE_WORDS.has(part));
}

// Is the receiver of `.toLocaleString(...)` a Date? `new Date()`, a `Date(...)`
// call, a date-named variable, or a chain that ends in a Date method.
function isDateReceiver(callee) {
  const object = callee && callee.object;
  if (!object) return false;
  if (object.type === 'NewExpression' || object.type === 'CallExpression') {
    const target = object.callee;
    if (target && target.type === 'Identifier' && target.name === 'Date') return true;
    if (target && target.type === 'MemberExpression') {
      const owner = target.object;
      const method = String(target.property && (target.property.name || target.property.value) || '');
      if (owner && owner.type === 'Identifier' && owner.name === 'Date') return true;
      if (/^(?:setDate|setMonth|setFullYear|setHours|setMinutes|setTime|toDate)$/.test(method)) return true;
    }
    return false;
  }
  if (object.type === 'Identifier') return isDateName(object.name);
  if (object.type === 'MemberExpression' && object.property && !object.computed) {
    return isDateName(String(object.property.name || object.property.value || ''));
  }
  return false;
}

function localeArgument(node) {
  if (!node || !Array.isArray(node.arguments) || !node.arguments.length) return null;
  const arg = node.arguments[0];
  if (!arg || arg.type !== 'Literal' || typeof arg.value !== 'string') return null;
  if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(arg.value)) return null;
  return arg;
}

function monthDateReferenceCount(node, names) {
  let count = 0;
  walk.simple(node, {
    MemberExpression(member) {
      if (member.computed &&
          member.object && member.object.type === 'Identifier' &&
          names.has(member.object.name) &&
          subtreeHasCall(member.property, 'getMonth')) count++;
    },
  });
  return count;
}

function emptyResult(code) {
  return {
    code,
    edits: 0,
    monthTables: 0,
    localizedTables: 0,
    localeEdits: 0,
    connectorEdits: 0,
    unresolved: 0,
  };
}

function adaptJsDatesUnsafe(code, params = {}) {
  const source = String(code == null ? '' : code);
  const result = emptyResult(source);
  const ast = parseJs(source);
  if (!ast) {
    if (hasDateLocalizationSignal(source)) {
      result.unresolved = 1;
      result.error = 'parse-failed';
    }
    return result;
  }

  const locale = targetLocale(params);
  const replacements = new Map();
  const candidates = findMonthCandidates(ast);
  const localizedNames = new Set();

  for (const candidate of candidates) {
    const recognized = recognizeProfile(candidate);
    const calendarSignal = !!recognized || candidate.usedByGetMonth || /months?|calendar/i.test(candidate.name);
    if (!calendarSignal) continue;
    result.monthTables++;

    if (!recognized || !locale) {
      result.unresolved++;
      continue;
    }

    const targetMonths = monthProfile(locale, recognized.profile.style, recognized.profile.context);
    if (!targetMonths || targetMonths.length !== 12) {
      result.unresolved++;
      continue;
    }

    let tableEdits = 0;
    for (let i = 0; i < candidate.node.elements.length; i++) {
      const target = targetMonths[i % 12];
      if (addReplacement(replacements, source, candidate.node.elements[i], target)) tableEdits++;
    }
    result.localizedTables++;
    result.edits += tableEdits;
    if (candidate.name) localizedNames.add(candidate.name);
  }

  if (locale) {
    const patchLocale = node => {
      const arg = localeArgument(node);
      if (arg && addReplacement(replacements, source, arg, locale)) {
        result.localeEdits++;
        result.edits++;
      }
    };
    walk.simple(ast, {
      CallExpression(node) {
        const property = node.callee && node.callee.type === 'MemberExpression'
          ? String(node.callee.property && (node.callee.property.name || node.callee.property.value))
          : '';
        if (property === 'toLocaleDateString' || property === 'toLocaleTimeString' || isIntlDateTimeFormat(node.callee)) {
          patchLocale(node);
          return;
        }
        // `date.toLocaleString("pl-PL", {month:"long"})` is the single most common
        // way a landing prints a live month name. It used to be skipped entirely,
        // so an Uzbek page kept announcing the Polish "sierpień" at runtime while
        // the surrounding copy was translated.
        if (property === 'toLocaleString' && (hasDateOptions(node) || isDateReceiver(node.callee))) patchLocale(node);
        // moment.locale("pl") / dayjs.locale("pl") — same runtime leak through a
        // date library instead of Intl.
        if (property === 'locale' && node.callee.object && node.callee.object.type === 'Identifier'
            && /^(?:moment|dayjs|luxon)$/i.test(node.callee.object.name)) patchLocale(node);
      },
      NewExpression(node) {
        if (isIntlDateTimeFormat(node.callee)) patchLocale(node);
      },
    });
  } else if (/\b(?:toLocaleDateString|toLocaleTimeString|toLocaleString|Intl\s*\.\s*DateTimeFormat)\s*\(/.test(source)) {
    result.unresolved++;
  }

  if (locale && localizedNames.size) {
    const connector = targetConnector(locale);
    const knownConnectors = sourceConnectors();
    if (connector) {
      walk.ancestor(ast, {
        Literal(node, _state, ancestors) {
          if (typeof node.value !== 'string' || node.value.length > 24) return;
          if (!knownConnectors.has(normalizeConnector(node.value))) return;
          const expression = topBinaryExpression(ancestors);
          if (!expression || monthDateReferenceCount(expression, localizedNames) < 2) return;
          if (addReplacement(replacements, source, node, connector)) {
            result.connectorEdits++;
            result.edits++;
          }
        },
      });
    }
  }

  if (!replacements.size) return result;
  const magic = new MagicString(source);
  for (const replacement of [...replacements.values()].sort((a, b) => b.start - a.start)) {
    magic.overwrite(replacement.start, replacement.end, replacement.text);
  }
  const output = magic.toString();
  if (!parseJs(output)) {
    return {
      ...emptyResult(source),
      monthTables: result.monthTables,
      unresolved: Math.max(1, result.monthTables),
      error: 'post-parse-failed',
    };
  }
  result.code = output;
  return result;
}

function adaptJsDates(code, params = {}) {
  let source = '';
  try {
    source = String(code == null ? '' : code);
    return adaptJsDatesUnsafe(source, params);
  } catch {
    const result = emptyResult(source);
    if (hasDateLocalizationSignal(source)) result.unresolved = 1;
    result.error = 'internal-error';
    return result;
  }
}

function adaptInlineScriptDates(content, params = {}) {
  const source = String(content == null ? '' : content);
  const aggregate = {
    content: source,
    edits: 0,
    monthTables: 0,
    localizedTables: 0,
    localeEdits: 0,
    connectorEdits: 0,
    unresolved: 0,
  };
  const replacements = [];
  const pattern = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    const attrs = match[1] || '';
    const code = match[2] || '';
    const type = (attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i) || [])[1] || '';
    const isJavaScript = !type || /^(?:text\/|application\/)?(?:javascript|ecmascript)$|^module$/i.test(type);
    if (!isJavaScript || !code.trim() || /\bsrc\s*=/i.test(attrs)) continue;

    const localized = adaptJsDates(code, params);
    for (const key of ['edits', 'monthTables', 'localizedTables', 'localeEdits', 'connectorEdits', 'unresolved']) {
      aggregate[key] += localized[key] || 0;
    }
    if (!localized.edits || localized.code === code) continue;
    const openingTag = match[0].match(/^<script\b[^>]*>/i);
    if (!openingTag) continue;
    const start = match.index + openingTag[0].length;
    replacements.push({ start, end: start + code.length, text: localized.code });
  }

  if (replacements.length) {
    const magic = new MagicString(source);
    for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
      magic.overwrite(replacement.start, replacement.end, replacement.text);
    }
    aggregate.content = magic.toString();
  }
  return aggregate;
}

function hasDateLocalizationSignal(content) {
  const text = String(content || '');
  return /\.\s*getMonth\s*\(|\.\s*toLocaleDateString\s*\(|\.\s*toLocaleTimeString\s*\(|\.\s*toLocaleString\s*\(|Intl\s*\.\s*DateTimeFormat\s*\(|\b(?:moment|dayjs)\s*\.\s*locale\s*\(|\b(?:monthNames?|months?|calendarMonths?)\b/i.test(text);
}

function mergeDateLocalizationReport(current, item, relpath) {
  const report = current
    ? { ...current, items: Array.isArray(current.items) ? current.items.slice() : [] }
    : {
      files: 0,
      tables: 0,
      localizedTables: 0,
      localeEdits: 0,
      connectorEdits: 0,
      unresolved: 0,
      items: [],
    };
  const meaningful = item && (
    item.monthTables || item.localizedTables || item.localeEdits || item.connectorEdits || item.unresolved
  );
  if (!meaningful) return report;
  report.files++;
  report.tables += item.monthTables || 0;
  report.localizedTables += item.localizedTables || 0;
  report.localeEdits += item.localeEdits || 0;
  report.connectorEdits += item.connectorEdits || 0;
  report.unresolved += item.unresolved || 0;
  if (item.unresolved && report.items.length < 100) {
    report.items.push({ file: String(relpath || ''), unresolved: item.unresolved });
  }
  return report;
}

function enforceDateSignoff(signoff, report) {
  const safe = signoff && typeof signoff === 'object' ? { ...signoff } : {};
  if (!report || !report.unresolved) return safe;
  const warning = `Не удалось безопасно локализовать календарные блоки с месяцами: ${report.unresolved}. Проверьте динамические даты в превью.`;
  const oldMessage = String(safe.message || '').trim();
  safe.verdict = 'review';
  safe.message = oldMessage ? `${oldMessage} ${warning}` : warning;
  return safe;
}

module.exports = {
  adaptJsDates,
  adaptInlineScriptDates,
  parseJs,
  hasDateLocalizationSignal,
  mergeDateLocalizationReport,
  enforceDateSignoff,
  targetLocale,
  findMonthLiteralPositions,
};
