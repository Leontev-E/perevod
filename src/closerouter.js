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
// Measured 2026-09-23: GPT-6 Astra (the main model since) on the /messages
// shim LOSES the system prompt, the forced tool and the image block — it
// answered a translation batch with "what should I do with these fragments?".
// On its native /responses the same call works (tool honoured, image read,
// ~5s). So messages() re-shapes every Anthropic-style call for a non-Anthropic
// model onto /responses; the agents keep speaking one dialect.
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
  } else if (status === 403 && /temporarily unavailable|provider.*unavailable|overloaded|retry shortly|try again/i.test(msg)) {
    err.modelUnavailable = true;
  } else if (status === 401 || status === 403) {
    err.auth = true;
  } else if (status === 404 || status === 400 && /model|not found|unsupported/i.test(msg)) {
    err.unsupported = true;
  }
  // One model down at its vendor (Fable 5 answered 502 "model_unavailable" for
  // a whole day) is not a gateway outage: the caller should move to the next
  // model at once instead of retrying, and the gateway breaker stays shut.
  const code = String((json && json.error && json.error.code) || '');
  if (status >= 500 && (code === 'model_unavailable' || /model is temporarily unavailable/i.test(msg))) err.modelUnavailable = true;
  // The gateway gives up on a call at 240 s with a 504 page (measured
  // 2026-09-24). That is the model being slow, not the gateway being down:
  // no retry on the same model, the chain hands the request to the backup.
  if (status === 504) err.timeout = true;
  return err;
}

async function request(path, body, { retries = 2, timeoutMs = 180000, method = 'POST', key, signal } = {}) {
  const url = cfg.closerouter.baseUrl.replace(/\/+$/, '') + path;
  let keySwitchesLeft = Math.max(0, settings.getCloserouterKeys().length - 1);
  let usedKey = key || activeKey();
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal && signal.aborted) {
      const e = new Error('closerouter request aborted');
      e.cancelled = true;
      throw e;
    }
    const ctrl = new AbortController();
    const onExternalAbort = () => ctrl.abort();
    if (signal) signal.addEventListener('abort', onExternalAbort, { once: true });
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method, headers: headers(usedKey), body: body == null ? undefined : JSON.stringify(body), signal: ctrl.signal,
      });
      // The timeout covers the BODY too: the gateway can send its headers at
      // once and then hold the answer for as long as the model thinks. With the
      // timer cleared on the headers, a planner call of job oeNl41Ls27Je hung
      // for 27+ minutes on 2026-09-24.
      const text = await res.text();
      clearTimeout(t);
      if (signal) signal.removeEventListener('abort', onExternalAbort);
      let json;
      try { json = text ? JSON.parse(text) : {}; } catch { json = { _raw: text }; }
      if (!res.ok) {
        const err = classify(res.status, json, url);
        if (err.credits && keySwitchesLeft > 0) {
          markKeyExhausted(usedKey);
          const next = activeKey();
          if (next && next !== usedKey) { usedKey = next; keySwitchesLeft--; attempt--; continue; }
        }
        if ((err.rateLimited || res.status >= 500) && !err.modelUnavailable && !err.timeout && attempt < retries) {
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
      if (signal) signal.removeEventListener('abort', onExternalAbort);
      if (signal && signal.aborted) {
        const ce = new Error('closerouter request cancelled');
        ce.cancelled = true;
        throw ce;
      }
      lastErr = e;
      if (e && (e.credits || e.auth || e.unsupported || e.modelUnavailable || e.cancelled)) throw e;
      // A call that ran into its timeout is not retried on the same model: a
      // hung GPT-6 Astra answer was re-sent with the full timeout up to three
      // times, holding one editor pass for minutes (job dg_4zIT9kouF). The
      // caller's model chain moves to the backup model at once instead.
      if (e && (e.timeout || e.name === 'AbortError' || /aborted|timeout/i.test(String(e.message || '')))) {
        e.timeout = true;
        throw e;
      }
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
async function messages({ model, system, messages: msgs, maxTokens = 8000, temperature, tools, toolChoice, timeoutMs, retries = 2, thinking, effort, signal }) {
  const mdl = model || cfg.closerouter.models.text;
  if (modelOpen(mdl) || likelyDown()) {
    const e = new Error('closerouter circuit open: ' + mdl); e.breaker = true; throw e;
  }
  if (!isAnthropic(mdl)) {
    return messagesViaResponses({ mdl, system, msgs, maxTokens, temperature, tools, toolChoice, timeoutMs, retries, effort, signal });
  }
  const body = { model: mdl, max_tokens: maxTokens, messages: msgs };
  if (system) body.system = system;
  if (typeof temperature === 'number' && !thinking) body.temperature = temperature;
  if (Array.isArray(tools) && tools.length) { body.tools = tools; if (toolChoice) body.tool_choice = toolChoice; }
  if (thinking && thinking.budget) body.thinking = { type: 'enabled', budget_tokens: thinking.budget };
  try {
    const json = await request('/messages', body, { retries, timeoutMs: timeoutMs || 180000, signal });
    const parts = Array.isArray(json.content) ? json.content : [];
    const text = parts.filter(p => p && p.type === 'text').map(p => p.text || '').join('');
    const toolUse = parts.find(p => p && p.type === 'tool_use' && p.input && typeof p.input === 'object');
    noteModelOk(mdl);
    return { text, toolInput: toolUse ? toolUse.input : null, stopReason: json.stop_reason, usage: json.usage || null, raw: json, model: mdl };
  } catch (e) {
    noteFailure(mdl, e);
    throw e;
  }
}

function noteFailure(mdl, e) {
  if (e && e.cancelled) return;
  if (!(e && (e.credits || e.auth))) noteModelFail(mdl);
  // A slow model (timeout) is not a gateway outage: the per-model breaker and
  // the backup chain handle it, the whole gateway must not fall back to kie.
  if (e && (e.status >= 500 || !e.status) && !e.breaker && !e.modelUnavailable && !e.timeout) noteGatewayFail();
}

// ---- Anthropic-shaped call on /responses (OpenAI models) ----------------------
function isAnthropic(model) { return /^anthropic\//i.test(String(model || '')); }

const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
// Reasoning effort never drops below the configured floor: the quality of the
// copy is the product. Measured 2026-09-23 on a 19-fragment nutra batch, Astra
// at "high" gave people full local names and swapped the source university for
// a local one; "medium" half-transliterated the names, "low" kept them — for
// 5 extra seconds.
function effortFor(effort) {
  const floor = cfg.closerouter.minEffort;
  const want = EFFORTS.includes(effort) ? effort : floor;
  return EFFORTS.indexOf(want) < EFFORTS.indexOf(floor) ? floor : want;
}
// Reasoning tokens are spent from max_output_tokens, so the answer keeps its
// full budget only if the reasoning gets headroom on top of it.
function outputBudget(maxTokens, effort) {
  const extra = { xhigh: 32000, max: 48000, high: 16000 }[effort] || 6000;
  return Math.min(128000, (maxTokens || 8000) + extra);
}

function flattenSystem(system) {
  if (Array.isArray(system)) return system.map(b => (b && typeof b.text === 'string' ? b.text : '')).filter(Boolean).join('\n\n');
  return system ? String(system) : '';
}

function toResponsesContent(content, role) {
  const textType = role === 'assistant' ? 'output_text' : 'input_text';
  if (typeof content === 'string') return [{ type: textType, text: content }];
  const out = [];
  for (const block of (Array.isArray(content) ? content : [])) {
    if (!block) continue;
    if (block.type === 'text') out.push({ type: textType, text: String(block.text || '') });
    else if (block.type === 'image' && block.source) {
      const src = block.source;
      const url = src.type === 'url' ? src.url : `data:${src.media_type || 'image/png'};base64,${src.data}`;
      if (url) out.push({ type: 'input_image', image_url: url });
    }
  }
  return out;
}

function toResponsesInput(msgs) {
  return (msgs || []).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: toResponsesContent(m.content, m.role) }));
}

function toResponsesToolChoice(choice) {
  if (!choice) return undefined;
  if (choice.type === 'tool' && choice.name) return { type: 'function', name: choice.name };
  if (choice.type === 'any') return 'required';
  if (choice.type === 'none') return 'none';
  return 'auto';
}

async function messagesViaResponses({ mdl, system, msgs, maxTokens, temperature, tools, toolChoice, timeoutMs, retries, effort, signal }) {
  const eff = effortFor(effort);
  const body = { model: mdl, stream: false, input: toResponsesInput(msgs), reasoning: { effort: eff }, max_output_tokens: outputBudget(maxTokens, eff) };
  const instructions = flattenSystem(system);
  if (instructions) body.instructions = instructions;
  if (typeof temperature === 'number') body.temperature = temperature;
  if (Array.isArray(tools) && tools.length) {
    body.tools = tools.map(t => ({ type: 'function', name: t.name, description: t.description || '', parameters: t.input_schema || { type: 'object' } }));
    const tc = toResponsesToolChoice(toolChoice);
    if (tc) body.tool_choice = tc;
  }
  try {
    const json = await request('/responses', body, { retries, timeoutMs: timeoutMs || 240000, signal });
    const toolInput = extractFunctionCallJson(json);
    const cut = json && json.status === 'incomplete' && /max_output_tokens/i.test(String((json.incomplete_details && json.incomplete_details.reason) || ''));
    noteModelOk(mdl);
    return {
      text: extractResponsesText(json),
      // A tool call cut at the output cap is partial JSON: report it the way
      // the Anthropic shape does so callers discard it instead of trusting it.
      toolInput: cut ? null : toolInput,
      stopReason: cut ? 'max_tokens' : (toolInput ? 'tool_use' : 'end_turn'),
      usage: json.usage || null, raw: json, model: mdl,
    };
  } catch (e) {
    noteFailure(mdl, e);
    throw e;
  }
}

// Forced single tool call -> typed JSON. Never throws for a "no tool" reply.
async function messagesTool({ model, system, messages: msgs, toolName = 'emit', description = 'Return the structured result.', schema, maxTokens = 8000, temperature = 0, timeoutMs, retries, effort, signal }) {
  const tools = [{ name: toolName, description, input_schema: schema || { type: 'object', additionalProperties: true } }];
  const r = await messages({ model, system, messages: msgs, maxTokens, temperature, tools, toolChoice: { type: 'tool', name: toolName }, timeoutMs, retries, effort, signal });
  if (r.toolInput) return { obj: r.toolInput, via: 'tool', stopReason: r.stopReason, usage: r.usage, raw: r.raw, model: r.model };
  const obj = extractJson(r.text);
  return { obj: (obj && typeof obj === 'object') ? obj : null, via: obj ? 'text' : 'none', stopReason: r.stopReason, usage: r.usage, raw: r.raw, text: r.text, model: r.model };
}

// ---- OpenAI-style chat completions -------------------------------------------
async function chat({ model, messages: msgs, maxTokens = 8000, temperature = 0, jsonMode = false, tools, toolChoice, reasoningEffort, timeoutMs, retries = 1, signal }) {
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
    const json = await request('/chat/completions', body, { retries, timeoutMs: timeoutMs || 240000, signal });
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
    noteFailure(mdl, e);
    throw e;
  }
}

async function chatJson(args) {
  const r = await chat({ ...args, jsonMode: args.jsonMode !== false && !args.tools });
  const obj = r.toolInput || extractJson(r.text);
  return { obj: (obj && typeof obj === 'object') ? obj : null, via: r.toolInput ? 'tool' : (obj ? 'text' : 'none'), text: r.text, usage: r.usage, raw: r.raw, model: r.model };
}

// ---- OpenAI Responses (GPT with reasoning effort) -----------------------------
async function responses({ model, instructions, input, effort = 'low', tools, toolChoice, timeoutMs, retries = 1, signal }) {
  const mdl = model || cfg.closerouter.models.gpt;
  if (modelOpen(mdl) || likelyDown()) {
    const e = new Error('closerouter circuit open: ' + mdl); e.breaker = true; throw e;
  }
  const shaped = typeof input === 'string' ? [{ role: 'user', content: [{ type: 'input_text', text: input }] }] : input;
  const body = { model: mdl, stream: false, input: shaped, reasoning: { effort: isAnthropic(mdl) ? effort : effortFor(effort) } };
  if (instructions) body.instructions = instructions;
  if (Array.isArray(tools) && tools.length) body.tools = tools;
  if (toolChoice) body.tool_choice = toolChoice;
  try {
    const json = await request('/responses', body, { retries, timeoutMs: timeoutMs || 300000, signal });
    noteModelOk(mdl);
    return { text: extractResponsesText(json), toolInput: extractFunctionCallJson(json), raw: json, usage: json.usage || null, model: mdl };
  } catch (e) {
    noteFailure(mdl, e);
    throw e;
  }
}

async function responsesTool({ model, instructions, input, toolName = 'emit', description = 'Return the structured result.', schema, effort, timeoutMs, retries, signal }) {
  const tools = [{ type: 'function', name: toolName, description, parameters: schema || { type: 'object' } }];
  const r = await responses({ model, instructions, input, effort, tools, toolChoice: { type: 'function', name: toolName }, timeoutMs, retries, signal });
  const obj = r.toolInput || extractJson(r.text);
  return { obj: (obj && typeof obj === 'object') ? obj : null, via: r.toolInput ? 'tool' : (obj ? 'text' : 'none'), text: r.text, raw: r.raw, usage: r.usage, model: r.model };
}

// ---- Account -------------------------------------------------------------------
// /credits answers {total_credits, total_usage} in USD. On closerouter total_credits
// IS the current balance (equals «Баланс» in the dashboard) and total_usage is the
// lifetime spend — NOT OpenRouter's "purchased vs used". 2026-10-06 the old
// total - usage gave 41.77 - 102.16 = -60.39 and blocked every job with $41 on the
// account. Returns { remaining, total, used } or null.
async function getCredits({ timeoutMs = 15000, key } = {}) {
  const json = await request('/credits', null, { method: 'GET', retries: 1, timeoutMs, key });
  const d = (json && (json.data || json)) || {};
  const num = (v) => (typeof v === 'number' ? v : (typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null));
  const total = num(d.total_credits ?? d.total ?? d.limit ?? d.credits);
  const used = num(d.total_usage ?? d.used ?? d.usage);
  let remaining = num(d.remaining ?? d.balance ?? d.available);
  if (remaining == null && total != null) remaining = total;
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
  let sawAuth = false;
  let best = null;
  for (const key of keys) {
    let c = null;
    try { c = await getCredits({ key }); }
    catch (e) {
      if (e && e.credits) { markKeyExhausted(key); continue; }
      if (e && e.auth) { markKeyExhausted(key); sawAuth = true; continue; }
      sawUnknown = true; continue;
    }
    if (!c || c.remaining == null) { sawUnknown = true; continue; }
    if (c.remaining > 0) return { ok: true, balance: c.remaining };
    markKeyExhausted(key);
    if (best == null || c.remaining > best) best = c.remaining;
  }
  if (sawUnknown) return { ok: true, balance: null, unknown: true };
  if (sawAuth) return {
    ok: false, auth: true, balance: null,
    message: 'closerouter.dev отклонил API-ключ: ключ недействителен или доступ запрещён. ' +
      'Проверьте и замените ключ в «Настройках». Баланс по отклонённому ключу проверить нельзя.',
  };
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
