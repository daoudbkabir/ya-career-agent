import { json, readJson, requireSameOrigin, verifyAdmin, createAdminCookie, sessionCookie, secretMatches, decryptPayload, text } from './security.js';
import { syncBlogger } from './knowledge.js';
import { dailyUsage } from './providers.js';

const REQUEST_STATES = new Set(['new','reviewing','contacted','closed','deleted']);
const PROVIDERS = new Set(['gemini','groq','openrouter']);
const ADMIN_ROUTES = new Map([
  ['/api/admin/login', ['POST']], ['/api/admin/session', ['GET']], ['/api/admin/logout', ['POST']],
  ['/api/admin/requests', ['GET']], ['/api/admin/knowledge/sync', ['POST']], ['/api/admin/knowledge/status', ['GET']],
  ['/api/admin/usage', ['GET']], ['/api/admin/feedback', ['GET']], ['/api/admin/faqs', ['GET','POST']],
  ['/api/admin/settings', ['GET','PUT']], ['/api/admin/retention/run', ['POST']]
]);

export async function handleAdmin(request, env) {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith('/api/admin/')) return json({ error: 'Not found.' }, 404);
  const allowed = ADMIN_ROUTES.get(pathname)
    || (/^\/api\/admin\/requests\/[^/]+$/.test(pathname) ? ['PATCH'] : null)
    || (/^\/api\/admin\/faqs\/[^/]+$/.test(pathname) ? ['DELETE'] : null);
  if (!allowed) return json({ error: 'Not found.' }, 404);
  if (!allowed.includes(request.method)) return json({ error: 'Method not allowed.' }, 405, { Allow: allowed.join(', ') });
  const origin = request.headers.get('Origin');
  if (request.method !== 'GET' && !requireSameOrigin(request)) return json({ error: 'Same-origin request required.' }, 403);
  if (request.method === 'GET' && origin && origin !== new URL(request.url).origin) return json({ error: 'Same-origin request required.' }, 403);
  if (!env.CHAT_DB) return json({ error: 'Admin data store unavailable.' }, 503);

  if (pathname === '/api/admin/login' && request.method === 'POST') return login(request, env);
  if (!adminConfigValid(env)) return json({ error: 'Admin access is not configured.' }, 503);
  const session = await verifyAdmin(request, env);
  if (!session) return json({ error: 'Sign in to the admin console.' }, 401);
  if (request.method !== 'GET') {
    const csrf = request.headers.get('X-CSRF-Token') || '';
    if (!constantTextEqual(csrf, session.csrf)) return json({ error: 'Invalid admin request token.' }, 403);
  }

  if (pathname === '/api/admin/session' && request.method === 'GET') return json({ authenticated: true, csrf: session.csrf });
  if (pathname === '/api/admin/logout' && request.method === 'POST') return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
  if (pathname === '/api/admin/requests' && request.method === 'GET') return listRequests(request, env);
  if (pathname.startsWith('/api/admin/requests/') && request.method === 'PATCH') return updateRequest(request, env, pathname.split('/').at(-1));
  if (pathname === '/api/admin/knowledge/sync' && request.method === 'POST') return sync(request, env);
  if (pathname === '/api/admin/knowledge/status' && request.method === 'GET') return knowledgeStatus(env);
  if (pathname === '/api/admin/usage' && request.method === 'GET') return json({ day: dhakaDay(), usage: await dailyUsage(env.CHAT_DB, dhakaDay()) });
  if (pathname === '/api/admin/feedback' && request.method === 'GET') return feedback(env);
  if (pathname === '/api/admin/faqs' && request.method === 'GET') return getFaqs(env);
  if (pathname === '/api/admin/faqs' && request.method === 'POST') return saveFaq(request, env);
  if (pathname.startsWith('/api/admin/faqs/') && request.method === 'DELETE') return deleteFaq(request, env, pathname.split('/').at(-1));
  if (pathname === '/api/admin/settings' && request.method === 'GET') return getSettings(env);
  if (pathname === '/api/admin/settings' && request.method === 'PUT') return saveSettings(request, env);
  if (pathname === '/api/admin/retention/run' && request.method === 'POST') return retention(request, env);
  return json({ error: 'Not found.' }, 404);
}

async function login(request, env) {
  if (!adminConfigValid(env) || !env.ADMIN_LIMITER) return json({ error: 'Admin access is not configured.' }, 503);
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  let limited;
  try { limited = await env.ADMIN_LIMITER.limit({ key: `login:${ip}` }); }
  catch { return json({ error: 'Admin login protection is unavailable. Please try again later.' }, 503); }
  if (!limited.success) return json({ error: 'Too many attempts. Wait and try again.' }, 429);
  const parsed = await readJson(request, 2000); if (parsed.error) return json({ error: parsed.error }, parsed.status);
  const body = parsed.value;
  if (!await secretMatches(String(body?.password || ''), env.ADMIN_PASSWORD)) return json({ error: 'Incorrect password.' }, 401);
  const cookie = await createAdminCookie(env);
  return json({ authenticated: true, csrf: cookie.csrf }, 200, { 'Set-Cookie': sessionCookie(cookie.value) });
}

function adminConfigValid(env) { return typeof env.ADMIN_PASSWORD === 'string' && env.ADMIN_PASSWORD.length >= 20 && typeof env.SESSION_SECRET === 'string' && env.SESSION_SECRET.length >= 32; }

async function listRequests(request, env) {
  const url = new URL(request.url);
  const status = url.searchParams.get('status');
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 30, 1), 50);
  const rows = status && REQUEST_STATES.has(status)
    ? await env.CHAT_DB.prepare('SELECT reference,category,encrypted_payload,payload_iv,status,created_at,updated_at,delete_after FROM service_requests WHERE status=? ORDER BY created_at DESC LIMIT ?').bind(status, limit).all()
    : await env.CHAT_DB.prepare('SELECT reference,category,encrypted_payload,payload_iv,status,created_at,updated_at,delete_after FROM service_requests WHERE status<>? ORDER BY created_at DESC LIMIT ?').bind('deleted', limit).all();
  const requests = [];
  for (const row of rows.results || []) {
    let payload;
    try { payload = await decryptPayload(env, row.payload_iv, row.encrypted_payload); }
    catch { payload = { error: 'Could not decrypt request. Verify REQUEST_ENCRYPTION_KEY.' }; }
    requests.push({ reference: row.reference, category: row.category, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at, deleteAfter: row.delete_after, details: payload });
  }
  return json({ requests });
}

async function updateRequest(request, env, reference) {
  if (!/^[a-zA-Z0-9-]{12,80}$/.test(reference)) return json({ error: 'Invalid reference.' }, 400);
  const parsed = await readJson(request, 1000); if (parsed.error) return json({ error: parsed.error }, parsed.status);
  const body = parsed.value;
  const status = String(body?.status || '');
  if (!REQUEST_STATES.has(status)) return json({ error: 'Invalid request status.' }, 400);
  const now = new Date().toISOString();
  if (status === 'deleted') {
    const result = await env.CHAT_DB.prepare("UPDATE service_requests SET status='deleted',encrypted_payload='',payload_iv='',updated_at=? WHERE reference=? AND status<>'deleted'").bind(now, reference).run();
    if (!result.meta?.changes) return json({ error: 'Request not found.' }, 404);
  } else {
    const result = await env.CHAT_DB.prepare('UPDATE service_requests SET status=?,updated_at=? WHERE reference=? AND status<>?').bind(status, now, reference, 'deleted').run();
    if (!result.meta?.changes) return json({ error: 'Request not found.' }, 404);
  }
  await audit(env.CHAT_DB, `request_${status}`, reference);
  return json({ ok: true, reference, status });
}

async function sync(request, env) {
  try {
    const result = await syncBlogger(env.CHAT_DB);
    await audit(env.CHAT_DB, 'knowledge_sync', result.id);
    return json(result);
  } catch (error) {
    console.warn('Manual knowledge sync failed:', String(error?.message || 'sync_failed').slice(0,80));
    return json({ error: 'Knowledge synchronization failed. Check source feed and sync status.' }, 502);
  }
}
async function knowledgeStatus(env) {
  const [active, run] = await Promise.all([
    env.CHAT_DB.prepare("SELECT count(*) AS count FROM knowledge_articles WHERE status='active'").first(),
    env.CHAT_DB.prepare('SELECT id,started_at,finished_at,status,fetched,changed,removed,error_code FROM sync_runs ORDER BY started_at DESC LIMIT 1').first()
  ]);
  return json({ activeArticles: active?.count || 0, lastRun: run || null });
}
async function feedback(env) {
  const rows = await env.CHAT_DB.prepare('SELECT id,rating,category,comment,created_at FROM feedback ORDER BY created_at DESC LIMIT 100').all();
  return json({ feedback: rows.results || [] });
}
async function getFaqs(env) {
  const rows = await env.CHAT_DB.prepare('SELECT id,question,answer,language,active,updated_at FROM faqs ORDER BY language,question').all();
  return json({ faqs: rows.results || [] });
}
async function saveFaq(request, env) {
  const parsed = await readJson(request, 5000); if (parsed.error) return json({ error: parsed.error }, parsed.status);
  const body = parsed.value;
  const question = text(body?.question, 300), answer = text(body?.answer, 1800), language = body?.language;
  if (!question || !answer || !['en','bn'].includes(language)) return json({ error: 'Enter a question, answer, and language.' }, 400);
  const id = /^[\w-]{1,80}$/.test(body?.id || '') ? body.id : crypto.randomUUID();
  const updated = new Date().toISOString();
  await env.CHAT_DB.prepare(`INSERT INTO faqs(id,question,answer,language,active,updated_at) VALUES(?,?,?,?,1,?)
    ON CONFLICT(id) DO UPDATE SET question=excluded.question,answer=excluded.answer,language=excluded.language,active=1,updated_at=excluded.updated_at`)
    .bind(id, question, answer, language, updated).run();
  await audit(env.CHAT_DB, 'faq_saved', id);
  return json({ id, question, answer, language, active: true, updated_at: updated });
}
async function deleteFaq(request, env, id) {
  if (!/^[\w-]{1,80}$/.test(id)) return json({ error: 'Invalid FAQ ID.' }, 400);
  await env.CHAT_DB.prepare('DELETE FROM faqs WHERE id=?').bind(id).run();
  await audit(env.CHAT_DB, 'faq_deleted', id);
  return json({ ok: true });
}
async function getSettings(env) {
  const rows = await env.CHAT_DB.prepare('SELECT key,value FROM settings').all();
  const values = Object.fromEntries((rows.results || []).map(row => [row.key, row.value]));
  const available = {
    gemini: { configured: Boolean(env.GEMINI_API_KEY), freeTierConfirmed: env.GEMINI_FREE_TIER_CONFIRMED === 'true', model: values.gemini_model || env.GEMINI_MODEL || 'gemini-3.5-flash-lite' },
    groq: { configured: Boolean(env.GROQ_API_KEY), freeTierConfirmed: env.GROQ_FREE_TIER_CONFIRMED === 'true', model: values.groq_model || env.GROQ_MODEL || 'openai/gpt-oss-20b' },
    openrouter: { configured: Boolean(env.OPENROUTER_API_KEY), freeTierConfirmed: env.OPENROUTER_FREE_TIER_CONFIRMED === 'true', model: values.openrouter_model || env.OPENROUTER_MODEL || 'openrouter/free' }
  };
  return json({ settings: { provider_order: values.provider_order || 'gemini,groq,openrouter', daily_limit: values.daily_limit || '100', provider_daily_caps: Object.fromEntries(['gemini','groq','openrouter'].map(id => [id, values[`${id}_daily_cap`] || '50'])) }, providers: available, notifications: { provider: 'ntfy', configured: Boolean(env.NTFY_TOPIC) } });
}
async function saveSettings(request, env) {
  const parsed = await readJson(request, 5000); if (parsed.error) return json({ error: parsed.error }, parsed.status);
  const body = parsed.value;
  const order = String(body?.provider_order || '').split(',').map(x=>x.trim()).filter(Boolean);
  if (order.some(id => !PROVIDERS.has(id)) || new Set(order).size !== order.length) return json({ error: 'Provider order may list gemini, groq, and openrouter once each.' }, 400);
  const values = { provider_order: order.join(','), daily_limit: bounded(body?.daily_limit, 100, 10000) };
  for (const id of PROVIDERS) values[`${id}_daily_cap`] = bounded(body?.provider_daily_caps?.[id], 50, 10000);
  const now = new Date().toISOString();
  for (const [key, value] of Object.entries(values)) await env.CHAT_DB.prepare('INSERT INTO settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').bind(key, value, now).run();
  await audit(env.CHAT_DB, 'settings_saved', null);
  return getSettings(env);
}
async function retention(request, env) {
  const now = new Date().toISOString();
  const result = await env.CHAT_DB.prepare("UPDATE service_requests SET status='deleted',encrypted_payload='',payload_iv='',updated_at=? WHERE delete_after<=? AND status<>'deleted'").bind(now, now).run();
  await env.CHAT_DB.prepare("DELETE FROM feedback WHERE created_at < datetime('now','-365 days')").run();
  await env.CHAT_DB.prepare("DELETE FROM sync_runs WHERE started_at < datetime('now','-90 days')").run();
  await env.CHAT_DB.prepare("DELETE FROM admin_audit WHERE created_at < datetime('now','-365 days')").run();
  return json({ deletedRequests: result.meta?.changes || 0 });
}
async function audit(db, action, targetRef) {
  await db.prepare('INSERT INTO admin_audit(id,action,target_ref,created_at) VALUES(?,?,?,?)').bind(crypto.randomUUID(), action, targetRef, new Date().toISOString()).run();
}
function bounded(value, fallback, max) { const n = Number(value); return Number.isInteger(n) && n > 0 ? String(Math.min(n,max)) : String(fallback); }
function constantTextEqual(a,b) { if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false; let d=0; for(let i=0;i<a.length;i++) d|=a.charCodeAt(i)^b.charCodeAt(i); return d===0; }
function dhakaDay() { return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Dhaka',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()); }
