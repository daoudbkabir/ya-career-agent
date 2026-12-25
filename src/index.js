import { json, readJson, requireSameOrigin, encryptPayload, text, CONTACT_URL, PRIVACY_VERSION, responseHeaders } from './security.js';
import { buildPrompt, chatWithProviders } from './providers.js';
import { retrieveKnowledge } from './knowledge.js';
import { needsWebSearch, searchWeb } from './research.js';
import { handleAdmin } from './admin.js';

const SERVICE_CATEGORIES = new Set(['ats_cv','cv_review','sop','motivation_letter','cover_letter','scholarship_application','job_application','education_guidance','other']);
const BLOCKED_CAPABILITIES = /document[_ -]?(?:export|download|generate)|payment|classroom|voice|video|proctor|exam/i;
const PUBLIC_FACTS = `Youth Academy website: https://yaopportunities.blogspot.com\nContact: ${CONTACT_URL}\nFacebook: https://facebook.com/youthacademy001\nServices published on the website include CV/resume support, career consultancy, interview preparation, LinkedIn optimization, opportunity guidance, and application guidance. Browsing opportunities and reading articles are free. Human service availability and charges are confirmed by the team. Do not fabricate price, service status, office address, credentials, or outcome.`;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/admin/')) return withHeaders(await handleAdmin(request, env), request, env);
    if (url.pathname === '/healthz' && request.method === 'GET') return withHeaders(json({ ok: true }), request, env);
    if (url.pathname.startsWith('/api/')) {
      const response = await routeApi(request, env, url.pathname, ctx);
      return withHeaders(response, request, env);
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return withHeaders(json({ error: 'Method not allowed.' }, 405), request, env);
    const target = url.pathname === '/admin' || url.pathname === '/admin/' ? '/admin.html' : (url.pathname === '/' ? '/index.html' : url.pathname);
    const response = await env.ASSETS.fetch(new Request(new URL(target, request.url), request));
    return withHeaders(response, request, env, { html: /\.html$/.test(target) });
  },
  async scheduled(controller, env, ctx) {
    if (!env.CHAT_DB) return;
    ctx.waitUntil((async () => {
      if (controller.cron === '0 3 * * *') await import('./knowledge.js').then(({ syncBlogger }) => syncBlogger(env.CHAT_DB));
      const now = new Date().toISOString();
      await env.CHAT_DB.prepare("UPDATE service_requests SET status='deleted',encrypted_payload='',payload_iv='',updated_at=? WHERE delete_after<=? AND status<>'deleted'").bind(now, now).run();
      await env.CHAT_DB.prepare("DELETE FROM feedback WHERE created_at < datetime('now','-365 days')").run();
      await env.CHAT_DB.prepare("DELETE FROM sync_runs WHERE started_at < datetime('now','-90 days')").run();
      await env.CHAT_DB.prepare("DELETE FROM admin_audit WHERE created_at < datetime('now','-365 days')").run();
    })());
  }
};

async function routeApi(request, env, pathname, ctx) {
  if (pathname === '/api/chat') return handleChat(request, env);
  if (pathname === '/api/requests/prepare') return handleRequestPrepare(request, env);
  if (pathname === '/api/requests') return handleRequestSubmit(request, env, ctx);
  if (pathname === '/api/feedback') return handleFeedback(request, env);
  return json({ error: 'Not found.' }, 404);
}

async function handleChat(request, env) {
  if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
  if (!requireSameOrigin(request)) return json({ error: 'Same-origin request required.' }, 403);
  const parsed = await readJson(request, 20000); if (parsed.error) return json({ error: parsed.error }, parsed.status);
  const input = parsed.value;
  const capability = String(input?.capability || '');
  if (BLOCKED_CAPABILITIES.test(capability) || capability !== 'chat_only') return json({ error: 'This public assistant only supports chat.' }, 403);
  const message = text(input?.message, 3000);
  if (!message) return json({ error: 'Write a question first.' }, 400);
  if (String(input?.message || '').length > 3000) return json({ error: 'Message is too long.' }, 413);
  if (!env.CHAT_DB) return json({ error: 'The assistant is being configured. Please contact Youth Academy.' }, 503);
  if (env.VISITOR_LIMITER && !await env.VISITOR_LIMITER.limit({ key: `chat:${await visitorKey(request,input?.clientId)}` }).then(x => x.success)) return json({ error: 'Please wait a moment before sending another message.' }, 429);
  const day = dhakaDay();
  const settings = await readSettings(env.CHAT_DB);
  const overallCap = integer(settings.daily_limit || env.CHAT_DAILY_LIMIT, 100, 10000);
  const overall = await reserve(env.CHAT_DB, day, 'all', overallCap);
  if (!overall) return json({ error: 'Today’s shared free assistant limit has been reached. Please try again tomorrow.' }, 429);
  const history = normalizeHistory(input?.history);
  const knowledge = await retrieveKnowledge(env.CHAT_DB, message, 5).catch(() => []);
  let research = { configured: Boolean(env.TAVILY_API_KEY && env.TAVILY_FREE_TIER_CONFIRMED === 'true'), results: [] };
  if (needsWebSearch(message) && research.configured) research = await searchWeb(env, env.CHAT_DB, message);
  const evidence = [...knowledge.map(item => ({ title: item.title, url: item.url, label: item.kind === 'faq' ? 'Youth Academy FAQ' : 'Youth Academy article', excerpt: item.excerpt })), ...research.results];
  const language = input?.language === 'bn' ? 'bn' : 'en';
  const messages = buildPrompt(message, history, evidence, language);
  messages[0].content += `\n\nApproved Youth Academy public facts:\n${PUBLIC_FACTS}`;
  if (needsWebSearch(message) && !research.configured) messages[0].content += '\n\nLive external web search is not configured. Do not claim to have searched the live web. Answer from supplied knowledge and ask the visitor to check official sites.';
  if (research.exhausted) messages[0].content += '\n\nThe optional free search allowance is exhausted. Do not claim a fresh live search was performed.';
  const result = await chatWithProviders({ env, messages, db: env.CHAT_DB, day });
  if (result.error) return json({ error: result.error, code: result.code }, result.status, result.retryAfter ? { 'Retry-After': String(result.retryAfter) } : {});
  const sourceList = evidence.map(({ title,url,label }) => ({ title,url,label }));
  let sourceReader;
  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode(`event: meta\ndata: ${JSON.stringify({ sources: sourceList, provider: result.provider })}\n\n`));
      sourceReader = result.stream.getReader();
      try { while (true) { const chunk = await sourceReader.read(); if (chunk.done) break; controller.enqueue(chunk.value); } controller.close(); }
      catch { controller.error(new Error('response_stream_interrupted')); }
    },
    cancel(reason) { return sourceReader ? sourceReader.cancel(reason) : result.stream.cancel(reason); }
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
}

async function handleRequestPrepare(request, env) {
  if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
  if (!requireSameOrigin(request)) return json({ error: 'Same-origin request required.' }, 403);
  const parsed = await readJson(request, 5000); if (parsed.error) return json({ error: parsed.error }, parsed.status);
  const body = parsed.value;
  const draft = validateRequest(body);
  if (draft.error) return json({ error: draft.error }, 400);
  return json({ category: draft.data.category, summary: { name: draft.data.name, email: draft.data.email, goal: draft.data.goal }, privacyVersion: PRIVACY_VERSION, chargesNotice: 'This service may involve charges. Youth Academy will confirm availability, applicable charges, and next steps after review.', requiresConfirmation: true });
}

async function handleRequestSubmit(request, env, ctx) {
  if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
  if (!requireSameOrigin(request)) return json({ error: 'Same-origin request required.' }, 403);
  const parsed = await readJson(request, 5000); if (parsed.error) return json({ error: parsed.error }, parsed.status);
  if (!env.CHAT_DB) return json({ error: 'Service request intake is not configured.' }, 503);
  const requestLimit = await checkLimit(env.REQUEST_LIMITER, `request:${await visitorKey(request,'')}`);
  if (requestLimit === 'unavailable') return json({ error: 'Service request protection is unavailable. Please try again later.' }, 503);
  if (requestLimit === 'limited') return json({ error: 'Please wait before submitting another service request.' },429);
  const body = parsed.value;
  if (body?.confirmed !== true || body?.privacyVersion !== PRIVACY_VERSION) return json({ error: 'Review the privacy and charges notice, then confirm before submitting.' }, 400);
  const checked = validateRequest(body);
  if (checked.error) return json({ error: checked.error }, 400);
  if (!env.REQUEST_ENCRYPTION_KEY) return json({ error: 'Service requests are not configured yet. Please use the Contact page.' }, 503);
  const idempotency = String(body?.requestId || '');
  if (!/^[0-9a-f-]{36}$/i.test(idempotency)) return json({ error: 'Invalid request submission reference.' }, 400);
  const prior = await env.CHAT_DB.prepare('SELECT reference FROM service_requests WHERE idempotency_key=?').bind(idempotency).first();
  if (prior) return json({ submitted: true, reference: prior.reference, message: 'Your request was received. The Youth Academy team will review it and contact you about availability, applicable charges, and next steps. No service or payment has been confirmed.', notification: 'already_processed' }, 200);
  const now = new Date().toISOString();
  const reference = `YA-${crypto.randomUUID()}`;
  const encrypted = await encryptPayload(env, checked.data).catch(() => null);
  if (!encrypted) return json({ error: 'Secure request storage is unavailable. Please use the Contact page.' }, 503);
  const inserted = await env.CHAT_DB.prepare(`INSERT INTO service_requests(reference,idempotency_key,category,encrypted_payload,payload_iv,status,consent_version,created_at,updated_at,delete_after)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(idempotency_key) DO NOTHING RETURNING reference`).bind(reference, idempotency, checked.data.category, encrypted.data, encrypted.iv, 'new', PRIVACY_VERSION, now, now, new Date(Date.now()+180*86400000).toISOString()).first();
  if (!inserted) {
    const existing = await env.CHAT_DB.prepare('SELECT reference FROM service_requests WHERE idempotency_key=?').bind(idempotency).first();
    if (!existing) return json({ error: 'Secure request storage is temporarily unavailable. Please try again.' }, 503);
    return json({ submitted: true, reference: existing.reference, message: 'Your request was received. The Youth Academy team will review it and contact you about availability, applicable charges, and next steps. No service or payment has been confirmed.', notification: 'already_processed' }, 200);
  }
  let notification = 'not_configured';
  if (env.NTFY_TOPIC) {
    try {
      const notify = await fetch(`https://ntfy.sh/${encodeURIComponent(env.NTFY_TOPIC)}`, { method:'POST', headers:{'Title':'New Youth Academy service request','Content-Type':'text/plain'}, body:`Reference ${reference}\nCategory ${checked.data.category}`, signal:AbortSignal.timeout(5000) });
      notification = notify.ok ? 'sent' : 'failed';
    } catch { notification = 'failed'; }
  }
  return json({ submitted: true, reference, message: 'Your request was received. The Youth Academy team will review it and contact you about availability, applicable charges, and next steps. No service or payment has been confirmed.', notification }, 201);
}

async function handleFeedback(request, env) {
  if (request.method !== 'POST') return json({ error:'Use POST.' },405);
  if (!requireSameOrigin(request)) return json({error:'Same-origin request required.'},403);
  const parsed=await readJson(request,1500); if(parsed.error) return json({error:parsed.error},parsed.status);
  if(!env.CHAT_DB) return json({error:'Feedback is unavailable.'},503);
  const body=parsed.value;
  if(!['helpful','not_helpful'].includes(body?.rating)) return json({error:'Choose helpful or not helpful.'},400);
  const category=text(body?.category,80).replace(/[^\p{L}\p{N} _-]/gu,'');
  const comment=text(body?.comment,300);
  if(/(?:\d[ -]?){13,}/.test(comment) || /password|credit\s*card|passport|national\s*id/i.test(comment)) return json({error:'Please remove passwords, payment data, identity numbers, and passport details.'},400);
  const feedbackLimit = await checkLimit(env.REQUEST_LIMITER, `feedback:${await visitorKey(request,'')}`);
  if (feedbackLimit === 'unavailable') return json({error:'Feedback protection is unavailable. Please try again later.'},503);
  if (feedbackLimit === 'limited') return json({error:'Please wait before sending more feedback.'},429);
  await env.CHAT_DB.prepare('INSERT INTO feedback(id,rating,category,comment,created_at) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),body.rating,category||null,comment||null,new Date().toISOString()).run();
  return json({ok:true});
}

function validateRequest(body) {
  const category=String(body?.category||'');
  if(!['ats_cv','cv_review','sop','motivation_letter','cover_letter','scholarship_application','job_application','education_guidance','other'].includes(category)) return {error:'Choose a listed service category.'};
  const name=text(body?.name,100), email=text(body?.email,254).toLowerCase(), goal=text(body?.goal,1500);
  if(!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !goal) return {error:'Enter your name, a valid email address, and a short description of your goal.'};
  if(/(?:\d[ -]?){13,}/.test(goal) || /password|credit\s*card|passport|national\s*id/i.test(goal)) return {error:'Please remove passwords, payment data, identity numbers, and passport details.'};
  return {data:{category,name,email,goal}};
}
function normalizeHistory(history) {
  if(!Array.isArray(history)) return [];
  return history.slice(-10).flatMap(item=>{
    if(!item || !['user','assistant'].includes(item.role)) return [];
    const content=text(item.content,1800);
    return content?[{role:item.role,content}]:[];
  });
}
async function readSettings(db) { const r=await db.prepare('SELECT key,value FROM settings').all(); return Object.fromEntries((r.results||[]).map(x=>[x.key,x.value])); }
async function reserve(db,day,provider,cap) { return Boolean(await db.prepare(`INSERT INTO daily_usage(day,provider,attempts,successes,failures) VALUES(?,?,1,0,0) ON CONFLICT(day,provider) DO UPDATE SET attempts=attempts+1 WHERE attempts<? RETURNING attempts`).bind(day,provider,cap).first()); }
async function visitorKey(request,clientId) { const ip=request.headers.get('CF-Connecting-IP')||'unknown'; const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`${ip}|${String(clientId||'').slice(0,120)}`)); return [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,'0')).join('').slice(0,40); }
function integer(value,fallback,max) { const n=Number(value); return Number.isInteger(n)&&n>0?Math.min(n,max):fallback; }
async function checkLimit(limiter,key) { if (!limiter) return 'unavailable'; try { return (await limiter.limit({key})).success ? true : 'limited'; } catch { return 'unavailable'; } }
function dhakaDay() { return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Dhaka',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()); }
function withHeaders(response,request,env,{html=false}={}) { const headers=new Headers(response.headers); for(const [k,v] of Object.entries(responseHeaders(request,env,{html}))) headers.set(k,v); if (html) headers.delete('X-Frame-Options'); return new Response(response.body,{status:response.status,statusText:response.statusText,headers}); }

