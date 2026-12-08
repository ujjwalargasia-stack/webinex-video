const SHEET = 'Reels';
const BASE = 'https://api.sheetson.com/v2/sheets';

function sheetsonHeaders(env) {
  return { 'X-Sheetson-Api-Key': env.SHEETSON_API_KEY, 'Content-Type': 'application/json' };
}
function sheetUrl(env, query = '') {
  return `${BASE}/${SHEET}?spreadsheetId=${env.SPREADSHEET_ID}${query}`;
}

async function getRows(env) {
  const r = await fetch(sheetUrl(env), { headers: sheetsonHeaders(env) });
  const j = await r.json();
  return j.results || j.data || [];
}

async function addRow(env, row) {
  const r = await fetch(sheetUrl(env), { method: 'POST', headers: sheetsonHeaders(env), body: JSON.stringify(row) });
  return r.json();
}

async function updateRow(env, id, row) {
  const r = await fetch(`${BASE}/${SHEET}/${id}?spreadsheetId=${env.SPREADSHEET_ID}`, { method: 'PATCH', headers: sheetsonHeaders(env), body: JSON.stringify(row) });
  return r.json();
}

async function deleteRow(env, id) {
  await fetch(`${BASE}/${SHEET}/${id}?spreadsheetId=${env.SPREADSHEET_ID}`, { method: 'DELETE', headers: sheetsonHeaders(env) });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return new Response(DASHBOARD, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    if (url.pathname.startsWith('/api/')) return handleApi(request, env, url);
    return new Response('Not found', { status: 404 });
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runCron(env));
  },
};

const DASHBOARD = `<!DOCTYPE html><html><head><meta charset=utf-8><title>Reel Scheduler</title>
<style>body{font-family:sans-serif;margin:20px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px}</style></head><body>
<h1>Reel Scheduler</h1><div id=stats></div>
<form id=f><input id=url placeholder="MP4 URL" required><input id=cap placeholder=caption><button>Submit</button></form>
<button id=r>Refresh</button>
<table><thead><tr><th>URL</th><th>Caption</th><th>Scheduled</th><th>Status</th><th>Actions</th></tr></thead><tbody id=rows></tbody></table>
<script>
async function load(){const r=await fetch('/api/videos');const d=await r.json();const rows=d.videos||[];
document.getElementById('stats').textContent='Total '+rows.length+' | Pending '+rows.filter(x=>x.status==='pending').length+' | Published '+rows.filter(x=>x.status==='published').length+' | Failed '+rows.filter(x=>x.status==='failed').length;
document.getElementById('rows').innerHTML=rows.map(v=>'<tr><td>'+v.video_url+'</td><td>'+(v.caption||'')+'</td><td>'+(v.scheduled_at||'')+'</td><td>'+v.status+'</td><td>'+(v.status==='failed'?'<button onclick="retry(\''+v.id+'\')">Retry</button>':'')+(v.status==='pending'?'<button onclick="del(\''+v.id+'\')">Delete</button>':'')+'</td></tr>').join('');}
async function retry(id){await fetch('/api/videos/'+id+'/retry',{method:'POST'});load();}
async function del(id){await fetch('/api/videos/'+id,{method:'DELETE'});load();}
document.getElementById('f').onsubmit=async e=>{e.preventDefault();await fetch('/api/submit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({video_url:document.getElementById('url').value,caption:document.getElementById('cap').value})});load();}
document.getElementById('r').onclick=load;load();
</script></body></html>`;

async function handleApi(request, env, url) {
  const path = url.pathname, method = request.method;
  if (path === '/api/submit' && method === 'POST') {
    if ((request.headers.get('authorization')||'') !== `Bearer ${env.AGENT_SECRET}`) return json({error:'unauthorized'},401);
    const body = await request.json().catch(()=>null);
    if (!body||!body.video_url||!isHttps(body.video_url)) return json({error:'invalid'},400);
    const rows = await getRows(env);
    if (rows.find(r=>r.video_url===body.video_url)) return json({error:'duplicate'},409);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const scheduled = body.scheduled_at || await nextSlot(env, rows);
    await addRow(env, {id,video_url:body.video_url,caption:body.caption||'',scheduled_at:scheduled,status:'pending',created_at:now});
    return json({id,scheduled_at:scheduled});
  }
  if (path === '/api/submit/bulk' && method === 'POST') {
    if ((request.headers.get('authorization')||'') !== `Bearer ${env.AGENT_SECRET}`) return json({error:'unauthorized'},401);
    const body = await request.json().catch(()=>null);
    if (!body||!Array.isArray(body.videos)) return json({error:'invalid'},400);
    const rows = await getRows(env);
    const ids=[];
    for (const v of body.videos) {
      if (!v.video_url||!isHttps(v.video_url)) continue;
      if (rows.find(r=>r.video_url===v.video_url)) continue;
      const id=crypto.randomUUID(); const now=new Date().toISOString();
      const scheduled=v.scheduled_at||await nextSlot(env,rows);
      await addRow(env,{id,video_url:v.video_url,caption:v.caption||'',scheduled_at:scheduled,status:'pending',created_at:now});
      ids.push(id); rows.push({video_url:v.video_url});
    }
    return json({ids});
  }
  if (path === '/api/videos' && method === 'GET') {
    const rows = await getRows(env);
    return json({videos:rows});
  }
  const m = path.match(/^\/api\/videos\/([^/]+)$/);
  if (m && method === 'DELETE') { await deleteRow(env, m[1]); return json({ok:true}); }
  const retry = path.match(/^\/api\/videos\/([^/]+)\/retry$/);
  if (retry && method === 'POST') {
    await updateRow(env, retry[1], {status:'pending', error:''});
    return json({ok:true});
  }
  return json({error:'not found'},404);
}

function json(data,status=200){return new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});}
function isHttps(u){try{const x=new URL(u);return x.protocol==='https:';}catch{return false;}}

async function nextSlot(env, rows) {
  const pending = rows.filter(r=>r.status==='pending');
  const base = new Date();
  base.setHours(base.getHours()+1,0,0,0);
  return base.toISOString();
}

async function runCron(env) {
  const rows = await getRows(env);
  const now = new Date().toISOString();
  const due = rows.filter(r=>r.status==='pending' && r.scheduled_at && r.scheduled_at<=now).sort((a,b)=>a.scheduled_at.localeCompare(b.scheduled_at))[0];
  if (!due) return;
  await updateRow(env, due.id, {status:'publishing'});
  try {
    const mediaId = await publish(env, due);
    await updateRow(env, due.id, {status:'published', media_id: mediaId, published_at: new Date().toISOString()});
  } catch(e) {
    await updateRow(env, due.id, {status:'failed', error: String(e.message||e)});
  }
}

async function publish(env, v) {
  const token=env.META_ACCESS_TOKEN, igId=env.INSTAGRAM_ACCOUNT_ID;
  if (!token||!igId) throw new Error('Missing Meta credentials');
  const form=new URLSearchParams();
  form.set('media_type','REELS'); form.set('video_url',v.video_url); form.set('caption',v.caption||''); form.set('share_to_feed','true');
  const cRes=await fetch(`https://graph.facebook.com/v21.0/${igId}/media`,{method:'POST',body:form,headers:{'Authorization':`Bearer ${token}`}});
  const cJson=await cRes.json();
  if (cJson.error) throw new Error(cJson.error.message);
  const containerId=cJson.id;
  for (let i=0;i<30;i++){
    await new Promise(r=>setTimeout(r,5000));
    const sRes=await fetch(`https://graph.facebook.com/v21.0/${containerId}?fields=status_code`,{headers:{'Authorization':`Bearer ${token}`}});
    const sJson=await sRes.json();
    if (sJson.status_code==='FINISHED') break;
    if (sJson.status_code==='ERROR') throw new Error('Container error');
    if (i===29) throw new Error('Timeout');
  }
  const pForm=new URLSearchParams(); pForm.set('creation_id',containerId);
  const pRes=await fetch(`https://graph.facebook.com/v21.0/${igId}/media_publish`,{method:'POST',body:pForm,headers:{'Authorization':`Bearer ${token}`}});
  const pJson=await pRes.json();
  if (pJson.error) throw new Error(pJson.error.message);
  return pJson.id;
}
