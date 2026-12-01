'use strict';

const crypto = require('crypto');
const express = require('express');
const settings = require('../src/settings');
const bumpManager = require('../src/bumpManager');
const { getAllServices, STATIC_SERVICES } = require('../config');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));
app.use((_req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' });
  next();
});
let restartFn = null;
let resolveBotFn = null;
let server = null;

function safeEqual(a, b) {
  const aa = Buffer.from(String(a || '')); const bb = Buffer.from(String(b || ''));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function auth(req, res, next) {
  const pass = req.get('x-admin-password') || req.body?.password || '';
  const configured = settings.get('ADMIN_PASSWORD');
  if (configured && pass && safeEqual(pass, configured)) return next();
  res.status(403).json({ ok: false, error: 'Unauthorized' });
}
function text(value, max = 80) { return String(value ?? '').trim().slice(0, max); }
function snowflake(value) { return /^\d{17,20}$/.test(value); }
function patterns(value, fallback) {
  if (!Array.isArray(value)) return fallback;
  return value.map(v => text(v, 100).toLowerCase()).filter(Boolean).slice(0, 20);
}
function validateService(body, current = {}) {
  const name = text(body.name ?? current.name, 60);
  const botId = text(body.botId ?? current.botId, 20);
  const command = text(body.command ?? current.command, 50).replace(/^\//, '');
  if (!name) throw new Error('Bot name is required.');
  if (!snowflake(botId)) throw new Error('Bot ID must be a 17–20 digit Discord snowflake.');
  if (!/^[\w-]+(?:\s+[\w-]+)*$/.test(command)) throw new Error('Command contains unsupported characters.');
  return {
    name, botId, command,
    successPatterns: patterns(body.successPatterns, current.successPatterns || ['bumped', 'bump done', 'successfully bumped']),
    cooldownPatterns: patterns(body.cooldownPatterns, current.cooldownPatterns || ['please wait', 'try again in', 'cooldown']),
  };
}
function cleanSettings(cfg) {
  return {
    BUMP_CHANNEL_ID: cfg.BUMP_CHANNEL_ID,
    BETWEEN_BUMPS_DELAY_S: cfg.BETWEEN_BUMPS_DELAY_S,
    ROUND_COOLDOWN_MIN: cfg.ROUND_COOLDOWN_MIN,
    COOLDOWN_GRACE_S: cfg.COOLDOWN_GRACE_S,
    DEBUG: cfg.DEBUG,
    tokenConfigured: !!cfg.USER_TOKEN,
    passwordConfigured: !!cfg.ADMIN_PASSWORD,
  };
}
function apiError(res, error, status = 400) {
  console.error('[Dashboard]', error.message);
  res.status(status).json({ ok: false, error: error.message || 'Unexpected error' });
}

app.get('/api/status', (_req, res) => {
  try {
    const services = bumpManager.getStatusAll().map(r => ({
      id: r.service.id, name: r.service.name, botId: r.service.botId, command: r.service.command,
      successPatterns: r.service.successPatterns, cooldownPatterns: r.service.cooldownPatterns,
      ready: r.ready, msRemaining: r.msRemaining, totalBumps: r.state.totalBumps || 0,
      lastBumpAt: r.state.lastBumpAt, lastResult: r.state.lastResult, lastError: r.state.lastError,
      consecutiveFailures: r.state.consecutiveFailures || 0, isExtra: !!r.service.isExtra,
    }));
    res.json({ ok: true, updatedAt: new Date().toISOString(), services });
  } catch (error) { apiError(res, error, 500); }
});
app.post('/api/login', auth, (_req, res) => res.json({ ok: true }));
app.get('/api/settings', auth, (_req, res) => res.json({ ok: true, settings: cleanSettings(settings.load()) }));
app.put('/api/settings', auth, (req, res) => {
  try {
    const current = settings.load();
    const updated = settings.save({
      BUMP_CHANNEL_ID: text(req.body.BUMP_CHANNEL_ID, 20),
      BETWEEN_BUMPS_DELAY_S: req.body.BETWEEN_BUMPS_DELAY_S,
      ROUND_COOLDOWN_MIN: req.body.ROUND_COOLDOWN_MIN,
      COOLDOWN_GRACE_S: req.body.COOLDOWN_GRACE_S,
      DEBUG: req.body.DEBUG === true,
    });
    const secrets = {};
    if (text(req.body.USER_TOKEN, 200)) secrets.USER_TOKEN = text(req.body.USER_TOKEN, 200);
    if (text(req.body.NEW_PASSWORD, 200)) {
      if (text(req.body.NEW_PASSWORD, 200).length < 8) throw new Error('Password must be at least 8 characters.');
      secrets.ADMIN_PASSWORD = text(req.body.NEW_PASSWORD, 200);
    }
    if (Object.keys(secrets).length) settings.saveSecrets(secrets);
    res.json({ ok: true, settings: cleanSettings({ ...current, ...updated, ...secrets }) });
  } catch (error) { apiError(res, error); }
});
app.get('/api/bots', auth, (_req, res) => res.json({ ok: true, bots: getAllServices() }));
app.post('/api/bots', auth, async (req, res) => {
  try {
    const botId = text(req.body.botId, 20);
    if (!snowflake(botId)) throw new Error('Bot ID must be a 17–20 digit Discord snowflake.');
    let resolved = null;
    if (!text(req.body.name, 60) && resolveBotFn) {
      try {
        resolved = await resolveBotFn(botId);
      } catch (error) {
        console.warn(`[Dashboard] Could not resolve name for bot ${botId}: ${error.message}`);
      }
    }
    const data = validateService({
      ...req.body,
      botId,
      name: text(req.body.name, 60) || resolved?.name || `Bot ${botId}`,
      command: text(req.body.command, 50) || 'bump',
    });
    if (getAllServices().some(s => s.botId === data.botId)) throw new Error('That bot ID already exists.');
    const cfg = settings.load();
    const id = `custom_${Date.now().toString(36)}_${data.botId}`;
    const service = { id, ...data, isExtra: true };
    settings.save({ EXTRA_SERVICES: [...cfg.EXTRA_SERVICES, service] });
    res.status(201).json({ ok: true, bot: service });
  } catch (error) { apiError(res, error); }
});
app.put('/api/bots/:id', auth, (req, res) => {
  try {
    const id = text(req.params.id, 100);
    const current = getAllServices().find(s => s.id === id);
    if (!current) throw new Error('Bot not found.');
    const data = validateService(req.body, current);
    if (getAllServices().some(s => s.id !== id && s.botId === data.botId)) throw new Error('That bot ID already exists.');
    const cfg = settings.load();
    settings.save({ SERVICE_OVERRIDES: { ...cfg.SERVICE_OVERRIDES, [id]: data } });
    require('../src/storage').patch(id, { nextBumpAt: null, lastResult: null, lastError: null, consecutiveFailures: 0 });
    res.json({ ok: true, bot: { ...current, ...data } });
  } catch (error) { apiError(res, error); }
});
app.delete('/api/bots/:id', auth, (req, res) => {
  try {
    const id = text(req.params.id, 100);
    if (!getAllServices().some(s => s.id === id)) throw new Error('Bot not found.');
    const cfg = settings.load();
    const extras = cfg.EXTRA_SERVICES.filter(s => s.id !== id);
    const overrides = { ...cfg.SERVICE_OVERRIDES }; delete overrides[id];
    const builtIn = STATIC_SERVICES.some(s => s.id === id);
    settings.save({ EXTRA_SERVICES: extras, SERVICE_OVERRIDES: overrides, DISABLED_SERVICE_IDS: builtIn ? [...new Set([...cfg.DISABLED_SERVICE_IDS, id])] : cfg.DISABLED_SERVICE_IDS });
    res.json({ ok: true });
  } catch (error) { apiError(res, error); }
});
app.post('/api/restart', auth, (_req, res) => {
  if (!restartFn) return apiError(res, new Error('Restart is unavailable.'), 503);
  res.json({ ok: true }); setTimeout(() => restartFn().catch(error => console.error('[Restart]', error)), 100);
});

let pageCache = null;
app.get('/', (_req, res) => res.type('html').send(pageCache ||= page()));
app.get('/admin', (_req, res) => res.redirect('/'));

function page() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Autobumper</title><style>
:root{color-scheme:dark;--bg:#0d0d0d;--panel:#171717;--soft:#212121;--line:#303030;--text:#ececec;--muted:#a5a5a5;--brand:#10a37f;--danger:#ef6461}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at 50% -20%,#20352f 0,transparent 35%),var(--bg);color:var(--text);font:14px Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
button,input{font:inherit}.shell{max-width:1180px;margin:auto;padding:28px 22px 60px}header{display:flex;align-items:center;justify-content:space-between;margin-bottom:34px}.brand{display:flex;gap:12px;align-items:center;font-weight:650;font-size:18px}.mark{display:grid;place-items:center;width:34px;height:34px;background:var(--text);color:#111;border-radius:11px;font-weight:900}.live{color:#8de1c7;font-size:12px}
.hero{margin-bottom:24px}.hero h1{font-size:clamp(28px,5vw,48px);letter-spacing:-.04em;margin:0 0 8px}.hero p{color:var(--muted);margin:0}.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:24px 0}.stat,.card,.panel{background:color-mix(in srgb,var(--panel) 94%,transparent);border:1px solid var(--line);border-radius:16px}.stat{padding:17px}.stat b{display:block;font-size:25px}.stat span,.meta{color:var(--muted);font-size:12px}.toolbar{display:flex;gap:8px;justify-content:space-between;align-items:center;margin:22px 0}.actions{display:flex;gap:8px}
button{border:1px solid var(--line);border-radius:10px;background:var(--soft);color:var(--text);padding:9px 13px;cursor:pointer}button:hover{border-color:#5b5b5b}.primary{background:var(--brand);border-color:var(--brand);color:white}.danger{color:#ff9b99}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px}.card{padding:18px}.cardtop{display:flex;justify-content:space-between;gap:8px}.name{font-weight:650;font-size:16px}.pill{font-size:11px;border-radius:999px;padding:4px 8px;background:#26342f;color:#8de1c7}.pill.wait{background:#332e20;color:#e7c86c}.timer{font-size:27px;font-weight:650;margin:23px 0;font-variant-numeric:tabular-nums}.foot{display:flex;justify-content:space-between;align-items:end;border-top:1px solid var(--line);padding-top:12px}.id{overflow:hidden;text-overflow:ellipsis;max-width:160px}.tiny{padding:5px 8px;font-size:12px}
dialog{background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:18px;width:min(560px,calc(100% - 28px));padding:0}dialog::backdrop{background:#000a;backdrop-filter:blur(4px)}.panel{border:0;padding:24px}.panel h2{margin:0 0 20px}label{display:block;color:var(--muted);font-size:12px;margin:13px 0 6px}input{width:100%;padding:11px 12px;background:#101010;color:var(--text);border:1px solid var(--line);border-radius:10px;outline:none}input:focus{border-color:var(--brand)}.formrow{display:grid;grid-template-columns:1fr 1fr;gap:10px}.modalactions{display:flex;justify-content:flex-end;gap:8px;margin-top:20px}.error{color:#ff9b99;min-height:18px;margin-top:10px}.empty{padding:50px;text-align:center;color:var(--muted)}
@media(max-width:650px){.stats{grid-template-columns:1fr 1fr}.toolbar{align-items:flex-start;flex-direction:column}.formrow{grid-template-columns:1fr}.shell{padding:20px 14px}}@media(prefers-reduced-motion:no-preference){.card{transition:transform .15s,border-color .15s}.card:hover{transform:translateY(-2px);border-color:#4b4b4b}}
</style></head><body><main class="shell"><header><div class="brand"><span class="mark">A</span>Autobumper</div><div class="live" id="live">● Connecting</div></header>
<section class="hero"><h1>Your bump network, at a glance.</h1><p>Reliable scheduling with lightweight, persistent state.</p></section><section class="stats" id="stats"></section>
<div class="toolbar"><h2>Services</h2><div class="actions"><button onclick="refresh()">Refresh</button><button onclick="openLogin()">Settings</button><button class="primary" onclick="openBot()">Add bot</button></div></div><section class="grid" id="grid"><div class="empty">Loading services…</div></section></main>
<dialog id="login"><form class="panel" onsubmit="login(event)"><h2>Admin access</h2><label>Password</label><input id="pass" type="password" autocomplete="current-password" required><div class="error" id="loginerr"></div><div class="modalactions"><button type="button" onclick="login.close()">Cancel</button><button class="primary">Continue</button></div></form></dialog>
<dialog id="bot"><form class="panel" onsubmit="saveBot(event)"><h2 id="btitle">Add bot</h2><input id="bid" type="hidden"><label>Name <span class="meta">(optional — detected from Discord)</span></label><input id="bname" maxlength="60" placeholder="Auto-detect from bot ID"><div class="formrow"><div><label>Bot ID</label><input id="bbotid" inputmode="numeric" required></div><div><label>Slash command</label><input id="bcmd" value="bump" required></div></div><label>Success phrases (comma separated)</label><input id="bsuccess" value="bumped, bump done, successfully bumped"><label>Cooldown phrases (comma separated)</label><input id="bcooldown" value="please wait, try again in, cooldown"><div class="error" id="boterr"></div><div class="modalactions"><button type="button" onclick="bot.close()">Cancel</button><button class="primary">Save bot</button></div></form></dialog>
<dialog id="settings"><form class="panel" onsubmit="saveSettings(event)"><h2>Settings</h2><label>Discord token <span class="meta">(leave blank to keep)</span></label><input id="token" type="password" autocomplete="new-password"><label>Bump channel ID</label><input id="channel" inputmode="numeric"><div class="formrow"><div><label>Delay between bots (seconds)</label><input id="delay" type="number" min="3" max="300"></div><div><label>Round cooldown (minutes)</label><input id="cooldown" type="number" min="1" max="1440"></div></div><label>Grace period (seconds)</label><input id="grace" type="number" min="0" max="300"><label>New admin password <span class="meta">(optional, 8+ chars)</span></label><input id="newpass" type="password" autocomplete="new-password"><div class="error" id="settingerr"></div><div class="modalactions"><button type="button" class="danger" onclick="restart()">Restart worker</button><button type="button" onclick="settings.close()">Cancel</button><button class="primary">Save</button></div></form></dialog>
<script>
let key=sessionStorage.getItem('ab-key')||'',data={services:[]};const qs=id=>document.getElementById(id);const api=async(url,opt={})=>{opt.headers={'Content-Type':'application/json','x-admin-password':key,...opt.headers};opt.signal||=AbortSignal.timeout(8000);const r=await fetch(url,opt);const d=await r.json();if(!r.ok)throw Error(d.error||'Request failed');return d};
const h=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const duration=ms=>{let n=Math.max(0,Math.ceil(ms/1000)),hh=Math.floor(n/3600),mm=Math.floor(n%3600/60),ss=n%60;return hh?hh+'h '+mm+'m':mm?mm+'m '+ss+'s':ss+'s'};
function render(){const a=data.services,r=a.filter(x=>x.ready).length,total=a.reduce((n,x)=>n+x.totalBumps,0);qs('stats').innerHTML=[['Ready',r],['Cooling down',a.length-r],['Services',a.length],['Total bumps',total]].map(x=>'<div class="stat"><b>'+x[1]+'</b><span>'+x[0]+'</span></div>').join('');qs('grid').innerHTML=a.length?a.map(x=>'<article class="card"><div class="cardtop"><div><div class="name">'+h(x.name)+'</div><div class="meta">/'+h(x.command)+'</div></div><span class="pill '+(x.ready?'':'wait')+'">'+(x.lastResult==='error'?'Error':x.ready?'Ready':'Waiting')+'</span></div><div class="timer">'+(x.ready?'Ready to bump':duration(x.msRemaining))+'</div>'+(x.lastError?'<div class="error">'+h(x.lastError)+'</div>':'')+'<div class="foot"><div><div class="meta id">'+h(x.botId)+'</div><div class="meta">'+x.totalBumps+' bumps · '+h(x.lastResult||'No activity')+'</div></div><button class="tiny" data-edit="'+h(x.id)+'">Edit</button></div></article>').join(''):'<div class="empty">No active services.</div>'}
async function refresh(){try{data=await api('/api/status');render();qs('live').textContent='● Online';qs('live').style.color='#8de1c7'}catch(e){qs('live').textContent='● Offline';qs('live').style.color='#ff9b99';qs('grid').innerHTML='<div class="empty">Unable to load services. <button onclick="refresh()">Retry</button></div>'}}setInterval(()=>{for(const s of data.services)s.msRemaining=Math.max(0,s.msRemaining-1000),s.ready=s.msRemaining===0;render()},1000);setInterval(refresh,30000);
function openLogin(){key?loadSettings():qs('login').showModal()}async function login(e){e.preventDefault();key=qs('pass').value;try{await api('/api/login',{method:'POST',body:'{}'});sessionStorage.setItem('ab-key',key);qs('login').close();loadSettings()}catch(e){key='';qs('loginerr').textContent=e.message}}
async function loadSettings(){try{const d=await api('/api/settings');for(const [id,k] of [['channel','BUMP_CHANNEL_ID'],['delay','BETWEEN_BUMPS_DELAY_S'],['cooldown','ROUND_COOLDOWN_MIN'],['grace','COOLDOWN_GRACE_S']])qs(id).value=d.settings[k];qs('settings').showModal()}catch(e){key='';sessionStorage.removeItem('ab-key');openLogin()}}
async function saveSettings(e){e.preventDefault();try{const body={USER_TOKEN:qs('token').value,BUMP_CHANNEL_ID:qs('channel').value,BETWEEN_BUMPS_DELAY_S:qs('delay').value,ROUND_COOLDOWN_MIN:qs('cooldown').value,COOLDOWN_GRACE_S:qs('grace').value,NEW_PASSWORD:qs('newpass').value};await api('/api/settings',{method:'PUT',body:JSON.stringify(body)});if(body.NEW_PASSWORD){key=body.NEW_PASSWORD;sessionStorage.setItem('ab-key',key)}qs('settings').close()}catch(e){qs('settingerr').textContent=e.message}}
function openBot(){if(!key)return openLogin();for(const id of ['bid','bname','bbotid'])qs(id).value='';qs('bcmd').value='bump';qs('bsuccess').value='bumped, bump done, successfully bumped';qs('bcooldown').value='please wait, try again in, cooldown';qs('btitle').textContent='Add bot';qs('bot').showModal()}function editBot(id){if(!key)return openLogin();const x=data.services.find(y=>y.id===id);if(!x)return;qs('bid').value=x.id;qs('bname').value=x.name;qs('bbotid').value=x.botId;qs('bcmd').value=x.command;qs('bsuccess').value=(x.successPatterns||[]).join(', ');qs('bcooldown').value=(x.cooldownPatterns||[]).join(', ');qs('btitle').textContent='Edit '+x.name;qs('bot').showModal()}
async function saveBot(e){e.preventDefault();const id=qs('bid').value,body={name:qs('bname').value,botId:qs('bbotid').value,command:qs('bcmd').value,successPatterns:qs('bsuccess').value.split(','),cooldownPatterns:qs('bcooldown').value.split(',')};try{await api(id?'/api/bots/'+encodeURIComponent(id):'/api/bots',{method:id?'PUT':'POST',body:JSON.stringify(body)});qs('bot').close();await refresh()}catch(e){qs('boterr').textContent=e.message}}
async function removeCurrent(){const id=qs('bid').value;if(id&&confirm('Remove this bot?')){await api('/api/bots/'+encodeURIComponent(id),{method:'DELETE'});qs('bot').close();refresh()}}async function restart(){try{await api('/api/restart',{method:'POST',body:'{}'});qs('settings').close()}catch(e){qs('settingerr').textContent=e.message}}qs('grid').addEventListener('click',e=>{const button=e.target.closest('[data-edit]');if(button)editBot(button.dataset.edit)});qs('bot').querySelector('.modalactions').insertAdjacentHTML('afterbegin','<button type="button" class="danger" onclick="removeCurrent()">Remove</button>');refresh();
</script></body></html>`;
}

function start(callback, botResolver) {
  restartFn = callback;
  resolveBotFn = botResolver;
  if (server) return server;
  const port = Number.parseInt(process.env.PORT || '3000', 10);
  server = app.listen(port, '0.0.0.0', () => console.log(`[Dashboard] http://0.0.0.0:${port}`));
  return server;
}
module.exports = { app, start };
