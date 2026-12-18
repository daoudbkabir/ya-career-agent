import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';

const root=resolve(import.meta.dirname,'..');
test('Blogger launcher and chat include responsive, accessible, anonymous controls',async()=>{
  const [embed,css,html,js]=await Promise.all(['public/embed.js','public/embed.css','public/index.html','public/index.js'].map(p=>readFile(resolve(root,p),'utf8')));
  assert.match(embed,/attachShadow/);assert.match(embed,/aria-expanded/);assert.match(embed,/event\.source!==frame\.contentWindow/);assert.match(embed,/event\.origin!==origin/);assert.match(embed,/iframe/);assert.match(embed,/script\.dataset\.workerUrl/);
  assert.match(css,/@media\(max-width:520px\)/);assert.match(css,/prefers-reduced-motion/);assert.match(css,/wave/);
  assert.match(html,/id="messages" aria-live="polite"/);assert.match(html,/id="close"/);assert.match(html,/id="theme"/);assert.match(html,/id="request-open"/);assert.match(html,/id="req-consent"/);assert.match(html,/id="clear"/);
  assert.match(js,/sessionStorage/);assert.match(js,/readSse/);assert.match(js,/function markdown/);assert.match(js,/textContent=content/);assert.match(js,/function regenerate/);assert.match(js,/aria-pressed/);assert.match(js,/requestId:crypto\.randomUUID/);assert.doesNotMatch(js,/google\.script\.run|drive\.google\.com|accounts\.google\.com/);
});
test('admin page never embeds credentials and server-owned UI is noindex',async()=>{
  const [html,js]=await Promise.all(['public/admin.html','public/admin.js'].map(p=>readFile(resolve(root,p),'utf8')));
  assert.match(html,/noindex,nofollow/);assert.match(js,/X-CSRF-Token/);assert.match(js,/credentials:'same-origin'/);assert.doesNotMatch(js,/GEMINI_API_KEY\s*=/);
});
test('D1 migrations apply cleanly and preserve aggregate usage when upgraded',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    db.exec(await readFile(resolve(root,'migrations/0001_usage.sql'),'utf8'));
    db.prepare('INSERT INTO daily_usage(day,provider,calls) VALUES(?,?,?)').run('2026-12-16','all',17);
    db.exec(await readFile(resolve(root,'migrations/0002_v1.sql'),'utf8'));
    const migrated=db.prepare('SELECT day,provider,attempts,successes,failures FROM daily_usage').get();
    assert.deepEqual({...migrated},{day:'2026-12-16',provider:'all',attempts:17,successes:0,failures:0});
    const cols=db.prepare('PRAGMA table_info(service_requests)').all().map(x=>x.name);
    assert.ok(cols.includes('idempotency_key'));assert.ok(cols.includes('encrypted_payload'));
    const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(x=>x.name);
    for(const required of ['knowledge_articles','sync_runs','service_requests','feedback','faqs','settings','admin_audit','monthly_usage'])assert.ok(tables.includes(required),`missing ${required}`);
  }finally{db.close()}
});
