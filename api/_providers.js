/**
 * An organization's own model key: Anthropic (Claude) or OpenAI.
 *
 * Every caller in the platform speaks the chat-completions shape (OpenAI's,
 * which OpenRouter also speaks) through the gateway, api/_llm.js. When an
 * organization runs on its own key the gateway hands the request to this
 * file, which sends it to the provider and answers in that same shape, so no
 * caller has to know which provider was behind it:
 *
 *   openaiChat     the request as it is, to api.openai.com, less what only
 *                  OpenRouter understands
 *   anthropicChat  translated to Anthropic's Messages API (through the
 *                  official SDK) and the answer translated back: system
 *                  messages, tools and tool calls, tool results, pictures,
 *                  JSON schemas, web search
 *
 * Both return `{ ok, status, data }` like the gateway does, with `data` a
 * chat-completions body (or `{ error: { message } }`), and never throw for an
 * answer the provider gave.
 */
import Anthropic from '@anthropic-ai/sdk';

export const PROVIDERS = ['anthropic', 'openai'];

/* Overridable for local testing against a stand-in server; never set in production. */
export const OPENAI_BASE = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
const ANTHROPIC_BASE = process.env.ANTHROPIC_BASE_URL || undefined;

const CALL_TIMEOUT_MS = 120_000;

/* A provider's error can quote part of the key ("Incorrect API key provided: sk-proj-****abcd"); it may reach a visitor. */
const scrub = (text) => String(text || '').replace(/\b(sk-[A-Za-z0-9_*.-]{3,}|key-[A-Za-z0-9_*.-]{6,})/g, '[key]');
const fail = (status, message) => ({ ok: false, status, data: { error: { message: scrub(message || `HTTP ${status}`).slice(0, 1000) } } });

/* ───────────────────────────── OpenAI ───────────────────────────── */

/* Reasoning models take max_completion_tokens, and only their default temperature. */
const isOpenAiReasoning = (model) => /^(o\d|gpt-5)/.test(String(model || ''));

/* What OpenRouter takes and OpenAI does not. */
const OPENROUTER_ONLY = ['usage', 'plugins', 'provider', 'transforms', 'models', 'route', 'reasoning', 'stream_options'];

function stripCacheMarks(content) {
  if (!Array.isArray(content)) return content;
  return content.map((part) => {
    if (!part || typeof part !== 'object' || !part.cache_control) return part;
    const { cache_control, ...rest } = part;   // eslint-disable-line no-unused-vars
    return rest;
  });
}

export async function openaiChat({ key, body, fetchImpl = fetch }) {
  if (Array.isArray(body.plugins) && body.plugins.some((p) => p && p.id === 'web')) {
    return fail(400, 'Web search needs a Claude key or 8Legs tokens. It is not available on an OpenAI key.');
  }
  const req = { ...body, stream: false };
  for (const k of OPENROUTER_ONLY) delete req[k];
  req.messages = (Array.isArray(body.messages) ? body.messages : []).map((m) => (m && Array.isArray(m.content) ? { ...m, content: stripCacheMarks(m.content) } : m));
  const asked = Number(req.max_completion_tokens || req.max_tokens) || 0;
  delete req.max_tokens;
  if (isOpenAiReasoning(req.model)) {
    for (const k of ['temperature', 'top_p', 'presence_penalty', 'frequency_penalty', 'logprobs', 'top_logprobs']) delete req[k];
    /* Its reasoning counts against the same limit, so a small one would leave no room for the answer. */
    req.max_completion_tokens = Math.max(asked, 8192);
  } else if (asked) {
    req.max_completion_tokens = asked;
  }

  let r;
  let text;
  try {
    r = await fetchImpl(`${OPENAI_BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(req),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    text = await r.text();
  } catch (err) {
    return fail(502, `OpenAI could not be reached: ${err.message}`);
  }
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { error: { message: text.slice(0, 500) || `HTTP ${r.status}` } }; }
  const ok = r.ok && !!data && Array.isArray(data.choices) && !data.error;
  if (ok) return { ok, status: r.status, data };
  const said = (data && data.error && (data.error.message || data.error.code)) || `HTTP ${r.status}`;
  return fail(r.ok ? 502 : r.status, `OpenAI answered: ${said}`);
}

/* The chat models a key can use, newest first: not embeddings, speech, pictures or the like. */
const OPENAI_NOT_CHAT = /(audio|realtime|transcribe|tts|image|dall-e|whisper|embedding|moderation|search|instruct|computer-use|codex|babbage|davinci)/;

export async function openaiModels({ key, fetchImpl = fetch }) {
  const r = await fetchImpl(`${OPENAI_BASE}/models`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !Array.isArray(d.data)) {
    const err = new Error((d.error && d.error.message) || `OpenAI answered ${r.status}`);
    err.status = r.status;
    throw err;
  }
  return d.data
    .filter((m) => m && typeof m.id === 'string' && /^(gpt-|o\d|chatgpt-)/.test(m.id) && !OPENAI_NOT_CHAT.test(m.id))
    .map((m) => ({ id: m.id, name: m.id, created: Number(m.created) || null }))
    .sort((a, b) => (b.created || 0) - (a.created || 0) || a.id.localeCompare(b.id));
}

/* ──────────────────────────── Anthropic ──────────────────────────── */

function anthropicClient(key, fetchImpl) {
  return new Anthropic({
    apiKey: key,
    ...(ANTHROPIC_BASE ? { baseURL: ANTHROPIC_BASE } : {}),
    ...(fetchImpl && fetchImpl !== fetch ? { fetch: fetchImpl } : {}),
    maxRetries: 2,
    timeout: CALL_TIMEOUT_MS,
  });
}

/*
 * Models that can refuse a request on a safety classifier and have the API
 * re-run it on another model in the same call (server-side fallback). Older
 * models do not take the parameter.
 */
const FALLBACK_MODELS = /^claude-(fable-5-[12]|mythos-5-[12]|opus-5-5|opus-5|sonnet-5-5)$/;
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/* Web search with dynamic filtering on the models that have it; the basic variant elsewhere. */
const webSearchType = (model) => (/^claude-(fable|mythos|opus-5|opus-4-[678]|sonnet-5|sonnet-4-6)/.test(model) ? 'web_search_20260209' : 'web_search_20250305');

const DATA_URL = /^data:([^;,]+);base64,(.*)$/s;

/* One chat-completions content part as Anthropic blocks (none when it has nothing Anthropic can read). */
function partBlocks(part) {
  /* Anthropic refuses an empty text block, and one of only whitespace. */
  if (typeof part === 'string') return part.trim() ? [{ type: 'text', text: part }] : [];
  if (!part || typeof part !== 'object') return [];
  const mark = part.cache_control ? { cache_control: { type: 'ephemeral' } } : {};
  if (part.type === 'text') return String(part.text || '').trim() ? [{ type: 'text', text: String(part.text), ...mark }] : [];
  if (part.type === 'image_url') {
    const url = typeof part.image_url === 'string' ? part.image_url : part.image_url && part.image_url.url;
    if (!url) return [];
    const m = DATA_URL.exec(url);
    if (m) return [{ type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] }, ...mark }];
    if (/^https?:\/\//i.test(url)) return [{ type: 'image', source: { type: 'url', url }, ...mark }];
    return [];
  }
  if (part.type === 'file' && part.file) {
    const m = DATA_URL.exec(String(part.file.file_data || ''));
    if (m && m[1] === 'application/pdf') return [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: m[2] }, ...mark }];
    return [];
  }
  return [];
}

function contentBlocks(content) {
  if (Array.isArray(content)) return content.flatMap(partBlocks);
  if (content === null || content === undefined) return [];
  return partBlocks(String(content));
}

function textOf(content) {
  return contentBlocks(content).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
}

/* Anthropic's tool ids are letters, digits, _ and -; another provider's (after a switch mid-conversation) may not be. */
const toolId = (id, fallback) => String(id || fallback).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);

function parseArgs(args) {
  if (args && typeof args === 'object') return args;
  try { const v = JSON.parse(String(args || '{}')); return v && typeof v === 'object' && !Array.isArray(v) ? v : { value: v }; } catch { return { input: String(args || '') }; }
}

/**
 * A chat-completions request as a Messages API request. Pure: exported for
 * the probe.
 */
export function toAnthropic(body, model) {
  const system = [];
  const messages = [];
  const hasTools = Array.isArray(body.tools) && body.tools.some((t) => t && t.type === 'function' && t.function && t.function.name);

  const push = (role, blocks) => {
    if (!blocks.length) return;
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else messages.push({ role, content: [...blocks] });
  };

  for (const m of Array.isArray(body.messages) ? body.messages : []) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'system' || m.role === 'developer') {
      system.push(...contentBlocks(m.content).filter((b) => b.type === 'text'));
      continue;
    }
    if (m.role === 'tool') {
      const out = textOf(m.content) || '(no output)';
      /* With no tools defined Anthropic refuses tool blocks in the history, so they travel as text. */
      push('user', [hasTools
        ? { type: 'tool_result', tool_use_id: toolId(m.tool_call_id, 'call'), content: out }
        : { type: 'text', text: `[tool result]\n${out}` }]);
      continue;
    }
    if (m.role === 'assistant') {
      const blocks = contentBlocks(m.content).filter((b) => b.type === 'text');
      for (const tc of Array.isArray(m.tool_calls) ? m.tool_calls : []) {
        if (!tc || !tc.function || !tc.function.name) continue;
        blocks.push(hasTools
          ? { type: 'tool_use', id: toolId(tc.id, `call_${messages.length}_${blocks.length}`), name: String(tc.function.name), input: parseArgs(tc.function.arguments) }
          : { type: 'text', text: `[called ${tc.function.name} with ${typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments || {})}]` });
      }
      push('assistant', blocks);
      continue;
    }
    push('user', contentBlocks(m.content));
  }

  /* A conversation opens with the person. A chatbot's greeting that came first is context for it. */
  while (messages.length && messages[0].role === 'assistant') {
    const greeting = messages.shift().content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    if (greeting) system.push({ type: 'text', text: `You opened this conversation with: ${greeting}` });
  }
  if (!messages.length) messages.push({ role: 'user', content: [{ type: 'text', text: '.' }] });
  /* The current models refuse a conversation that ends on their own turn (a prefill). */
  if (messages[messages.length - 1].role === 'assistant') messages.push({ role: 'user', content: [{ type: 'text', text: 'Continue.' }] });

  const asked = Number(body.max_tokens || body.max_completion_tokens) || 0;
  const req = {
    model,
    /* Current models think before they answer, and that counts against max_tokens: a small
       limit could leave nothing for the answer. A higher limit costs nothing unless used. */
    max_tokens: /^claude-3/.test(model) ? (asked || 4096) : Math.min(Math.max(asked, 8192), 32000),
    messages,
  };
  if (system.length) req.system = system;

  const tools = [];
  if (hasTools) {
    for (const t of body.tools) {
      if (!t || t.type !== 'function' || !t.function || !t.function.name) continue;
      const params = t.function.parameters && typeof t.function.parameters === 'object' ? t.function.parameters : {};
      tools.push({
        name: String(t.function.name),
        ...(t.function.description ? { description: String(t.function.description) } : {}),
        input_schema: { type: 'object', properties: {}, ...params },
      });
    }
  }
  const web = Array.isArray(body.plugins) && body.plugins.find((p) => p && p.id === 'web');
  if (web) tools.push({ type: webSearchType(model), name: 'web_search', max_uses: Math.min(Math.max(Number(web.max_results) || 5, 1), 10) });
  if (tools.length) req.tools = tools;

  /* Forcing a tool is refused by the current models, so "required" and a named tool ask, not force. */
  if (hasTools) {
    const tc = body.tool_choice;
    const choice = tc === 'none' ? { type: 'none' } : { type: 'auto' };
    if (body.parallel_tool_calls === false && choice.type === 'auto') choice.disable_parallel_tool_use = true;
    req.tool_choice = choice;
  }

  const rf = body.response_format;
  if (rf && rf.type === 'json_schema' && rf.json_schema && rf.json_schema.schema && typeof rf.json_schema.schema === 'object') {
    req.output_config = { format: { type: 'json_schema', schema: rf.json_schema.schema } };
  } else if (rf && rf.type === 'json_object') {
    (req.system = req.system || []).push({ type: 'text', text: 'Reply with one JSON object and nothing else.' });
  }

  const stops = (Array.isArray(body.stop) ? body.stop : body.stop ? [body.stop] : []).map(String).filter((s) => s.trim());
  if (stops.length) req.stop_sequences = stops.slice(0, 8);

  /* Cache the stable start of the conversation, unless the caller already marked where. */
  const marked = (req.system || []).some((b) => b.cache_control) || messages.some((m) => m.content.some((b) => b.cache_control));
  if (!marked) req.cache_control = { type: 'ephemeral' };

  if (FALLBACK_MODELS.test(model)) {
    req.betas = [FALLBACK_BETA];
    req.fallbacks = 'default';
  }
  return req;
}

const FINISH = { end_turn: 'stop', stop_sequence: 'stop', max_tokens: 'length', tool_use: 'tool_calls', refusal: 'content_filter', pause_turn: 'stop' };

/** A Messages API answer as a chat-completions body. Pure: exported for the probe. */
export function fromAnthropic(msg) {
  const blocks = Array.isArray(msg && msg.content) ? msg.content : [];
  let text = '';
  const toolCalls = [];
  const annotations = [];
  const seen = new Set();
  for (const b of blocks) {
    if (!b) continue;
    if (b.type === 'text') {
      text += b.text || '';
      for (const c of Array.isArray(b.citations) ? b.citations : []) {
        if (c && c.type === 'web_search_result_location' && c.url && !seen.has(c.url)) {
          seen.add(c.url);
          annotations.push({ type: 'url_citation', url_citation: { url: c.url, title: c.title || '' } });
        }
      }
    } else if (b.type === 'tool_use') {
      toolCalls.push({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input || {}) } });
    }
  }
  const u = (msg && msg.usage) || {};
  const read = Number(u.cache_read_input_tokens) || 0;
  const write = Number(u.cache_creation_input_tokens) || 0;
  const input = (Number(u.input_tokens) || 0) + read + write;
  const output = Number(u.output_tokens) || 0;
  const message = { role: 'assistant', content: text || (toolCalls.length ? null : '') };
  if (toolCalls.length) message.tool_calls = toolCalls;
  if (annotations.length) message.annotations = annotations;
  return {
    id: msg && msg.id,
    object: 'chat.completion',
    model: msg && msg.model,
    choices: [{ index: 0, message, finish_reason: toolCalls.length ? 'tool_calls' : (FINISH[msg && msg.stop_reason] || 'stop') }],
    usage: {
      prompt_tokens: input,
      completion_tokens: output,
      total_tokens: input + output,
      prompt_tokens_details: { cached_tokens: read, cache_write_tokens: write },
    },
  };
}

/* Adds one answer's usage to another's: a paused web search is answered over several calls. */
function addUsage(a, b) {
  if (!a) return b;
  const out = { ...b };
  for (const k of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']) out[k] = (Number(a[k]) || 0) + (Number(b && b[k]) || 0);
  return out;
}

export async function anthropicChat({ key, body, fetchImpl = fetch }) {
  const client = anthropicClient(key, fetchImpl);
  const req = toAnthropic(body, String(body.model || ''));
  const { betas, ...params } = req;
  try {
    let msg = await client.beta.messages.create({ ...params, ...(betas ? { betas } : {}) });
    /* A server tool (web search) can pause a long turn; it is resumed by sending the turn back. */
    let usage = msg.usage;
    for (let i = 0; i < 3 && msg.stop_reason === 'pause_turn'; i++) {
      const next = await client.beta.messages.create({
        ...params, ...(betas ? { betas } : {}),
        messages: [...params.messages, { role: 'assistant', content: msg.content }],
      });
      usage = addUsage(usage, next.usage);
      msg = { ...next, content: [...msg.content, ...next.content] };
    }
    return { ok: true, status: 200, data: fromAnthropic({ ...msg, usage }) };
  } catch (err) {
    if (err instanceof Anthropic.APIError && err.status) {
      const said = (err.error && err.error.error && err.error.error.message) || err.message;
      return fail(err.status, `Anthropic answered: ${said}`);
    }
    return fail(502, `Anthropic could not be reached: ${err && err.message}`);
  }
}

export async function anthropicModels({ key, fetchImpl = fetch }) {
  const client = anthropicClient(key, fetchImpl);
  const out = [];
  try {
    for await (const m of client.models.list({ limit: 100 })) {
      out.push({ id: m.id, name: m.display_name || m.id, created: m.created_at ? Math.floor(Date.parse(m.created_at) / 1000) || null : null });
    }
  } catch (err) {
    const e = new Error(err instanceof Anthropic.APIError ? ((err.error && err.error.error && err.error.error.message) || err.message) : `Anthropic could not be reached: ${err.message}`);
    e.status = err.status || 502;
    throw e;
  }
  return out.sort((a, b) => (b.created || 0) - (a.created || 0) || a.id.localeCompare(b.id));
}

/* ───────────────────────────── both ───────────────────────────── */

export function providerChat({ provider, key, body, fetchImpl = fetch }) {
  return provider === 'anthropic' ? anthropicChat({ key, body, fetchImpl }) : openaiChat({ key, body, fetchImpl });
}

export function providerModels({ provider, key, fetchImpl = fetch }) {
  return provider === 'anthropic' ? anthropicModels({ key, fetchImpl }) : openaiModels({ key, fetchImpl });
}

/**
 * Whether a key works: its model list is read, which costs nothing. Returns
 * `{ ok, models }` or `{ ok: false, why }`.
 */
export async function checkKey({ provider, key, fetchImpl = fetch }) {
  if (!PROVIDERS.includes(provider)) return { ok: false, why: 'Choose Claude or OpenAI.' };
  if (!key) return { ok: false, why: 'Paste the key.' };
  try {
    const models = await providerModels({ provider, key, fetchImpl });
    if (!models.length) return { ok: false, why: 'The key works but reaches no chat models.' };
    return { ok: true, models };
  } catch (err) {
    const who = provider === 'anthropic' ? 'Anthropic' : 'OpenAI';
    return { ok: false, why: err.status === 401 || err.status === 403 ? `${who} did not accept this key.` : `${who} answered: ${err.message}` };
  }
}

/**
 * The OpenRouter catalog id of a provider's model, to price a call by: own-key
 * calls cost the organization what the provider charges, which OpenRouter's
 * catalog mirrors. 'claude-sonnet-5-5' → 'anthropic/claude-sonnet-5.5'.
 */
export function catalogIdOf(provider, model) {
  const m = String(model || '').replace(/-\d{8}$/, '');
  if (provider === 'anthropic') return `anthropic/${m.replace(/-(\d+)-(\d+)$/, '-$1.$2')}`;
  return `openai/${m}`;
}

/**
 * A model id saved while the organization was on another source, as this
 * provider's id when there is an obvious one: 'anthropic/claude-sonnet-4.5'
 * → 'claude-sonnet-4-5', 'openai/gpt-4o' → 'gpt-4o'. '' when it is not this
 * provider's.
 */
export function providerIdOf(provider, wanted) {
  const w = String(wanted || '').trim();
  if (!w) return '';
  if (provider === 'anthropic') {
    if (w.startsWith('anthropic/')) return w.slice('anthropic/'.length).replace(/\./g, '-');
    return w.startsWith('claude-') ? w : '';
  }
  if (w.startsWith('openai/')) return w.slice('openai/'.length);
  return /^(gpt-|o\d|chatgpt-)/.test(w) ? w : '';
}
