'use strict';
// Self-improving memory: accumulated "house rules" the agents read on every job,
// plus new lessons appended when a job reveals a mistake. Stored on the data
// volume so it survives restarts/redeploys.
const fs = require('fs');
const path = require('path');
const cfg = require('./config');

const FILE = path.join(cfg.dataDir, 'lessons.json');

// Free offers are worded as a "100% discount" since 2026-11-12 (owner decision).
const FREE_RULE = 'If the offer is free (price 0 or 100% off), present it as a 100% DISCOUNT in the target language (e.g. "скидка 100%", "rabat 100%"); never call the product free and never show its price as 0.';
const FREE_PERCENT_RULE = 'Free-mode: a 100% discount value and its "%" can live in SEPARATE nodes (e.g. <span>100</span>%). Keep both: the value stays 100 and the "%" stays.';
// Rules a past version seeded into the data file that a later decision
// replaced. The data file wins over SEED, so they are swapped on every read.
const SUPERSEDED = {
  'If the offer is free (price 0 or 100% off), never mix "free" with "discount/paid" wording; say it is free.': FREE_RULE,
  'Free-mode: a discount value and its "%" can live in SEPARATE nodes (e.g. <span>100</span>%). When the number becomes the free word, never leave an orphan "%" ("free%") — strip the trailing "%".': FREE_PERCENT_RULE,
};

function migrate(list) {
  const seen = new Set();
  const out = [];
  for (const l of list) {
    const rule = Object.prototype.hasOwnProperty.call(SUPERSEDED, l.rule) ? SUPERSEDED[l.rule] : l.rule;
    if (seen.has(rule)) continue;
    seen.add(rule);
    out.push(rule === l.rule ? l : { ...l, rule });
  }
  return out;
}

const SEED = [
  { scope: 'text', rule: 'The product/brand is renamed to the offer name. Never keep the source brand and never translate it into a descriptive phrase; use the offer name verbatim.' },
  { scope: 'text', rule: 'Localize ALL personal names, cities, country and phone codes to the target GEO. Use ONE consistent localized name for a recurring person (e.g. a doctor named in the header and in the dialogue must get the same localized name everywhere).' },
  { scope: 'text', rule: FREE_RULE },
  { scope: 'text', rule: 'Make pricing consistent with the chosen params in BOTH directions: if the SOURCE is free/gratis/100%/0 but paid price+discount are set, convert it to that paid promo; never leave leftover "free/gratis/100%/0" for the product price.' },
  { scope: 'text', rule: FREE_PERCENT_RULE },
  { scope: 'text', rule: 'Localize a recurring person to ONE consistent name across header, chat and reviews (do not give the same doctor two different localized names).' },
  { scope: 'text', rule: 'Never translate CSS classes, ids, selectors, JS keys, event names, URLs or file names — only human-readable copy.' },
  { scope: 'image', rule: 'Keep review/lifestyle photos alive: edit the brand on the real photo (or composite the new package in); never replace a living photo with a flat studio pack. Do not touch badges, seals, icons, first-aid symbols or portraits without a product.' },
  { scope: 'image', rule: 'Write on-image text strictly in the TARGET language (not the local ethnic language) and keep the exact original dimensions.' },
  { scope: 'files', rule: 'Never run non-HTML assets through the HTML pipeline, incl. mirror-suffixed files like x.css.html / x.svg.html / x.png.html / font.eot.html.' },
  { scope: 'files', rule: 'Never touch api.php / error.php / success.php or the success/ error/ dictionary folders.' },
  { scope: 'structure', rule: 'Any edit (translation, geo-form, discount) must preserve the DOM skeleton; if it would change tags/structural attributes, roll it back.' },
  // Learned from a 37-offer training sweep (2026-07-03):
  { scope: 'structure', rule: 'When a form kit replaces the lead form, the order form is hidden until the kit game is played. The render-check must click the kit game element (.door-face / .spin-button / medboxes .box) before testing form visibility, otherwise a working kit looks broken.' },
  { scope: 'structure', rule: 'When a form kit replaces the lead form, the host page own JS often errors (Cannot read/set properties of null on .style/.textContent) because its old form/quiz targets are gone. This is expected swap noise, not a kit defect: funnel-depth changes and stale-ref JS errors are not regressions when a kit is in play; only flag a regression if the kit form itself is unreachable.' },
  { scope: 'text', rule: 'The same person can appear in several inflected/partial forms on a landing (e.g. "Jan Kowalski", "Kowalski", "dr Kowalski", "panem Janem Kowalskim"). The name glossary must GROUP all forms of one person into ONE canonical localized name, so a recurring doctor/testimonial author is never shown with two different names across the page.' },
  { scope: 'files', rule: 'When injecting a form kit, every hidden field of the original lead form must be carried over (sub1-5 plus any extras: price, country, goodID, flow, offer, subid, pay). Dropping a tracking/billing field silently breaks the lead pipeline.' },
  // Learned from the full-portfolio visual audit (2026-07-03, 44 landings via headless Chromium):
  { scope: 'structure', rule: 'A form kit only works if its CSS is SCOPED under the kit root class (.medboxes-kit / .door-kit / .wheel-kit). An unscoped rule or a malformed selector like ".medboxes-kit /*comment*/" silently invalidates the whole following CSS block, and host CSS then overrides the kit form (grey default inputs, no dashed border, no red button). When editing a kit stylesheet, ALWAYS prefix every selector with the kit root class.' },
  { scope: 'structure', rule: 'A form kit that references image assets (url(dimg/box.png), url(images/med.png)) MUST ship those assets in its folder, otherwise copyAssets() copies nothing and the kit shows empty coloured containers. After changing a kit CSS background-image path, verify the file exists next to kit.css and gets copied into assets/_formkit-<id>/.' },
  { scope: 'structure', rule: 'When a kit shows the offer product photo (<img src=__FORMKIT_ASSET__product.png>), the injector MUST write a real product.png from the buyer uploaded offer photo (offerPhotos[0]) into the kit asset dir, or fall back to the kit own product image; otherwise the form shows a broken image icon. Never ship a kit <img> whose src resolves to a non-existent file.' },
  { scope: 'structure', rule: 'The lead form is NOT always in index.php — many landings put it in result.php / order.php / opros.php. The locator must scan every PHP/HTML file at the site root (skipping api/error/success), not just index, or the kit will be skipped with "no lead form found" while a perfectly good form sits in a sibling file.' },
  { scope: 'text', rule: 'Personal-name glossary seeding must IGNORE non-person two-capitalised-word tokens: legal/company forms (Ltd, GmbH, S.L., ИП, ООО, S.A., Inc, Corp, Co), addresses/place names (Calle L., Via R.), greetings (Dear Sir), and famous public/historical figures (Nelson Mandela, Barack Obama). Seeding the glossary with these pollutes it and produces wrong name replacements.' },
  // Learned from the Sustaflex/UZ visual bug report (2026-07-03):
  { scope: 'structure', rule: 'When injecting a form kit, the region to replace MUST cover the whole original order-form wrapper (e.g. .pachinoform, .order_block, .form-wrap), NOT just the inner <form>. Otherwise the old price/title/coupon markup stays above the kit and shows a stale "0" price floating over the boxes. The kit replaces the wrapper as one unit.' },
  { scope: 'image', rule: 'Review/testimonial photos that sit inside a .comments__item / .review / .otzyv block must NEVER be flat-replaced with the offer studio pack, even when the image classifier says product_hero. The filename heuristic (otz/review) misses numeric names like 108.jpg, so the DOM context (image inside a review container) is the authoritative signal. Such photos are edited in place (brand swap) only.' },
  { scope: 'image', rule: 'A CE/ISO conformity certificate or guarantee document that PICTURES the product package counts as product_hero, NOT text_graphic. The product itself is visible and must be swapped to the new offer. text_graphic is reserved for PURE text graphics (banner, headline, discount %, text-only certificate) with NO product photo on them.' },
  { scope: 'text', rule: 'The form-kit order price (the crossed-out old price and the new price that the injector fills from the buyer params) must NOT be localised, converted, zeroed-out or reworded by the text agent. Kit price blocks are marked translate="no" / class="notranslate" and must pass through verbatim. A free offer (new price 0) keeps its old price as the buyer set it (e.g. 990), do not force the old price to 0.' }
];

function load() {
  try { const a = JSON.parse(fs.readFileSync(FILE, 'utf8')); if (Array.isArray(a) && a.length) return migrate(a); } catch { /* seed */ }
  return SEED;
}

// Compact text block injected into agent prompts.
function promptBlock(scope) {
  const all = load().filter(l => !scope || l.scope === scope || l.scope === 'all');
  if (!all.length) return '';
  return 'HOUSE RULES (learned from past jobs — follow strictly):\n' + all.map((l, i) => `${i + 1}. ${l.rule}`).join('\n');
}

function add(scope, rule) {
  try {
    const cur = migrate((() => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return SEED.slice(); } })());
    if (cur.some(l => l.rule === rule)) return false;
    cur.push({ scope: scope || 'all', rule, added: new Date().toISOString().slice(0, 10) });
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(cur, null, 2));
    return true;
  } catch { return false; }
}

module.exports = { load, promptBlock, add, SEED, FILE, migrate, FREE_RULE };
