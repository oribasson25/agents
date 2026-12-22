/**
 * Indexes the documents stored before migration 065, now instead of a few a
 * minute by the cron (api/cron/knowledge.js). Their text is not changed.
 *
 *   node migrations/backfill-knowledge.mjs --dry    # how many are waiting
 *   node migrations/backfill-knowledge.mjs          # index them
 *
 * Needs DATABASE_URL, and what the cron has for the models: the platform's key
 * is opened with CONNECTIONS_KEY. Without it documents are indexed by their
 * words alone, so let the cron do it instead. Safe to stop and run again.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.join(HERE, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set (put it in .env or the environment).');
  process.exit(1);
}

const { sql } = await import('../api/_db.js');
const { runKnowledgeTick } = await import('../api/_knowledge.js');

const waiting = async () => (await sql`
  select count(*)::int as n, coalesce(sum(length(content)), 0)::bigint as chars
  from documents where parent_id is null and (index_version is null or index_state = 'working')
`)[0];

const before = await waiting();
console.log(`${before.n} document(s) waiting, ${Number(before.chars).toLocaleString()} characters`);
if (process.argv.includes('--dry') || !before.n) process.exit(0);
if (!process.env.CONNECTIONS_KEY) {
  console.error('CONNECTIONS_KEY is not set: the models could not be called. Leave it to the cron, or set it.');
  process.exit(1);
}

for (let left = before.n; left > 0;) {
  await runKnowledgeTick({ budgetMs: 120_000 });
  const now = (await waiting()).n;
  console.log(`  ${now} left`);
  if (now >= left) { console.log('The rest are waiting for another try; the cron takes them from here.'); break; }
  left = now;
}
