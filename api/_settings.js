import { sql } from './_db.js';
import { providerIdOf } from './_providers.js';

/**
 * Where an organization's models come from (org_billing.model_source), chosen
 * by its admin in Settings › Models:
 *
 *   'platform'   tokens bought from the platform admin: the platform's
 *                OpenRouter key (api/_llm.js), any OpenRouter model, once the
 *                platform admin has turned it on for the organization. Its
 *                default is the one the platform admin chose for it
 *                (org_billing.default_model), or the platform's.
 *   'anthropic'  its own key (org_model_keys), on that provider's models. Its
 *   'openai'     default is the one its admin chose with the key.
 *   null         not chosen yet: nothing in the organization reaches a model.
 *
 * An AI Chatbot, an app or an automation's AI step may name a model of its
 * own. On the platform's tokens any OpenRouter model goes; on an own key, any
 * of that provider's (one saved under the other source is translated when
 * there is an obvious match, 'anthropic/claude-sonnet-4.5' → 'claude-sonnet-4-5').
 * The gateway checks the name against the real list before sending, and
 * anything it does not know runs on the default.
 *
 * What a person sets for themselves is their interface language (user_settings).
 */

/** What a member reads when their organization has not chosen where its models come from. */
export const NOT_SET_UP_MESSAGE = 'Your organization has not set up AI models yet. Its admin can do it in Settings › Models.';

/* The interface and the assistants speak English unless the account picks
   Hebrew in Settings. */
export const ASSISTANT_LANGUAGES = ['en', 'he'];

export function emptySettings() {
  return {
    provider: 'none', source: null, api_key: '', model: '', ollama_host: '', ready: false, org_id: null,
    assistant_language: 'en',
    /* An account with no settings row has never answered the language
       question, so it is still worth asking. */
    language_chosen: false,
  };
}

export async function getUserSettings(userId) {
  if (!userId) return null;
  const [row] = await sql`
    select coalesce(s.assistant_language, 'en')   as assistant_language,
           coalesce(s.language_chosen, false)     as language_chosen,
           u.org_id                               as org_id,
           b.model_source                         as source,
           coalesce(b.platform_enabled, false)    as platform_enabled,
           coalesce(nullif(b.default_model, ''), p.default_model, '') as platform_model,
           coalesce(p.openrouter_key <> '', false) as platform_ready,
           k.provider                             as key_provider,
           coalesce(k.default_model, '')          as key_model
    from users u
    left join user_settings    s on s.user_id = u.id
    left join org_billing      b on b.org_id = u.org_id
    left join org_model_keys   k on k.org_id = u.org_id
    left join platform_billing p on p.id = true
    where u.id = ${userId}
  `;
  if (!row) return null;
  return {
    ...sourceOf(row),
    api_key: '',
    ollama_host: '',
    org_id: row.org_id || null,
    assistant_language: row.assistant_language,
    language_chosen: !!row.language_chosen,
  };
}

/* The source an organization runs on, its default model, and whether it can reach a model at all. */
function sourceOf(row) {
  const source = row.source || null;
  if (source === 'platform') {
    const ready = !!row.platform_enabled && !!row.platform_ready && !!row.platform_model;
    return { provider: 'openrouter', source, model: row.platform_model || '', ready };
  }
  if (source === 'anthropic' || source === 'openai') {
    const ready = row.key_provider === source && !!row.key_model;
    return { provider: source, source, model: ready ? row.key_model : '', ready };
  }
  return { provider: 'none', source: null, model: '', ready: false };
}

/**
 * Saves what this person may change: their interface language. Every screen
 * sends the whole settings object back; anything else in it is ignored.
 */
export async function saveUserSettings(userId, patch) {
  const language = ASSISTANT_LANGUAGES.includes(patch.assistantLanguage) ? patch.assistantLanguage : 'en';
  /* Only ever set, never cleared — `or` in the UPDATE below. Every screen that
     saves settings sends the whole object back, including a `languageChosen`
     it read from here, so a save that is about something else cannot
     accidentally answer a question nobody asked. */
  const chosen = patch.languageChosen === true;

  await sql`
    insert into user_settings (user_id, assistant_language, language_chosen, updated_at)
    values (${userId}, ${language}, ${chosen}, now())
    on conflict (user_id) do update set
      assistant_language = excluded.assistant_language,
      language_chosen    = user_settings.language_chosen or excluded.language_chosen,
      updated_at         = now()
  `;
  return getUserSettings(userId);
}

/** Can this config reach a model: the organization chose a source, and it has a model. */
export function configUsable(cfg) {
  return !!cfg && !!cfg.ready && !!cfg.model && cfg.provider !== 'none';
}

/** The model an item asked for, as the organization's source names it; otherwise its default. */
export function pickModel(settings, wanted) {
  const s = settings || emptySettings();
  const w = typeof wanted === 'string' ? wanted.trim().slice(0, 200) : '';
  if (!w || !s.ready) return s.model || '';
  if (s.source === 'platform') return /^[\w.-]+\/[\w.:-]+$/.test(w) ? w : s.model;
  if (s.source === 'anthropic' || s.source === 'openai') return providerIdOf(s.source, w) || s.model;
  return s.model || '';
}

/**
 * The config every call is made with, from a person's (or an owner's)
 * settings, and the item being run when there is one: `{ model }` is the model
 * it asked for. Nothing else an item carries is read — an agent's stored key
 * from before models moved to the platform never comes back into play; an
 * organization's own key stays in the gateway, never in a config.
 */
export function resolveApiConfig(settings, item) {
  const s = settings || emptySettings();
  const model = pickModel(s, item && item.model);
  return { provider: s.provider || 'none', source: s.source || null, apiKey: '', model, defaultModel: s.model || '', ollamaHost: '', ready: !!s.ready, orgId: s.org_id || null };
}

/**
 * The config an agent should actually run with, given who owns it. Used by the
 * public channels, which have no session to read settings from. `agent` is the
 * version that answers (a branch may run another model than main).
 */
export async function resolveAgentApiConfig(agentRow, agent = agentRow && agentRow.data) {
  const settings = agentRow?.user_id ? await getUserSettings(agentRow.user_id) : null;
  return resolveApiConfig(settings, { model: agent && agent.model });
}
