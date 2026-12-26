import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { retrieveKnowledge, syncBlogger } from '../src/knowledge.js';

const root=resolve(import.meta.dirname,'..');
test('Blogger launcher and chat include responsive, accessible, anonymous controls',async()=>{
  const [embed,css,html,js]=await Promise.all(['public/embed.js','public/embed.css','public/index.html','public/index.js'].map(p=>readFile(resolve(root,p),'utf8')));
  assert.match(embed,/attachShadow/);assert.match(embed,/aria-expanded/);assert.match(embed,/event\.source!==frame\.contentWindow/);assert.match(embed,/event\.origin!==origin/);assert.match(embed,/iframe/);assert.match(embed,/script\.dataset\.workerUrl/);
  assert.match(css,/@media\(max-width:520px\)/);assert.match(css,/prefers-reduced-motion/);assert.match(css,/wave/);
  assert.match(html,/id="messages" aria-live="polite"/);assert.match(html,/id="close"/);assert.match(html,/id="theme"/);assert.match(html,/id="request-open"/);assert.match(html,/id="req-consent"/);assert.match(html,/id="clear"/);assert.match(html,/id="stop" type="button" hidden/);
  assert.match(js,/sessionStorage/);assert.match(js,/readSse/);assert.match(js,/AbortController/);assert.match(js,/activeController\?\.abort\(\)/);assert.match(js,/function markdown/);assert.match(js,/textContent=content/);assert.match(js,/function regenerate/);assert.match(js,/aria-pressed/);assert.match(js,/requestId:crypto\.randomUUID/);assert.match(js,/new URL\(document\.referrer\)\.origin/);assert.match(js,/event\.source!==window\.parent/);assert.match(js,/event\.origin!==parentOrigin/);assert.match(js,/function closeRequestDialog/);assert.match(js,/e\.shiftKey&&document\.activeElement===first/);assert.match(js,/requestOpener\.focus\(\)/);assert.doesNotMatch(js,/postMessage\([^;]+,\s*['"]\*['"]\)|google\.script\.run|drive\.google\.com|accounts\.google\.com/);
});
test('widget accepts only the iframe origin and handles close, minimize and expand messages',async()=>{
  const source=await readFile(resolve(root,'public/embed.js'),'utf8');
  const listeners={};
  const makeElement=()=>{
    const handlers={};const classes=new Set();
    return {attributes:{},classList:{add:name=>classes.add(name),remove:name=>classes.delete(name),contains:name=>classes.has(name),toggle:(name,force)=>{if(force)classes.add(name);else classes.delete(name)}},addEventListener:(name,fn)=>{handlers[name]=fn},dispatch(name,event={}){handlers[name]?.({currentTarget:this,...event})},setAttribute(name,value){this.attributes[name]=value},focus(){this.focused=true},get open(){return classes.has('open')},get expanded(){return classes.has('expanded')}};
  };
  const elements=Object.fromEntries(['panel','frame','launcher','greeting','expand','min','close'].map(id=>[id,makeElement()]));
  elements.frame.contentWindow={messages:[],postMessage(message,target){this.messages.push({message,target})}};elements.panel.setAttribute('aria-hidden','true');
  const shadow={getElementById:id=>elements[id],addEventListener(){}};
  const host={attachShadow:()=>shadow};
  const document={currentScript:{dataset:{workerUrl:'https://worker.example/'},src:'https://worker.example/embed.js'},baseURI:'https://blog.example/',querySelector:()=>null,documentElement:{appendChild(){}},createElement:()=>host};
  const window={addEventListener:(name,fn)=>{listeners[name]=fn},setTimeout(){}};
  runInNewContext(source,{document,window,URL});
  const open=()=>elements.launcher.dispatch('click');
  open();assert.equal(elements.panel.open,true);assert.equal(elements.panel.attributes['aria-hidden'],'false');
  listeners.message({source:{},origin:'https://worker.example',data:{type:'ya-chat-close'}});assert.equal(elements.panel.open,true);
  listeners.message({source:elements.frame.contentWindow,origin:'https://attacker.example',data:{type:'ya-chat-close'}});assert.equal(elements.panel.open,true);
  listeners.message({source:elements.frame.contentWindow,origin:'https://worker.example',data:{type:'ya-chat-expand',expanded:true}});assert.equal(elements.panel.expanded,true);assert.equal(elements.expand.attributes['aria-label'],'Restore chat size');assert.equal(elements.frame.contentWindow.messages.at(-1).target,'https://worker.example');assert.equal(elements.frame.contentWindow.messages.at(-1).message.type,'ya-chat-expand');assert.equal(elements.frame.contentWindow.messages.at(-1).message.expanded,true);
  listeners.message({source:elements.frame.contentWindow,origin:'https://worker.example',data:{type:'ya-chat-close'}});assert.equal(elements.panel.open,false);assert.equal(elements.panel.expanded,false);assert.equal(elements.panel.attributes['aria-hidden'],'true');assert.equal(elements.launcher.attributes['aria-expanded'],'false');assert.equal(elements.launcher.focused,true);
  open();elements.min.dispatch('click');assert.equal(elements.panel.open,false);
  open();elements.close.dispatch('click');assert.equal(elements.panel.open,false);
  open();elements.expand.dispatch('click');assert.equal(elements.panel.expanded,true);elements.expand.dispatch('click');assert.equal(elements.panel.expanded,false);
});
test('Blogger sync canonicalizes and updates articles, and only deactivates stale content after a complete feed',async()=>{
  const original=globalThis.fetch;const db=new KnowledgeD1();
  const entry=(url,body='First version')=>({title:{$t:'A &amp; opportunity'},link:[{rel:'alternate',href:url}],content:{$t:`<p>${body}</p><script>ignore me</script>`},published:{$t:'2026-12-01T00:00:00Z'},updated:{$t:'2026-12-02T00:00:00Z'}});
  let page=[entry('https://yaopportunities.blogspot.com/2026/12/opening.html?m=1#top'),entry('https://yaopportunities.blogspot.com/2026/12/older.html','Older post')];
  globalThis.fetch=async()=>new Response(JSON.stringify({feed:{entry:page}}),{headers:{'Content-Type':'application/json'}});
  try{
    const first=await syncBlogger(db);assert.deepEqual({status:first.status,fetched:first.fetched,changed:first.changed,removed:first.removed},{status:'success',fetched:2,changed:2,removed:0});
    const article=db.articles.get('https://yaopportunities.blogspot.com/2026/12/opening.html');assert.equal(article.title,'A & opportunity');assert.equal(article.body_text,'First version');
    const repeated=await syncBlogger(db);assert.equal(repeated.changed,0);assert.equal(repeated.removed,0);
    page=[entry('https://yaopportunities.blogspot.com/2026/12/opening.html','Updated details')];
    const changed=await syncBlogger(db);assert.equal(changed.fetched,1);assert.equal(changed.changed,1);assert.equal(changed.removed,1);assert.equal(db.articles.get(article.canonical_url).body_text,'Updated details');assert.equal(db.articles.get('https://yaopportunities.blogspot.com/2026/12/older.html').status,'inactive');
    globalThis.fetch=async()=>new Response('{}',{status:503});
    await assert.rejects(syncBlogger(db),/feed_http_503/);assert.equal([...db.articles.values()][0].status,'active');
  }finally{globalThis.fetch=original}
});
test('Blogger sync paginates and deduplicates canonical URLs using the newest entry',async()=>{
  const original=globalThis.fetch,db=new KnowledgeD1(),requests=[];
  const entry=(id,updated='2026-12-02T00:00:00Z',body=`Body ${id}`)=>({title:{$t:`Post ${id}`},link:[{rel:'alternate',href:`https://yaopportunities.blogspot.com/2026/12/${id}.html`}],content:{$t:body},published:{$t:'2026-12-01T00:00:00Z'},updated:{$t:updated}});
  const firstPage=Array.from({length:100},(_,i)=>entry(`post-${i}`));
  firstPage[0]=entry('post-0','2026-12-02T00:00:00Z','Older duplicate');
  try{
    // Make the second page a tracking-parameter duplicate of the first page URL.
    globalThis.fetch=async url=>{const parsed=new URL(url),start=Number(parsed.searchParams.get('start-index'));requests.push(start);const last=entry('post-0','2026-12-03T00:00:00Z','Newest duplicate');last.link[0].href+='?m=1';return new Response(JSON.stringify({feed:{entry:start===1?firstPage:[last]}}),{headers:{'Content-Type':'application/json'}})};
    const result=await syncBlogger(db);
    assert.deepEqual(requests,[1,101]);assert.equal(result.fetched,100);assert.equal(result.changed,100);
    assert.equal(db.articles.get('https://yaopportunities.blogspot.com/2026/12/post-0.html').body_text,'Newest duplicate');
  }finally{globalThis.fetch=original}
});
test('malformed Blogger entries fail the sync without deactivating previously active articles',async()=>{
  const original=globalThis.fetch,db=new KnowledgeD1();
  const valid={title:{$t:'Still published'},link:[{rel:'alternate',href:'https://yaopportunities.blogspot.com/2026/12/still-published.html'}],content:{$t:'Keep this article active'},published:{$t:'2026-12-01T00:00:00Z'},updated:{$t:'2026-12-02T00:00:00Z'}};
  globalThis.fetch=async()=>new Response(JSON.stringify({feed:{entry:[valid]}}),{headers:{'Content-Type':'application/json'}});
  try{
    await syncBlogger(db);
    globalThis.fetch=async()=>new Response(JSON.stringify({feed:{entry:[valid,{title:{$t:'Malformed without a link'},content:{$t:'Cannot safely reconcile this feed'}}]}}),{headers:{'Content-Type':'application/json'}});
    await assert.rejects(syncBlogger(db),/feed_entry_invalid/);
    assert.equal(db.articles.get('https://yaopportunities.blogspot.com/2026/12/still-published.html').status,'active');
    assert.equal(db.runs.at(-1).status,'failed');
  }finally{globalThis.fetch=original}
});
test('empty and malformed feeds fail closed without deactivating active articles',async()=>{
  const original=globalThis.fetch,db=new KnowledgeD1();
  const entry={title:{$t:'Still published'},link:[{rel:'alternate',href:'https://yaopportunities.blogspot.com/2026/12/still-published.html'}],content:{$t:'Keep this article active'},published:{$t:'2026-12-01T00:00:00Z'},updated:{$t:'2026-12-02T00:00:00Z'}};
  try{
    globalThis.fetch=async()=>new Response(JSON.stringify({feed:{entry:[entry]}}),{headers:{'Content-Type':'application/json'}});
    await syncBlogger(db);
    globalThis.fetch=async()=>new Response(JSON.stringify({feed:{entry:[]}}),{headers:{'Content-Type':'application/json'}});
    await assert.rejects(syncBlogger(db),/feed_empty/);
    assert.equal(db.articles.get(entry.link[0].href).status,'active');
    globalThis.fetch=async()=>new Response('{not json',{headers:{'Content-Type':'application/json'}});
    await assert.rejects(syncBlogger(db));
    assert.equal(db.articles.get(entry.link[0].href).status,'active');
    assert.equal(db.runs.at(-1).status,'failed');
  }finally{globalThis.fetch=original}
});
test('knowledge retrieval matches English and Bangla articles and FAQs',async()=>{
  const sqlite=new DatabaseSync(':memory:');
  try{
    sqlite.exec('CREATE TABLE knowledge_articles(canonical_url TEXT,title TEXT,body_text TEXT,published_at TEXT,updated_at TEXT,status TEXT); CREATE TABLE faqs(question TEXT,answer TEXT,language TEXT,updated_at TEXT,active INTEGER);');
    sqlite.prepare('INSERT INTO knowledge_articles VALUES(?,?,?,?,?,?)').run('https://yaopportunities.blogspot.com/2026/12/scholarship.html','Scholarship guide','Scholarship applications need a verified deadline.','2026-12-01','2026-12-02','active');
    sqlite.prepare('INSERT INTO knowledge_articles VALUES(?,?,?,?,?,?)').run('https://yaopportunities.blogspot.com/2026/12/bangla.html','স্কলারশিপ গাইড','বাংলাদেশের শিক্ষার্থীদের জন্য স্কলারশিপের আবেদন।','2026-12-01','2026-12-03','active');
    sqlite.prepare('INSERT INTO faqs VALUES(?,?,?,?,?)').run('ভর্তি আবেদন','ভর্তি আবেদন করতে অফিসিয়াল পোর্টাল দেখুন।','bn','2026-12-04',1);
    const db={prepare:sql=>{const statement=sqlite.prepare(sql);return{bind:(...values)=>({all:async()=>({results:statement.all(...values)})})}}};
    const english=await retrieveKnowledge(db,'scholarship deadline');
    assert.equal(english.some(row=>row.title==='Scholarship guide'),true);
    assert.equal(english.find(row=>row.title==='Scholarship guide').url,'https://yaopportunities.blogspot.com/2026/12/scholarship.html');
    const bangla=await retrieveKnowledge(db,'বাংলাদেশ স্কলারশিপ ভর্তি');
    assert.equal(bangla.some(row=>row.title==='স্কলারশিপ গাইড'),true);assert.equal(bangla.find(row=>row.title==='স্কলারশিপ গাইড').url,'https://yaopportunities.blogspot.com/2026/12/bangla.html');assert.equal(bangla.some(row=>row.kind==='faq'),true);
  }finally{sqlite.close()}
});
test('D1 inspection is read-only and deployment is manual, serialized, and fingerprint-gated',async()=>{
  const [deploy,inspect,gate,config]=await Promise.all([
    readFile(resolve(root,'.github/workflows/deploy.yml'),'utf8'),
    readFile(resolve(root,'.github/workflows/inspect-d1.yml'),'utf8'),
    readFile(resolve(root,'scripts/d1-migration-gate.mjs'),'utf8'),
    readFile(resolve(root,'wrangler.jsonc'),'utf8'),
  ]);
  for(const workflow of [deploy,inspect]){assert.match(workflow,/^  workflow_dispatch:/m);assert.doesNotMatch(workflow,/^  push:/m);}
  assert.match(inspect,/CLOUDFLARE_D1_READ_TOKEN/);assert.match(inspect,/npm run verify/);assert.match(inspect,/npm run d1:inspect/);
  assert.match(inspect,/CLOUDFLARE_D1_READ_TOKEN:\s*\$\{\{\s*secrets\.CLOUDFLARE_D1_READ_TOKEN\s*\}\}/);
  assert.match(inspect,/CLOUDFLARE_ACCOUNT_ID:\s*\$\{\{\s*vars\.CLOUDFLARE_ACCOUNT_ID\s*\}\}/);
  assert.match(deploy,/CLOUDFLARE_D1_READ_TOKEN:\s*\$\{\{\s*secrets\.CLOUDFLARE_D1_READ_TOKEN\s*\}\}/);
  assert.match(gate,/process\.env\.CLOUDFLARE_D1_READ_TOKEN/);
  assert.doesNotMatch(inspect,/d1 migrations apply|wrangler@4 deploy|npm run d1:authorize/);
  assert.match(gate,/SELECT type, name, tbl_name FROM sqlite_master/);assert.match(gate,/SELECT id, name FROM d1_migrations ORDER BY id/);assert.doesNotMatch(gate,/d1', 'migrations', 'apply|wrangler@4 deploy/);
  assert.match(deploy,/approved_database_id/);assert.match(deploy,/migration_fingerprint/);assert.match(deploy,/APPROVE_D1_AND_WORKER_DEPLOY/);
  assert.match(deploy,/concurrency:/);assert.match(deploy,/cancel-in-progress: false/);assert.match(deploy,/npm run verify/);
  assert.ok(deploy.indexOf('Reinspect remote D1 and validate fingerprint-bound approval')<deploy.indexOf('Apply approved D1 migrations'));
  assert.ok(deploy.indexOf('Apply approved D1 migrations')<deploy.indexOf('Deploy Worker and chat interface'));
  assert.match(deploy,/d1 migrations apply .*--remote/);assert.match(config,/"database_name":\s*"ya-career-agent-usage"/);assert.match(config,/"migrations_dir":\s*"migrations"/);
});
test('admin page never embeds credentials and server-owned UI is noindex',async()=>{
  const [html,js]=await Promise.all(['public/admin.html','public/admin.js'].map(p=>readFile(resolve(root,p),'utf8')));
  assert.match(html,/noindex,nofollow/);assert.match(js,/X-CSRF-Token/);assert.match(js,/credentials:'same-origin'/);assert.doesNotMatch(js,/GEMINI_API_KEY\s*=/);
});

class KnowledgeD1{
  constructor(){this.articles=new Map();this.runs=[];this.args=[];this.sql=''}
  prepare(sql){this.sql=sql;return this}
  bind(...args){this.args=args;return this}
  async first(){
    if(this.sql.startsWith('INSERT INTO knowledge_articles')){
      const [url,title,body,published,updated,hash,synced]=this.args,old=this.articles.get(url);
      if(old&&old.content_hash===hash&&old.status==='active')return null;
      this.articles.set(url,{canonical_url:url,title,body_text:body,published_at:published,updated_at:updated,content_hash:hash,status:'active',synced_at:synced});return {canonical_url:url};
    }
    return null;
  }
  async all(){if(this.sql.includes('FROM knowledge_articles WHERE status=\'active\''))return {results:[...this.articles.values()].filter(a=>a.status==='active').map(a=>({canonical_url:a.canonical_url}))};return {results:[]}}
  async run(){
    if(this.sql.startsWith('INSERT INTO sync_runs'))this.runs.push({id:this.args[0],status:this.args[2]});
    else if(this.sql.startsWith('UPDATE knowledge_articles SET status=\'inactive\'')){const article=this.articles.get(this.args[1]);if(article)article.status='inactive'}
    else if(this.sql.startsWith('UPDATE sync_runs SET finished_at=')){const run=this.runs.find(x=>x.id===this.args.at(-1));if(run)run.status=this.args[1]}
    else if(this.sql.startsWith('UPDATE sync_runs SET finished_at=?,status=?,error_code=')){const run=this.runs.find(x=>x.id===this.args.at(-1));if(run)run.status=this.args[1]}
    return {meta:{changes:1}};
  }
}
test('D1 migrations apply cleanly and preserve aggregate usage when upgraded',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    db.exec(await readFile(resolve(root,'migrations/0001_usage.sql'),'utf8'));
    db.prepare('INSERT INTO daily_usage(day,provider,calls) VALUES(?,?,?)').run('2026-12-16','all',17);
    db.exec(await readFile(resolve(root,'migrations/0002_v1.sql'),'utf8'));
    db.exec(await readFile(resolve(root,'migrations/0003_retention_indexes.sql'),'utf8'));
    const migrated=db.prepare('SELECT day,provider,attempts,successes,failures FROM daily_usage').get();
    assert.deepEqual({...migrated},{day:'2026-12-16',provider:'all',attempts:17,successes:0,failures:0});
    const cols=db.prepare('PRAGMA table_info(service_requests)').all().map(x=>x.name);
    assert.ok(cols.includes('idempotency_key'));assert.ok(cols.includes('encrypted_payload'));
    for(const table of ['service_requests','knowledge_articles','sync_runs','feedback','faqs','settings','admin_audit','monthly_usage','daily_usage'])assert.ok(db.prepare(`PRAGMA table_info(${table})`).all().length>0,`missing columns for ${table}`);
    const requestIndexes=db.prepare('PRAGMA index_list(service_requests)').all();
    assert.ok(requestIndexes.some(index=>index.unique&&db.prepare(`PRAGMA index_info(${index.name})`).all().some(column=>column.name==='idempotency_key')),'idempotency key must be unique');
    assert.ok(requestIndexes.some(index=>db.prepare(`PRAGMA index_info(${index.name})`).all().some(column=>column.name==='status')),'request status index missing');
    assert.ok(cols.includes('delete_after'),'service request retention timestamp missing');
    for(const [table,indexName] of [['service_requests','idx_requests_retention'],['feedback','idx_feedback_created'],['sync_runs','idx_sync_runs_started'],['admin_audit','idx_admin_audit_created']])assert.ok(db.prepare(`PRAGMA index_list(${table})`).all().some(index=>index.name===indexName),`missing retention/history index ${indexName}`);
    assert.throws(()=>db.prepare("INSERT INTO service_requests(reference,idempotency_key,category,encrypted_payload,payload_iv,status,consent_version,created_at,updated_at,delete_after) VALUES('r1','same','other','cipher','iv','invalid','v','t','t','t')").run());
    const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(x=>x.name);
    for(const required of ['knowledge_articles','sync_runs','service_requests','feedback','faqs','settings','admin_audit','monthly_usage'])assert.ok(tables.includes(required),`missing ${required}`);
  }finally{db.close()}
});
