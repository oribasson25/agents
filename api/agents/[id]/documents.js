import { requireSession } from '../../_auth.js';
import { accessTo, allows, refuse } from '../../_access.js';
import { storeDocument, knowledgeConfig, listDocuments, afterwards } from '../../_knowledge.js';
import { logError } from '../../_errorLog.js';

/** The caller's level on the agent — a document id is not a capability. */
async function agentLevel(agentId, user) {
  return (await accessTo(user, 'agent', agentId)).level;
}


export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;

  const { id } = req.query;
  const level = await agentLevel(id, user);
  if (!allows(level, 'view')) return res.status(404).json({ error: 'Agent not found' });
  if (req.method !== 'GET' && !allows(level, 'edit')) return refuse(res, level, 'this AI Agent');

  if (req.method === 'GET') {
    /* ?list=1: without the texts, for the screen; each is read on its own (/api/documents/:id). */
    const rows = await listDocuments(id, { brief: req.query.list === '1' });
    return res.json(rows);
  }

  if (req.method === 'POST') {
    const { docId, skillId, title, content } = req.body || {};
    if (!docId || !title || !content) {
      return res.status(400).json({ error: 'docId, title, and content are required' });
    }
    if (typeof docId !== 'string' || typeof title !== 'string' || typeof content !== 'string'
        || docId.length > 100 || docId.includes('#')) {
      return res.status(400).json({ error: 'docId, title and content must be text, and docId a plain id' });
    }

    try {
      /* Stored and searchable by its words now. What a model adds (its meaning, and the
         questions each piece answers) runs on the organization's models, after the answer. */
      const apiConfig = await knowledgeConfig(id);

      const { doc, finish } = await storeDocument({ docId, agentId: id, skillId, title, content, apiConfig });
      await afterwards(finish());
      return res.status(201).json(doc);
    } catch (err) {
      if (err.code === 'DOC_CONFLICT') {
        return res.status(409).json({ error: 'A document with this id already exists. Upload it again as a new document.', code: 'DOC_CONFLICT' });
      }
      /* The reason goes to the log, not to the browser: it is database text. */
      console.error('Error inserting document:', err);
      await logError({ agentId: id, source: 'knowledge', message: err.message, context: { step: 'upload' } }).catch(() => {});
      return res.status(500).json({ error: 'The document could not be saved. Try again.' });
    }
  }

  res.status(405).end();
}
