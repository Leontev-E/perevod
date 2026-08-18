'use strict';
// Runtime settings stored on the data volume (survive restarts/rebuilds; never in
// the image or .env). Currently holds the kie.ai API key entered via the UI.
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
// One account running dry stops every job (2026-08-17), so more than one key can
// be stored. Order is priority: the first key with credits is the one in use.
function getKieKeys() {
  const stored = get();
  const list = Array.isArray(stored.kieKeys) ? stored.kieKeys : [];
  const all = [...list, stored.kieKey, process.env.KIE_API_KEY, process.env.KIE_API_KEY_BACKUP]
    .flatMap(v => String(v == null ? '' : v).split(','))
    .map(v => v.trim())
    .filter(Boolean);
  return [...new Set(all)];
}
function setKieKeys(keys) {
  const list = (Array.isArray(keys) ? keys : String(keys || '').split(/[\s,]+/))
    .map(k => String(k || '').trim()).filter(Boolean);
  const unique = [...new Set(list)];
  // `kieKey` stays in sync for anything (and anyone) still reading the old field.
  return set({ kieKeys: unique, kieKey: unique[0] || '' });
}
// UI-saved key wins; env is only a legacy/dev fallback.
function getKieKey() { return getKieKeys()[0] || ''; }
function hasKieKey() { return getKieKeys().length > 0; }
// Show only the tail so the key is never fully exposed in the UI.
function mask(k) {
  const key = String(k || '');
  if (!key) return '';
  return key.length <= 8 ? '••••' : '••••••••' + key.slice(-4);
}
function maskedKieKey() { return mask(getKieKey()); }
function maskedKieKeys() { return getKieKeys().map(mask); }

module.exports = { get, set, getKieKey, getKieKeys, setKieKeys, hasKieKey, maskedKieKey, maskedKieKeys, mask, FILE };
