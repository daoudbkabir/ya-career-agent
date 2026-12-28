import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { syncBlogger, retrieveKnowledge } from '../src/knowledge.js';

const base = 'https://yaopportunities.blogspot.com/2026/12/';
function entry(i, body = 'Scholarship আবেদন', updated = '2026-12-02T00:00:00Z') {
  return { title: { $t: 'স্কলারশিপ ' + i }, link: [{ rel: 'alternate', href: base + i + '.html' }],
    content: { $t: body }, published: { $t: '2026-12-01T00:00:00Z' }, updated: { $t: updated } };
}
function database() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`CREATE TABLE knowledge_articles(canonical_url TEXT PRIMARY KEY,title TEXT,body_text TEXT,published_at TEXT,updated_at TEXT,content_hash TEXT,status TEXT,synced_at TEXT);
    CREATE TABLE sync_runs(id TEXT PRIMARY KEY,started_at TEXT,status TEXT,finished_at TEXT,fetched INTEGER,changed INTEGER,removed INTEGER,error_code TEXT);
    CREATE TABLE faqs(question TEXT,answer TEXT,language TEXT,updated_at TEXT,active INTEGER);`);
  return { sql, prepare(query) { let args = []; const stmt = sql.prepare(query);
    return { bind(...values) { args = values; return this; }, async first() { return stmt.get(...args) || null; },
      async all() { return { results: stmt.all(...args) }; }, async run() { return stmt.run(...args); } }; } };
}
function feed(entries, total = entries.length) {
  return async url => {
    const start = Number(new URL(url).searchParams.get('start-index'));
    const page = entries.slice(start - 1, start + 99);
    return Response.json({ feed: { 'openSearch$totalResults': { $t: String(total) },
      'openSearch$startIndex': { $t: String(start) }, ...(page.length ? { entry: page } : {}) } });
  };
}
for (const count of [499, 500, 501]) test('Blogger inventory boundary ' + count, async () => {
  const db = database(), original = globalThis.fetch;
  globalThis.fetch = feed(Array.from({ length: count }, (_, i) => entry(i)));
  try {
    if (count > 500) {
      await assert.rejects(syncBlogger(db), /feed_page_limit/);
      assert.equal(db.sql.prepare('SELECT count(*) n FROM knowledge_articles').get().n, 0);
    } else {
      const result = await syncBlogger(db);
      assert.equal(result.fetched, count);
      assert.equal(db.sql.prepare('SELECT count(*) n FROM knowledge_articles WHERE status=\'active\'').get().n, count);
    }
  } finally { globalThis.fetch = original; db.sql.close(); }
});
test('incomplete, malformed and failed pages preserve existing articles', async () => {
  const db = database(), original = globalThis.fetch;
  try {
    globalThis.fetch = feed([entry('existing')]);
    await syncBlogger(db);
    const cases = [
      async () => Response.json({ feed: { entry: [entry('new')] } }),
      async () => Response.json({ feed: { 'openSearch$totalResults': { $t: '2' }, entry: [entry('new')] } }),
      async () => Response.json({ feed: { entry: [entry('new'), { title: { $t: 'invalid' } }] } }),
      async () => new Response('{bad'),
      async () => new Response('', { status: 503 }),
      async () => { throw new Error('network_failure'); }
    ];
    for (const fetcher of cases) {
      globalThis.fetch = fetcher;
      await assert.rejects(syncBlogger(db));
      assert.equal(db.sql.prepare('SELECT status FROM knowledge_articles WHERE canonical_url=?').get(base + 'existing.html').status, 'active');
      assert.equal(db.sql.prepare('SELECT count(*) n FROM knowledge_articles').get().n, 1);
    }
  } finally { globalThis.fetch = original; db.sql.close(); }
});
test('pagination, canonical newest selection, updates and bilingual retrieval', async () => {
  const db = database(), original = globalThis.fetch;
  try {
    const posts = Array.from({ length: 100 }, (_, i) => entry(i));
    const newest = entry(0, 'Updated scholarship আবেদন', '2026-12-03T00:00:00Z');
    newest.link[0].href += '?m=1#top';
    globalThis.fetch = feed([...posts, newest]);
    const result = await syncBlogger(db);
    assert.equal(result.fetched, 100);
    assert.equal(db.sql.prepare('SELECT body_text FROM knowledge_articles WHERE canonical_url=?').get(base + '0.html').body_text, 'Updated scholarship আবেদন');
    assert.equal((await syncBlogger(db)).changed, 0);
    globalThis.fetch = feed([entry(0, 'New English scholarship আবেদন')]);
    const updated = await syncBlogger(db);
    assert.equal(updated.changed, 1);
    assert.equal(updated.removed, 99);
    assert.ok((await retrieveKnowledge(db, 'স্কলারশিপ আবেদন')).some(row => row.title === 'স্কলারশিপ 0'));
    assert.ok((await retrieveKnowledge(db, 'scholarship')).some(row => row.title === 'স্কলারশিপ 0'));
  } finally { globalThis.fetch = original; db.sql.close(); }
});