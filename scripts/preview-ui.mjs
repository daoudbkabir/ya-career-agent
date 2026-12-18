import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const publicDir=resolve(import.meta.dirname,'..','public');
const previewHtml='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Local widget preview</title><style>body{font:16px system-ui;color:#102a43;background:#f5f8fb;margin:0}.note{max-width:720px;margin:60px auto;padding:20px}ya-career-agent{position:fixed}</style></head><body><main class="note"><h1>Local widget preview</h1><p>This UI-only preview uses a canned answer to check layout and interactions. It does not call an AI service or save data.</p><p>Use the sloth launcher in the bottom-right corner to open the chat.</p></main><script src="/embed.js" data-worker-url="http://127.0.0.1:8788/" data-greeting-delay="500" defer></script></body></html>';
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png'};
const server=createServer(async(req,res)=>{
  const url=new URL(req.url||'/',`http://${req.headers.host||'127.0.0.1:8788'}`);
  if(url.pathname==='/healthz'){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true,mode:'ui-preview'}));return}
  if(url.pathname==='/api/chat'&&req.method==='POST'){
    let body='';for await(const part of req)body+=part;
    try{const data=JSON.parse(body);if(data.capability!=='chat_only'||!String(data.message||'').trim()){res.writeHead(403,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'Only chat preview is available.'}));return}}
    catch{res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'Invalid JSON'}));return}
    const answer='Local UI preview only — this canned response verifies the chat layout and stream handling. No AI provider was called. For opportunity deadlines, please check the official organization source.';
    res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store'});
    res.write(`event: meta\ndata: ${JSON.stringify({sources:[{title:'Youth Academy website',url:'https://yaopportunities.blogspot.com/',label:'Preview source'}]})}\n\n`);
    for(const part of answer.match(/.{1,24}/g)||[])res.write(`event: delta\ndata: ${JSON.stringify({text:part})}\n\n`);
    res.end('event: done\ndata: {}\n\n');return;
  }
  if(url.pathname==='/api/feedback'&&req.method==='POST'){res.writeHead(200,{'Content-Type':'application/json'});res.end('{"ok":true,"preview":true}');return}
  if(url.pathname.startsWith('/api/')){res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'This local preview does not implement service requests or admin storage. Use a configured Worker.'}));return}
  if(url.pathname==='/__preview'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});res.end(previewHtml);return}
  const path=url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname);
  const file=resolve(publicDir,`.${path}`);if(!file.startsWith(publicDir+sep)){res.writeHead(403);res.end('Forbidden');return}
  try{const contents=await readFile(file);res.writeHead(200,{'Content-Type':mime[extname(file)]||'application/octet-stream','X-Content-Type-Options':'nosniff'});res.end(contents)}catch{res.writeHead(404,{'Content-Type':'text/plain'});res.end('Not found')}
});
server.listen(8788,'127.0.0.1',()=>console.log('UI-only preview: http://127.0.0.1:8788/__preview'));
