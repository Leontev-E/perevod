'use strict';
// Deterministic structural gate. Compares the DOM skeleton (tags + structural
// attributes) of the original vs translated file. Any drift => reject the file
// and keep the original. This is the hard safety net; the AI QA is advisory.
const parse5 = require('parse5');
const { maskPhp } = require('../extract/mask');

// Attributes that affect layout/behavior/routing and must never change.
const STRUCT_ATTRS = ['id', 'name', 'action', 'method', 'href', 'src', 'type', 'for', 'class', 'rel', 'data-goal'];

function toDoc(content, type) {
  let html = content;
  if (type === 'php') {
    try { html = maskPhp(content).masked; } catch { /* fall back to regex strip */ html = content.replace(/<\?[\s\S]*?\?>/g, 'KIEPHPXENDK'); }
  }
  return /<html[\s>]/i.test(html) || /<!doctype/i.test(html)
    ? parse5.parse(html)
    : parse5.parseFragment(html);
}

function signature(doc) {
  const tags = {};        // tagName -> count
  const attrs = [];       // "tag|attr=value"
  (function walk(n) {
    if (n.tagName) {
      tags[n.tagName] = (tags[n.tagName] || 0) + 1;
      if (n.attrs) {
        for (const a of n.attrs) {
          if (STRUCT_ATTRS.includes(a.name)) attrs.push(`${n.tagName}|${a.name}=${a.value}`);
        }
      }
    }
    const kids = n.content ? n.content.childNodes : (n.childNodes || []);
    kids.forEach(walk);
  })(doc);
  return { tags, attrs: attrs.sort() };
}

function multisetDiff(a, b) {
  const ca = new Map(), cb = new Map();
  for (const x of a) ca.set(x, (ca.get(x) || 0) + 1);
  for (const x of b) cb.set(x, (cb.get(x) || 0) + 1);
  const removed = [], added = [];
  for (const [k, v] of ca) { const d = v - (cb.get(k) || 0); for (let i = 0; i < d; i++) removed.push(k); }
  for (const [k, v] of cb) { const d = v - (ca.get(k) || 0); for (let i = 0; i < d; i++) added.push(k); }
  return { removed, added };
}

// Returns { ok, tagDiffs:[...], attrDiff:{removed,added} }
// `options.allowRemoved` is an exact, per-tag budget of DELIBERATE removals
// (e.g. the shortener dropped 3 emptied <li> and one <tr> with its cells). Only
// removals are ever allowed, only for the listed tags, and only in the exact
// counts reported by the pass that made them — anything else is still drift.
// Inline formatting elements cannot be accounted for exactly: the HTML parser
// re-creates <b>/<font>/<span> across block boundaries (the adoption-agency
// rules), so removing one block legitimately changes how many exist elsewhere.
// For those tags a permitted removal is "no more than reported"; every
// structural tag still has to match the reported count exactly.
const FORMATTING_TAGS = new Set([
  'b', 'i', 'em', 'strong', 'span', 'font', 'small', 'u', 'mark', 'ins', 'del', 'br', 'nobr', 'big',
]);

function compareStructure(original, translated, type, options = {}) {
  const allowRemoved = {};
  for (const [tag, count] of Object.entries((options && options.allowRemoved) || {})) {
    const n = Number(count);
    if (Number.isFinite(n) && n > 0) allowRemoved[tag] = n;
  }
  const sa = signature(toDoc(original, type));
  const sb = signature(toDoc(translated, type));
  const tagDiffs = [];
  const keys = new Set([...Object.keys(sa.tags), ...Object.keys(sb.tags)]);
  for (const k of keys) {
    const x = sa.tags[k] || 0, y = sb.tags[k] || 0;
    if (x === y) continue;
    if (allowRemoved[k]) {
      if (FORMATTING_TAGS.has(k) ? (x - y > 0 && x - y <= allowRemoved[k]) : x - y === allowRemoved[k]) continue;
    }
    tagDiffs.push({ tag: k, before: x, after: y });
  }
  const attrDiff = multisetDiff(sa.attrs, sb.attrs);
  // Attributes that vanished together with a permitted element are expected.
  if (Object.keys(allowRemoved).length) {
    attrDiff.removed = attrDiff.removed.filter(entry => !allowRemoved[String(entry).split('|')[0]]);
  }
  // A dropped <!doctype> throws the browser into quirks mode (breaks layout/forms).
  const doctypeLost = /<!doctype/i.test(original) && !/<!doctype/i.test(translated);
  if (doctypeLost) tagDiffs.push({ tag: '!doctype', before: 1, after: 0 });
  const ok = !doctypeLost && tagDiffs.length === 0 && attrDiff.removed.length === 0 && attrDiff.added.length === 0;
  return { ok, tagDiffs, attrDiff };
}

module.exports = { compareStructure };
