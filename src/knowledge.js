import { SITE_URL, sha256Hex, text, isValidHttpUrl } from './security.js';

const BLOG_FEED = `${SITE_URL}/feeds/posts/default?alt=json`;

export async function retrieveKnowledge(db, query, max = 5) {
  const tokens = [...new Set(text(query, 400).toLowerCase().match(/[\p{L}\p{M}\p{N}]{3,}/gu) || [])].slice(0, 8);
  if (!tokens.length) return [];
  const clauses = tokens.map(() => '(lower(title) LIKE ? OR lower(body_text) LIKE ?)').join(' OR ');
  const bind = tokens.flatMap(token => [`%${escapeLike(token)}%`, `%${escapeLike(token)}%`]);
  const rows = await db.prepare(`SELECT canonical_url,title,body_text,published_at,updated_at FROM knowledge_articles WHERE status='active' AND (${clauses}) ORDER BY updated_at DESC LIMIT ?`)
    .bind(...bind, Math.min(max, 8)).all();
  const faqClauses = tokens.map(() => '(lower(question) LIKE ? OR lower(answer) LIKE ?)').join(' OR ');
  const faqBind = tokens.flatMap(token => [`%${escapeLike(token)}%`, `%${escapeLike(token)}%`]);
  const faqs = await db.prepare(`SELECT question,answer,language,updated_at FROM faqs WHERE active=1 AND (${faqClauses}) ORDER BY updated_at DESC LIMIT 3`).bind(...faqBind).all();
  return [
    ...(rows.results || []).map(row => ({ kind: 'article', url: row.canonical_url, title: row.title, published_at: row.published_at, updated_at: row.updated_at, excerpt: excerpt(row.body_text, tokens) })),
    ...(faqs.results || []).map(row => ({ kind: 'faq', url: `${SITE_URL}/p/faq.html`, title: `Youth Academy FAQ: ${row.question}`, updated_at: row.updated_at, excerpt: row.answer }))
  ].slice(0, max);
}

export async function syncBlogger(db) {
  const runId = crypto.randomUUID();
  const started = new Date().toISOString();
  await db.prepare('INSERT INTO sync_runs(id,started_at,status) VALUES(?,?,?)').bind(runId, started, 'running').run();
  try {
    const collected = [];
    let start = 1;
    let expectedTotal = null;
    while (true) {
      const url = `${BLOG_FEED}&max-results=100&start-index=${start}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`feed_http_${res.status}`);
      const json = await res.json();
      const feed = json?.feed;
      if (!feed || typeof feed !== 'object') throw new Error('feed_invalid');
      const totalValue = feed['openSearch$totalResults']?.$t;
      const startValue = feed['openSearch$startIndex']?.$t;
      if (totalValue !== undefined) {
        if (!/^\d+$/.test(String(totalValue))) throw new Error('feed_invalid');
        const total = Number(totalValue);
        if (!Number.isSafeInteger(total) || (expectedTotal !== null && total !== expectedTotal)) throw new Error('feed_inconsistent');
        expectedTotal = total;
      } else if (expectedTotal !== null) throw new Error('feed_inconsistent');
      if (startValue !== undefined && String(startValue) !== String(start)) throw new Error('feed_inconsistent');
      const entries = feed.entry === undefined && expectedTotal !== null && start > expectedTotal ? [] : feed.entry;
      if (!Array.isArray(entries) || entries.length > 100) throw new Error('feed_invalid');
      if (collected.length + entries.length > 500 || (expectedTotal !== null && expectedTotal > 500)) throw new Error('feed_page_limit');
      collected.push(...entries);
      if (expectedTotal !== null && collected.length > expectedTotal) throw new Error('feed_inconsistent');
      if (entries.length < 100) {
        if (expectedTotal !== null && collected.length !== expectedTotal) throw new Error('feed_incomplete');
        break;
      }
      start += entries.length;
    }
    if (collected.length === 0) throw new Error('feed_empty');
    const normalized = collected.map(normalizeEntry);
    if (normalized.some(article => !article)) throw new Error('feed_entry_invalid');
    const byUrl = new Map();
    for (const article of normalized) {
      const previous = byUrl.get(article.url);
      if (!previous || entryTimestamp(article) >= entryTimestamp(previous)) byUrl.set(article.url, article);
    }
    const published = [...byUrl.values()];
    const now = new Date().toISOString();
    let changed = 0;
    for (const article of published) {
      const hash = await sha256Hex(`${article.title}\n${article.body}`);
      const result = await db.prepare(`INSERT INTO knowledge_articles(canonical_url,title,body_text,published_at,updated_at,content_hash,status,synced_at)
        VALUES(?,?,?,?,?,?, 'active',?) ON CONFLICT(canonical_url) DO UPDATE SET title=excluded.title,body_text=excluded.body_text,published_at=excluded.published_at,updated_at=excluded.updated_at,content_hash=excluded.content_hash,status='active',synced_at=excluded.synced_at
        WHERE knowledge_articles.content_hash<>excluded.content_hash OR knowledge_articles.status<>'active' RETURNING canonical_url`)
        .bind(article.url, article.title, article.body, article.published, article.updated, hash, now).first();
      if (result) changed++;
    }
    const existing = await db.prepare("SELECT canonical_url FROM knowledge_articles WHERE status='active'").all();
    const urls = new Set(published.map(item => item.url));
    let removed = 0;
    for (const row of existing.results || []) if (!urls.has(row.canonical_url)) {
      await db.prepare("UPDATE knowledge_articles SET status='inactive',synced_at=? WHERE canonical_url=?").bind(now, row.canonical_url).run();
      removed++;
    }
    await db.prepare('UPDATE sync_runs SET finished_at=?,status=?,fetched=?,changed=?,removed=? WHERE id=?').bind(now, 'success', published.length, changed, removed, runId).run();
    return { id: runId, status: 'success', fetched: published.length, changed, removed, finishedAt: now };
  } catch (error) {
    const now = new Date().toISOString();
    const code = String(error?.message || 'sync_failed').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
    await db.prepare('UPDATE sync_runs SET finished_at=?,status=?,error_code=? WHERE id=?').bind(now, 'failed', code, runId).run();
    throw new Error(code);
  }
}

function normalizeEntry(entry) {
  const title = cleanHtml(entry?.title?.$t || '', 240);
  const link = Array.isArray(entry?.link) ? entry.link.find(item => item?.rel === 'alternate')?.href || '' : '';
  if (!title || !isValidHttpUrl(link) || new URL(link).origin !== SITE_URL) return null;
  const body = cleanHtml(entry?.content?.$t || entry?.summary?.$t || '', 18000);
  if (!body) return null;
  return { url: canonicalBlogUrl(link), title, body, published: validIso(entry?.published?.$t), updated: validIso(entry?.updated?.$t) };
}
function entryTimestamp(entry) { return Date.parse(entry.updated || entry.published || '') || 0; }
function canonicalBlogUrl(value) {
  const url = new URL(value); url.hash = ''; url.search = '';
  return url.toString().replace(/\/$/, '');
}
function validIso(value) { const date = new Date(value); return Number.isNaN(date.valueOf()) ? null : date.toISOString(); }
function cleanHtml(value, max) {
  return String(value).replace(/<(script|style|iframe|object|svg)[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ').trim().slice(0, max);
}
function excerpt(value, terms) {
  const body = String(value || '');
  const low = body.toLowerCase();
  let start = Math.max(0, terms.map(t => low.indexOf(t)).filter(i => i >= 0).sort((a,b)=>a-b)[0] || 0);
  if (start > 0) start = Math.max(0, start - 100);
  return `${start ? '…' : ''}${body.slice(start, start + 800)}${start + 800 < body.length ? '…' : ''}`;
}
function escapeLike(value) { return value.replace(/[\\%_]/g, '\\$&'); }
