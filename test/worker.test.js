import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import worker from '../src/index.js';
import { FakeD1, request } from './helpers.js';

const base='https://agent.example';
function env(extra={}){return {CHAT_DB:new FakeD1(),ASSETS:{fetch:async req=>{const path=new URL(req.url).pathname;const file=path==='/'?'/index.html':path;try{return new Response(await readFile(resolve(import.meta.dirname,'..','public',`.${file}`)),{headers:{'Content-Type':file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.js')?'text/javascript; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':'application/octet-stream'}})}catch{return new Response('Not found',{status:404})}}},...extra}}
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
test('request validation refuses payment or identity details',async()=>{
  const e=env({REQUEST_ENCRYPTION_KEY:Buffer.alloc(32,1).toString('base64')});
  const response=await worker.fetch(request(base,'/api/requests/prepare',{category:'other',name:'Test',email:'test@example.com',goal:'My passport: ABC123'}),e,{});assert.equal(response.status,400);assert.equal(e.CHAT_DB.requests.size,0);
});
test('admin APIs are unauthorized without a signed session and reject missing CSRF',async()=>{
  const e=env({ADMIN_PASSWORD:'a-strong-test-password',SESSION_SECRET:'s'.repeat(48)});
  const unauth=await worker.fetch(new Request(base+'/api/admin/requests',{headers:{Origin:base}}),e,{});assert.equal(unauth.status,401);
  const login=await worker.fetch(request(base,'/api/admin/login',{password:'a-strong-test-password'}),e,{});assert.equal(login.status,200);const data=await login.json();const cookie=login.headers.get('Set-Cookie').split(';')[0];
  const noCsrf=await worker.fetch(new Request(base+'/api/admin/settings',{method:'PUT',headers:{Origin:base,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({provider_order:'gemini'})}),e,{});assert.equal(noCsrf.status,403);
  const access=await worker.fetch(new Request(base+'/api/admin/session',{headers:{Cookie:cookie}}),e,{});assert.equal(access.status,200);assert.equal((await access.json()).csrf,data.csrf);
});
test('admin login rejects cross-site requests',async()=>{
  const e=env({ADMIN_PASSWORD:'safe-password',SESSION_SECRET:'z'.repeat(40)});
  const response=await worker.fetch(request(base,'/api/admin/login',{password:'safe-password'},'POST',{Origin:'https://bad.test'}),e,{});assert.equal(response.status,403);
});
