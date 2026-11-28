import { sql } from './_db.js';
import { requireSession } from './_auth.js';
import { getUserSettings } from './_settings.js';
import { openRouterModels, orgRoute } from './_llm.js';
import { providerModels, catalogIdOf } from './_providers.js';

/**
 * The models a member's organization may run its items on, for the model
 * pickers on an AI Chatbot, an app and an automation's AI step:
 *
 *   on the platform's tokens   every model OpenRouter lists, priced at what
 *                              the organization is charged (OpenRouter's price
 *                              with its markup; the markup itself is not shown)
 *   on its own key             the models that key reaches, at the provider's
 *                              list price (which it pays the provider)
 *   not set up                 none
 *
 *   GET → { source, defaultModel, models: [{ id, name, inputPerM, outputPerM, tools, ... }] }
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  if (req.method !== 'GET') return res.status(405).end();
  try {
    return res.json(await orgModels(user.userId));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

const blank = (id) => ({ id, name: id, inputPerM: null, outputPerM: null, tools: true, structured: false, images: false, files: false, contextLength: null, about: '', created: null, expires: null });

export async function orgModels(userId) {
  const settings = await getUserSettings(userId);
  if (!settings || !settings.source) return { source: null, defaultModel: '', models: [] };
  const catalog = await openRouterModels().catch(() => []);
  const byId = new Map(catalog.map((m) => [m.id, m]));

  if (settings.source === 'anthropic' || settings.source === 'openai') {
    const route = await orgRoute(settings.org_id);
    let list = [];
    if (route.key && route.provider === settings.source) {
      list = await providerModels({ provider: route.provider, key: route.key }).catch(() => []);
    }
    if (settings.model && !list.some((m) => m.id === settings.model)) list.unshift({ id: settings.model, name: settings.model });
    const models = list.map((m) => {
      const c = byId.get(catalogIdOf(settings.source, m.id));
      return c ? { ...c, id: m.id, name: m.name || c.name } : { ...blank(m.id), name: m.name || m.id, created: m.created || null };
    });
    return { source: settings.source, defaultModel: settings.model || '', models };
  }

  const [b] = settings.org_id
    ? await sql`select markup_pct from org_billing where org_id = ${settings.org_id}`
    : [null];
  const factor = 1 + Number((b && b.markup_pct) || 0) / 100;
  const price = (v) => (v === null || v === undefined ? null : Math.round(v * factor * 10000) / 10000);
  const models = catalog.map((m) => ({ ...m, inputPerM: price(m.inputPerM), outputPerM: price(m.outputPerM) }));
  if (settings.model && !byId.has(settings.model)) models.unshift(blank(settings.model));
  return { source: 'platform', defaultModel: settings.model || '', models };
}
