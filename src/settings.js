'use strict';
// Runtime settings stored on the data volume (survive restarts/rebuilds; never in
// the image or .env). Holds the API keys entered via the UI:
//  - closerouter.dev  -> every text/vision model (Claude, GPT, Gemini, DeepSeek)
//  - kie.ai           -> image generation/editing jobs (GPT Image 2, Grok, Flux)
const fs = require('fs');
const path = require('path');
const cfg = require('./config');

const FILE = path.join(cfg.dataDir, 'settings.json');

function get() {
  try { const o = JSON.parse(fs.readFileSync(FILE, 'utf8')); return (o && typeof o === 'object') ? o : {}; }
  catch { return {}; }
}
function set(patch) {
  const next = Object.assign({}, get(), patch);
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(next, null, 2));
  return next;
}
function splitKeys(values) {
  return [...new Set(values
    .flatMap(v => String(v == null ? '' : v).split(/[\s,]+/))
    .map(v => v.trim())
    .filter(Boolean))];
}
// One account running dry stops every job (2026-08-17), so more than one key can
// be stored. Order is priority: the first key with credits is the one in use.
function getKieKeys() {
  const stored = get();
  const list = Array.isArray(stored.kieKeys) ? stored.kieKeys : [];
  return splitKeys([...list, stored.kieKey, process.env.KIE_API_KEY, process.env.KIE_API_KEY_BACKUP]);
}
function setKieKeys(keys) {
  const unique = splitKeys(Array.isArray(keys) ? keys : [keys]);
  // `kieKey` stays in sync for anything (and anyone) still reading the old field.
  return set({ kieKeys: unique, kieKey: unique[0] || '' });
}
// UI-saved key wins; env is only a legacy/dev fallback.
function getKieKey() { return getKieKeys()[0] || ''; }
function hasKieKey() { return getKieKeys().length > 0; }

// closerouter.dev — the text provider. Same pool semantics as kie.
function getCloserouterKeys() {
  const stored = get();
  const list = Array.isArray(stored.closerouterKeys) ? stored.closerouterKeys : [];
  return splitKeys([...list, stored.closerouterKey, process.env.CLOSEROUTER_API_KEY, process.env.CLOSEROUTER_API_KEY_BACKUP]);
}
function setCloserouterKeys(keys) {
  const unique = splitKeys(Array.isArray(keys) ? keys : [keys]);
  return set({ closerouterKeys: unique, closerouterKey: unique[0] || '' });
}
function getCloserouterKey() { return getCloserouterKeys()[0] || ''; }
function hasCloserouterKey() { return getCloserouterKeys().length > 0; }

// A job can run when the text provider is available. Legacy installs without a
// closerouter key still work on kie alone (its GPT endpoint), so either counts.
function hasTextProvider() { return hasCloserouterKey() || hasKieKey(); }

// Show only the tail so the key is never fully exposed in the UI.
function mask(k) {
  const key = String(k || '');
  if (!key) return '';
  return key.length <= 8 ? '••••' : '••••••••' + key.slice(-4);
}
function maskedKieKey() { return mask(getKieKey()); }
function maskedKieKeys() { return getKieKeys().map(mask); }
function maskedCloserouterKey() { return mask(getCloserouterKey()); }
function maskedCloserouterKeys() { return getCloserouterKeys().map(mask); }

module.exports = {
  get, set, mask, FILE,
  getKieKey, getKieKeys, setKieKeys, hasKieKey, maskedKieKey, maskedKieKeys,
  getCloserouterKey, getCloserouterKeys, setCloserouterKeys, hasCloserouterKey, maskedCloserouterKey, maskedCloserouterKeys,
  hasTextProvider,
};
