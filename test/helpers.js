export class FakeD1 {
  constructor() { this.usage=new Map();this.requests=new Map();this.byIdempotency=new Map();this.settings=new Map();this.articles=[];this.faqRows=[];this.feedbackRows=[];this.writes=0;this.statements=[]; }
  prepare(sql) { this.statements.push(sql);return new FakeStatement(this,sql); }
}
class FakeStatement {
  constructor(db,sql){this.db=db;this.sql=sql;this.args=[]}
  bind(...args){this.args=args;return this}
  async first(){
    const s=this.sql;
    if(s.includes('SELECT reference FROM service_requests WHERE idempotency_key')){const id=this.args[0];const r=this.db.byIdempotency.get(id);return r?{reference:r.reference}:null}
    if(s.includes('INSERT INTO service_requests')&&s.includes('ON CONFLICT(idempotency_key) DO NOTHING RETURNING reference')){this.db.writes++;const [reference,idempotency_key,category,encrypted_payload,payload_iv,status,consent_version,created_at,updated_at,delete_after]=this.args;if(this.db.byIdempotency.has(idempotency_key))return null;const row={reference,idempotency_key,category,encrypted_payload,payload_iv,status,consent_version,created_at,updated_at,delete_after};this.db.requests.set(reference,row);this.db.byIdempotency.set(idempotency_key,row);return {reference}}
    if(s.includes('INSERT INTO daily_usage')){const [day,provider,cap]=this.args;const key=`${day}:${provider}`,row=this.db.usage.get(key)||{attempts:0,successes:0,failures:0};if(row.attempts>=cap)return null;row.attempts++;this.db.usage.set(key,row);return {attempts:row.attempts}}
    if(s.includes('SELECT count(*) AS count FROM knowledge_articles'))return {count:this.db.articles.length};
    if(s.includes('SELECT id,started_at'))return null;
    return null;
  }
  async all(){
    if(this.sql.includes('SELECT key,value FROM settings'))return {results:[...this.db.settings].map(([key,value])=>({key,value}))};
    if(this.sql.includes('FROM knowledge_articles WHERE status'))return {results:this.db.articles};
    if(this.sql.includes('FROM faqs WHERE active'))return {results:this.db.faqRows};
    if(this.sql.includes('FROM faqs ORDER BY'))return {results:this.db.faqRows};
    if(this.sql.includes('FROM daily_usage WHERE day')){const day=this.args[0];return {results:[...this.db.usage].filter(([k])=>k.startsWith(`${day}:`)).map(([k,v])=>({provider:k.split(':')[1],...v}))}}
    if(this.sql.includes('FROM service_requests')){let rows=[...this.db.requests.values()];if(this.sql.includes('status=?'))rows=rows.filter(row=>row.status===this.args[0]);else if(this.sql.includes('status<>?'))rows=rows.filter(row=>row.status!==this.args[0]);return {results:rows.slice(0,this.args.at(-1)||50)}}
    if(this.sql.includes('FROM feedback'))return {results:this.db.feedbackRows};
    return {results:[]};
  }
  async run(){
    this.db.writes++;
    if(this.sql.includes('UPDATE service_requests')){
      let changes=0;
      if(this.sql.includes('delete_after<=?')){for(const row of this.db.requests.values())if(row.status!=='deleted'){row.status='deleted';row.encrypted_payload='';row.payload_iv='';row.updated_at=this.args[0];changes++}}
      else {const deleting=this.sql.includes("status='deleted'");const status=deleting?'deleted':this.args[0],reference=deleting?this.args[1]:this.args[2],row=this.db.requests.get(reference);if(row&&row.status!=='deleted'){row.status=status;row.updated_at=deleting?this.args[0]:this.args[1];if(deleting){row.encrypted_payload='';row.payload_iv=''}changes=1}}
      return {meta:{changes}};
    }
    if(this.sql.includes('INSERT INTO service_requests')){const [reference,idempotency_key,category,encrypted_payload,payload_iv,status,consent_version,created_at,updated_at,delete_after]=this.args;const row={reference,idempotency_key,category,encrypted_payload,payload_iv,status,consent_version,created_at,updated_at,delete_after};this.db.requests.set(reference,row);this.db.byIdempotency.set(idempotency_key,row);return {meta:{changes:1}}}
    if(this.sql.includes('INSERT INTO settings')){this.db.settings.set(this.args[0],this.args[1]);return {meta:{changes:1}}}
    if(this.sql.includes('UPDATE daily_usage')){const [day,provider]=this.args.slice(-2);const row=this.db.usage.get(`${day}:${provider}`);if(row){if(this.sql.includes('successes='))row.successes++;if(this.sql.includes('failures='))row.failures++}return {meta:{changes:row?1:0}}}
    return {meta:{changes:1}};
  }
}
export function request(url,path,body,method='POST',extra={}){
  return new Request(new URL(path,url),{method,headers:{Origin:url,'Content-Type':'application/json',...extra},body:method==='GET'?undefined:JSON.stringify(body)});
}
