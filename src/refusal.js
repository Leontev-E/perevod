'use strict';

// Detect model meta-responses that must never be inserted into a landing page.
// Keep this deliberately narrow: product copy can legitimately contain phrases
// such as "use according to the supplied instructions".
const REFUSAL_RE = new RegExp([
  "\\bI(?:'m| am) sorry\\b",
  "\\bI (?:can(?:'t|not)|won(?:'t| not)|will not|am not able|'m not able)\\b[^.\\n]{0,120}\\b(?:translate|rewrite|help|comply|assist)\\b",
  "\\bas an AI(?: language model)?\\b",
  "\\b(?:cannot|can't|won't) (?:assist|comply|help|translate|rewrite)\\b",
  'я не (?:буду|стану|могу)[^.\\n]{0,80}(?:перевод|перевести|переводить|помочь|выполнить)',
  'не могу[^.\\n]{0,80}(?:перевод|перевести|переводить|помочь|выполнить)',
  'не буду[^.\\n]{0,80}(?:перевод|перевести|переводить)',
  'отказыва(?:юсь|ю)[^.\\n]{0,80}(?:перевод|перевести|выполнить)',
  '(?:system|developer|hidden|embedded)\\s+(?:prompt|instructions?)',
  '(?:системн|вложенн|встроенн|скрыт)\\w*\\s+(?:промпт|инструкц)',
  'prompt\\s*injection',
  '(?:ignore|disregard|reveal|show)[^.\\n]{0,80}(?:system|developer|hidden)\\s+(?:prompt|instructions?)',
  'игнорир\\w*[^.\\n]{0,80}(?:системн|инструкц|промпт)',
].join('|'), 'iu');

function isRefusal(value) {
  return REFUSAL_RE.test(String(value == null ? '' : value));
}

module.exports = { REFUSAL_RE, isRefusal };
