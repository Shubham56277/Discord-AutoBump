'use strict';

/**
 * dashboard/server.js
 *
 * Routes:
 *   GET  /            Live monitoring dashboard (auto-refreshes every 10s)
 *   GET  /admin       Admin login page
 *   POST /admin       Login OR save settings (distinguished by _loginOnly field)
 *   GET  /api/status  JSON snapshot of all services
 *   POST /api/restart Soft-restart the Discord client
 */

const express     = require('express');
const settings    = require('../src/settings');
const bumpManager = require('../src/bumpManager');

const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// ── restart callback (registered by index.js) ─────────────────────────────────

let _restartFn = null;
function registerRestartCallback(fn) { _restartFn = fn; }

// ── helpers ───────────────────────────────────────────────────────────────────

function fmtDuration(ms) {
  if (ms <= 0) return '0s';
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1_000);
  const p = [];
  if (h) p.push(h + 'h');
  if (m) p.push(m + 'm');
  if (s || !p.length) p.push(s + 's');
  return p.join(' ');
}

function fmtAgo(ts) {
  if (!ts) return 'never';
  const diff = Date.now() - new Date(ts).getTime();
  const h = Math.floor(diff / 3_600_000);
  const m = Math.floor((diff % 3_600_000) / 60_000);
  const s = Math.floor((diff % 60_000) / 1_000);
  if (h > 0) return h + 'h ' + m + 'm ago';
  if (m > 0) return m + 'm ' + s + 's ago';
  return s + 's ago';
}

// HTML-escape helper (prevents XSS in template values)
const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ── GET /api/status ───────────────────────────────────────────────────────────

app.get('/api/status', (_req, res) => {
  const rows = bumpManager.getStatusAll();
  res.json({
    updatedAt: new Date().toISOString(),
    services: rows.map(r => ({
      id:          r.service.id,
      name:        r.service.name,
      ready:       r.ready,
      msRemaining: r.msRemaining,
      timerLabel:  r.ready ? 'READY' : fmtDuration(r.msRemaining),
      totalBumps:  r.state.totalBumps ?? 0,
      lastBumpAt:  r.state.lastBumpAt,
      lastAgo:     fmtAgo(r.state.lastBumpAt),
      lastResult:  r.state.lastResult,
    })),
  });
});

// ── POST /api/restart ─────────────────────────────────────────────────────────

app.post('/api/restart', (req, res) => {
  const cfg = settings.load();
  if (req.body.password !== cfg.ADMIN_PASSWORD) {
    return res.status(403).json({ error: 'Wrong password' });
  }
  res.json({ ok: true });
  if (_restartFn) setTimeout(_restartFn, 300);
});

// ── GET /api/bots — full list (static + extras) ───────────────────────────────

app.get('/api/bots', (req, res) => {
  const cfg    = settings.load();
  const pass   = req.query.password || '';
  if (pass !== cfg.ADMIN_PASSWORD) return res.status(403).json({ error: 'Unauthorized' });

  const { getAllServices, STATIC_SERVICES } = require('../config');
  const staticIds = new Set(STATIC_SERVICES.map(s => s.botId));
  const all = getAllServices().map(s => ({
    id:       s.id,
    name:     s.name,
    botId:    s.botId,
    command:  s.command,
    isExtra:  !staticIds.has(s.botId),
  }));
  res.json({ bots: all });
});

// ── POST /api/bots/add ────────────────────────────────────────────────────────

app.post('/api/bots/add', async (req, res) => {
  const cfg  = settings.load();
  if (req.body.password !== cfg.ADMIN_PASSWORD) {
    return res.status(403).json({ error: 'Wrong password' });
  }

  const rawId = (req.body.botId || '').trim();

  // Validate: Discord snowflake is 17-19 digits
  if (!/^\d{17,19}$/.test(rawId)) {
    return res.status(400).json({ error: 'Invalid bot ID — must be a 17–19 digit Discord snowflake.' });
  }

  // Check not already in the list
  const { getAllServices } = require('../config');
  if (getAllServices().some(s => s.botId === rawId)) {
    return res.status(400).json({ error: 'That bot ID is already in the list.' });
  }

  // Resolve bot username from Discord API
  let botName = 'Bot ' + rawId;
  try {
    const https = require('https');
    botName = await new Promise((resolve, reject) => {
      const opts = {
        hostname: 'discord.com',
        path: '/api/v10/users/' + rawId,
        headers: { Authorization: 'Bot ' + (cfg.BOT_TOKEN || '') },
        timeout: 6000,
      };
      // Try with user token (selfbot style)
      const tokenOpts = {
        hostname: 'discord.com',
        path: '/api/v10/users/' + rawId,
        headers: { Authorization: cfg.USER_TOKEN || '' },
        timeout: 6000,
      };
      const req2 = https.get(tokenOpts, r => {
        let body = '';
        r.on('data', c => body += c);
        r.on('end', () => {
          try {
            const d = JSON.parse(body);
            if (d.username) resolve(d.username);
            else resolve('Bot ' + rawId);
          } catch { resolve('Bot ' + rawId); }
        });
      });
      req2.on('error', () => resolve('Bot ' + rawId));
      req2.on('timeout', () => { req2.destroy(); resolve('Bot ' + rawId); });
    });
  } catch (_) { /* use default name */ }

  // Build new service entry with generic patterns
  const newSvc = {
    id:              'extra_' + rawId,
    name:            botName,
    botId:           rawId,
    command:         'bump',
    successPatterns: ['bumped', 'successfully bumped', 'bump done', 'server has been bumped'],
    cooldownPatterns:['please wait', 'try again in', 'cooldown', 'you need to wait'],
    isExtra:         true,
  };

  const extras = Array.isArray(cfg.EXTRA_SERVICES) ? cfg.EXTRA_SERVICES : [];
  extras.push(newSvc);
  settings.save({ EXTRA_SERVICES: extras });

  console.log(`[Dashboard] Added extra bot: ${botName} (${rawId})`);
  res.json({ ok: true, bot: { id: newSvc.id, name: botName, botId: rawId } });
});

// ── POST /api/bots/remove ─────────────────────────────────────────────────────

app.post('/api/bots/remove', (req, res) => {
  const cfg = settings.load();
  if (req.body.password !== cfg.ADMIN_PASSWORD) {
    return res.status(403).json({ error: 'Wrong password' });
  }

  const botId = (req.body.botId || '').trim();
  const { STATIC_SERVICES } = require('../config');

  // Cannot remove built-in bots
  if (STATIC_SERVICES.some(s => s.botId === botId)) {
    return res.status(400).json({ error: 'Cannot remove a built-in bot.' });
  }

  const extras  = Array.isArray(cfg.EXTRA_SERVICES) ? cfg.EXTRA_SERVICES : [];
  const updated = extras.filter(s => s.botId !== botId);
  settings.save({ EXTRA_SERVICES: updated });

  console.log(`[Dashboard] Removed extra bot: ${botId}`);
  res.json({ ok: true });
});



app.get('/', (_req, res) => res.send(monitoringHtml()));

// ── GET /admin ────────────────────────────────────────────────────────────────

app.get('/admin', (_req, res) => res.send(loginHtml(null)));

// ── POST /admin ───────────────────────────────────────────────────────────────

app.post('/admin', (req, res) => {
  const cfg  = settings.load();
  const pass = (req.body.password || '').trim();

  // Wrong password — always show login page with error
  if (pass !== cfg.ADMIN_PASSWORD) {
    return res.send(loginHtml('Wrong password.'));
  }

  // Login-only: just show the settings form
  if (req.body._loginOnly) {
    return res.send(adminHtml(settings.load(), null, null));
  }

  // Save settings
  const newCfg = settings.save({
    USER_TOKEN:            (req.body.USER_TOKEN            || '').trim(),
    BUMP_CHANNEL_ID:       (req.body.BUMP_CHANNEL_ID       || '').trim(),
    BETWEEN_BUMPS_DELAY_S: Math.max(3,  parseInt(req.body.BETWEEN_BUMPS_DELAY_S || '8',   10)),
    ROUND_COOLDOWN_MIN:    Math.max(30, parseInt(req.body.ROUND_COOLDOWN_MIN    || '120', 10)),
    COOLDOWN_GRACE_S:      Math.max(0,  parseInt(req.body.COOLDOWN_GRACE_S      || '15',  10)),
    DEBUG:                 req.body.DEBUG === 'on',
  });

  if (req.body.NEW_PASSWORD && req.body.NEW_PASSWORD.trim().length >= 4) {
    settings.save({ ADMIN_PASSWORD: req.body.NEW_PASSWORD.trim() });
  }

  return res.send(adminHtml(settings.load(), null, '✅ Settings saved — changes take effect on the next round.'));
});

// ── HTML: login page ──────────────────────────────────────────────────────────

function loginHtml(errorMsg) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Admin — AutoBump</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{background:#0d1117;color:#e6edf3;font-family:'Segoe UI',system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh}
.box{background:#161b22;border:1px solid #30363d;border-radius:12px;padding:32px;width:340px}
h2{color:#58a6ff;margin-bottom:24px;text-align:center;font-size:1.1rem}
label{display:block;font-size:.8rem;color:#8b949e;margin-bottom:4px}
input{width:100%;background:#0d1117;border:1px solid #30363d;color:#e6edf3;padding:9px 12px;border-radius:6px;font-size:.9rem;margin-bottom:16px}
input:focus{outline:none;border-color:#58a6ff}
button{width:100%;background:#238636;color:#fff;border:none;padding:10px;border-radius:6px;cursor:pointer;font-size:.95rem;font-weight:600}
button:hover{background:#2ea043}
.err{background:#4a1f1f;color:#f85149;border:1px solid #da3633;padding:8px 12px;border-radius:6px;font-size:.82rem;margin-bottom:14px;text-align:center}
a{color:#58a6ff;font-size:.8rem;display:block;text-align:center;margin-top:14px;text-decoration:none}
</style>
</head>
<body>
<div class="box">
  <h2>🔐 Admin Login</h2>
  ${errorMsg ? `<div class="err">${esc(errorMsg)}</div>` : ''}
  <form method="POST" action="/admin">
    <label>Password</label>
    <input type="password" name="password" required autofocus>
    <input type="hidden" name="_loginOnly" value="1">
    <button type="submit">Log In</button>
  </form>
  <a href="/">← Back to Dashboard</a>
</div>
</body>
</html>`;
}

// ── HTML: admin settings page ─────────────────────────────────────────────────

function adminHtml(cfg, errorMsg, successMsg) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Admin — AutoBump</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{background:#0d1117;color:#e6edf3;font-family:'Segoe UI',system-ui,sans-serif}
header{background:#161b22;border-bottom:1px solid #30363d;padding:16px 24px;display:flex;align-items:center;justify-content:space-between}
header h1{font-size:1.2rem;font-weight:700;color:#58a6ff}
a.back{color:#8b949e;font-size:.85rem;text-decoration:none}
a.back:hover{color:#e6edf3}
.container{max-width:680px;margin:0 auto;padding:28px}
.section{background:#161b22;border:1px solid #30363d;border-radius:10px;padding:24px;margin-bottom:20px}
.section h2{font-size:.95rem;font-weight:600;color:#58a6ff;margin-bottom:16px;padding-bottom:8px;border-bottom:1px solid #30363d}
.field{margin-bottom:16px}
label{display:block;font-size:.8rem;color:#8b949e;margin-bottom:5px;font-weight:500}
.hint{font-size:.72rem;color:#484f58;margin-top:3px}
input[type=text],input[type=password],input[type=number]{width:100%;background:#0d1117;border:1px solid #30363d;color:#e6edf3;padding:9px 12px;border-radius:6px;font-size:.9rem}
input:focus{outline:none;border-color:#58a6ff}
.token-wrap{position:relative}
.token-wrap input{padding-right:72px}
.show-btn{position:absolute;right:8px;top:50%;transform:translateY(-50%);background:#21262d;border:1px solid #30363d;color:#8b949e;padding:3px 8px;border-radius:4px;cursor:pointer;font-size:.75rem}
.row3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px}
.check-row{display:flex;align-items:center;gap:10px}
input[type=checkbox]{width:16px;height:16px;cursor:pointer;accent-color:#58a6ff}
.actions{display:flex;gap:12px}
button.save{flex:1;background:#238636;color:#fff;border:none;padding:11px;border-radius:6px;cursor:pointer;font-size:.95rem;font-weight:600}
button.save:hover{background:#2ea043}
button.restart{background:#21262d;border:1px solid #30363d;color:#e6edf3;padding:11px 18px;border-radius:6px;cursor:pointer;font-size:.9rem}
button.restart:hover{border-color:#58a6ff;color:#58a6ff}
.msg{padding:10px 14px;border-radius:6px;margin-bottom:18px;font-size:.88rem}
.msg.ok{background:#1f4a26;color:#3fb950;border:1px solid #238636}
.msg.err{background:#4a1f1f;color:#f85149;border:1px solid #da3633}
</style>
</head>
<body>
<header>
  <h1>⚙ Admin Settings</h1>
  <a class="back" href="/">← Dashboard</a>
</header>
<div class="container">
  ${successMsg ? `<div class="msg ok">${esc(successMsg)}</div>` : ''}
  ${errorMsg   ? `<div class="msg err">${esc(errorMsg)}</div>`  : ''}

  <form method="POST" action="/admin">
    <input type="hidden" name="password" value="${esc(cfg.ADMIN_PASSWORD)}">

    <div class="section">
      <h2>🤖 Discord Connection</h2>
      <div class="field">
        <label>User Token</label>
        <div class="token-wrap">
          <input type="password" id="tkn" name="USER_TOKEN" value="${esc(cfg.USER_TOKEN)}" autocomplete="off" spellcheck="false">
          <button type="button" class="show-btn" onclick="
            var i=document.getElementById('tkn');
            i.type=i.type==='password'?'text':'password';
            this.textContent=i.type==='password'?'Show':'Hide';
          ">Show</button>
        </div>
        <div class="hint">Your Discord account token. Never share this.</div>
      </div>
      <div class="field">
        <label>Bump Channel ID</label>
        <input type="text" name="BUMP_CHANNEL_ID" value="${esc(cfg.BUMP_CHANNEL_ID)}" placeholder="e.g. 123456789012345678">
        <div class="hint">The single channel where all bump bots are present.</div>
      </div>
    </div>

    <div class="section">
      <h2>⏱ Timing</h2>
      <div class="row3">
        <div class="field">
          <label>Delay Between Bumps (s)</label>
          <input type="number" name="BETWEEN_BUMPS_DELAY_S" value="${esc(cfg.BETWEEN_BUMPS_DELAY_S)}" min="3" max="60">
          <div class="hint">Pause between each bot in a round.</div>
        </div>
        <div class="field">
          <label>Round Cooldown (min)</label>
          <input type="number" name="ROUND_COOLDOWN_MIN" value="${esc(cfg.ROUND_COOLDOWN_MIN)}" min="30" max="1440">
          <div class="hint">Wait after all bots are bumped.</div>
        </div>
        <div class="field">
          <label>Grace Buffer (s)</label>
          <input type="number" name="COOLDOWN_GRACE_S" value="${esc(cfg.COOLDOWN_GRACE_S)}" min="0" max="120">
          <div class="hint">Extra buffer added to cooldowns.</div>
        </div>
      </div>
      <div class="field">
        <div class="check-row">
          <input type="checkbox" id="dbg" name="DEBUG" ${cfg.DEBUG ? 'checked' : ''}>
          <label for="dbg" style="margin:0;cursor:pointer">Enable verbose debug logging</label>
        </div>
      </div>
    </div>

    <div class="section">
      <h2>🔑 Change Password</h2>
      <div class="field">
        <label>New Password (leave blank to keep current)</label>
        <input type="password" name="NEW_PASSWORD" placeholder="Minimum 4 characters" autocomplete="new-password">
      </div>
    </div>

    <div class="actions">
      <button type="submit" class="save">💾 Save Settings</button>
      <button type="button" class="restart" onclick="restartBot()">🔄 Restart Bot</button>
    </div>
  </form>

  <!-- ── Add Bot section (outside main form, uses fetch API) ── -->
  <div class="section" id="botsSection">
    <h2>➕ Manage Bump Bots</h2>
    <div class="field">
      <label>Bot ID to add</label>
      <div style="display:flex;gap:8px">
        <input type="text" id="newBotId" placeholder="e.g. 302050872383242240" style="flex:1;margin:0">
        <button type="button" class="save" style="flex:0 0 auto;padding:9px 18px;font-size:.88rem" onclick="addBot()">Add</button>
      </div>
      <div class="hint">Right-click the bot in Discord → Copy User ID. The name is resolved automatically.</div>
    </div>
    <div id="botMsg" style="display:none;padding:8px 12px;border-radius:6px;font-size:.82rem;margin-bottom:12px"></div>
    <div id="botList" style="margin-top:4px"></div>
  </div>
</div>
<script>
const PASS = document.querySelector('input[name=password]').value;

async function restartBot() {
  try {
    const r = await fetch('/api/restart', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ password: PASS }),
    });
    const d = await r.json();
    alert(d.ok ? 'Bot is restarting…' : 'Error: ' + d.error);
  } catch(e) { alert('Request failed: ' + e.message); }
}

function showBotMsg(msg, ok) {
  const el = document.getElementById('botMsg');
  el.textContent = msg;
  el.style.display = 'block';
  el.style.background  = ok ? '#1f4a26' : '#4a1f1f';
  el.style.color       = ok ? '#3fb950' : '#f85149';
  el.style.border      = ok ? '1px solid #238636' : '1px solid #da3633';
  setTimeout(() => el.style.display = 'none', 4000);
}

async function loadBots() {
  try {
    const r = await fetch('/api/bots?password=' + encodeURIComponent(PASS));
    const d = await r.json();
    if (!d.bots) return;
    const html = d.bots.map(b => {
      const removable = b.isExtra
        ? '<button onclick="removeBot(\'' + b.botId + '\')" style="background:#4a1f1f;border:1px solid #da3633;color:#f85149;padding:3px 10px;border-radius:4px;cursor:pointer;font-size:.75rem">Remove</button>'
        : '<span style="font-size:.72rem;color:#484f58">built-in</span>';
      return '<div style="display:flex;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid #21262d">' +
        '<div>' +
          '<span style="font-weight:600;font-size:.9rem">' + b.name + '</span>' +
          '<span style="font-size:.72rem;color:#484f58;margin-left:8px">' + b.botId + '</span>' +
        '</div>' +
        removable +
        '</div>';
    }).join('');
    document.getElementById('botList').innerHTML = html || '<span style="color:#484f58;font-size:.8rem">No bots</span>';
  } catch(e) { console.warn('loadBots failed', e); }
}

async function addBot() {
  const id = document.getElementById('newBotId').value.trim();
  if (!id) return showBotMsg('Enter a bot ID first.', false);
  try {
    const r = await fetch('/api/bots/add', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ password: PASS, botId: id }),
    });
    const d = await r.json();
    if (d.ok) {
      showBotMsg('✅ Added ' + d.bot.name + ' (' + d.bot.botId + ')', true);
      document.getElementById('newBotId').value = '';
      loadBots();
    } else {
      showBotMsg('❌ ' + d.error, false);
    }
  } catch(e) { showBotMsg('Request failed: ' + e.message, false); }
}

async function removeBot(botId) {
  if (!confirm('Remove bot ' + botId + '?')) return;
  try {
    const r = await fetch('/api/bots/remove', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ password: PASS, botId }),
    });
    const d = await r.json();
    if (d.ok) { showBotMsg('Removed.', true); loadBots(); }
    else       showBotMsg('❌ ' + d.error, false);
  } catch(e) { showBotMsg('Request failed: ' + e.message, false); }
}

loadBots();
</script>
</body>
</html>`;
}

// ── HTML: monitoring page ─────────────────────────────────────────────────────

function monitoringHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AutoBump Dashboard</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{background:#0d1117;color:#e6edf3;font-family:'Segoe UI',system-ui,sans-serif;min-height:100vh}
header{background:#161b22;border-bottom:1px solid #30363d;padding:16px 24px;display:flex;align-items:center;justify-content:space-between}
header h1{font-size:1.3rem;font-weight:700;color:#58a6ff}
.admin-btn{background:#21262d;border:1px solid #30363d;color:#8b949e;padding:6px 14px;border-radius:6px;text-decoration:none;font-size:.8rem}
.admin-btn:hover{color:#e6edf3;border-color:#8b949e}
.container{max-width:1020px;margin:0 auto;padding:24px}
.refresh-bar{height:3px;background:#21262d;border-radius:2px;overflow:hidden;margin-bottom:20px}
.refresh-fill{height:100%;background:#58a6ff;width:100%}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:24px}
.stat{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:16px;text-align:center}
.stat .n{font-size:2rem;font-weight:700;color:#58a6ff}
.stat .l{font-size:.72rem;color:#8b949e;margin-top:4px;text-transform:uppercase;letter-spacing:.05em}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:12px}
.card{background:#161b22;border:1px solid #30363d;border-radius:10px;padding:16px}
.card.ready{border-color:#238636}
.card.waiting{border-color:#da3633}
.card-top{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px}
.card-name{font-weight:600;font-size:.95rem}
.badge{font-size:.68rem;font-weight:700;padding:3px 9px;border-radius:20px}
.badge.ready{background:#1a3d22;color:#3fb950}
.badge.waiting{background:#3d1a1a;color:#f85149}
.countdown{font-size:1.6rem;font-weight:700;color:#f0883e;font-variant-numeric:tabular-nums;min-height:2.2rem;line-height:1}
.card-foot{display:flex;justify-content:space-between;margin-top:10px;font-size:.72rem;color:#8b949e}
.dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:4px;vertical-align:middle}
.dot.success{background:#3fb950}
.dot.cooldown{background:#f0883e}
.dot.skipped,.dot.null{background:#484f58}
.footer{font-size:.72rem;color:#484f58;text-align:right;margin-top:12px}
</style>
</head>
<body>
<header>
  <h1>⚡ AutoBump Dashboard</h1>
  <a class="admin-btn" href="/admin">⚙ Admin</a>
</header>
<div class="container">
  <div class="refresh-bar"><div class="refresh-fill" id="rfill"></div></div>
  <div class="stats" id="stats"></div>
  <div class="grid"  id="grid"></div>
  <div class="footer" id="footer"></div>
</div>
<script>
const TICK = 10000;
let remaining = TICK;
let rfill = document.getElementById('rfill');
let interval;

function fmtMs(ms) {
  if (ms <= 0) return '0s';
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const p = [];
  if (h) p.push(h + 'h');
  if (m) p.push(m + 'm');
  if (s || !p.length) p.push(s + 's');
  return p.join(' ');
}

function startBar() {
  clearInterval(interval);
  remaining = TICK;
  interval = setInterval(() => {
    remaining -= 100;
    rfill.style.width = Math.max(0, remaining / TICK * 100) + '%';
    if (remaining <= 0) clearInterval(interval);
  }, 100);
}

async function refresh() {
  startBar();
  try {
    const res  = await fetch('/api/status');
    const data = await res.json();
    render(data);
  } catch(e) { console.warn('Refresh failed:', e.message); }
}

function render(data) {
  const svcs    = data.services;
  const ready   = svcs.filter(s => s.ready).length;
  const waiting = svcs.length - ready;
  const total   = svcs.reduce((a, s) => a + s.totalBumps, 0);

  document.getElementById('stats').innerHTML =
    '<div class="stat"><div class="n">' + ready   + '</div><div class="l">Ready</div></div>' +
    '<div class="stat"><div class="n">' + waiting + '</div><div class="l">Waiting</div></div>' +
    '<div class="stat"><div class="n">' + svcs.length + '</div><div class="l">Services</div></div>' +
    '<div class="stat"><div class="n">' + total   + '</div><div class="l">Total Bumps</div></div>';

  document.getElementById('grid').innerHTML = svcs.map(s => {
    const cls  = s.ready ? 'ready' : 'waiting';
    const dot  = s.lastResult || 'null';
    const badge = s.ready
      ? '<span class="badge ready">🟢 READY</span>'
      : '<span class="badge waiting">🔴 WAITING</span>';
    return '<div class="card ' + cls + '">' +
      '<div class="card-top"><span class="card-name">' + s.name + '</span>' + badge + '</div>' +
      '<div class="countdown">' + (s.ready ? '—' : fmtMs(s.msRemaining)) + '</div>' +
      '<div class="card-foot">' +
        '<span><span class="dot ' + dot + '"></span>' + (s.lastResult || 'no data') + '</span>' +
        '<span>' + s.totalBumps + ' bumps</span>' +
        '<span>' + s.lastAgo + '</span>' +
      '</div></div>';
  }).join('');

  document.getElementById('footer').textContent =
    'Updated ' + new Date(data.updatedAt).toLocaleTimeString();
}

refresh();
setInterval(refresh, TICK);
</script>
</body>
</html>`;
}

// ── start server ──────────────────────────────────────────────────────────────

function start(restartCallback) {
  if (restartCallback) registerRestartCallback(restartCallback);
  // Wispbyte injects $PORT; fall through to .env / default
  const port = parseInt(process.env.PORT || '3000', 10);
  app.listen(port, '0.0.0.0', () => {
    console.log('[Dashboard] http://0.0.0.0:' + port);
    console.log('[Dashboard] Admin: http://0.0.0.0:' + port + '/admin');
  });
}

module.exports = { app, start };
