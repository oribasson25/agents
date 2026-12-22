import { sql } from '../_db.js';
import { requireSession } from '../_auth.js';
import { accessTo, allows, refuse } from '../_access.js';
import { knowledgeConfig, indexDocument, finishIndex, normalizeDocument, documentPieces, afterwards } from '../_knowledge.js';

/** The document, with the caller's level on the agent it belongs to. */
async function ownedDoc(docId, user) {
  const [row] = await sql`
    select d.id, d.agent_id, d.skill_id, d.title, d.content, d.raw_content, d.normalized, d.source_type, d.source_url, d.created_at, d.updated_at
    from documents d where d.id = ${docId} and d.parent_id is null
  `;
  if (!row) return null;
  const { level } = await accessTo(user, 'agent', row.agent_id);
  return allows(level, 'view') ? { ...row, level } : null;
}

/**
 *   GET                       the document, with its text; ?pieces=1 adds the pieces search reads
 *   PATCH  { title?, content?, skillId? }   changes it. A change to its text or title is searchable at once
 *   POST   { action }         'reindex' (index it again, with the model's line about each piece),
 *                             'normalize' (have the model rewrite the text) or 'restore' (undo that)
 *   DELETE                    removes it
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;

  const { docId } = req.query;
  const doc = await ownedDoc(docId, user);
  if (!doc) return res.status(404).json({ error: 'Document not found' });

  if (req.method === 'GET') {
    const { raw_content: original, level, ...shown } = doc;
    return res.json({ ...shown, has_original: original !== null && original !== undefined, ...(req.query.pieces === '1' ? { pieces: await documentPieces(docId) } : {}) });
  }
  if (!allows(doc.level, 'edit')) return refuse(res, doc.level, 'this AI Agent');

  /* Searchable by its words when this returns; the rest follows after the answer. */
  const index = async ({ title, content, enrich = doc.source_type !== 'crawl' }) => {
    const chunks = await indexDocument({ docId, agentId: doc.agent_id, skillId: doc.skill_id, title, content, enrich });
    const apiConfig = await knowledgeConfig(doc.agent_id);
    await afterwards(finishIndex({ docId, agentId: doc.agent_id, apiConfig }));
    return chunks;
  };

  if (req.method === 'PATCH') {
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const title = b.title === undefined ? doc.title : b.title;
    const content = b.content === undefined ? doc.content : b.content;
    if (typeof title !== 'string' || typeof content !== 'string' || !title.trim() || !content.trim()) return res.status(400).json({ error: 'title and content must be text, and not empty' });
    const skillId = b.skillId === undefined ? doc.skill_id : (b.skillId ? String(b.skillId).slice(0, 100) : null);
    const changed = title !== doc.title || content !== doc.content;
    const [saved] = await sql`
      update documents set title = ${title}, content = ${content}, skill_id = ${skillId}, updated_at = now()
      where id = ${docId} returning updated_at
    `;
    if (skillId !== doc.skill_id) await sql`update documents set skill_id = ${skillId} where parent_id = ${docId}`;
    const chunks = changed ? await index({ title, content }) : undefined;
    return res.status(200).json({ id: docId, agent_id: doc.agent_id, title, content, skill_id: skillId, updated_at: saved && saved.updated_at, ...(changed ? { chunks, index_state: 'working' } : {}) });
  }

  if (req.method === 'POST') {
    const action = (req.body || {}).action;

    if (action === 'reindex') {
      const chunks = await index({ title: doc.title, content: doc.content, enrich: true });
      return res.json({ id: docId, agent_id: doc.agent_id, chunks, index_state: 'working' });
    }

    if (action === 'restore') {
      if (!doc.raw_content) return res.status(400).json({ error: 'No original stored for this document' });
      await sql`
        update documents
        set content = ${doc.raw_content}, raw_content = null, normalized = false, updated_at = now()
        where id = ${docId}
      `;
      const chunks = await index({ title: doc.title, content: doc.raw_content });
      return res.json({ id: docId, agent_id: doc.agent_id, content: doc.raw_content, normalized: false, chunks });
    }

    if (action === 'normalize') {
      const apiConfig = await knowledgeConfig(doc.agent_id);
      // Always rewrite from the original, so running this twice does not
      // compound one rewrite on top of another.
      const source = doc.raw_content || doc.content;
      const { text, normalized, reason } = await normalizeDocument({
        title: doc.title, content: source, apiConfig, agentId: doc.agent_id,
      });
      if (!normalized) return res.status(422).json({ error: reason || 'Could not reorganise this document' });

      await sql`
        update documents
        set content = ${text}, raw_content = ${source}, normalized = true, updated_at = now()
        where id = ${docId}
      `;
      const chunks = await index({ title: doc.title, content: text });
      return res.json({ id: docId, agent_id: doc.agent_id, content: text, normalized: true, chunks });
    }

    return res.status(400).json({ error: 'Unknown action' });
  }

  if (req.method === 'DELETE') {
    // Its pieces go with it: the foreign keys cascade.
    await sql`delete from documents where id = ${docId}`;
    return res.status(204).end();
  }

  res.status(405).end();
}
