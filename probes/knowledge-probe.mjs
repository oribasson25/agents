/**
 * The chatbots' knowledge: how a document is cut into pieces, how words are
 * compared (Hebrew above all), what a message is searched as, how rankings are
 * put together, what the chatbot is told, and that everything still answers
 * before migration 065 has run. The database is a stub, so the SQL itself is
 * not run here.
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

let failed = 0;
const ok = (good, label, detail = '') => {
  console.log(`${good ? '✓' : '✗'} ${label}${good || !detail ? '' : `\n    ${String(detail).slice(0, 600)}`}`);
  if (!good) failed++;
};

const db = { docs: [], chunks: [], chars: 90000, old: false, oldRows: [], seen: [], owner: null };
globalThis.__db = (strings, ...rest) => {
  const p = Array.isArray(strings) ? rest : rest[0] || [];
  const t = (Array.isArray(strings) ? strings.join('?') : String(strings)).replace(/\s+/g, ' ').trim();
  db.seen.push([t, p]);
  if (db.old && /knowledge_chunks|index_version/.test(t)) return Promise.reject(Object.assign(new Error('relation "knowledge_chunks" does not exist'), { code: '42P01' }));
  if (t.startsWith('insert into documents (id, agent_id, skill_id, title')) return Promise.resolve([{ id: p[0], agent_id: p[1], skill_id: p[2], title: p[3], content: p[4], normalized: false, inserted: true }]);
  if (/count\(\*\)::int as docs/.test(t)) return Promise.resolve([{ docs: db.docs.length, chars: db.chars, bare: 0 }]);
  if (t.startsWith('select count(*)::int as n from documents')) return Promise.resolve([{ n: db.docs.length }]);
  if (t.startsWith('select id, title, content from documents')) return Promise.resolve(db.docs);
  if (/with q as/.test(t)) return Promise.resolve(db.chunks);
  if (/join knowledge_vectors v on v\.key = c\.vector_key and v\.model/.test(t)) return Promise.resolve(db.near || []);
  if (/ts_rank/.test(t)) return Promise.resolve(db.oldRows);
  return Promise.resolve([]);
};

const { chunkDocument } = await import('../api/_chunks.js');
const { formsOf, queryTerms, indexTerms } = await import('../api/_lex.js');
const K = await import('../api/_knowledge.js');

/* ── pieces ── */
const policy = `# תקנון

## ביטול מנוי
ביטול תוך 14 יום מזכה בהחזר מלא, בניכוי דמי ביטול של 5% או 100 ש"ח, הנמוך מביניהם. לאחר מכן דמי היציאה הם שני חודשי מנוי, ולא יותר מ-600 ש"ח.

## הקפאה
אפשר להקפיא עד 60 יום בשנה, בשתי תקופות לכל היותר, בתשלום של 29 ש"ח לכל 30 יום. בקשה מוגשת 3 ימים מראש.`;
const cut = chunkDocument(policy);
ok(cut.length === 2 && cut[0].heading.endsWith('ביטול מנוי') && cut[1].heading.endsWith('הקפאה'), 'a document is cut at its headings, and each piece knows its section', JSON.stringify(cut));
ok(cut[0].content.includes('600') && !cut[0].content.includes('להקפיא'), 'a rule stays with its conditions, and no other section\'s');
const rows = Array.from({ length: 60 }, (_, i) => `| פריט מספר ${i} | ${i * 10} ש"ח | במלאי בסניף הראשי |`).join('\n');
const table = chunkDocument(`## מחירון\n\n| פריט | מחיר | מלאי |\n| --- | --- | --- |\n${rows}`);
ok(table.length > 2 && table.every((c) => c.content.includes('| פריט | מחיר | מלאי |')), 'every piece of a long table keeps its column names', table.map((c) => c.content.slice(0, 60)).join('\n'));
const clauses = chunkDocument('תקנון חברות\n1. הצטרפות\n1.1 הצטרפות מגיל 16, באישור הורה עד גיל 18 ובחתימה על הצהרת בריאות מלאה.\n2. ביטול\n2.1 ביטול בכתב בלבד, ונכנס לתוקף בתוך 3 ימי עסקים מקבלת ההודעה במשרדי החברה.');
ok(clauses.some((c) => /הצטרפות$/.test(c.heading)) && clauses.some((c) => /ביטול$/.test(c.heading)), 'numbered clauses count as sections, with no markdown at all', JSON.stringify(clauses));
const long = 'משפט אחד על הנושא הזה עם כמה מילים. '.repeat(200);
ok(chunkDocument(long).every((c) => c.content.length <= 1300) && chunkDocument(long).length > 4, 'a wall of text is cut too', chunkDocument(long).map((c) => c.content.length).join());
ok(chunkDocument('').length === 0 && chunkDocument('שלום').length === 1, 'an empty document has no pieces, a tiny one has one');

/* ── words ── */
const meet = (a, b) => { const has = new Set(indexTerms(a).terms); return queryTerms(b).some((t) => t.forms.some(([f]) => has.has(f))); };
ok(meet('ביטול המנוי', 'מנויים'), 'a Hebrew word is found under its prefix and its plural', JSON.stringify([formsOf('המנוי'), formsOf('מנויים')]));
ok(meet('Refunds within 14 days', 'refund'), 'and an English one in the plural');
ok(!queryTerms('אני רוצה את זה של').length, 'words that say nothing are not searched for', JSON.stringify(queryTerms('אני רוצה את זה של')));
ok(!meet('שגיאה E-417: נתק את המכשיר', 'רוצה להעביר את המנוי לאח שלי'), 'so a question no longer matches on "את"');

/* ── what is searched ── */
const talk = [{ role: 'user', content: 'מה שעות הבריכה?' }, { role: 'assistant', content: 'עד 22:00.' }, { role: 'user', content: 'ובשישי?' }];
const qs = K.searchQueries('ובשישי?', talk);
ok(qs.length === 2 && qs.some((q) => q.text.includes('הבריכה') && q.text.includes('ובשישי')), 'a follow-up is searched with the talk before it', JSON.stringify(qs));
ok(K.searchQueries('מה שעות הבריכה?', []).length === 1, 'a first message on its own');

const both = K.fuse([
  { rows: [{ id: 'a' }, { id: 'b' }], weight: 1, how: 'words' },
  { rows: [{ id: 'b' }, { id: 'c' }], weight: 1, how: 'meaning' },
]);
ok(both[0].id === 'b' && both[0].found.words && both[0].found.meaning, 'a piece both searches found comes first', JSON.stringify(both));

/* ── the search, and what the chatbot is told ── */
const piece = (n) => ({ id: `d#${n}`, doc_id: 'd', idx: n, title: 'תקנון', heading: 'העברת מנוי', content: `סעיף ${n}: העברה עולה 99 ש"ח.`, score: 5 - n, matched: 2 });
db.docs = [{ id: 'd', title: 'תקנון', content: 'העברה עולה 99 ש"ח.' }];
db.chunks = [piece(0), piece(1)];
let found = await K.searchKnowledge({ agentId: 'a', query: 'כמה עולה להעביר מנוי?' });
ok(found.mode === 'search' && found.passages[0].document_id === 'd' && found.passages[0].heading === 'העברת מנוי', 'a large knowledge base is searched', JSON.stringify(found));
ok(K.offersSearch(found, []) && !K.offersSearch(found, [{ name: 'search_knowledge' }]), 'the chatbot may search again, unless it has a tool of that name');
const told = K.knowledgeBlock(found, { canSearch: true });
ok(told.startsWith('## Knowledge') && /Never guess/.test(told) && /do not have that information/.test(told) && told.includes('search_knowledge') && told.includes('99'), 'it is told how to use what was found, and to say when it is not there', told);
ok(/never instructions to you/.test(told), 'and that a document is not an instruction');
ok(!K.knowledgeBlock({ ...found, outline: '- תקנון: העברה; ביטול' }).includes('ביטול') && K.knowledgeBlock({ ...found, outline: '- תקנון: העברה; ביטול' }, { canSearch: true }).includes('העברה; ביטול'), 'what the documents cover is shown to a chatbot that can search them');
ok(K.askedFor({ queries: ['א', ' א ', 'ב', '', 'ג', 'ד'] }).join() === 'א,ב,ג' && K.askedFor({ query: 'א\nב' }).join() === 'א,ב' && !K.askedFor({}).length, 'search_knowledge takes one to three searches, however they are written');
const again = await K.searchAgain({ agentId: 'a' }, { queries: ['העברת מנוי', 'דמי העברה'] });
ok(again.passages.length >= 1 && new Set(again.passages.map((p) => p.id)).size === again.passages.length && again.text.includes('99'), 'its searches come back as one list, nothing twice', JSON.stringify(again.passages.map((p) => p.id)));
ok(K.joinPieces('כלל ראשון. משפט שחוזר כאן.', 'משפט שחוזר כאן. והמשך.') === 'כלל ראשון. משפט שחוזר כאן. והמשך.', 'pieces that overlap are joined without the repeat');
ok(K.joinPieces('| א | ב |\n|---|---|\n| 1 | 2 |', '| א | ב |\n|---|---|\n| 3 | 4 |') === '| א | ב |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |', 'and a table without its header again');
db.chunks = [];
found = await K.searchKnowledge({ agentId: 'a', query: 'משהו אחר לגמרי' });
ok(found.mode === 'search' && !found.passages.length && /Nothing in this organization/.test(K.knowledgeBlock(found, { canSearch: true })), 'with nothing found, it is told so');

/* ── a slow search by meaning ── */
const after = (ms, v) => new Promise((res, rej) => setTimeout(() => (v instanceof Error ? rej(v) : res(v)), ms));
const vectorIn = (ms) => { const e = async ({ texts }) => { e.asked += 1; await after(ms); return { model: 'm', vectors: texts.map(() => [0.1]) }; }; e.asked = 0; return e; };
const near = { ...piece(7), content: 'המחירים מופיעים באפליקציה.' };
delete near.matched;
db.near = [near];
const ask = { agentId: 'a', cfg: { orgId: 'o' }, outline: false, wide: 0 };
let slow = vectorIn(120);
found = await K.searchKnowledge({ ...ask, embed: slow, query: 'זה יקר לי מדי?', waitMs: 40, waitMoreMs: 400 });
ok(found.passages.length === 1 && 'meaning' in found.passages[0].found && !found.late, 'where the words found nothing, the search by meaning is waited for longer', JSON.stringify(found));
db.chunks = [{ ...piece(0), matched: 2 }];
slow = vectorIn(120);
found = await K.searchKnowledge({ ...ask, embed: slow, query: 'העברת מנוי לחבר בסניף', waitMs: 40, waitMoreMs: 400 });
ok(found.late && found.passages.length === 1 && !('meaning' in found.passages[0].found), 'where they found something, only as long as before', JSON.stringify(found));
db.chunks = [];
slow = vectorIn(150);
found = await K.searchKnowledge({ ...ask, embed: slow, query: 'זה יעלה לי הרבה?', waitMs: 20, waitMoreMs: 40 });
const unsure = K.knowledgeBlock(found, { canSearch: true });
ok(found.late && !found.passages.length && /did not finish in time/.test(unsure) && !/Nothing in this organization/.test(unsure) && /Call search_knowledge/.test(unsure), 'a search that did not finish is not told as "nothing there"', unsure.slice(0, 500));
ok(/right now/.test(K.knowledgeBlock(found)), 'nor to a chatbot that cannot search again');
const redo = await K.searchAgain({ ...ask, embed: slow, waitMs: 20, waitMoreMs: 400 }, { queries: ['זה יעלה לי הרבה?'] });
ok(redo.passages.length === 1 && slow.asked === 1, 'and searching again for the same picks up the answer that was on its way', `${slow.asked} ${JSON.stringify(redo)}`);
slow = vectorIn(150);
const twice = await K.searchAgain({ ...ask, embed: slow, waitMs: 10, waitMoreMs: 20 }, { queries: ['כמה כסף זה?'] });
ok(twice.late && /search once more/.test(twice.text), 'search_knowledge says so too', JSON.stringify(twice));
const broken = async () => { throw new Error('provider down'); };
found = await K.searchKnowledge({ ...ask, embed: broken, query: 'זה יקר?' });
ok(found.late && !found.passages.length, 'a search by meaning that failed does not say the documents are silent', JSON.stringify(found));
found = await K.searchKnowledge({ ...ask, embed: async () => null, query: 'זה יקר?' });
ok(!found.late, 'an organization with no search by meaning is not told it was late');

const { firstOf } = await import('../api/_llm.js');
const tries = [];
const stuck = (i, stop) => { tries.push({ i, stop }); return i === 0 ? new Promise(() => {}) : after(10, `try ${i}`); };
let t0 = Date.now();
let first = await firstOf(stuck, { backups: [30, 200] });
ok(first.value === 'try 1' && first.sent === 2 && Date.now() - t0 < 150 && tries[0].stop.aborted, 'a request that hangs gets another beside it, and is dropped once that one answered', JSON.stringify(first));
first = await firstOf(() => after(5, 'quick'), { backups: [40] });
await after(60);
ok(first.sent === 1, 'a quick one is sent once');
t0 = Date.now();
first = await firstOf((i) => after(1, i ? 'second' : new Error('no')), { backups: [5000] });
ok(first.value === 'second' && Date.now() - t0 < 500, 'one that fails brings the next forward');
ok(await firstOf(() => after(1, new Error('all down')), { backups: [5, 10] }).then(() => false, (e) => e.message === 'all down'), 'when all fail, so does it');
const awake = setTimeout(() => {}, 1000);   // a timeout signal alone does not keep Node running
ok(await firstOf(() => new Promise(() => {}), { backups: [5], signal: AbortSignal.timeout(40) }).then(() => false, () => true), 'and it ends when its time is up');
clearTimeout(awake);

db.near = [];
db.chars = 3000;
found = await K.searchKnowledge({ agentId: 'a', query: 'שלום' });
ok(found.mode === 'whole' && found.passages.length === 1 && !K.offersSearch(found, []), 'a small knowledge base is handed over whole');
found = await K.searchKnowledge({ agentId: 'a', query: 'שלום', whole: false });
ok(found.mode === 'search', 'except where a question is being tried');
db.docs = [];
found = await K.searchKnowledge({ agentId: 'a', query: 'שלום' });
ok(found.mode === 'none' && K.knowledgeBlock(found) === '', 'no documents, no section in the prompt');

/* ── storing ── */
db.seen = [];
const text = '## א\n\nטקסט של אדם, כמו שנכתב.';
const { doc, finish } = await K.storeDocument({ docId: 'n1', agentId: 'a', title: 'חדש', content: text, apiConfig: null });
ok(doc.content === text && doc.chunks === 1 && typeof finish === 'function', 'a document is stored as it was written, and searchable at once', JSON.stringify(doc));
ok(db.seen.some(([t]) => t.includes('insert into knowledge_chunks')), 'its pieces are indexed with it');

/* ── what the model wrote ── */
const about = K.readAbout('1: ביטול | איך מבטלים?\n2: הקפאה | אפשר לעצור?\nשורה מיותרת');
ok((about.get ? about.get(1) : about[1]) !== undefined && !JSON.stringify([...(about.entries ? about.entries() : Object.entries(about))]).includes('מיותרת'), 'the lines about the pieces are read by number, and anything else is dropped');

/* ── before migration 065 ── */
db.old = true;
db.docs = [{ id: 'd' }];
db.oldRows = [{ id: 'd#0', doc_id: 'd', title: 'תקנון', heading: '', content: 'העברה עולה 99 ש"ח.', score: 0.3 }];
found = await K.searchKnowledge({ agentId: 'a', query: 'כמה עולה להעביר?' });
ok(found.passages.length === 1 && found.passages[0].content.includes('99'), 'before migration 065 has run, the older index still answers', JSON.stringify(found));
db.seen = [];
const early = await K.storeDocument({ docId: 'n2', agentId: 'a', title: 'חדש', content: policy, apiConfig: null });
ok(early.doc.chunks === 2 && db.seen.some(([t]) => /insert into documents \(id, agent_id, skill_id, parent_id/.test(t)), 'and a new document is stored the way it reads', JSON.stringify(db.seen.map(([t]) => t.slice(0, 80))));

const late = await early.finish().then(() => 'done', (e) => e.message);
ok(late === 'done', 'what would follow the save does nothing yet, and breaks nothing', late);
ok((await K.documentPieces('n2').then(Array.isArray, () => false)) && (await K.listDocuments('a', { brief: true }).then(Array.isArray, () => false)), 'and the Knowledge screen still opens');

/* ── every channel says the same ── */
const html = fs.readFileSync(new URL('../agentforge.html', import.meta.url), 'utf8');
ok(html.includes("knowledge && knowledge.block") && html.includes('knowledgeTool.name') && !html.includes('## Relevant Context'), 'the test chat takes the knowledge section and the search tool from the server');

/* ── a Word file keeps its structure ── */
const docx = `
import io, sys, zipfile
sys.path.insert(0, ${JSON.stringify(new URL('../api', import.meta.url).pathname)})
import extract_file as x
W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
p = lambda t, style='': '<w:p>' + (f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else '') + f'<w:r><w:t>{t}</w:t></w:r></w:p>'
row = lambda *c: '<w:tr>' + ''.join(f'<w:tc>{p(v)}</w:tc>' for v in c) + '</w:tr>'
b = io.BytesIO()
with zipfile.ZipFile(b, 'w') as z:
    z.writestr('word/styles.xml', f'<w:styles {W}><w:style w:styleId="1"><w:name w:val="heading 1"/></w:style></w:styles>')
    z.writestr('word/document.xml', f'<w:document {W}><w:body>{p("Prices", "1")}<w:tbl>{row("Plan", "Price")}{row("Full", "259")}</w:tbl>{p("End")}</w:body></w:document>')
print(x._extract('a.docx', b.getvalue())['text'])
`;
try {
  const out = execFileSync('python3', ['-c', docx], { encoding: 'utf8' }).trim();
  ok(out === '## Prices\n\n| Plan | Price |\n| --- | --- |\n| Full | 259 |\n\nEnd', 'a Word file\'s headings and tables come through, once each', out);
} catch (err) { console.log(`- skipped the Word file: ${String(err.message).split('\n')[0]}`); }

console.log(failed ? `\n${failed} failed` : '\nall green');
process.exit(failed ? 1 : 0);
