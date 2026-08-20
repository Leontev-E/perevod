'use strict';
// Structure-preserving HTML extraction/reinsertion via parse5.
// We only ever mutate text-node .value and whitelisted attribute values; tags,
// classes, ids, scripts, styles and DOM shape are never altered here.
const parse5 = require('parse5');
const { extractJsUnits } = require('./js');
const { isPlaceholderOnly } = require('./mask');

const LETTER = /\p{L}/u;

// Text inside these elements is code/markup, never translate.
const SKIP_TEXT_PARENTS = new Set(['script', 'style', 'code', 'pre', 'kbd', 'samp', 'var', 'textarea-noop']);
// Attributes that carry human text, per element.
const GLOBAL_TEXT_ATTRS = new Set(['title', 'alt', 'placeholder', 'aria-label', 'aria-description', 'aria-placeholder', 'aria-roledescription', 'data-placeholder']);
const META_CONTENT_KEYS = new Set(['description', 'keywords', 'author', 'product', 'application-name', 'apple-mobile-web-app-title', 'subject', 'title']);
const META_PROP_KEYS = new Set(['og:title', 'og:description', 'og:site_name', 'og:image:alt', 'twitter:title', 'twitter:description', 'twitter:image:alt']);

function getAttr(node, name) {
  if (!node.attrs) return undefined;
  const a = node.attrs.find(x => x.name === name);
  return a ? a.value : undefined;
}

function isTranslatableText(v) {
  if (!v) return false;
  if (!v.trim()) return false;
  if (isPlaceholderOnly(v)) return false;
  // has a letter (any script) or a multi-digit run (prices/discounts)
  return LETTER.test(v) || /\d{2,}/.test(v);
}

function isFullDocument(src) {
  return /<!doctype/i.test(src) || /<html[\s>]/i.test(src);
}

function scopePart(node, name) {
  if (!name || name[0] === '#') return '';
  const clean = (value) => String(value || '').trim().replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 80);
  const id = clean(getAttr(node, 'id'));
  const classes = (getAttr(node, 'class') || '').trim().split(/\s+/)
    .filter(Boolean).slice(0, 4).map(clean).filter(Boolean);
  return name + (id ? '#' + id : '') + classes.map(c => '.' + c).join('');
}

function extractHtml(source) {
  const isFragment = !isFullDocument(source);
  const doc = isFragment ? parse5.parseFragment(source) : parse5.parse(source);

  const units = [];
  const textNodes = new Map(); // id -> textNode
  const attrRefs = new Map();  // id -> {attr}
  const scripts = [];          // {node, textNode, extractor, idMap}
  let n = 0;
  // Coarse section index: bumped on entering a semantic sectioning element, so
  // units in the same section share a `sec`. Used only to keep related fragments
  // (a heading + its body) in the same translation batch — never affects the
  // extracted text or reinsertion.
  let secCounter = 0;
  const SECTION_TAGS = new Set(['section', 'article', 'main', 'header', 'footer', 'aside']);

  function walk(node, parentTag, sec, ancestors) {
    const name = node.tagName || node.nodeName;

    if (name === '#text') {
      if (!SKIP_TEXT_PARENTS.has(parentTag) && isTranslatableText(node.value)) {
        const id = 't' + (n++);
        textNodes.set(id, node);
        units.push({ id, kind: 'text', text: node.value, ctx: parentTag || '', sec, scope: ancestors.join('>') });
      }
      return;
    }
    if (name === '#comment' || name === '#documentType') return;

    const part = scopePart(node, name);
    let nextAncestors = part ? ancestors.concat(part) : ancestors;
    // Bound repeated scope metadata on maliciously deep/verbose markup while
    // retaining both document roots and the nearest semantic ancestors.
    if (nextAncestors.length > 32) nextAncestors = nextAncestors.slice(0, 4).concat(nextAncestors.slice(-28));
    const scope = nextAncestors.join('>');

    // respect translate="no" / class="notranslate"
    if (node.attrs) {
      const tr = getAttr(node, 'translate');
      const cls = getAttr(node, 'class') || '';
      if (tr === 'no' || /\bnotranslate\b/.test(cls)) {
        // still descend for scripts? no — skip entire subtree for text
        return;
      }
      collectAttrs(node, sec, scope);
    }

    if (name === 'script') {
      handleScript(node, sec, scope);
      return; // don't descend into script text as text
    }
    if (name === 'style') return;

    // A new semantic section gets its own index; everything else inherits.
    const childSec = SECTION_TAGS.has(name) ? ++secCounter : sec;
    const kids = node.childNodes || node.content && node.content.childNodes || [];
    // <template> content lives under node.content
    const childList = node.content ? node.content.childNodes : kids;
    for (const c of childList) walk(c, name, childSec, nextAncestors);
  }

  function collectAttrs(node, sec, scope) {
    const tag = node.tagName;
    for (const attr of node.attrs) {
      const an = attr.name;
      let take = false;
      if (GLOBAL_TEXT_ATTRS.has(an)) take = true;
      else if (an === 'value' && (tag === 'button' || (tag === 'input' && /^(submit|button|reset)$/i.test(getAttr(node, 'type') || '')))) take = true;
      else if (an === 'content' && tag === 'meta') {
        const nm = (getAttr(node, 'name') || '').toLowerCase();
        const pr = (getAttr(node, 'property') || '').toLowerCase();
        if (META_CONTENT_KEYS.has(nm) || META_PROP_KEYS.has(pr)) take = true;
      }
      if (take && isTranslatableText(attr.value)) {
        const id = 'a' + (n++);
        attrRefs.set(id, attr);
        units.push({ id, kind: 'attr', text: attr.value, ctx: `${tag}[${an}]`, sec, scope });
      }
    }
  }

  function handleScript(node, sec, scope) {
    const type = (getAttr(node, 'type') || '').toLowerCase();
    const isJs = !type || /javascript|module|ecmascript|^text\/js$/.test(type);
    if (!isJs) return; // JSON-LD, templates, etc. — leave alone
    const textNode = (node.childNodes || []).find(c => c.nodeName === '#text');
    if (!textNode || !textNode.value.trim()) return;
    const code = textNode.value;
    const ex = extractJsUnits(code, 's' + scripts.length + '_');
    if (!ex.ok || ex.units.length === 0) return;
    const idMap = new Map();
    for (const u of ex.units) {
      const gid = 'js_' + (n++);
      idMap.set(gid, u.localId);
      units.push({ id: gid, kind: 'js', text: u.text, ctx: 'inline-script', sec, scope });
    }
    scripts.push({ textNode, extractor: ex, idMap });
  }

  walk(doc, null, 0, []);

  // Elements that carry copy and are meaningless once their text is gone. A
  // shortener that empties a <li> or a table row leaves an empty bullet or a
  // row of numbers with no labels — text deleted, markup kept.
  const PRUNABLE = new Set(['p', 'li', 'blockquote', 'figcaption', 'dd', 'dt']);
  // Copy is usually wrapped: <li><span>text</span></li>. Without stepping
  // through the wrapper the bullet survives as an empty <span> and the page
  // still shows a blank line. Only wrappers WE emptied are touched, so a
  // text-free icon <span> is never at risk.
  const TRANSPARENT = new Set(['span', 'b', 'strong', 'em', 'i', 'small', 'u', 'font', 'mark', 'ins', 'del']);
  // Anything here means the element still shows something, so it stays.
  const CONTENT_TAGS = new Set([
    'img', 'picture', 'source', 'svg', 'video', 'audio', 'iframe', 'canvas',
    'object', 'embed', 'input', 'button', 'select', 'textarea', 'form', 'hr',
  ]);
  const BLANK_RE = /^[\s ​]*$/;

  function childrenOf(node) {
    return node.content ? node.content.childNodes : (node.childNodes || []);
  }

  function hasVisibleContent(node) {
    for (const child of childrenOf(node)) {
      const name = child.tagName || child.nodeName;
      if (name === '#text') {
        if (!BLANK_RE.test(child.value || '')) return true;
        continue;
      }
      if (name === '#comment' || name === '#documentType') continue;
      if (CONTENT_TAGS.has(name)) return true;
      if (hasVisibleContent(child)) return true;
    }
    return false;
  }

  function countSubtree(node, into) {
    if (node.tagName) into[node.tagName] = (into[node.tagName] || 0) + 1;
    for (const child of childrenOf(node)) countSubtree(child, into);
  }

  function detach(node, into) {
    const parent = node.parentNode;
    if (!parent) return null;
    const siblings = parent.content ? parent.content.childNodes : parent.childNodes;
    const index = siblings.indexOf(node);
    if (index < 0) return null;
    siblings.splice(index, 1);
    countSubtree(node, into);
    return parent;
  }

  function ancestorTag(node, tag, stopAt) {
    let current = node && node.parentNode;
    let hops = 0;
    while (current && hops++ < 12) {
      const name = current.tagName;
      if (name === tag) return current;
      if (stopAt && stopAt.has(name)) return null;
      current = current.parentNode;
    }
    return null;
  }

  // Remove only what WE emptied: a cell that was already blank in the source is
  // part of the author's layout and must survive untouched.
  function pruneEmptied(emptiedNodes) {
    const removed = {};
    const rowCandidates = new Set();
    const listCandidates = new Set();

    const GRID_STOP = new Set(['table']);
    for (const node of emptiedNodes) {
      const cell = ancestorTag(node, 'td', GRID_STOP) || ancestorTag(node, 'th', GRID_STOP);
      if (cell) {
        // A single cell is never dropped — that would shift every other row.
        const row = ancestorTag(cell, 'tr');
        if (row) rowCandidates.add(row);
        continue;
      }
      // Climb THROUGH inline wrappers without deleting them: an empty <span> is
      // invisible anyway, and removing one on its own confuses the structural
      // gate, because the HTML parser re-creates formatting elements across
      // block boundaries. When a real container above it goes, the wrapper goes
      // with it as part of the subtree.
      let element = node.parentNode;
      let guard = 0;
      while (element && element.tagName && TRANSPARENT.has(element.tagName)
             && !hasVisibleContent(element) && guard++ < 6) {
        element = element.parentNode;
      }
      let hops = 0;
      while (element && element.tagName && hops++ < 8
             && PRUNABLE.has(element.tagName) && !hasVisibleContent(element)) {
        if (element.tagName === 'li') {
          const list = element.parentNode;
          if (list && (list.tagName === 'ul' || list.tagName === 'ol')) listCandidates.add(list);
        }
        element = detach(element, removed);
      }
    }

    const tableCandidates = new Set();
    for (const row of rowCandidates) {
      if (hasVisibleContent(row)) continue;
      const table = ancestorTag(row, 'table');
      const parent = detach(row, removed);
      if (table) tableCandidates.add(table);
      else if (parent && (parent.tagName === 'tbody' || parent.tagName === 'thead')) tableCandidates.add(parent);
    }
    for (const list of listCandidates) {
      if (list.parentNode && !hasVisibleContent(list)) detach(list, removed);
    }
    for (const table of tableCandidates) {
      if (table.parentNode && !hasVisibleContent(table)) detach(table, removed);
    }
    return removed;
  }

  function applyAndSerialize(translationMap, options = {}) {
    const failures = [];
    const emptied = [];
    for (const [id, node] of textNodes) {
      if (translationMap[id] == null) continue;
      const before = node.value;
      node.value = translationMap[id];
      if (!BLANK_RE.test(before || '') && BLANK_RE.test(node.value || '')) emptied.push(node);
    }
    for (const [id, attr] of attrRefs) {
      if (translationMap[id] != null) attr.value = translationMap[id];
    }
    for (const sc of scripts) {
      const local = {};
      for (const [gid, lid] of sc.idMap) {
        if (translationMap[gid] != null) local[lid] = translationMap[gid];
      }
      if (Object.keys(local).length === 0) continue;
      const res = sc.extractor.rebuild(local);
      if (res.ok) sc.textNode.value = res.code;
      else failures.push(...sc.idMap.keys()); // JS rebuild failed -> keep original script
    }
    const pruned = (options.pruneEmpty && emptied.length) ? pruneEmptied(emptied) : {};
    const html = parse5.serialize(doc);
    return { html, scriptFailures: failures, pruned };
  }

  return { units, isFragment, applyAndSerialize };
}

module.exports = { extractHtml };
