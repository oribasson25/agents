import { requireSession } from './_auth.js';
import { getUserSettings, saveUserSettings, emptySettings, configUsable, resolveApiConfig } from './_settings.js';

/**
 * A person's settings: their interface language, and where their
 * organization's models come from.
 *
 * There is no key to read here: an organization's own key never leaves the
 * server (Settings › Models, api/org/models.js, is where its admin sets it).
 * `source` is what the organization chose ('platform', 'anthropic', 'openai',
 * or null when it has not chosen yet), `model` the model it runs on by
 * default, and `usable` whether anything in it can reach a model right now.
 * A save changes the language and nothing else.
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res, { allowPasswordChange: req.method === 'GET' });   // the language, read while a temporary password is being changed
  if (!user) return;

  if (req.method === 'GET') {
    const row = await getUserSettings(user.userId);
    return res.json(view(row || emptySettings()));
  }

  if (req.method === 'PUT') {
    const saved = await saveUserSettings(user.userId, req.body || {});
    return res.json(view(saved || emptySettings()));
  }

  return res.status(405).end();
}

function view(settings) {
  return {
    provider: settings.provider || 'none',
    source: settings.source || null,
    model: settings.model,
    assistantLanguage: settings.assistant_language,
    languageChosen: !!settings.language_chosen,
    usable: configUsable(resolveApiConfig(settings)),
    managed: settings.source === 'platform',
    canEditModel: false,
  };
}
