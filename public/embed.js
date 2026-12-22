(() => {
  const script = document.currentScript;
  if (!script || document.querySelector('ya-career-agent')) return;
  const base = new URL(script.dataset.workerUrl || script.src, document.baseURI);
  const origin = base.origin;
  const greetingDelay = Math.max(0, Math.min(Number(script.dataset.greetingDelay || 1800), 15000));
  const host = document.createElement('ya-career-agent');
  
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({mode:'open'});
  const sloth = `<svg viewBox="0 0 100 100" role="img" aria-label="Friendly sloth assistant"><path d="M13 16c22 5 52 4 75-2" fill="none" stroke="#76552f" stroke-width="7" stroke-linecap="round"/><path d="M27 17c2 19 6 23 12 23M67 14c-1 18-5 22-11 26" fill="none" stroke="#8b6840" stroke-width="5" stroke-linecap="round"/><path d="M48 31c-20 0-29 17-28 34 1 17 12 27 29 27s30-12 29-30c-1-17-12-31-30-31Z" fill="#a98458" stroke="#725432" stroke-width="2"/><ellipse cx="49" cy="59" rx="19" ry="15" fill="#f2e7d2"/><path d="M35 55c2-7 8-11 14-11 5 0 10 4 12 10-4 5-9 7-14 7-5 0-9-2-12-6Z" fill="#d9c6a6"/><circle cx="43" cy="57" r="2" fill="#26364a"/><circle cx="55" cy="57" r="2" fill="#26364a"/><ellipse cx="49" cy="63" rx="3" ry="2.5" fill="#503c2b"/><path d="M44 69c4 3 8 3 11 0" fill="none" stroke="#76533a" stroke-width="2" stroke-linecap="round"/><path d="M27 45 18 37m48 7 10-8" fill="none" stroke="#a98458" stroke-width="7" stroke-linecap="round"/><path class="wave" d="M67 43c8-9 16-8 20-1" fill="none" stroke="#a98458" stroke-width="7" stroke-linecap="round"/><path d="M32 85 25 94m37-9 8 8" fill="none" stroke="#8b6840" stroke-width="7" stroke-linecap="round"/></svg>`;
  shadow.innerHTML = `
    <link rel="stylesheet" href="${new URL('/embed.css',base)}?v=1">
    <div class="panel" id="panel" role="region" aria-label="Youth Academy career assistant" aria-hidden="true">
      <div class="bar"><span>Youth Academy · Career Guide</span><span class="controls"><button id="expand" type="button" aria-label="Expand chat" title="Expand">⤢</button><button id="min" type="button" aria-label="Minimize chat" title="Minimize">−</button><button id="close" type="button" aria-label="Close chat" title="Close">×</button></span></div>
      <iframe id="frame" title="Youth Academy career and education assistant" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-forms allow-popups" allow="clipboard-write"></iframe>
    </div>
    <div class="greeting" id="greeting" aria-live="polite">Need help? Let’s chat — I’ll help you find your next step.</div>
    <button class="launcher" id="launcher" type="button" aria-label="Open Youth Academy career assistant" aria-expanded="false">${sloth}</button>`;
  const panel=shadow.getElementById('panel'), frame=shadow.getElementById('frame'), launcher=shadow.getElementById('launcher'), greeting=shadow.getElementById('greeting');
  let expanded=false;
  const setExpanded=value=>{expanded=Boolean(value);panel.classList.toggle('expanded',expanded);shadow.getElementById('expand').setAttribute('aria-label',expanded?'Restore chat size':'Expand chat');try{frame.contentWindow.postMessage({type:'ya-chat-expand',expanded},origin)}catch{}};
  const close=()=>{setExpanded(false);panel.classList.remove('open');panel.setAttribute('aria-hidden','true');launcher.setAttribute('aria-expanded','false');launcher.focus()};
  const open=()=>{if(!frame.src) frame.src=new URL('/',base).toString();panel.classList.add('open');panel.setAttribute('aria-hidden','false');launcher.setAttribute('aria-expanded','true');greeting.classList.remove('visible');shadow.getElementById('min').focus()};
  launcher.addEventListener('click',()=>panel.classList.contains('open')?close():open());
  shadow.getElementById('close').addEventListener('click',close);
  shadow.getElementById('min').addEventListener('click',close);
  shadow.getElementById('expand').addEventListener('click',()=>setExpanded(!expanded));
  shadow.addEventListener('keydown',event=>{if(event.key==='Escape'&&panel.classList.contains('open'))close()});
  window.addEventListener('message',event=>{if(event.source!==frame.contentWindow||event.origin!==origin)return;if(event.data?.type==='ya-chat-close'){close();return}if(event.data?.type!=='ya-chat-expand')return;setExpanded(event.data.expanded)});
  window.setTimeout(()=>{if(!panel.classList.contains('open'))greeting.classList.add('visible')},greetingDelay);
})();

