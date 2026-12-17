'use strict';

// A FREE offer (current price 0, or a 100% discount) is presented to the reader
// as a "100% discount" in the landing language — never as "free" and never as a
// price of 0 in the GEO currency. Owner decision 2026-11-12: buyers want
// "скидка 100%" wording instead of "бесплатно" / "0 zł".
//
// The phrase comes from a fixed table first (form kits are injected before any
// model call, and a fixed phrase keeps every slot of one landing identical),
// then from the locale facts the model returned, and only then English.

// Keyed by the language NAME the upload form sends (lowercase), plus aliases.
const LABELS = {
  russian: 'скидка 100%',
  ukrainian: 'знижка 100%',
  belarusian: 'зніжка 100%',
  polish: 'rabat 100%',
  czech: 'sleva 100 %',
  slovak: 'zľava 100 %',
  hungarian: '100% kedvezmény',
  romanian: 'reducere 100%',
  moldovan: 'reducere 100%',
  bulgarian: 'отстъпка 100%',
  greek: 'έκπτωση 100%',
  croatian: 'popust 100%',
  bosnian: 'popust 100%',
  montenegrin: 'popust 100%',
  serbian: 'popust 100%',
  macedonian: 'попуст 100%',
  slovenian: '100 % popust',
  slovene: '100 % popust',
  albanian: 'zbritje 100%',
  german: '100 % Rabatt',
  french: '100 % de réduction',
  spanish: '100 % de descuento',
  italian: 'sconto del 100%',
  portuguese: '100% de desconto',
  dutch: '100% korting',
  english: '100% discount',
  danish: '100 % rabat',
  swedish: '100 % rabatt',
  norwegian: '100 % rabatt',
  finnish: '100 %:n alennus',
  lithuanian: '100 % nuolaida',
  latvian: '100% atlaide',
  estonian: '100% allahindlus',
  turkish: '%100 indirim',
  azerbaijani: '100% endirim',
  kazakh: '100% жеңілдік',
  kyrgyz: '100% арзандатуу',
  kirghiz: '100% арзандатуу',
  uzbek: '100% chegirma',
  tajik: 'тахфифи 100%',
  georgian: '100% ფასდაკლება',
  armenian: '100% զեղչ',
  arabic: 'خصم 100%',
  hebrew: '100% הנחה',
  persian: '100% تخفیف',
  farsi: '100% تخفیف',
  urdu: '100% رعایت',
  hindi: '100% छूट',
  bengali: '100% ছাড়',
  nepali: '100% छुट',
  sinhala: '100% වට්ටම',
  burmese: '100% လျှော့စျေး',
  khmer: 'បញ្ចុះតម្លៃ 100%',
  thai: 'ส่วนลด 100%',
  vietnamese: 'giảm giá 100%',
  indonesian: 'diskon 100%',
  malay: 'diskaun 100%',
  filipino: '100% diskwento',
  tagalog: '100% diskwento',
  japanese: '100%オフ',
  korean: '100% 할인',
  chinese: '100%折扣',
  'chinese (traditional)': '100%折扣',
  'chinese (simplified)': '100%折扣',
};

// Languages written in more than one alphabet: the variant follows the script
// the buyer chose, else the script the target country name came back in.
const SCRIPT_VARIANTS = {
  uzbek: { latin: '100% chegirma', cyrillic: '100% чегирма' },
  serbian: { latin: 'popust 100%', cyrillic: 'попуст 100%' },
  montenegrin: { latin: 'popust 100%', cyrillic: 'попуст 100%' },
  bosnian: { latin: 'popust 100%', cyrillic: 'попуст 100%' },
  azerbaijani: { latin: '100% endirim', cyrillic: '100% эндирим' },
};

function clean(value) {
  return String(value == null ? '' : value).trim();
}

// Price 0 (in any spelling) or a discount of exactly 100%.
function isFreeOffer(params) {
  const p = params || {};
  const np = clean(p.newPrice).toLowerCase();
  const disc = clean(p.discount);
  const priceFree = np === '' || np === 'free' || np === 'бесплатно' || /^0+(?:[.,]0*)?$/.test(np);
  const discFull = /(?:^|\D)100\s*%?(?!\d)/.test(disc);
  return priceFree || discFull;
}

function scriptOf(params, localeRules) {
  const raw = clean(params && params.script).toLowerCase();
  if (/^(?:cyrillic|кириллица)$/.test(raw)) return 'cyrillic';
  if (/^(?:latin|latinica|латиница)$/.test(raw)) return 'latin';
  const country = clean(localeRules && localeRules.countryNativeName);
  if (/\p{Script=Cyrillic}/u.test(country)) return 'cyrillic';
  if (/\p{Script=Latin}/u.test(country)) return 'latin';
  return '';
}

// "100% discount" in the landing language, lowercase where the language has case.
function discount100Label(params, localeRules) {
  const lang = clean(params && params.language).toLowerCase();
  const variants = SCRIPT_VARIANTS[lang];
  const script = scriptOf(params, localeRules);
  if (variants && script && variants[script]) return variants[script];
  if (LABELS[lang]) return LABELS[lang];
  const fromModel = clean(localeRules && localeRules.discount100);
  if (fromModel && fromModel.length <= 40 && /100/.test(fromModel) && /[%٪]/.test(fromModel)) return fromModel;
  return LABELS.english;
}

// "rabat 100%" -> "Rabat 100%" for a slot that holds only the label.
function capitalizeFirst(text) {
  const s = String(text || '');
  const first = s.charAt(0);
  return first && first !== first.toLocaleUpperCase() ? first.toLocaleUpperCase() + s.slice(1) : s;
}

// Match the case of the word it replaces: ALL CAPS stays all caps, a
// capitalised word gets a capitalised label.
function labelLike(sample, label) {
  const letters = String(sample || '').replace(/[^\p{L}]/gu, '');
  if (letters.length > 1 && letters === letters.toLocaleUpperCase() && letters !== letters.toLocaleLowerCase()) return label.toLocaleUpperCase();
  const first = letters.charAt(0);
  if (first && first === first.toLocaleUpperCase() && first !== first.toLocaleLowerCase()) return capitalizeFirst(label);
  return label;
}

module.exports = { isFreeOffer, discount100Label, capitalizeFirst, labelLike, LABELS, SCRIPT_VARIANTS };
