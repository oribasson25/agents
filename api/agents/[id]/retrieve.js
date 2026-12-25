import { requireSession } from '../../_auth.js';
import { accessTo, allows } from '../../_access.js';
import { searchKnowledge, knowledgeConfig, knowledgeBlock, passagesText, searchAgain, offersSearch, KNOWLEDGE_TOOL } from '../../_knowledge.js';

/**
 * POST { query, history?, skill_id?, only_skill?, try?, tools? } → what the
 * chatbot's knowledge says about a message.
 *
 *   chunks    the passages, best first: { title, heading, content, score, found, document_id }
 *   mode      'whole' (all its documents, being few), 'search' or 'none'
 *   block     the knowledge section of the prompt, as every channel writes it
 *   tool      search_knowledge's definition when the chatbot is to have it, else null
 *   text      the passages, as a chatbot reads them
 *   late      the search by meaning did not come in time: these are what the words found
 *
 * POST { search: { queries } } → { text, chunks }: what search_knowledge
 * answers when the chatbot calls it.
 *
 * The test chat runs its turns in the browser and takes `block` and `tool`
 * from here, so it says exactly what the channels do. `try` (the Knowledge
 * tab's question, and MCP's search_knowledge) searches even a knowledge base
 * small enough to be read whole, to show what a search finds, and returns the
 * pieces themselves, without the text around them. `tools` are the
 * names of the chatbot's own tools. With `skill_id` and `only_skill`, only the
 * chatbot-wide documents and that skill's are searched.
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  if (req.method !== 'POST') return res.status(405).end();

  const { id } = req.query;
  const b = req.body && typeof req.body === 'object' ? req.body : {};

  // Someone else's agent id must not read out their knowledge base.
  const { level } = await accessTo(user, 'agent', id);
  if (!allows(level, 'view')) return res.status(404).json({ error: 'Agent not found', chunks: [] });

  if (b.search && typeof b.search === 'object') {
    const again = await searchAgain({ agentId: id, cfg: await knowledgeConfig(id), meta: { userId: user.userId } }, b.search);
    return res.json({ chunks: again.passages, text: again.text, late: !!again.late });
  }

  const query = typeof b.query === 'string' ? b.query.trim().slice(0, 4000) : '';
  if (!query) return res.json({ chunks: [], mode: 'none', block: '', tool: null, text: '' });

  const history = (Array.isArray(b.history) ? b.history : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string').slice(-8);
  const cfg = await knowledgeConfig(id);
  const onlySkill = !!b.only_skill && typeof b.skill_id === 'string' && b.skill_id;
  const found = await searchKnowledge({
    agentId: id, query, history, cfg, meta: { userId: user.userId },
    everything: !onlySkill, skillIds: onlySkill ? [b.skill_id] : [], whole: !b.try, ...(b.try ? { wide: 0, outline: false } : {}),
  });
  const names = (Array.isArray(b.tools) ? b.tools : []).filter((n) => typeof n === 'string').map((name) => ({ name }));
  const canSearch = offersSearch(found, names);
  return res.json({
    chunks: found.passages, mode: found.mode, documents: found.documents, late: !!found.late,
    block: knowledgeBlock(found, { canSearch }), tool: canSearch ? KNOWLEDGE_TOOL : null, text: passagesText(found.passages),
  });
}
