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

const CYR_TO_LAT = {
  а: 'a', б: 'b', в: 'v', г: 'g', ғ: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'i', к: 'k', қ: 'q', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ў: 'u', ф: 'f', х: 'h', ҳ: 'h', ц: 'c', ч: 'ch', ш: 'sh',
  щ: 'sh', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', ђ: 'd', ј: 'j', љ: 'l',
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

function namePool(localeRules) {
  const lr = localeRules && typeof localeRules === 'object' ? localeRules : {};
  const first = (Array.isArray(lr.nameExamples) ? lr.nameExamples : []).map(clean).filter(Boolean);
  const last = (Array.isArray(lr.surnameExamples) ? lr.surnameExamples : []).map(clean).filter(Boolean);
  const pool = [];
  for (const name of first) {
    // A pool entry mirrors the shape the page uses: a bare first name works for
    // a review signature, a full name for an expert.
    pool.push({ full: last.length ? `${name} ${last[pool.length % last.length]}` : name, first: name });
  }
  return pool;
}

// Pick a replacement identity that is not in use yet, keeping the number of
// words the original target had (a signature stays a signature).
function pickFree(pool, used, words) {
  for (const entry of pool) {
    const candidate = words >= 2 && entry.full ? entry.full : entry.first;
    if (!candidate) continue;
    if (used.has(candidate.toLocaleLowerCase())) continue;
    return candidate;
  }
  // Pool exhausted: recombine a free first name with a different surname before
  // giving up (a landing rarely has more people than the pool can cover).
  for (const entry of pool) {
    for (const other of pool) {
      const surname = other.full && other.full !== other.first ? other.full.split(/\s+/).slice(1).join(' ') : '';
      if (!surname) continue;
      const candidate = `${entry.first} ${surname}`;
      if (!used.has(candidate.toLocaleLowerCase())) return candidate;
    }
  }
  return '';
}

// persons: [{ mentions: [...], target }] as produced by the analysis pass.
// Returns the same shape with a unique, actually-localized target per person,
// plus a list of the changes for the job report.
function assignPersonTargets(persons, localeRules) {
  const pool = namePool(localeRules);
  const used = new Set();
  const changes = [];
  const out = [];
  for (const person of Array.isArray(persons) ? persons : []) {
    const mentions = (Array.isArray(person && person.mentions) ? person.mentions : []).map(clean).filter(Boolean);
    let target = clean(person && person.target);
    if (!target || !mentions.length) continue;
    const words = target.split(/\s+/).filter(Boolean).length;

    const transliterated = mentions.some(m => looksTransliterated(m, target));
    const collides = used.has(target.toLocaleLowerCase());
    if (transliterated || collides) {
      const replacement = pickFree(pool, used, words);
      if (replacement) {
        changes.push({ mentions, from: target, to: replacement, reason: transliterated ? 'transliterated' : 'collision' });
        target = replacement;
      }
    }
    used.add(target.toLocaleLowerCase());
    out.push({ mentions, target });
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
      const replacement = pickFree(pool, used, to.split(/\s+/).length);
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
};
