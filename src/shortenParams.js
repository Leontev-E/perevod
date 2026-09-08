'use strict';
const { parseVerticalParams } = require('./vertical');

const TARGET_MIN = 100;
const TARGET_MAX = 20000;
const PERCENT_MIN = 5;
const PERCENT_MAX = 85;
const INSTRUCTIONS_MAX = 2000;

function integerInRange(value, min, max, label) {
  const raw = String(value == null ? '' : value).trim();
  if (!/^\d+$/.test(raw)) throw new RangeError(`${label}: укажите целое число от ${min} до ${max}`);
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw new RangeError(`${label}: допустимый диапазон от ${min} до ${max}`);
  }
  return n;
}

function parseShortenParams(body) {
  const b = body || {};
  const shortenMode = String(b.shortenMode || '').trim().toLowerCase();
  if (shortenMode !== 'target' && shortenMode !== 'percent') {
    throw new RangeError('Неизвестный режим сокращения');
  }

  const targetWords = shortenMode === 'target'
    ? integerInRange(b.targetWords, TARGET_MIN, TARGET_MAX, 'Количество слов')
    : null;
  const reductionPercent = shortenMode === 'percent'
    ? integerInRange(b.reductionPercent, PERCENT_MIN, PERCENT_MAX, 'Процент сокращения')
    : null;
  const mustPreserve = String(b.mustPreserve || '').trim().slice(0, INSTRUCTIONS_MAX);

  return {
    operation: 'shorten',
    shortenMode,
    targetWords,
    reductionPercent,
    mustPreserve,
    // "Change the vertical": re-target the copy to another health topic before shortening.
    ...parseVerticalParams(b),
  };
}

module.exports = {
  parseShortenParams,
  TARGET_MIN,
  TARGET_MAX,
  PERCENT_MIN,
  PERCENT_MAX,
  INSTRUCTIONS_MAX,
};
