'use strict';
// Person-identity layer.
//
// The translator is told to localize personal names, and the analysis pass hands
// it a glossary of "source mention -> localized name". Two failure modes used to
// reach the buyer, both visible in job MigsRUbS9-Si (2026-08-13):
//
//   * the glossary held TRANSLITERATIONS ("Zygmunt Majewski" -> "Зигмунт
//     Майевский"), which contradicts the GEO instruction to use local names, so
//     each batch invented its own name and one heroine appeared as Мадина,
//     Саида and Нилуфар in the same article;
//   * the post-translation audit mapped THREE different people onto one name
//     ("Милена"->"Нилуфар", "Беата"->"Нилуфар", "Беҳата"->"Нилуфар").
//
// Both are identity problems, not translation problems, so they are fixed here
// deterministically: one target per person, and never the same target for two
// different people.
//
// A third one, job sjXPbZh7IJgY (2026-09-23): 25 of 27 people written with a
// first name AND a surname ("Georgina Balla") came back as a bare first name
// ("Гулнора"). A person keeps the shape the page gives them, with a surname of
// their gender.

const CYR_TO_LAT = {
  а: 'a', б: 'b', в: 'v', г: 'g', ғ: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'i', к: 'k', қ: 'q', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ў: 'u', ф: 'f', х: 'h', ҳ: 'h', ц: 'c', ч: 'ch', ш: 'sh',
  щ: 'sh', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', ң: 'n', ө: 'o', ү: 'u', ұ: 'u', ә: 'a', һ: 'h', ђ: 'd', ј: 'j', љ: 'l',
  њ: 'n', ћ: 'c', џ: 'dz', і: 'i', ї: 'i', є: 'e',
};

function clean(value) {
  return String(value == null ? '' : value).trim();
}

// Rough phonetic skeleton: strip diacritics, romanize Cyrillic, drop the vowels
// and doubled letters that transliteration schemes disagree about.
function skeleton(value) {
  const lower = clean(value).toLocaleLowerCase().normalize('NFKD').replace(/\p{M}/gu, '');
  let out = '';
  for (const ch of lower) {
    if (CYR_TO_LAT[ch] != null) out += CYR_TO_LAT[ch];
    else if (/[a-z]/.test(ch)) out += ch;
    else if (/\s/.test(ch)) out += ' ';
  }
  return out
    .replace(/(.)\1+/g, '$1')
    .replace(/[aeiouy]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function similarity(a, b) {
  const x = skeleton(a);
  const y = skeleton(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  // Levenshtein ratio on the skeletons — short strings, so the simple DP is fine.
  const rows = x.length + 1;
  const cols = y.length + 1;
  let prev = new Array(cols);
  for (let j = 0; j < cols; j++) prev[j] = j;
  for (let i = 1; i < rows; i++) {
    const cur = new Array(cols);
    cur[0] = i;
    for (let j = 1; j < cols; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  const distance = prev[cols - 1];
  return 1 - distance / Math.max(x.length, y.length);
}

// "Zygmunt Majewski" -> "Зигмунт Майевский" is the same name in another script,
// i.e. the localization never happened.
function looksTransliterated(source, target) {
  return similarity(source, target) >= 0.72;
}

// Are two mentions the same person written differently (inflection, short form)?
function sameIdentity(a, b) {
  const x = clean(a).toLocaleLowerCase();
  const y = clean(b).toLocaleLowerCase();
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.startsWith(y) || y.startsWith(x)) return true;
  return similarity(a, b) >= 0.8;
}

// Titles and roles around a name are not part of it.
const TITLE_RE = /^(?:dr|drs|prof|doc|mr|mrs|ms|mme|mlle|sr|sra|pan|pani|p|mgr|ing|ifj|id|özv|dott|avv|herr|frau|doktor|professor|professzor|доктор|профессор|проф|д-р|г-н|г-жа)$/iu;
const NAME_WORD_RE = /^\p{Lu}[\p{L}\p{M}'’-]+$/u;
const INITIAL_RE = /^\p{Lu}\.$/u;

function nameTokens(value) {
  return clean(value).replace(/[,:;!?()"«»„“”]/g, ' ').split(/\s+/).filter(Boolean);
}

// How the page writes a person, taken from the most complete mention:
//  'full'    first name + surname   ("Georgina Balla", "Merkely Béla")
//  'initial' first name + initial   ("Anna K.")
//  'first'   one name word          ("Anna", "Dr. Kowalski")
function nameShape(mentions) {
  let shape = 'first';
  for (const mention of Array.isArray(mentions) ? mentions : [mentions]) {
    const tokens = nameTokens(mention);
    const names = tokens.filter(t => NAME_WORD_RE.test(t.replace(/\.$/, '')) && !TITLE_RE.test(t.replace(/\.$/, '')) && !INITIAL_RE.test(t));
    if (names.length >= 2) return 'full';
    if (names.length === 1 && tokens.some(t => INITIAL_RE.test(t))) shape = 'initial';
  }
  return shape;
}

function normalizeGender(value) {
  const v = clean(value).toLowerCase();
  if (/^(f|female|woman|w|ж|жен)/.test(v)) return 'female';
  if (/^(m|male|man|м|муж)/.test(v)) return 'male';
  return '';
}

// Last-resort guess from a local first name: -а/-я/-a is feminine in most of
// the languages this tool writes (Мадина, Гулнора, Anna), with the usual male
// exceptions.
const MALE_A_NAMES = new Set(['абдулла', 'муса', 'мустафа', 'никита', 'илья', 'фома', 'кузьма', 'лука', 'саша', 'миша', 'ваня', 'коля', 'дима', 'andrea', 'luca', 'nicola', 'mattia', 'elia', 'akira']);
function guessGender(firstName) {
  const name = clean(firstName).split(/\s+/)[0].toLocaleLowerCase();
  if (!name) return '';
  if (MALE_A_NAMES.has(name)) return 'male';
  return /[ая]$|a$/u.test(name) ? 'female' : 'male';
}

// Surnames in the pool are usually given in one gender. The feminine form in
// these languages is regular enough to derive: Каримов -> Каримова,
// Kowalski -> Kowalska, Novák stays Novák (no rule -> unchanged).
function surnameFor(surname, gender) {
  let s = clean(surname);
  if (!s) return '';
  // normalize to the masculine form first
  if (/(ова|ева|ёва|ина)$/u.test(s)) s = s.slice(0, -1);
  else if (/(ова|ева)$/iu.test(s)) s = s.slice(0, -1);
  else if (/(ova|eva)$/.test(s)) s = s.slice(0, -1);
  else if (/(ska|cka|dzka)$/.test(s)) s = s.slice(0, -1) + 'i';
  else if (/(ская|цкая)$/u.test(s)) s = s.slice(0, -2) + 'ий';
  if (gender !== 'female') return s;
  if (/(ов|ев|ёв|ин)$/u.test(s)) return s + 'а';
  if (/(ov|ev)$/.test(s)) return s + 'a';
  if (/(ski|cki|dzki)$/.test(s)) return s.slice(0, -1) + 'a';
  if (/(ский|цкий)$/u.test(s)) return s.slice(0, -2) + 'ая';
  return s;
}

function namePool(localeRules) {
  const lr = localeRules && typeof localeRules === 'object' ? localeRules : {};
  const first = (Array.isArray(lr.nameExamples) ? lr.nameExamples : []).map(clean).filter(Boolean);
  const last = (Array.isArray(lr.surnameExamples) ? lr.surnameExamples : []).map(clean).filter(Boolean);
  return { first: [...new Set(first)], last: [...new Set(last.map(n => surnameFor(n, 'male')))] };
}

// A surname for this person: the pool's surnames in turn, in the person's
// gender, preferring one no other person on the page carries yet.
function pickSurname(pool, usedSurnames, gender) {
  const list = pool.last;
  if (!list.length) return '';
  const free = list.find(n => !usedSurnames.has(n.toLocaleLowerCase()));
  const base = free || list[usedSurnames.size % list.length];
  usedSurnames.add(base.toLocaleLowerCase());
  return surnameFor(base, gender);
}

// Pick a replacement identity that is not in use yet, in the person's gender
// and in the shape the page uses (a signature stays a signature).
function pickFree(pool, used, shape, gender, usedSurnames = new Set()) {
  const wanted = gender || '';
  const firsts = pool.first.filter(n => !wanted || guessGender(n) === wanted);
  for (const first of (firsts.length ? firsts : pool.first)) {
    let candidate = first;
    if (shape === 'full') {
      const surname = pickSurname(pool, usedSurnames, wanted || guessGender(first));
      if (surname) candidate = `${first} ${surname}`;
    } else if (shape === 'initial') {
      const surname = pool.last[usedSurnames.size % Math.max(1, pool.last.length)] || '';
      if (surname) candidate = `${first} ${surname[0]}.`;
    }
    if (used.has(candidate.toLocaleLowerCase())) continue;
    return candidate;
  }
  return '';
}

// Give a one-word target the surname (or initial) the page's shape asks for.
function fitShape(target, shape, gender, pool, used, usedSurnames) {
  const current = nameShape([target]);
  if (shape === current || shape === 'first' || !pool.last.length) return target;
  const first = clean(target).split(/\s+/)[0];
  const g = gender || guessGender(first);
  if (shape === 'initial' && current === 'first') {
    const surname = surnameFor(pool.last[usedSurnames.size % pool.last.length], g);
    return `${first} ${surname[0]}.`;
  }
  if (shape === 'full') {
    for (let i = 0; i < pool.last.length + 1; i++) {
      const surname = pickSurname(pool, usedSurnames, g);
      const candidate = `${first} ${surname}`;
      if (!used.has(candidate.toLocaleLowerCase())) return candidate;
    }
  }
  return target;
}

// persons: [{ mentions: [...], target, gender? }] as produced by the analysis
// pass. Returns the same shape with a unique, actually-localized target per
// person in the shape the page uses, plus a list of the changes for the report.
function assignPersonTargets(persons, localeRules) {
  const pool = namePool(localeRules);
  const used = new Set();
  const usedSurnames = new Set();
  const changes = [];
  const out = [];
  const list = (Array.isArray(persons) ? persons : []).filter(Boolean);
  // Surnames the plan already gives out are taken before any are added.
  for (const person of list) {
    const words = clean(person.target).split(/\s+/);
    if (words.length >= 2) usedSurnames.add(surnameFor(words[words.length - 1], 'male').toLocaleLowerCase());
  }
  for (const person of list) {
    const mentions = (Array.isArray(person.mentions) ? person.mentions : []).map(clean).filter(Boolean);
    let target = clean(person.target);
    if (!target || !mentions.length) continue;
    const shape = nameShape(mentions);
    const gender = normalizeGender(person.gender) || guessGender(target);

    const transliterated = mentions.some(m => looksTransliterated(m, target));
    const collides = used.has(target.toLocaleLowerCase());
    if (transliterated || collides) {
      const replacement = pickFree(pool, used, shape === 'first' ? (nameShape([target]) === 'full' ? 'full' : 'first') : shape, gender, usedSurnames);
      if (replacement) {
        changes.push({ mentions, from: target, to: replacement, reason: transliterated ? 'transliterated' : 'collision' });
        target = replacement;
      }
    }
    const fitted = fitShape(target, shape, gender, pool, used, usedSurnames);
    if (fitted !== target) {
      changes.push({ mentions, from: target, to: fitted, reason: shape === 'full' ? 'surname-missing' : 'initial-missing' });
      target = fitted;
    }
    used.add(target.toLocaleLowerCase());
    out.push(gender ? { mentions, target, gender } : { mentions, target });
  }
  return { persons: out, changes, assigned: [...used] };
}

// The finished-copy audit proposes {from,to} replacements. Two different people
// must never be merged into one identity, and the audit must not rename someone
// the plan already placed. `assigned` are the plan's target names.
function reconcileAuditReplacements(replacements, assigned, localeRules) {
  const pool = namePool(localeRules);
  const used = new Set((assigned || []).map(n => clean(n).toLocaleLowerCase()).filter(Boolean));
  const byTarget = new Map();
  const out = [];
  let merges = 0;
  for (const item of Array.isArray(replacements) ? replacements : []) {
    const from = clean(item && item.from);
    const to = clean(item && item.to);
    if (!from || !to) continue;
    if (String(item.kind || '') !== 'person') { out.push(item); continue; }
    // Renaming an identity the plan already assigned only churns the page.
    if (used.has(from.toLocaleLowerCase()) && !sameIdentity(from, to)) continue;
    const key = to.toLocaleLowerCase();
    const previous = byTarget.get(key);
    if (previous && !sameIdentity(previous, from)) {
      // A second, different person is being renamed to the same name.
      const replacement = pickFree(pool, used, nameShape([to]), guessGender(to));
      if (!replacement) { merges++; continue; }
      merges++;
      used.add(replacement.toLocaleLowerCase());
      byTarget.set(replacement.toLocaleLowerCase(), from);
      out.push({ ...item, to: replacement, reassigned: true });
      continue;
    }
    if (!previous) byTarget.set(key, from);
    used.add(key);
    out.push(item);
  }
  return { replacements: out, merges };
}

module.exports = {
  skeleton,
  similarity,
  looksTransliterated,
  sameIdentity,
  assignPersonTargets,
  reconcileAuditReplacements,
  namePool,
  nameShape,
  surnameFor,
  guessGender,
};
