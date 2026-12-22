import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdminCookie, verifyAdmin, encryptPayload, decryptPayload, allowedParents, requireSameOrigin, secretMatches } from '../src/security.js';
import { configuredProviders } from '../src/providers.js';

const key=Buffer.alloc(32,7).toString('base64');
test('request payload encryption round-trips with AES-GCM and ciphertext hides text',async()=>{
  const env={REQUEST_ENCRYPTION_KEY:key};const source={email:'visitor@example.com',goal:'help me apply'};
  const encrypted=await encryptPayload(env,source);
  assert.notEqual(encrypted.data,Buffer.from(JSON.stringify(source)).toString('base64url'));
  assert.deepEqual(await decryptPayload(env,encrypted.iv,encrypted.data),source);
  await assert.rejects(()=>decryptPayload(env,encrypted.iv,encrypted.data.slice(0,-3)+'xxx'));
});
test('admin session cookie signatures validate and reject tampering',async()=>{
  const env={SESSION_SECRET:'a'.repeat(48)};const session=await createAdminCookie(env);
  const request=new Request('https://agent.test/api/admin/session',{headers:{Cookie:`ya_admin=${session.value}`}});
  assert.equal((await verifyAdmin(request,env)).csrf,session.csrf);
  const tampered=new Request('https://agent.test/api/admin/session',{headers:{Cookie:`ya_admin=${session.value.slice(0,-2)}aa`}});
  assert.equal(await verifyAdmin(tampered,env),null);
  const payload=Buffer.from(JSON.stringify({exp:1,csrf:'expired'})).toString('base64url');
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(env.SESSION_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const signature=Buffer.from(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(payload))).toString('base64url');
  const expired=new Request('https://agent.test/api/admin/session',{headers:{Cookie:`ya_admin=${payload}.${signature}`}});
  assert.equal(await verifyAdmin(expired,env),null);
});
test('admin password comparison is exact and safely handles unequal inputs',async()=>{
  assert.equal(await secretMatches('private password','private password'),true);
  assert.equal(await secretMatches('private password ','private password'),false);
});
test('allowed Blogger origins reject wildcard, http and malformed entries',()=>{
  assert.deepEqual(allowedParents({ALLOWED_EMBED_ORIGINS:'https://yaopportunities.blogspot.com,*,http://bad.test,https://custom.example'}),['https://yaopportunities.blogspot.com','https://custom.example']);
});
test('public provider routing requires explicit free-tier confirmation and blocks paid OpenRouter models',()=>{
  const env={GEMINI_API_KEY:'g',GEMINI_FREE_TIER_CONFIRMED:'true',GROQ_API_KEY:'q',GROQ_FREE_TIER_CONFIRMED:'false',OPENROUTER_API_KEY:'o',OPENROUTER_FREE_TIER_CONFIRMED:'true',OPENROUTER_MODEL:'anthropic/claude-sonnet'};
  const providers=configuredProviders(env,{});
  assert.deepEqual(providers.map(p=>p.id),['gemini']);
  assert.equal(configuredProviders({...env,OPENROUTER_MODEL:'qwen/qwen3:free'},{}).some(p=>p.id==='openrouter'),true);
  assert.equal(configuredProviders({...env,OPENROUTER_MODEL:'openrouter/free'},{}).some(p=>p.id==='openrouter'),true);
});
test('provider settings never enable an unconfirmed API key',()=>{
  assert.deepEqual(configuredProviders({GEMINI_API_KEY:'secret',GEMINI_FREE_TIER_CONFIRMED:'false'},{}),[]);
});
test('provider model selection fails closed for unknown Gemini and Groq model IDs',()=>{
  const base={GEMINI_API_KEY:'g',GEMINI_FREE_TIER_CONFIRMED:'true',GROQ_API_KEY:'q',GROQ_FREE_TIER_CONFIRMED:'true'};
  assert.deepEqual(configuredProviders({...base,GEMINI_MODEL:'gemini-2.5-flash'},{}).map(p=>p.id),['groq']);
  assert.deepEqual(configuredProviders({...base,GROQ_MODEL:'vendor/unknown-paid-model'},{}).map(p=>p.id),['gemini']);
  assert.deepEqual(configuredProviders({...base,GROQ_MODEL:'openai/gpt-oss-20b'},{}).map(p=>p.model),['gemini-3.5-flash-lite','openai/gpt-oss-20b']);
});
test('same-origin check requires an exact request origin',()=>{
  const base='https://worker.example';
  assert.equal(requireSameOrigin(new Request(base+'/api/chat',{method:'POST',headers:{Origin:base}})),true);
  assert.equal(requireSameOrigin(new Request(base+'/api/chat',{method:'POST',headers:{Origin:'https://attacker.example'}})),false);
  assert.equal(requireSameOrigin(new Request(base+'/api/chat',{method:'POST'})),false);
});
