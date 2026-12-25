import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import worker from '../src/index.js';
import { encryptPayload } from '../src/security.js';
import { FakeD1, request } from './helpers.js';

const base='https://agent.example';
function env(extra={}){return {CHAT_DB:new FakeD1(),ADMIN_LIMITER:{limit:async()=>({success:true})},REQUEST_LIMITER:{limit:async()=>({success:true})},ASSETS:{fetch:async req=>{const path=new URL(req.url).pathname;const file=path==='/'?'/index.html':path;try{return new Response(await readFile(resolve(import.meta.dirname,'..','public',`.${file}`)),{headers:{'Content-Type':file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.js')?'text/javascript; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':'application/octet-stream'}})}catch{return new Response('Not found',{status:404})}}},...extra}}
test('health and static widget pages do not depend on Gmail or Drive',async()=>{
  const e=env();
  const health=await worker.fetch(new Request(base+'/healthz'),e,{});assert.deepEqual(await health.json(),{ok:true});
  const home=await worker.fetch(new Request(base+'/'),e,{});assert.match(await home.text(),/Youth Academy Guide/);assert.match(home.headers.get('Content-Security-Policy'),/frame-ancestors https:\/\/yaopportunities\.blogspot\.com/);assert.doesNotMatch(await (await worker.fetch(new Request(base+'/'),e,{})).text(),/drive\.google\.com|accounts\.google\.com/i);
  assert.equal((await worker.fetch(new Request(base+'/embed.js'),e,{})).status,200);
});
test('chat API rejects other origins, missing content type, oversized messages and excluded capabilities',async()=>{
  const e=env();
  assert.equal((await worker.fetch(request(base,'/api/chat',{capability:'chat_only',message:'hi'},'POST',{Origin:'https://attacker.test'}),e,{})).status,403);
  assert.equal((await worker.fetch(new Request(base+'/api/chat',{method:'POST',headers:{Origin:base},body:'{}'}),e,{})).status,415);
  assert.equal((await worker.fetch(request(base,'/api/chat',{capability:'chat_only',message:'x'.repeat(3001)}),e,{})).status,413);
  assert.equal((await worker.fetch(request(base,'/api/chat',{capability:'document_export',message:'make a pdf'}),e,{})).status,403);
  assert.equal((await worker.fetch(new Request(base+'/api/chat',{method:'GET'}),e,{})).status,405);
});
test('JSON request byte limits are enforced while reading bodies without Content-Length',async()=>{
  const response=await worker.fetch(new Request(base+'/api/chat',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({capability:'chat_only',message:'x'.repeat(21000)})}),env(),{});
  assert.equal(response.status,413);assert.match((await response.json()).error,/too large/);
  const malformed=await worker.fetch(new Request(base+'/api/chat',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:'{bad json'}),env(),{});
  assert.equal(malformed.status,400);
});
test('chat streams model output and sends only a confirmed free provider request',async()=>{
  const calls=[];const original=globalThis.fetch;
  globalThis.fetch=async(url,options)=>{calls.push({url:String(url),options});return new Response('data: {"choices":[{"delta":{"content":"Hello "}}]}\n\ndata: {"choices":[{"delta":{"content":"there."}}]}\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}})};
  try{
    const e=env({GEMINI_API_KEY:'test-key',GEMINI_FREE_TIER_CONFIRMED:'true'});
    const response=await worker.fetch(request(base,'/api/chat',{capability:'chat_only',message:'Hello',history:[],clientId:'visitor-123',language:'en'}),e,{});
    assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/text\/event-stream/);
    const body=await response.text();assert.match(body,/event: meta/);assert.match(body,/Hello /);assert.match(body,/there\./);assert.match(body,/event: done/);
    assert.equal(calls.length,1);const payload=JSON.parse(calls[0].options.body);assert.equal(payload.stream,true);assert.equal(payload.model,'gemini-3.5-flash-lite');assert.equal(calls[0].options.headers.Authorization,'Bearer test-key');
  }finally{globalThis.fetch=original}
});
test('provider routing falls back in order and returns a bounded Retry-After after all quota failures',async()=>{
  const original=globalThis.fetch,calls=[];
  const configured={GEMINI_API_KEY:'g',GEMINI_FREE_TIER_CONFIRMED:'true',GROQ_API_KEY:'q',GROQ_FREE_TIER_CONFIRMED:'true',OPENROUTER_API_KEY:'o',OPENROUTER_FREE_TIER_CONFIRMED:'true'};
  try{
    globalThis.fetch=async(url)=>{calls.push(String(url));if(calls.length===1)return new Response('',{status:429,headers:{'Retry-After':'30'}});return new Response('data: {"choices":[{"delta":{"content":"Fallback answer"}}]}\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}})};
    const response=await worker.fetch(request(base,'/api/chat',{capability:'chat_only',message:'Hello',history:[],language:'en'}),env(configured),{});
    assert.equal(response.status,200);assert.match(await response.text(),/Fallback answer/);assert.equal(calls.length,2);assert.match(calls[0],/generativelanguage/);assert.match(calls[1],/api\.groq\.com/);
    calls.length=0;
    globalThis.fetch=async(url)=>{calls.push(String(url));return new Response('',{status:429,headers:{'Retry-After':'4000'}})};
    const unavailable=await worker.fetch(request(base,'/api/chat',{capability:'chat_only',message:'Hello',history:[],language:'en'}),env(configured),{});
    assert.equal(unavailable.status,503);assert.equal(unavailable.headers.get('Retry-After'),'3600');assert.equal(calls.length,3);assert.doesNotMatch(await unavailable.text(),/Bearer|api[_-]?key/i);
  }finally{globalThis.fetch=original}
});
test('provider timeouts and malformed or interrupted streams return safe errors',async()=>{
  const original=globalThis.fetch,configured={GEMINI_API_KEY:'g',GEMINI_FREE_TIER_CONFIRMED:'true'};
  try{
    globalThis.fetch=async()=>{throw new Error('private provider detail')};
    const timedOut=await worker.fetch(request(base,'/api/chat',{capability:'chat_only',message:'Hello',history:[],language:'en'}),env(configured),{});
    assert.equal(timedOut.status,503);assert.match((await timedOut.json()).error,/unavailable or out of quota/);
    globalThis.fetch=async()=>new Response('data: {malformed}\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
    const malformed=await worker.fetch(request(base,'/api/chat',{capability:'chat_only',message:'Hello',history:[],language:'en'}),env(configured),{});
    assert.match(await malformed.text(),/AI provider returned an empty response/);
    globalThis.fetch=async()=>new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n'));controller.error(new Error('private stream detail'))}}),{headers:{'Content-Type':'text/event-stream'}});
    const interrupted=await worker.fetch(request(base,'/api/chat',{capability:'chat_only',message:'Hello',history:[],language:'en'}),env(configured),{});
    const body=await interrupted.text();assert.match(body,/AI response was interrupted/);assert.doesNotMatch(body,/private stream detail/);
  }finally{globalThis.fetch=original}
});
test('canceling a visitor chat stream cancels the upstream provider reader',async()=>{
  const original=globalThis.fetch;let cancelled=false;
  globalThis.fetch=async()=>new Response(new ReadableStream({pull(){},cancel(){cancelled=true}}),{headers:{'Content-Type':'text/event-stream'}});
  try{
    const response=await worker.fetch(request(base,'/api/chat',{capability:'chat_only',message:'Hello',history:[],language:'en'}),env({GEMINI_API_KEY:'g',GEMINI_FREE_TIER_CONFIRMED:'true'}),{});
    const reader=response.body.getReader();const first=await reader.read();assert.match(new TextDecoder().decode(first.value),/event: meta/);
    await reader.cancel('visitor_left');await new Promise(resolve=>setTimeout(resolve,0));assert.equal(cancelled,true);
  }finally{globalThis.fetch=original}
});
test('no provider key produces honest no-provider response without network access',async()=>{
  const original=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;throw Error('unexpected')};
  try{const e=env();const response=await worker.fetch(request(base,'/api/chat',{capability:'chat_only',message:'Hello',history:[]}),e,{});assert.equal(response.status,503);assert.match((await response.json()).error,/No verified free AI provider/);assert.equal(calls,0)}finally{globalThis.fetch=original}
});
test('service request is not stored until confirmation and then is encrypted and idempotent',async()=>{
  const secret=Buffer.alloc(32,12).toString('base64'),e=env({REQUEST_ENCRYPTION_KEY:secret}),id='8f52c884-6b47-4c92-bdd2-2cf70433a3a1';
  const draft={category:'ats_cv',name:'A visitor',email:'visitor@example.com',goal:'Please review my experience',privacyVersion:'2026-12-16'};
  const denied=await worker.fetch(request(base,'/api/requests',{...draft,confirmed:false,requestId:id}),e,{});assert.equal(denied.status,400);assert.equal(e.CHAT_DB.requests.size,0);
  const submitted=await worker.fetch(request(base,'/api/requests',{...draft,confirmed:true,requestId:id}),e,{});assert.equal(submitted.status,201);const receipt=await submitted.json();assert.match(receipt.reference,/^YA-/);assert.equal(e.CHAT_DB.requests.size,1);
  const stored=[...e.CHAT_DB.requests.values()][0];assert.doesNotMatch(stored.encrypted_payload,/visitor@example\.com|review my experience/);assert.equal(stored.status,'new');
  const replay=await worker.fetch(request(base,'/api/requests',{...draft,confirmed:true,requestId:id}),e,{});assert.equal(replay.status,200);assert.equal((await replay.json()).reference,receipt.reference);assert.equal(e.CHAT_DB.requests.size,1);
});
test('concurrent duplicate confirmed service requests produce one encrypted record and one receipt reference',async()=>{
  const e=env({REQUEST_ENCRYPTION_KEY:Buffer.alloc(32,19).toString('base64')}),id='7d0d4594-75d0-4c0a-9ced-1f10e42acddb';
  const body={category:'ats_cv',name:'A visitor',email:'visitor@example.com',goal:'Review my CV',privacyVersion:'2026-12-16',confirmed:true,requestId:id};
  const responses=await Promise.all([worker.fetch(request(base,'/api/requests',body),e,{}),worker.fetch(request(base,'/api/requests',body),e,{})]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,201]);
  const receipts=await Promise.all(responses.map(r=>r.json()));
  assert.equal(receipts[0].reference,receipts[1].reference);assert.equal(e.CHAT_DB.requests.size,1);
});
test('request validation refuses payment or identity details',async()=>{
  const e=env({REQUEST_ENCRYPTION_KEY:Buffer.alloc(32,1).toString('base64')});
  const response=await worker.fetch(request(base,'/api/requests/prepare',{category:'other',name:'Test',email:'test@example.com',goal:'My passport: ABC123'}),e,{});assert.equal(response.status,400);assert.equal(e.CHAT_DB.requests.size,0);
});
test('confirmed service request fails closed when encryption is not configured',async()=>{
  const e=env();const response=await worker.fetch(request(base,'/api/requests',{category:'education_guidance',name:'Visitor',email:'visitor@example.com',goal:'Plan admissions',privacyVersion:'2026-12-16',confirmed:true,requestId:'43cb751f-2f09-4c99-8d63-14758e7d49c9'}),e,{});
  assert.equal(response.status,503);assert.equal(e.CHAT_DB.requests.size,0);assert.match((await response.json()).error,/not configured/);
});
test('service request storage fails closed when its rate limiter is missing or unavailable',async()=>{
  const body={category:'education_guidance',name:'Visitor',email:'visitor@example.com',goal:'Plan admissions',privacyVersion:'2026-12-16',confirmed:true,requestId:'2a9cb0d1-d0ea-4a6a-b8c2-47caa513be1d'};
  const encryption=Buffer.alloc(32,9).toString('base64');
  for(const limiter of [undefined,{limit:async()=>{throw Error('limiter unavailable')}}]){
    const e=env({REQUEST_ENCRYPTION_KEY:encryption,REQUEST_LIMITER:limiter});
    const response=await worker.fetch(request(base,'/api/requests',body),e,{});
    assert.equal(response.status,503);assert.equal(e.CHAT_DB.requests.size,0);
  }
});
test('feedback is same-origin, rate limited, and rejects sensitive free text before storage',async()=>{
  const denied=await worker.fetch(request(base,'/api/feedback',{rating:'helpful'},'POST',{Origin:'https://attacker.test'}),env(),{});assert.equal(denied.status,403);
  const limitedEnv=env({REQUEST_LIMITER:{limit:async()=>({success:false})}});
  const limited=await worker.fetch(request(base,'/api/feedback',{rating:'helpful'}),limitedEnv,{});assert.equal(limited.status,429);assert.equal(limitedEnv.CHAT_DB.writes,0);
  const noLimiterEnv=env({REQUEST_LIMITER:undefined});
  const unavailable=await worker.fetch(request(base,'/api/feedback',{rating:'helpful'}),noLimiterEnv,{});assert.equal(unavailable.status,503);assert.equal(noLimiterEnv.CHAT_DB.writes,0);
  const sensitive=await worker.fetch(request(base,'/api/feedback',{rating:'helpful',comment:'My credit card is 1234'}),env(),{});assert.equal(sensitive.status,400);
  const savedEnv=env();const saved=await worker.fetch(request(base,'/api/feedback',{rating:'helpful',comment:'Useful answer'}),savedEnv,{});assert.equal(saved.status,200);assert.equal(savedEnv.CHAT_DB.writes,1);
});
test('service request remains stored when the optional notification provider fails',async()=>{
  const original=globalThis.fetch;globalThis.fetch=async()=>{throw Error('notification unavailable')};
  try{
    const e=env({REQUEST_ENCRYPTION_KEY:Buffer.alloc(32,6).toString('base64'),NTFY_TOPIC:'qa-topic'});
    const response=await worker.fetch(request(base,'/api/requests',{category:'ats_cv',name:'Visitor',email:'visitor@example.com',goal:'Review my CV',privacyVersion:'2026-12-16',confirmed:true,requestId:'a8a7e1f9-405c-4d1e-a5f9-b6a10a74cf19'}),e,{});
    assert.equal(response.status,201);assert.equal((await response.json()).notification,'failed');assert.equal(e.CHAT_DB.requests.size,1);
  }finally{globalThis.fetch=original}
});
test('admin APIs are unauthorized without a signed session and reject missing CSRF',async()=>{
  const e=env({ADMIN_PASSWORD:'a-strong-test-password',SESSION_SECRET:'s'.repeat(48)});
  const unauth=await worker.fetch(new Request(base+'/api/admin/requests',{headers:{Origin:base}}),e,{});assert.equal(unauth.status,401);
  const login=await worker.fetch(request(base,'/api/admin/login',{password:'a-strong-test-password'}),e,{});assert.equal(login.status,200);const data=await login.json();const cookie=login.headers.get('Set-Cookie').split(';')[0];
  const noCsrf=await worker.fetch(new Request(base+'/api/admin/settings',{method:'PUT',headers:{Origin:base,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({provider_order:'gemini'})}),e,{});assert.equal(noCsrf.status,403);
  const access=await worker.fetch(new Request(base+'/api/admin/session',{headers:{Cookie:cookie}}),e,{});assert.equal(access.status,200);assert.equal((await access.json()).csrf,data.csrf);
});
test('admin login rejects cross-site requests',async()=>{
  const e=env({ADMIN_PASSWORD:'a-safe-password-for-tests',SESSION_SECRET:'z'.repeat(40)});
  const response=await worker.fetch(request(base,'/api/admin/login',{password:'a-safe-password-for-tests'},'POST',{Origin:'https://bad.test'}),e,{});assert.equal(response.status,403);
});
test('admin login fails closed when its rate limiter or password policy is missing',async()=>{
  const baseEnv={ADMIN_PASSWORD:'a-strong-test-password',SESSION_SECRET:'s'.repeat(48)};
  const noLimiter=await worker.fetch(request(base,'/api/admin/login',{password:baseEnv.ADMIN_PASSWORD}),env({...baseEnv,ADMIN_LIMITER:undefined}),{});assert.equal(noLimiter.status,503);
  const weakPassword=await worker.fetch(request(base,'/api/admin/login',{password:'short'}),env({...baseEnv,ADMIN_PASSWORD:'short'}),{});assert.equal(weakPassword.status,503);
  const limited=await worker.fetch(request(base,'/api/admin/login',{password:baseEnv.ADMIN_PASSWORD}),env({...baseEnv,ADMIN_LIMITER:{limit:async()=>({success:false})}}),{});assert.equal(limited.status,429);
  const failed=await worker.fetch(request(base,'/api/admin/login',{password:baseEnv.ADMIN_PASSWORD}),env({...baseEnv,ADMIN_LIMITER:{limit:async()=>{throw Error('limiter unavailable')}}}),{});assert.equal(failed.status,503);
});
test('admin logout clears the signed session cookie after CSRF validation',async()=>{
  const e=env({ADMIN_PASSWORD:'a-strong-test-password',SESSION_SECRET:'s'.repeat(48)});
  const login=await worker.fetch(request(base,'/api/admin/login',{password:e.ADMIN_PASSWORD}),e,{});const csrf=(await login.json()).csrf,cookie=login.headers.get('Set-Cookie').split(';')[0];
  const logout=await worker.fetch(new Request(base+'/api/admin/logout',{method:'POST',headers:{Origin:base,Cookie:cookie,'X-CSRF-Token':csrf}}),e,{});
  assert.equal(logout.status,200);assert.match(logout.headers.get('Set-Cookie'),/Max-Age=0/);
});
test('admin settings report notification readiness without exposing the topic secret',async()=>{
  const e=env({ADMIN_PASSWORD:'a-strong-test-password',SESSION_SECRET:'s'.repeat(48),NTFY_TOPIC:'private-topic-value'});
  const login=await worker.fetch(request(base,'/api/admin/login',{password:e.ADMIN_PASSWORD}),e,{});const csrf=(await login.json()).csrf,cookie=login.headers.get('Set-Cookie').split(';')[0];
  const response=await worker.fetch(new Request(base+'/api/admin/settings',{headers:{Cookie:cookie}}),e,{});
  assert.equal(response.status,200);const body=await response.json();assert.deepEqual(body.notifications,{provider:'ntfy',configured:true});assert.doesNotMatch(JSON.stringify(body),/private-topic-value/);
  const invalid=await worker.fetch(new Request(base+'/api/admin/settings',{method:'PUT',headers:{Origin:base,Cookie:cookie,'X-CSRF-Token':csrf,'Content-Type':'application/json'},body:JSON.stringify({provider_order:'gemini,gemini'})}),e,{});
  assert.equal(invalid.status,400);
});
test('admin can review, update, and delete a request while deletion erases ciphertext',async()=>{
  const key=Buffer.alloc(32,5).toString('base64'),e=env({ADMIN_PASSWORD:'a-strong-test-password',SESSION_SECRET:'s'.repeat(48),REQUEST_ENCRYPTION_KEY:key}),reference='YA-7d0d4594-75d0-4c0a-9ced-1f10e42acddb';
  const encrypted=await encryptPayload(e,{name:'Visitor',email:'visitor@example.com',goal:'Review my CV'});
  e.CHAT_DB.requests.set(reference,{reference,category:'ats_cv',status:'new',encrypted_payload:encrypted.data,payload_iv:encrypted.iv,created_at:'2026-12-20T00:00:00.000Z',updated_at:'2026-12-20T00:00:00.000Z',delete_after:'2027-06-18T00:00:00.000Z'});
  const login=await worker.fetch(request(base,'/api/admin/login',{password:e.ADMIN_PASSWORD}),e,{});const csrf=(await login.json()).csrf,cookie=login.headers.get('Set-Cookie').split(';')[0],headers={Origin:base,Cookie:cookie,'X-CSRF-Token':csrf,'Content-Type':'application/json'};
  const listed=await worker.fetch(new Request(base+'/api/admin/requests',{headers:{Cookie:cookie}}),e,{});assert.equal(listed.status,200);assert.equal((await listed.json()).requests[0].details.email,'visitor@example.com');
  const updated=await worker.fetch(new Request(base+`/api/admin/requests/${reference}`,{method:'PATCH',headers,body:JSON.stringify({status:'reviewing'})}),e,{});assert.equal(updated.status,200);assert.equal(e.CHAT_DB.requests.get(reference).status,'reviewing');
  const invalid=await worker.fetch(new Request(base+`/api/admin/requests/${reference}`,{method:'PATCH',headers,body:JSON.stringify({status:'invented'})}),e,{});assert.equal(invalid.status,400);
  const deleted=await worker.fetch(new Request(base+`/api/admin/requests/${reference}`,{method:'PATCH',headers,body:JSON.stringify({status:'deleted'})}),e,{});assert.equal(deleted.status,200);assert.equal(e.CHAT_DB.requests.get(reference).encrypted_payload,'');assert.equal(e.CHAT_DB.requests.get(reference).payload_iv,'');
  const again=await worker.fetch(new Request(base+`/api/admin/requests/${reference}`,{method:'PATCH',headers,body:JSON.stringify({status:'closed'})}),e,{});assert.equal(again.status,404);
});
test('manual retention applies the same privacy cleanup windows as scheduled retention',async()=>{
  const e=env({ADMIN_PASSWORD:'a-strong-test-password',SESSION_SECRET:'s'.repeat(48)});
  const login=await worker.fetch(request(base,'/api/admin/login',{password:e.ADMIN_PASSWORD}),e,{});const csrf=(await login.json()).csrf,cookie=login.headers.get('Set-Cookie').split(';')[0];
  const response=await worker.fetch(new Request(base+'/api/admin/retention/run',{method:'POST',headers:{Origin:base,Cookie:cookie,'X-CSRF-Token':csrf,'Content-Type':'application/json'},body:'{}'}),e,{});
  assert.equal(response.status,200);assert.deepEqual(await response.json(),{deletedRequests:0});
  assert.ok(e.CHAT_DB.statements.some(sql=>sql.includes('DELETE FROM feedback')));
  assert.ok(e.CHAT_DB.statements.some(sql=>sql.includes('DELETE FROM sync_runs')));
  assert.ok(e.CHAT_DB.statements.some(sql=>sql.includes('DELETE FROM admin_audit')));
});
test('every admin data route rejects unauthenticated access and every mutation requires CSRF',async()=>{
  const e=env({ADMIN_PASSWORD:'a-strong-test-password',SESSION_SECRET:'s'.repeat(48)});
  const routes=[['GET','/api/admin/session'],['GET','/api/admin/requests'],['PATCH','/api/admin/requests/YA-test'],['POST','/api/admin/knowledge/sync'],['GET','/api/admin/knowledge/status'],['GET','/api/admin/usage'],['GET','/api/admin/feedback'],['GET','/api/admin/faqs'],['POST','/api/admin/faqs'],['DELETE','/api/admin/faqs/test'],['GET','/api/admin/settings'],['PUT','/api/admin/settings'],['POST','/api/admin/retention/run']];
  for(const [method,path] of routes){const response=await worker.fetch(new Request(base+path,{method,headers:{Origin:base,'Content-Type':'application/json'},body:['GET','HEAD'].includes(method)?undefined:'{}'}),e,{});assert.equal(response.status,401,`${method} ${path} must require a session`)}
  const login=await worker.fetch(request(base,'/api/admin/login',{password:'a-strong-test-password'}),e,{});const cookie=login.headers.get('Set-Cookie').split(';')[0];
  for(const [method,path] of routes.filter(([method])=>!['GET','HEAD'].includes(method))){const response=await worker.fetch(new Request(base+path,{method,headers:{Origin:base,Cookie:cookie,'Content-Type':'application/json'},body:'{}'}),e,{});assert.equal(response.status,403,`${method} ${path} must require CSRF`)}
});
test('admin routes reject unsupported methods with Allow before authentication',async()=>{
  const routes=[['POST','/api/admin/session','GET'],['GET','/api/admin/login','POST'],['POST','/api/admin/requests','GET'],['GET','/api/admin/knowledge/sync','POST'],['POST','/api/admin/settings','GET, PUT'],['POST','/api/admin/requests/YA-test','PATCH'],['PATCH','/api/admin/faqs/test','DELETE']];
  for(const [method,path,allow] of routes){
    const response=await worker.fetch(new Request(base+path,{method,headers:{Origin:base}}),env(),{});
    assert.equal(response.status,405,`${method} ${path}`);assert.equal(response.headers.get('Allow'),allow);
  }
  const unknown=await worker.fetch(new Request(base+'/api/admin/not-a-route'),env(),{});assert.equal(unknown.status,404);
});
