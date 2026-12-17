/**
 * The thinking half of 8Legs Studio: what it reads from the platform (the
 * chatbots, automations, apps and tables a creation is about), the prompt it
 * improves, the design skill and the model it picks, the plan it proposes, the
 * slides it writes, the changes it makes when asked in words, and the brand
 * kits and skills it writes.
 *
 * Every call is on the organization's own writing model (its key or 8Legs
 * tokens), through llmFetch, so a presentation can be written on any source;
 * only pictures and clips need 8Legs tokens (api/_studioGen.js).
 */
import { sql } from './_db.js';
import { llmFetch, replyText } from './_llm.js';
import { getUserSettings, resolveApiConfig, configUsable, NOT_SET_UP_MESSAGE } from './_settings.js';
import { visible, accessTo, allows } from './_access.js';
import { safeFetch } from './_netGuard.js';
import { fail } from './_studioStore.js';
import { modelLine, preferred, fitAspect } from './_studioModels.js';
import { IMAGE_CRAFT, VIDEO_CRAFT, modelNote, shelf, wantsCheap } from './_studioCraft.js';

const clip = (v, n) => { const t = String(v == null ? '' : v); return t.length > n ? `${t.slice(0, n)}…` : t; };
const isHebrew = (t) => /[֐-׿]/.test(String(t || ''));
export const newKey = () => Math.random().toString(36).slice(2, 10);

/* ─────────────────── the writing model ─────────────────── */

/** The config the Studio writes with: the person's organization's model, or `writer` on 8Legs tokens. */
export async function writerCfg(userId, writer = '') {
  const settings = await getUserSettings(userId);
  const cfg = resolveApiConfig(settings, writer ? { model: writer } : {});
  if (!configUsable(cfg)) throw fail(NOT_SET_UP_MESSAGE, 402, 'NOT_SET_UP');
  return cfg;
}

/** The first JSON object in a model's answer. */
export function parseJsonAnswer(text) {
  const t = String(text || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(t.slice(start, end + 1)); } catch { /* try once more, without trailing commas */ }
  try { return JSON.parse(t.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1')); } catch { return null; }
}

/** One call to the writing model that must answer with a JSON object. */
export async function askJson({ cfg, meta, system, prompt, maxTokens = 4000, images = [] }) {
  const content = images.length
    ? [{ type: 'text', text: prompt }, ...images.map((url) => ({ type: 'image_url', image_url: { url } }))]
    : prompt;
  const messages = [{ role: 'system', content: `${system}\n\nAnswer with one JSON object and nothing else: no prose before or after it, no code fence.` }, { role: 'user', content }];
  for (let attempt = 0; attempt < 2; attempt++) {
    const { ok, status, data } = await llmFetch({ cfg, meta, body: { messages, max_tokens: maxTokens, temperature: 0.6 } });
    if (!ok) {
      const said = (data && data.error && (data.error.message || data.error.code)) || `HTTP ${status}`;
      throw fail(`The writing model could not answer: ${said}`, status === 402 ? 402 : 502, (data && data.error && data.error.code) || 'WRITER_FAILED');
    }
    const parsed = parseJsonAnswer(replyText(data));
    if (parsed) return parsed;
    messages.push({ role: 'assistant', content: replyText(data).slice(0, 4000) }, { role: 'user', content: 'That was not valid JSON. Send the same answer again as one valid JSON object only.' });
  }
  throw fail('The writing model did not answer in a form the Studio can read. Try again.', 502, 'WRITER_FAILED');
}

/* ─────────────────── what the Studio reads from the platform ─────────────────── */

const mask = (t) => String(t || '')
  .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, (m) => `${m[0]}…@${m.split('@')[1]}`)
  .replace(/\+?\d[\d\s-]{6,}\d/g, (m) => m.replace(/\d(?=[\d\s-]{2,}$)/g, '•'));

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (typeof x === 'string' ? x : (x && x.text) || '')).join(' ') : '');

/** Everything in the organization this person may see, by name: for the About picker and for spotting names in the words. */
export async function platformItems(me) {
  if (!me || !me.orgId) return [];
  const [agents, automations, apps, tables] = await Promise.all([
    sql`select id, org_id, data->>'name' as name, data->'avatar' as avatar from agents where org_id = ${me.orgId}`,
    sql`select id, org_id, data->>'name' as name from automations where org_id = ${me.orgId}`,
    sql`select id, org_id, data->>'name' as name from apps where org_id = ${me.orgId}`,
    sql`select id, org_id, name from data_tables where org_id = ${me.orgId}`,
  ]);
  const out = [];
  const add = async (kind, rows) => {
    for (const { row } of await visible(me, kind, rows)) if (row.name) out.push({ kind, id: row.id, name: row.name, avatar: row.avatar || undefined });
  };
  await add('agent', agents);
  await add('automation', automations);
  await add('app', apps);
  await add('table', tables);
  return out;
}

/* The names in someone's words that are things on the platform. */
export function mentioned(items, words) {
  const w = String(words || '').toLowerCase();
  return items.filter((it) => it.name.length >= 3 && w.includes(it.name.toLowerCase())).slice(0, 4);
}

async function agentBrief(user, me, id) {
  const { level, item } = await accessTo(user, 'agent', id, me);
  if (!item || !allows(level, 'view')) return null;
  const [row] = await sql`select data from agents where id = ${item.id}`;
  const a = (row && row.data) || {};
  const sessions = await sql`
    select id, source, messages, started_at from chat_sessions
    where agent_id = ${item.id} and source <> 'test' and jsonb_array_length(messages) >= 3
    order by updated_at desc limit 4
  `.catch(() => []);
  const conversations = sessions.map((s) => ({
    id: s.id,
    channel: s.source,
    at: s.started_at,
    lines: (Array.isArray(s.messages) ? s.messages : [])
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant' || m.role === 'agent') && textOf(m.content).trim())
      .slice(0, 12).map((m) => ({ from: m.role === 'user' ? 'user' : 'bot', text: clip(mask(textOf(m.content).trim()), 280) })),
  })).filter((c) => c.lines.length >= 2);
  return {
    kind: 'agent', id: item.id, name: a.name || 'AI Agent', avatar: a.avatar || null,
    text: [
      `AI Agent "${a.name || ''}"`,
      a.openingMessage ? `Opening message: ${clip(a.openingMessage, 300)}` : '',
      a.basePrompt ? `What it is told (base prompt): ${clip(a.basePrompt, 2500)}` : '',
      (a.skills || []).length ? `Skills: ${(a.skills || []).map((s) => `${s.name}${s.description ? ` (${clip(s.description, 160)})` : ''}`).join('; ')}` : '',
      (a.tools || []).length ? `Tools it can use: ${(a.tools || []).map((t) => `${t.name}${t.description ? ` (${clip(t.description, 120)})` : ''}`).join('; ')}` : '',
      a.whatsapp && (a.whatsapp.enabled || a.whatsapp.phoneNumberId) ? 'Channels: WhatsApp' : '',
    ].filter(Boolean).join('\n'),
    conversations,
  };
}

async function automationBrief(user, me, id) {
  const { level, item } = await accessTo(user, 'automation', id, me);
  if (!item || !allows(level, 'view')) return null;
  const [row] = await sql`select data, enabled from automations where id = ${item.id}`;
  const a = (row && row.data) || {};
  const [runs] = await sql`
    select count(*)::int as n, count(*) filter (where status = 'done')::int as ok, count(*) filter (where status = 'failed')::int as failed
    from automation_runs where automation_id = ${item.id} and mode = 'live' and started_at > now() - interval '30 days'
  `.catch(() => [null]);
  return {
    kind: 'automation', id: item.id, name: a.name || 'Automation',
    text: [
      `Automation "${a.name || ''}"${row && row.enabled ? ' (live)' : ''}`,
      a.description ? `What it does: ${clip(a.description, 800)}` : '',
      a.trigger ? `Starts on: ${a.trigger.type}` : '',
      (a.steps || []).length ? `Steps: ${(a.steps || []).map((s) => `${s.name || s.type} [${s.type}]`).join(' → ')}` : '',
      runs && runs.n ? `Runs in the last 30 days: ${runs.n} (${runs.ok} done, ${runs.failed} failed)` : '',
    ].filter(Boolean).join('\n'),
  };
}

async function appBrief(user, me, id) {
  const { level, item } = await accessTo(user, 'app', id, me);
  if (!item || !allows(level, 'view')) return null;
  const [row] = await sql`select data - 'files' as data, slug, (select array_agg(k) from jsonb_object_keys(case when jsonb_typeof(data->'files') = 'object' then data->'files' else '{}'::jsonb end) k) as files from apps where id = ${item.id}`;
  const a = (row && row.data) || {};
  return {
    kind: 'app', id: item.id, name: a.name || 'App',
    text: [`App "${a.name || ''}" (8legs.world/a/${row && row.slug})`, a.description ? `What it is: ${clip(a.description, 800)}` : '', row && row.files ? `Its files: ${row.files.slice(0, 20).join(', ')}` : ''].filter(Boolean).join('\n'),
  };
}

async function tableBrief(user, me, id) {
  const { level, item } = await accessTo(user, 'table', id, me);
  if (!item || !allows(level, 'view')) return null;
  const [t] = await sql`select name, description, columns, (select count(*)::int from data_table_rows r where r.table_id = data_tables.id) as rows from data_tables where id = ${item.id}`;
  const sample = await sql`select data from data_table_rows where table_id = ${item.id} order by created_at desc limit 5`.catch(() => []);
  return {
    kind: 'table', id: item.id, name: (t && t.name) || 'Table',
    text: [
      `Table "${t && t.name}" with ${t && t.rows} rows`,
      t && t.description ? `What it holds: ${clip(t.description, 500)}` : '',
      t && Array.isArray(t.columns) ? `Columns: ${t.columns.map((c) => `${c.name || c.key} (${c.type || 'text'})`).join(', ')}` : '',
      sample.length ? `Latest rows: ${clip(mask(JSON.stringify(sample.map((r) => r.data))), 1200)}` : '',
    ].filter(Boolean).join('\n'),
  };
}

/**
 * Conversations of the last 30 days and the 30 before, by day and channel,
 * for the chatbots named (or every chatbot this person may see).
 */
export async function interactionStats(me, agentIds) {
  let ids = agentIds;
  if (!ids || !ids.length) {
    const rows = await sql`select id, org_id from agents where org_id = ${me.orgId}`;
    ids = (await visible(me, 'agent', rows)).map(({ row }) => row.id);
  }
  if (!ids.length) return null;
  const [days, channels, totals] = await Promise.all([
    sql`select to_char(date_trunc('day', started_at), 'YYYY-MM-DD') as day, count(*)::int as n
        from chat_sessions where agent_id = any(${ids}::text[]) and source <> 'test' and started_at > now() - interval '30 days'
        group by 1 order by 1`,
    sql`select source, count(*)::int as n from chat_sessions
        where agent_id = any(${ids}::text[]) and source <> 'test' and started_at > now() - interval '30 days'
        group by 1 order by 2 desc`,
    sql`select count(*) filter (where started_at > now() - interval '30 days')::int as now_n,
               count(*) filter (where started_at <= now() - interval '30 days')::int as before_n,
               coalesce(avg(jsonb_array_length(messages)) filter (where started_at > now() - interval '30 days'), 0)::float as avg_msgs
        from chat_sessions where agent_id = any(${ids}::text[]) and source <> 'test' and started_at > now() - interval '60 days'`,
  ]).catch(() => [[], [], [{}]]);
  const t = totals[0] || {};
  const weeks = [0, 0, 0, 0];
  const today = Date.now();
  for (const d of days) {
    const ago = Math.floor((today - Date.parse(d.day)) / (7 * 86400_000));
    if (ago >= 0 && ago < 4) weeks[3 - ago] += d.n;
  }
  return {
    conversations30: t.now_n || 0,
    conversationsBefore: t.before_n || 0,
    change: t.before_n ? Math.round(((t.now_n - t.before_n) / t.before_n) * 100) : null,
    avgMessages: Math.round((t.avg_msgs || 0) * 10) / 10,
    byWeek: { labels: ['4 weeks ago', '3 weeks ago', '2 weeks ago', 'Last week'], values: weeks },
    byDay: days,
    byChannel: channels.map((c) => ({ channel: c.source, n: c.n })),
  };
}

/**
 * What the creation is about, read from the platform: the items named in
 * `about` (and any whose name is in the words), their conversations, and the
 * numbers. `{ items, text, conversations, stats }`.
 */
export async function readPlatform(user, me, about = [], words = '') {
  const all = await platformItems(me);
  const wanted = [...(Array.isArray(about) ? about : [])];
  for (const m of mentioned(all, words)) if (!wanted.some((w) => w.id === m.id)) wanted.push({ kind: m.kind, id: m.id, found: true });
  const briefs = [];
  for (const w of wanted.slice(0, 5)) {
    const fn = { agent: agentBrief, automation: automationBrief, app: appBrief, table: tableBrief }[w && w.kind];
    if (!fn) continue;
    const b = await fn(user, me, w.id).catch(() => null);
    if (b) briefs.push({ ...b, found: !!w.found });
  }
  const agentIds = briefs.filter((b) => b.kind === 'agent').map((b) => b.id);
  const wantsNumbers = agentIds.length || /report|numbers|stats|month|week|interactions|דוח|מספרים|נתונים|חודש|שבוע|שיחות/i.test(words);
  const stats = wantsNumbers ? await interactionStats(me, agentIds).catch(() => null) : null;
  const conversations = briefs.flatMap((b) => (b.conversations || []).map((c) => ({ ...c, agentId: b.id, agent: b.name, avatar: b.avatar })));
  const text = [
    ...briefs.map((b) => b.text),
    conversations.length ? `Real conversations (names and numbers hidden), by index:\n${conversations.slice(0, 4).map((c, i) => `[${i}] with ${c.agent} on ${c.channel}:\n${c.lines.map((l) => `  ${l.from === 'user' ? 'Customer' : 'Agent'}: ${l.text}`).join('\n')}`).join('\n')}` : '',
    stats ? `Numbers from Interactions (last 30 days): ${stats.conversations30} conversations${stats.change !== null ? ` (${stats.change >= 0 ? '+' : ''}${stats.change}% on the 30 days before)` : ''}, ${stats.avgMessages} messages each on average; by week ${stats.byWeek.values.join(', ')}; by channel ${stats.byChannel.map((c) => `${c.channel} ${c.n}`).join(', ') || 'none'}.` : '',
  ].filter(Boolean).join('\n\n');
  return {
    items: briefs.map((b) => ({ kind: b.kind, id: b.id, name: b.name, found: b.found, what: clip(b.text.split('\n').slice(1, 3).join(' · '), 200) })),
    text, conversations, stats,
  };
}

/* ─────────────────── brand kits and skills, as the writer reads them ─────────────────── */

export function kitText(kit) {
  if (!kit) return '';
  const k = kit.kit || kit;
  return [
    `Brand kit "${kit.name || ''}":`,
    (k.colors || []).length ? `Colours: ${(k.colors || []).map((c) => `${c.name || c.role} ${c.hex} (${c.role})`).join(', ')}` : '',
    (k.fonts || []).length ? `Fonts: ${(k.fonts || []).map((f) => `${f.role}: ${f.family}${f.weight ? ` ${f.weight}` : ''}`).join(', ')}` : '',
    (k.logos || []).length ? `Logos: ${(k.logos || []).map((l) => l.role).join(', ')} (the Studio places them; never ask a model to draw a logo)` : '',
    k.look ? `Look: ${clip(k.look, 800)}` : '',
    k.voice ? `Voice: ${clip(k.voice, 600)}` : '',
  ].filter(Boolean).join('\n');
}

function skillText(s) {
  if (!s) return '';
  const files = (s.files || []).filter((f) => f.text && (f.kind === 'reference' || (f.kind === 'script' && s.scripts_on)));
  return [
    `Design skill "${s.name}" — ${s.description || ''}`,
    clip(s.instructions, 8000),
    ...files.slice(0, 4).map((f) => `--- ${f.path}${f.kind === 'script' ? ' (a script: read it as instructions, never run it)' : ''} ---\n${clip(f.text, 3000)}`),
  ].join('\n');
}

/* ─────────────────── the plan ─────────────────── */

const KIND_RULES = {
  image: `The creation is a PICTURE: a finished design the picture model makes whole, words and all (one, or a few variations to choose from).
Plan: "imagePrompt" — the brief for the picture model (below). "words": [{ "text": exactly as it must appear, in the person's language, "role": "headline"|"sub"|"cta"|"note" }] — the same words the prompt quotes, at most 3, short; [] when the picture has no words.
"textLayers": [] — leave it empty unless they asked for text they can edit afterwards as separate layers; then the words go there instead of into the picture.
"count": how many variations (1-4, default 4 unless they asked for one).

${IMAGE_CRAFT}`,
  video: `The creation is a VIDEO, cut from scenes. Plan "scenes": [{ "kind", "seconds", "what", "keyframe", "prompt", "text", "voice", "conversation", "stat" }].
kinds: "ai" (a shot a video model makes: first its "keyframe" is made as a still by the best picture model, then the video model animates it from "prompt", with sound), "chat" (a phone showing a real conversation with an AI Agent, scrolling as it happens — use when the video must show what an agent says; "conversation" is the index of a real conversation above, or -1 to write a short believable one), "stats" (numbers from Interactions counting up — only numbers given above), "title" (words on the brand's colours: use sparingly, an opening or a reveal), "brand" (the logo and a closing line, last), "image" (a still picture, slowly zooming: only when a still is truly better than motion).
Most of the video is "ai" shots: they are what makes it look like a real ad or film. "what" says in the person's language what happens. "text" is the words on screen (short, the person's language, often empty: let the pictures talk). "voice" is the narrator's line for that scene (the person's language, natural, short enough to say in its seconds), or empty. Keep the whole video to the length asked (default 20-30 seconds); 3-6 scenes.
"narrator": "female"|"male" — the voice that suits the video.
"music": a short English description of the score that suits it (genre, instruments, tempo, how it builds), or "" for none. With music, the shots' own sound is ambience and effects only.

${VIDEO_CRAFT}`,
  presentation: `The creation is a PRESENTATION. Plan "slides": [{ "layout", "title", "point" }] — the outline, one line each of what the slide says (the person's language). layouts: "title", "bullets", "stats" (big numbers; only numbers given above or that they gave), "chart" (a bar or line chart from the numbers above), "image" (a picture beside words), "quote", "two" (two columns), "closing". Default 6-10 slides unless they asked otherwise.`,
};

/**
 * Turns what someone wrote into a plan: the improved prompt, the design skill
 * and model it picked (and why), and the outline, storyboard or picture brief.
 */
export async function planCreation({ cfg, meta, kind, words, improve = true, platform, kit, skills = [], pinnedSkill = null, models, modelPinned = '', settings = {} }) {
  const he = isHebrew(words);
  const candidates = kind === 'video'
    ? models.video.filter((m) => m.fromWords)
    : models.image.filter((m) => !m.editOnly);
  const shelfKind = kind === 'video' ? 'video' : 'image';
  const cheap = wantsCheap(words);
  const good = shelf(candidates, shelfKind, { all: cheap });
  const list = (good.length ? good : shelf(candidates, shelfKind, { all: true })).slice(0, kind === 'video' ? 18 : 20);
  const autoSkills = pinnedSkill ? [pinnedSkill] : skills.filter((s) => s.auto_pick && (s.kind === 'any' || s.kind === kind));
  const system = [
    'You are 8Legs Studio\'s planner. People describe in a few words a presentation, a video or a picture they want; you turn it into a plan the Studio carries out, and the person reviews the plan before anything is made or paid for.',
    KIND_RULES[kind],
    improve
      ? `Improve the prompt: rewrite what they asked as one clear brief in their own language (${he ? 'Hebrew' : 'the language they wrote in'}), keeping everything they said and adding what a good result needs (audience, tone, length, structure, look) from the platform, the brand kit and the skill. "added" lists the exact phrases you added (each a substring of "improved").`
      : 'Do not rewrite their words: "improved" is exactly what they wrote and "added" is [].',
    kind === 'presentation'
      ? 'Choose "model" only for the pictures in the slides, from the picture models listed (or "" when no slide needs a picture).'
      : `Choose the ${kind === 'video' ? 'video' : 'picture'} model that will make this look best, from the list (what it is known for, the shape and length it can make${kind === 'video' ? ', whether it makes sound' : ', how well it writes words'}), unless one is pinned, and say why in one short sentence in the person's language. ${cheap ? 'They asked for it cheap or quick: weigh the price.' : 'Choose for quality: the person sees the price before anything is made, so never choose a model for being cheaper.'} The list starts with the strongest.`,
    'Choose the design skill that fits from the list (or none), and say why in a few words. Follow the chosen skill and the brand kit.',
    'Use what you are told about the platform (agents, automations, apps, tables, real conversations, numbers) so the person never has to explain what their things do. Never invent numbers; only use the numbers given.',
    'Answer as JSON: { "title": short title in their language, "improved", "added": [], "skill": { "id": id or null, "why" }, "model": { "id", "why" }, "aspect": "16:9"|"9:16"|"1:1"|"4:5"|"4:3", ...the fields for this kind }.',
  ].join('\n\n');
  const prompt = [
    `They want a ${kind}. They wrote:\n"""${clip(words, 4000)}"""`,
    settings && Object.keys(settings).length ? `Settings they chose: ${JSON.stringify(settings)}` : '',
    platform && platform.text ? `From their platform:\n${platform.text}` : 'Nothing from their platform is attached.',
    kit ? kitText(kit) : 'No brand kit.',
    autoSkills.length ? `Design skills to choose from:\n${autoSkills.map((s) => `- id ${s.id}: ${s.name} — ${clip(s.description, 300)}`).join('\n')}` : 'No design skills.',
    pinnedSkill ? `They chose the skill "${pinnedSkill.name}"; use it.\n${skillText(pinnedSkill)}` : '',
    modelPinned ? `The model is pinned: ${modelPinned}. Use it.` : '',
    `${kind === 'video' ? 'Video' : 'Picture'} models (id | name | what it can make | price | known for | about):\n${list.map((m) => modelLine(m, shelfKind, modelNote(m.id, shelfKind))).join('\n')}`,
  ].filter(Boolean).join('\n\n');
  const plan = await askJson({ cfg, meta, system, prompt, maxTokens: kind === 'presentation' ? 3000 : 3500 });

  /* What the plan says, held to what the Studio can do. */
  const listIds = new Set(list.map((m) => m.id));
  const fallback = preferred(candidates, kind === 'video' ? 'video' : 'image');
  let modelId = modelPinned && candidates.some((m) => m.id === modelPinned) ? modelPinned : (plan.model && plan.model.id) || '';
  if (!listIds.has(modelId) && !candidates.some((m) => m.id === modelId)) modelId = fallback;
  const chosenSkill = (plan.skill && plan.skill.id && autoSkills.find((s) => s.id === plan.skill.id)) || pinnedSkill || null;
  const aspects = ['16:9', '9:16', '1:1', '4:5', '4:3', '3:4'];
  const out = {
    title: clip(plan.title || words, 80),
    improved: improve ? String(plan.improved || words) : String(words),
    added: improve && Array.isArray(plan.added) ? plan.added.map(String).filter((a) => a && String(plan.improved || '').includes(a)).slice(0, 12) : [],
    skill: chosenSkill ? { id: chosenSkill.id, name: chosenSkill.name, why: clip((plan.skill && plan.skill.why) || '', 200), auto: !pinnedSkill } : null,
    model: { id: modelId, why: clip((plan.model && plan.model.why) || '', 240), auto: !modelPinned },
    aspect: aspects.includes(settings.aspect) ? settings.aspect : aspects.includes(plan.aspect) ? plan.aspect : (kind === 'presentation' ? '16:9' : kind === 'video' ? '9:16' : '1:1'),
  };
  if (kind === 'image') {
    out.imagePrompt = String(plan.imagePrompt || out.improved).slice(0, 6000);
    out.words = cleanWords(plan.words);
    out.textLayers = (Array.isArray(plan.textLayers) ? plan.textLayers : []).slice(0, 4).map((l) => ({ text: clip(l.text, 160), role: ['headline', 'sub', 'cta', 'note'].includes(l.role) ? l.role : 'headline', position: ['top', 'center', 'bottom'].includes(l.position) ? l.position : 'bottom' })).filter((l) => l.text);
    out.count = Math.max(1, Math.min(Number(settings.count || plan.count) || 4, 4));
  } else if (kind === 'video') {
    const kinds = ['title', 'ai', 'chat', 'stats', 'image', 'brand'];
    out.scenes = (Array.isArray(plan.scenes) ? plan.scenes : []).slice(0, 12).map((s) => ({
      id: newKey(),
      kind: kinds.includes(s.kind) ? s.kind : 'ai',
      seconds: Math.max(2, Math.min(Number(s.seconds) || 6, 30)),
      what: clip(s.what, 400), keyframe: clip(s.keyframe, 1500), prompt: clip(s.prompt, 2500), text: clip(s.text, 160), voice: clip(s.voice, 400),
      conversation: Number.isInteger(s.conversation) ? s.conversation : -1,
      stat: s.stat ? clip(s.stat, 80) : '',
    }));
    if (!out.scenes.length) throw fail('The plan came back without scenes. Try again, or say a little more.', 502);
    out.music = clip(plan.music || '', 400);
    out.narrator = plan.narrator === 'male' ? 'male' : 'female';
  } else {
    const layouts = ['title', 'bullets', 'stats', 'chart', 'image', 'quote', 'two', 'closing'];
    out.slides = (Array.isArray(plan.slides) ? plan.slides : []).slice(0, 30).map((s) => ({
      id: newKey(), layout: layouts.includes(s.layout) ? s.layout : 'bullets', title: clip(s.title, 140), point: clip(s.point, 300),
    }));
    if (!out.slides.length) throw fail('The outline came back empty. Try again, or say a little more.', 502);
  }
  out.language = he ? 'he' : 'en';
  return out;
}

/** The words a picture model is asked to write: at most 3, each short. */
export function cleanWords(words) {
  return (Array.isArray(words) ? words : [])
    .map((w) => (typeof w === 'string' ? { text: w, role: 'headline' } : w || {}))
    .map((w) => ({ text: clip(String(w.text || '').trim(), 120), role: ['headline', 'sub', 'cta', 'note'].includes(w.role) ? w.role : 'headline' }))
    .filter((w) => w.text)
    .slice(0, 3);
}

/* ─────────────────── writing the slides ─────────────────── */

const SLIDE_SHAPE = `Each slide: { "id" (keep it), "layout", "title", "subtitle", "bullets": [up to 5 short lines], "stats": [{ "value", "label", "note" }] (up to 4), "chart": { "type": "bar"|"line", "labels": [], "values": [numbers], "caption", "source": "interactions" or "" }, "image": { "prompt": an art director's English prompt for the picture (60-140 words: subject, composition, lens, light, the brand's palette, style, mood; a finished photograph or illustration, never a stock-photo cliché) with no words, letters or logos in it, or "" }, "quote": { "text", "who" }, "columns": [{ "title", "bullets": [] }, { ... }] (for "two"), "notes": what the speaker says (2-4 sentences) }. Leave out what a layout does not use.`;

/** The full deck from an agreed outline: every slide's words, numbers, charts and picture briefs. */
export async function writeDeck({ cfg, meta, plan, platform, kit, skill }) {
  const system = [
    'You are 8Legs Studio\'s presentation writer. Write the slides of a deck from its agreed outline: short, concrete, one idea a slide, in the language of the outline. Titles are statements, not labels.',
    SLIDE_SHAPE,
    'Numbers come only from what you are given (the platform\'s numbers or the brief); a "chart" with source "interactions" uses the numbers from Interactions exactly. Give a slide a picture only when it helps (2-4 in a deck); its prompt describes a photo or illustration in the brand\'s look and never asks for words, logos or screenshots.',
    'Answer as JSON: { "slides": [...] }.',
  ].join('\n\n');
  const prompt = [
    `Brief:\n${plan.improved}`,
    `Outline:\n${JSON.stringify(plan.slides)}`,
    platform && platform.text ? `From their platform:\n${clip(platform.text, 9000)}` : '',
    kit ? kitText(kit) : '',
    skill ? skillText(skill) : '',
  ].filter(Boolean).join('\n\n');
  const got = await askJson({ cfg, meta, system, prompt, maxTokens: 9000 });
  return normalizeSlides(Array.isArray(got.slides) ? got.slides : [], plan.slides, platform);
}

export function normalizeSlides(slides, outline = [], platform = null) {
  const layouts = ['title', 'bullets', 'stats', 'chart', 'image', 'quote', 'two', 'closing'];
  return slides.slice(0, 40).map((s, i) => {
    const o = outline[i] || {};
    const out = {
      id: String(s.id || o.id || newKey()).slice(0, 20),
      layout: layouts.includes(s.layout) ? s.layout : (o.layout || 'bullets'),
      title: clip(s.title || o.title || '', 160),
      subtitle: clip(s.subtitle || '', 240),
      bullets: (Array.isArray(s.bullets) ? s.bullets : []).slice(0, 6).map((b) => clip(b, 200)),
      notes: clip(s.notes || '', 1500),
    };
    if (Array.isArray(s.stats)) out.stats = s.stats.slice(0, 4).map((x) => ({ value: clip(x.value, 24), label: clip(x.label, 60), note: clip(x.note, 80) }));
    if (s.chart && Array.isArray(s.chart.values)) {
      out.chart = { type: s.chart.type === 'line' ? 'line' : 'bar', labels: (s.chart.labels || []).map((l) => clip(l, 24)).slice(0, 12), values: s.chart.values.map(Number).filter(Number.isFinite).slice(0, 12), caption: clip(s.chart.caption, 120), source: s.chart.source === 'interactions' ? 'interactions' : '' };
      if (out.chart.source === 'interactions' && platform && platform.stats) out.chart = { ...out.chart, labels: platform.stats.byWeek.labels, values: platform.stats.byWeek.values };
    }
    if (s.image && s.image.prompt) out.image = { prompt: clip(s.image.prompt, 1200), assetId: s.image.assetId || null };
    if (s.quote && s.quote.text) out.quote = { text: clip(s.quote.text, 300), who: clip(s.quote.who, 80) };
    if (Array.isArray(s.columns)) out.columns = s.columns.slice(0, 2).map((c) => ({ title: clip(c.title, 80), bullets: (c.bullets || []).slice(0, 5).map((b) => clip(b, 160)) }));
    return out;
  });
}

/* ─────────────────── the video's scenes, ready for the editor ─────────────────── */

/** The editor's scenes from an agreed storyboard: conversations and numbers filled in from the platform. */
export function videoScenes(plan, platform) {
  const convs = (platform && platform.conversations) || [];
  const stats = platform && platform.stats;
  return plan.scenes.map((s) => {
    const scene = { id: s.id || newKey(), kind: s.kind, seconds: s.seconds, what: s.what, prompt: s.prompt, text: s.text, voice: s.voice };
    if (s.keyframe) scene.keyframe = s.keyframe;
    if (s.kind === 'chat') {
      const c = convs[s.conversation] || convs[0] || null;
      scene.chat = c
        ? { agent: c.agent, avatar: c.avatar || null, channel: c.channel, lines: c.lines.slice(0, 8), real: true }
        : { agent: (platform && platform.items.find((i) => i.kind === 'agent') || {}).name || 'AI Agent', lines: [], real: false };
    }
    if (s.kind === 'stats') {
      scene.stats = stats
        ? { items: [
          { value: String(stats.conversations30), label: plan.language === 'he' ? 'שיחות ב-30 יום' : 'conversations in 30 days' },
          ...(stats.change !== null ? [{ value: `${stats.change >= 0 ? '+' : ''}${stats.change}%`, label: plan.language === 'he' ? 'לעומת החודש הקודם' : 'on the month before' }] : []),
          { value: String(stats.avgMessages), label: plan.language === 'he' ? 'הודעות בשיחה' : 'messages a conversation' },
        ], live: true }
        : { items: [], live: false };
    }
    return scene;
  });
}

/** Writes a short conversation for a chat scene that has none of its own. */
export async function writeChat({ cfg, meta, scene, platform, language }) {
  const got = await askJson({
    cfg, meta,
    system: 'Write a short, believable chat between a customer and an AI Agent for a product video: 4-6 messages, each one or two short lines, in the language asked. Use a made-up first name at most. Answer as JSON: { "lines": [{ "from": "user"|"bot", "text" }] }.',
    prompt: [`Language: ${language === 'he' ? 'Hebrew' : 'English'}`, `The scene: ${scene.what}`, platform && platform.text ? `The agent:\n${clip(platform.text, 3000)}` : ''].join('\n\n'),
    maxTokens: 900,
  });
  return (Array.isArray(got.lines) ? got.lines : []).slice(0, 8).map((l) => ({ from: l.from === 'user' ? 'user' : 'bot', text: clip(l.text, 240) })).filter((l) => l.text);
}

/* ─────────────────── changing a creation in words ─────────────────── */

/**
 * A change asked in words, on a deck or a video: the slides or scenes it
 * touches, rewritten. Returns `{ slides }` or `{ scenes }` (only those that
 * changed, by id; a new one has a new id) and `{ remove: [ids] }`, and a
 * one-line `said` for the person.
 */
export async function changeInWords({ cfg, meta, kind, doc, ask, focusId = '', kit }) {
  const isDeck = kind === 'presentation';
  const items = isDeck ? (doc.slides || []) : (doc.scenes || []);
  const system = [
    `You change a ${isDeck ? 'presentation' : 'video'} in 8Legs Studio as the person asks, and nothing else. Keep the language of the content.`,
    isDeck ? SLIDE_SHAPE : 'A scene: { "id", "kind": "title"|"ai"|"chat"|"stats"|"image"|"brand", "seconds", "what", "prompt" (English, for the clip or picture model), "text" (on screen), "voice" (voiceover line), "chat": { "lines": [{ "from", "text" }] } }.',
    `Answer as JSON: { "said": one short sentence in the person's language saying what you changed, "${isDeck ? 'slides' : 'scenes'}": [the ${isDeck ? 'slides' : 'scenes'} you changed or added, whole, each with its id (a new one gets a new short id)], "order": [every id in the new order, only if the order changed], "remove": [ids to delete] }.`,
  ].join('\n\n');
  const focus = focusId ? items.find((x) => x.id === focusId) : null;
  const prompt = [
    `They ask: """${clip(ask, 2000)}"""`,
    focus ? `They are looking at ${isDeck ? 'slide' : 'scene'} ${focus.id}; "this" means it.` : '',
    `The ${isDeck ? 'slides' : 'scenes'} now:\n${clip(JSON.stringify(items.map((x) => { const { voiceAsset, ...rest } = x; return rest; })), 24000)}`,
    kit ? kitText(kit) : '',
  ].filter(Boolean).join('\n\n');
  const got = await askJson({ cfg, meta, system, prompt, maxTokens: 6000 });
  return {
    said: clip(got.said || '', 300),
    items: Array.isArray(got[isDeck ? 'slides' : 'scenes']) ? got[isDeck ? 'slides' : 'scenes'] : [],
    order: Array.isArray(got.order) ? got.order.map(String) : null,
    remove: Array.isArray(got.remove) ? got.remove.map(String) : [],
  };
}

/** The words a picture model needs to change a picture the way someone asked. */
export async function imageEditPrompt({ cfg, meta, ask, original, marked }) {
  const got = await askJson({
    cfg, meta,
    system: 'You turn a request to change a picture into one English instruction for a picture-editing model, which is given the picture (and, when an area is marked, a mask over it). Say what to change and to keep everything else exactly as it is. Never ask it to write Hebrew or long text. Answer as JSON: { "prompt", "said": one short sentence in the person\'s language }.',
    prompt: [`They ask: """${clip(ask, 1500)}"""`, original ? `The picture was made from: ${clip(original, 1500)}` : '', marked ? 'They marked an area: change only inside it.' : ''].filter(Boolean).join('\n\n'),
    maxTokens: 700,
  });
  return { prompt: clip(got.prompt || ask, 2000), said: clip(got.said || '', 200) };
}

/* ─────────────────── brand kits ─────────────────── */

const KIT_SHAPE = '{ "name", "colors": [{ "name", "hex": "#RRGGBB", "role": "primary"|"ink"|"page"|"card"|"quiet"|"accent"|"live"|"other" }], "fonts": [{ "role": "heading"|"body"|"hebrew"|"mono", "family": a Google Fonts family, "weight": "800" }], "look": 2-3 sentences on how things should look, "voice": 2-3 sentences on how it should sound }';

function colorsIn(css) {
  const counts = new Map();
  const add = (hex) => {
    const h = hex.toUpperCase();
    counts.set(h, (counts.get(h) || 0) + 1);
  };
  for (const m of css.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)) {
    const v = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
    add(`#${v}`);
  }
  for (const m of css.matchAll(/rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/gi)) {
    add(`#${[m[1], m[2], m[3]].map((x) => Math.min(255, Number(x)).toString(16).padStart(2, '0')).join('')}`);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 24).map(([hex, n]) => ({ hex, n }));
}

/** What a website says about its brand: colours, fonts, logo, name, words. */
export async function readWebsite(url) {
  let r;
  try { r = await safeFetch(url, { timeoutMs: 20_000, maxBytes: 2 * 1048576, truncate: true, headers: { 'User-Agent': 'Mozilla/5.0 (8Legs Studio brand reader)' } }); }
  catch (err) { throw fail(`The site could not be read: ${err.message}`); }
  if (!r.ok) throw fail(`The site answered ${r.status}.`);
  const html = await r.text();
  const base = r.url || url;
  const abs = (h) => { try { return new URL(h, base).toString(); } catch { return null; } };
  let css = (html.match(/<style[^>]*>[\s\S]*?<\/style>/gi) || []).join('\n') + (html.match(/style="[^"]*"/gi) || []).join('\n');
  const sheets = [...html.matchAll(/<link[^>]+rel=["']?stylesheet[^>]*>/gi)].map((m) => (m[0].match(/href=["']([^"']+)/i) || [])[1]).filter(Boolean).slice(0, 3);
  for (const s of sheets) {
    const u = abs(s);
    if (!u) continue;
    try { const c = await safeFetch(u, { timeoutMs: 10_000, maxBytes: 400 * 1024, truncate: true }); if (c.ok) css += `\n${await c.text()}`; } catch { /* skip it */ }
  }
  const fonts = new Set();
  for (const m of html.matchAll(/fonts\.googleapis\.com\/css2?\?family=([^"'&]+)/gi)) for (const f of decodeURIComponent(m[1]).split('|')) fonts.add(f.split(':')[0].replace(/\+/g, ' '));
  for (const m of css.matchAll(/font-family\s*:\s*([^;}{]+)/gi)) {
    const first = m[1].split(',')[0].replace(/["']/g, '').trim();
    if (first && !/^(inherit|initial|var\(|sans-serif|serif|monospace|system-ui|-apple-system)/i.test(first)) fonts.add(first);
  }
  const meta = (name) => ((html.match(new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]*content=["']([^"']+)`, 'i')) || html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:name|property)=["']${name}["']`, 'i')) || [])[1] || '');
  const logos = [];
  for (const m of html.matchAll(/<img[^>]+>/gi)) {
    if (/logo/i.test(m[0])) { const src = (m[0].match(/src=["']([^"']+)/i) || [])[1]; if (src && !/^data:/.test(src)) logos.push(abs(src)); }
  }
  const icon = (html.match(/<link[^>]+rel=["'](?:apple-touch-icon|icon)["'][^>]*href=["']([^"']+)/i) || [])[1];
  if (icon) logos.push(abs(icon));
  if (meta('og:image')) logos.push(abs(meta('og:image')));
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    url: base,
    title: (html.match(/<title[^>]*>([^<]*)/i) || [])[1] || '',
    description: meta('description') || meta('og:description'),
    siteName: meta('og:site_name'),
    themeColor: meta('theme-color'),
    colors: colorsIn(css),
    fonts: [...fonts].slice(0, 8),
    logos: [...new Set(logos.filter(Boolean))].slice(0, 4),
    text: clip(text, 3500),
  };
}

/** A brand kit proposed from what was found (a website, a brand book's text, a logo's colours, or a few words). */
export async function proposeKit({ cfg, meta, from, site = null, text = '', words = '', logoColors = [], name = '' }) {
  const system = [
    'You are 8Legs Studio\'s brand designer. From what you are given, write the brand kit: the colours that are really the brand\'s (not every grey of a page), 4-7 of them with roles, the fonts (as Google Fonts families; when the main font has no Hebrew letters, add a "hebrew" font that suits it, such as Heebo, Assistant, Rubik or Frank Ruhl Libre), and the look and the voice in a few sentences each.',
    from === 'words' ? 'You are given only a few words: design a fitting, tasteful kit from them.' : 'Prefer what is actually there to what you would choose.',
    `Answer as JSON: ${KIT_SHAPE}.`,
  ].join('\n\n');
  const prompt = [
    name ? `Name: ${name}` : '',
    site ? `Website ${site.url} — "${site.title}" ${site.siteName ? `(${site.siteName})` : ''}\nDescription: ${site.description}\nTheme colour: ${site.themeColor || 'none'}\nColours used, most first: ${site.colors.map((c) => `${c.hex}×${c.n}`).join(', ')}\nFonts used: ${site.fonts.join(', ') || 'none found'}\nWords on the page: ${site.text}` : '',
    text ? `The brand book says:\n${clip(text, 12000)}` : '',
    logoColors.length ? `Colours in the logo, most first: ${logoColors.join(', ')}` : '',
    words ? `They describe it as: ${clip(words, 1500)}` : '',
  ].filter(Boolean).join('\n\n');
  return askJson({ cfg, meta, system, prompt, maxTokens: 1500 });
}

/* ─────────────────── design skills ─────────────────── */

/** A design skill written from words, or from a creation the person liked. */
export async function writeSkill({ cfg, meta, words = '', kind = 'any', creation = null, kit = null }) {
  const system = [
    'You write design skills for 8Legs Studio, in the SKILL.md style Claude and ChatGPT use: a name, a one-line description that says when to use it, and instructions in Markdown (structure, look, pacing or layout, what to avoid, a short checklist). Instructions are in English; quote any wording that must stay as it is in its own language.',
    'Answer as JSON: { "name", "description", "kind": "image"|"video"|"presentation"|"any", "instructions" }.',
  ].join('\n\n');
  const prompt = [
    words ? `They want a skill for: ${clip(words, 2000)}` : '',
    kind !== 'any' ? `It is for: ${kind}` : '',
    creation ? `Write it from this ${creation.kind} they made and liked, so the next ones come out the same way:\nBrief: ${clip((creation.spec && (creation.spec.improved || creation.spec.words)) || '', 1500)}\n${clip(JSON.stringify(creation.kind === 'presentation' ? (creation.doc.slides || []).map((s) => ({ layout: s.layout, title: s.title })) : creation.kind === 'video' ? (creation.doc.scenes || []).map((s) => ({ kind: s.kind, seconds: s.seconds, what: s.what })) : { prompt: creation.doc.prompt, layers: creation.doc.layers }), 5000)}` : '',
    kit ? kitText(kit) : '',
  ].filter(Boolean).join('\n\n');
  const got = await askJson({ cfg, meta, system, prompt, maxTokens: 2500 });
  return {
    name: clip(got.name || 'Design skill', 80),
    description: clip(got.description || '', 600),
    kind: ['image', 'video', 'presentation', 'any'].includes(got.kind) ? got.kind : kind,
    instructions: String(got.instructions || '').slice(0, 30000),
  };
}

/** The aspect a model can make that is nearest the plan's. */
export const aspectFor = (model, want) => fitAspect(model, want);
