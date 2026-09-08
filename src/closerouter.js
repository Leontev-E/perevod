'use strict';
// Thin client for closerouter.dev — an OpenAI/Anthropic-compatible gateway that
// fronts the live Claude / GPT / Gemini / DeepSeek models on one key.
//  - /messages          Anthropic Messages shape (system, tools, tool_choice, images)
//  - /chat/completions  OpenAI chat shape (json_object, function tools, image_url)
//  - /responses         OpenAI Responses shape (reasoning.effort, function tools)
//  - /credits           account balance
// Measured 2026-09-08 with the owner's key: Sonnet 5 answers a tool call on a
// nutra batch in ~5s and never refuses when the reply is a forced tool call;
// the SAME batch asked as plain JSON is refused. Gemini 3.1 Pro answers in
// ~12s, GPT-5.5 in 45–100s. Opus 5 refuses nutra copy either way.
const cfg = require('./config');
const settings = require('./settings');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Provider-wide state: out-of-credits is sticky for a while so a job stops
// instead of grinding through hundreds of doomed calls; a whole-gateway outage
// opens a breaker so callers fall through to kie.ai without waiting.
const STATE = { creditsAt: 0, creditsMsg: '', fails: 0, until: 0 };
const CREDITS_WINDOW_MS = 10 * 60 * 1000;
const modelBreakers = new Map(); // model -> { fails, until }

function enabled() { return settings.hasCloserouterKey(); }
function creditsExhausted() { return STATE.creditsAt > 0 && Date.now() - STATE.creditsAt < CREDITS_WINDOW_MS; }
function creditsMessage() { return STATE.creditsMsg; }
function likelyDown() { return Date.now() < STATE.until; }
function noteGatewayFail() { if (++STATE.fails >= 4) STATE.until = Date.now() + 5 * 60 * 1000; }
function noteGatewayOk() { STATE.fails = 0; STATE.until = 0; }

function breakerFor(model) {
  let b = modelBreakers.get(model);
  if (!b) { b = { fails: 0, until: 0 }; modelBreakers.set(model, b); }
  return b;
}
function modelOpen(model) { return Date.now() < breakerFor(model).until; }
function noteModelFail(model) { const b = breakerFor(model); if (++b.fails >= 4) b.until = Date.now() + 90000; }
function noteModelOk(model) { const b = breakerFor(model); b.fails = 0; b.until = 0; }

// ---- key pool (same contract as kie: first key with credits is the active one) ----
const KEY_EXHAUSTED = new Map();
const KEY_RECHECK_MS = 30 * 60 * 1000;
function keyIsUsable(key) { const at = KEY_EXHAUSTED.get(key) || 0; return !at || Date.now() - at > KEY_RECHECK_MS; }
function activeKey() { const keys = settings.getCloserouterKeys(); return keys.find(keyIsUsable) || keys[0] || ''; }
function markKeyExhausted(key) { if (key) KEY_EXHAUSTED.set(key, Date.now()); }
function markKeyOk(key) { if (key) KEY_EXHAUSTED.delete(key); }

function headers(key) {
  return {
    Authorization: `Bearer ${key || activeKey()}`,
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01',
  };
}

function classify(status, json, url) {
  const msg = String((json && json.error && (json.error.message || json.error)) || (json && json.message) || (json && json._raw) || '').trim();
  const err = new Error(`closerouter ${status} :: ${msg.slice(0, 240)} (${url})`);
  err.status = status;
  err.providerMsg = msg;
  if (status === 402 || /insufficient (credits|balance|funds)|out of credits|quota exceeded/i.test(msg)) {
    err.credits = true; STATE.creditsAt = Date.now(); STATE.creditsMsg = msg;
  } else if (status === 429) {
    err.rateLimited = true;
  } else if (status === 401 || status === 403) {
    err.auth = true;
  } else if (status === 404 || status === 400 && /model|not found|unsupported/i.test(msg)) {
    err.unsupported = true;
  }
  return err;
}

async function request(path, body, { retries = 2, timeoutMs = 180000, method = 'POST', key } = {}) {
  const url = cfg.closerouter.baseUrl.replace(/\/+$/, '') + path;
  let keySwitchesLeft = Math.max(0, settings.getCloserouterKeys().length - 1);
  let usedKey = key || activeKey();
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method, headers: headers(usedKey), body: body == null ? undefined : JSON.stringify(body), signal: ctrl.signal,
      });
      clearTimeout(t);
      const text = await res.text();
      let json;
      try { json = text ? JSON.parse(text) : {}; } catch { json = { _raw: text }; }
      if (!res.ok) {
        const err = classify(res.status, json, url);
        if (err.credits && keySwitchesLeft > 0) {
          markKeyExhausted(usedKey);
          const next = activeKey();
          if (next && next !== usedKey) { usedKey = next; keySwitchesLeft--; attempt--; continue; }
        }
        if ((err.rateLimited || res.status >= 500) && attempt < retries) {
          await sleep((err.rateLimited ? 2500 : 1000) * (attempt + 1));
          continue;
        }
        throw err;
      }
      markKeyOk(usedKey);
      noteGatewayOk();
      STATE.creditsAt = 0; STATE.creditsMsg = '';
      return json;
    } catch (e) {
      clearTimeout(t);
      lastErr = e;
      if (e && (e.credits || e.auth || e.unsupported)) throw e;
      if (attempt < retries) { await sleep(800 * (attempt + 1)); continue; }
      throw e;
    }
  }
  throw lastErr || new Error('closerouter: request failed ' + url);
}

// ---- Anthropic-style messages -------------------------------------------------
// system: string | [{type:'text', text, cache_control?}]. The stable part of a
// system prompt is worth marking cache_control:{type:'ephemeral'}: a job sends
// the same house rules and brief on every batch.
async function messages({ model, system, messages: msgs, maxTokens = 8000, temperature, tools, toolChoice, timeoutMs, retries = 2, thinking }) {
  const mdl = model || cfg.closerouter.models.text;
  if (modelOpen(mdl) || likelyDown()) {
    const e = new Error('closerouter circuit open: ' + mdl); e.breaker = true; throw e;
  }
  const body = { model: mdl, max_tokens: maxTokens, messages: msgs };
  if (system) body.system = system;
  if (typeof temperature === 'number' && !thinking) body.temperature = temperature;
  if (Array.isArray(tools) && tools.length) { body.tools = tools; if (toolChoice) body.tool_choice = toolChoice; }
  if (thinking && thinking.budget) body.thinking = { type: 'enabled', budget_tokens: thinking.budget };
  try {
    const json = await request('/messages', body, { retries, timeoutMs: timeoutMs || 180000 });
    const parts = Array.isArray(json.content) ? json.content : [];
    const text = parts.filter(p => p && p.type === 'text').map(p => p.text || '').join('');
    const toolUse = parts.find(p => p && p.type === 'tool_use' && p.input && typeof p.input === 'object');
    noteModelOk(mdl);
    return { text, toolInput: toolUse ? toolUse.input : null, stopReason: json.stop_reason, usage: json.usage || null, raw: json, model: mdl };
  } catch (e) {
    if (!(e && (e.credits || e.auth))) noteModelFail(mdl);
    if (e && (e.status >= 500 || !e.status) && !e.breaker) noteGatewayFail();
    throw e;
  }
}

// Forced single tool call -> typed JSON. Never throws for a "no tool" reply.
async function messagesTool({ model, system, messages: msgs, toolName = 'emit', description = 'Return the structured result.', schema, maxTokens = 8000, temperature = 0, timeoutMs, retries }) {
  const tools = [{ name: toolName, description, input_schema: schema || { type: 'object', additionalProperties: true } }];
  const r = await messages({ model, system, messages: msgs, maxTokens, temperature, tools, toolChoice: { type: 'tool', name: toolName }, timeoutMs, retries });
  if (r.toolInput) return { obj: r.toolInput, via: 'tool', stopReason: r.stopReason, usage: r.usage, raw: r.raw, model: r.model };
  const obj = extractJson(r.text);
  return { obj: (obj && typeof obj === 'object') ? obj : null, via: obj ? 'text' : 'none', stopReason: r.stopReason, usage: r.usage, raw: r.raw, text: r.text, model: r.model };
}

// ---- OpenAI-style chat completions -------------------------------------------
async function chat({ model, messages: msgs, maxTokens = 8000, temperature = 0, jsonMode = false, tools, toolChoice, reasoningEffort, timeoutMs, retries = 1 }) {
  const mdl = model || cfg.closerouter.models.chatFallbacks[0];
  if (modelOpen(mdl) || likelyDown()) {
    const e = new Error('closerouter circuit open: ' + mdl); e.breaker = true; throw e;
  }
  const body = { model: mdl, messages: msgs, max_tokens: maxTokens };
  if (typeof temperature === 'number') body.temperature = temperature;
  if (jsonMode) body.response_format = { type: 'json_object' };
  if (Array.isArray(tools) && tools.length) { body.tools = tools; if (toolChoice) body.tool_choice = toolChoice; }
  if (reasoningEffort) body.reasoning_effort = reasoningEffort;
  try {
    const json = await request('/chat/completions', body, { retries, timeoutMs: timeoutMs || 240000 });
    const choice = json && json.choices && json.choices[0];
    const message = (choice && choice.message) || {};
    let toolInput = null;
    const call = Array.isArray(message.tool_calls) && message.tool_calls[0];
    if (call && call.function && typeof call.function.arguments === 'string') toolInput = extractJson(call.function.arguments);
    const content = typeof message.content === 'string' ? message.content
      : (Array.isArray(message.content) ? message.content.map(c => c && (c.text || '')).join('') : '');
    noteModelOk(mdl);
    return { text: content, toolInput, finishReason: choice && choice.finish_reason, usage: json.usage || null, raw: json, model: mdl };
  } catch (e) {
    if (!(e && (e.credits || e.auth))) noteModelFail(mdl);
    if (e && (e.status >= 500 || !e.status) && !e.breaker) noteGatewayFail();
    throw e;
  }
}

async function chatJson(args) {
  const r = await chat({ ...args, jsonMode: args.jsonMode !== false && !args.tools });
  const obj = r.toolInput || extractJson(r.text);
  return { obj: (obj && typeof obj === 'object') ? obj : null, via: r.toolInput ? 'tool' : (obj ? 'text' : 'none'), text: r.text, usage: r.usage, raw: r.raw, model: r.model };
}

// ---- OpenAI Responses (GPT with reasoning effort) -----------------------------
async function responses({ model, instructions, input, effort = 'low', tools, toolChoice, timeoutMs, retries = 1 }) {
  const mdl = model || cfg.closerouter.models.gpt;
  if (modelOpen(mdl) || likelyDown()) {
    const e = new Error('closerouter circuit open: ' + mdl); e.breaker = true; throw e;
  }
  const shaped = typeof input === 'string' ? [{ role: 'user', content: [{ type: 'input_text', text: input }] }] : input;
  const body = { model: mdl, stream: false, input: shaped, reasoning: { effort } };
  if (instructions) body.instructions = instructions;
  if (Array.isArray(tools) && tools.length) body.tools = tools;
  if (toolChoice) body.tool_choice = toolChoice;
  try {
    const json = await request('/responses', body, { retries, timeoutMs: timeoutMs || 300000 });
    noteModelOk(mdl);
    return { text: extractResponsesText(json), toolInput: extractFunctionCallJson(json), raw: json, usage: json.usage || null, model: mdl };
  } catch (e) {
    if (!(e && (e.credits || e.auth))) noteModelFail(mdl);
    if (e && (e.status >= 500 || !e.status) && !e.breaker) noteGatewayFail();
    throw e;
  }
}

async function responsesTool({ model, instructions, input, toolName = 'emit', description = 'Return the structured result.', schema, effort, timeoutMs, retries }) {
  const tools = [{ type: 'function', name: toolName, description, parameters: schema || { type: 'object' } }];
  const r = await responses({ model, instructions, input, effort, tools, toolChoice: { type: 'function', name: toolName }, timeoutMs, retries });
  const obj = r.toolInput || extractJson(r.text);
  return { obj: (obj && typeof obj === 'object') ? obj : null, via: r.toolInput ? 'tool' : (obj ? 'text' : 'none'), text: r.text, raw: r.raw, usage: r.usage, model: r.model };
}

// ---- Account -------------------------------------------------------------------
// /credits answers {total, used, remaining?} in USD; shapes vary slightly, so
// every plausible field is read. Returns { remaining, total, used } or null.
async function getCredits({ timeoutMs = 15000, key } = {}) {
  const json = await request('/credits', null, { method: 'GET', retries: 1, timeoutMs, key });
  const d = (json && (json.data || json)) || {};
  const num = (v) => (typeof v === 'number' ? v : (typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null));
  const total = num(d.total_credits ?? d.total ?? d.limit ?? d.credits);
  const used = num(d.total_usage ?? d.used ?? d.usage);
  let remaining = num(d.remaining ?? d.balance ?? d.available);
  if (remaining == null && total != null && used != null) remaining = total - used;
  if (remaining == null && total == null && used == null) return null;
  return { remaining, total, used };
}

async function getBalances({ timeoutMs = 15000 } = {}) {
  const keys = settings.getCloserouterKeys();
  return Promise.all(keys.map(async key => {
    try {
      const c = await getCredits({ timeoutMs, key });
      return { masked: settings.mask(key), balance: c ? c.remaining : null, total: c ? c.total : null, used: c ? c.used : null };
    } catch (e) {
      if (e && e.credits) return { masked: settings.mask(key), balance: 0 };
      return { masked: settings.mask(key), balance: null, error: true };
    }
  }));
}

// Preflight: a job may start if any stored key still has credits. An unknown
// balance never blocks a paid account.
async function checkBudget() {
  const keys = settings.getCloserouterKeys();
  if (!keys.length) return { ok: false, missing: true, message: 'Ключ closerouter.dev не задан — укажите его в «Настройках».' };
  let sawUnknown = false;
  let best = null;
  for (const key of keys) {
    let c = null;
    try { c = await getCredits({ key }); }
    catch (e) {
      if (e && e.credits) { markKeyExhausted(key); continue; }
      if (e && e.auth) { markKeyExhausted(key); best = best == null ? 0 : best; continue; }
      sawUnknown = true; continue;
    }
    if (!c || c.remaining == null) { sawUnknown = true; continue; }
    if (c.remaining > 0) return { ok: true, balance: c.remaining };
    markKeyExhausted(key);
    if (best == null || c.remaining > best) best = c.remaining;
  }
  if (sawUnknown) return { ok: true, balance: null, unknown: true };
  return { ok: false, balance: best, message: creditsInsufficientMessage(best) };
}

function creditsInsufficientMessage(balance) {
  const shown = typeof balance === 'number' ? ` Остаток: $${balance.toFixed(2)}.` : '';
  const keys = settings.getCloserouterKeys().length;
  const plural = keys > 1 ? ` Проверены все ключи (${keys}).` : '';
  return `На closerouter.dev закончились кредиты — ИИ-модели не могут выполнить ни одного запроса.${shown}${plural} ` +
    'Пополните баланс на closerouter.dev (или добавьте второй ключ в «Настройках») и запустите задание заново.';
}

// ---- helpers -------------------------------------------------------------------
function extractResponsesText(json) {
  if (!json) return '';
  if (typeof json.output_text === 'string' && json.output_text) return json.output_text;
  const out = json.output || json.outputs;
  if (Array.isArray(out)) {
    const chunks = [];
    for (const item of out) {
      if (!item) continue;
      if (item.type === 'message' || item.role === 'assistant') {
        for (const c of (item.content || [])) {
          if (c && (c.type === 'output_text' || c.type === 'text' || typeof c.text === 'string')) chunks.push(c.text || '');
        }
      } else if (typeof item.text === 'string') chunks.push(item.text);
    }
    if (chunks.length) return chunks.join('');
  }
  return '';
}

function extractFunctionCallJson(raw) {
  const output = raw && (raw.output || raw.outputs);
  if (!Array.isArray(output)) return null;
  for (const item of output) {
    if (!item || (item.type !== 'function_call' && item.type !== 'tool_call')) continue;
    const value = item.arguments != null ? item.arguments : item.input;
    if (value && typeof value === 'object') return value;
    if (typeof value === 'string') { const parsed = extractJson(value); if (parsed && typeof parsed === 'object') return parsed; }
  }
  return null;
}

function extractJson(text) {
  if (!text) return null;
  let s = String(text).trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  try { return JSON.parse(s); } catch { /* fall through */ }
  const start = s.search(/[{[]/);
  if (start < 0) return null;
  const open = s[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) { try { return JSON.parse(s.slice(start, i + 1)); } catch { return null; } }
    }
  }
  return null;
}

module.exports = {
  enabled, likelyDown, creditsExhausted, creditsMessage, creditsInsufficientMessage,
  messages, messagesTool, chat, chatJson, responses, responsesTool,
  getCredits, getBalances, checkBudget, activeKey,
  extractJson, request,
  _state: STATE,
};
