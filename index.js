'use strict';

require('dotenv').config();

const { Client }             = require('discord.js-selfbot-v13');
const settings               = require('./src/settings');
const bumpManager            = require('./src/bumpManager');
const responseDetector       = require('./src/responseDetector');
const { buildStatusMessage } = require('./src/statusDisplay');
const { getAllServices }      = require('./config');
const dashboard              = require('./dashboard/server');

// ── utility ───────────────────────────────────────────────────────────────────

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function ts() { return new Date().toLocaleTimeString('en-GB', { hour12: false }); }

// ── Discord client ────────────────────────────────────────────────────────────

let client      = null;
let loopRunning = false;

// ── wait for a specific bot's reply ──────────────────────────────────────────

function waitForBotReply(channel, botId, timeoutMs) {
  return new Promise(resolve => {
    let done = false;

    const finish = val => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      client.removeListener('messageCreate', onMsg);
      client.removeListener('messageUpdate', onEdit);
      resolve(val);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);

    function tryDetect(msg) {
      if (msg.channelId !== channel.id) return;
      if (msg.author?.id !== botId)      return;
      const hit = responseDetector.detect(msg);
      if (!hit || hit.result === 'unknown') return;
      finish(hit);
    }

    function onMsg(m)     { tryDetect(m); }
    function onEdit(_, m) { if (m) tryDetect(m); }

    client.on('messageCreate', onMsg);
    client.on('messageUpdate', onEdit);
  });
}

// ── bump one service ──────────────────────────────────────────────────────────

async function bumpOne(channel, svc, idx, total) {
  if (!bumpManager.isReady(svc.id)) {
    const mins = Math.round(bumpManager.msUntilReady(svc.id) / 60_000);
    console.log(`[Round] [${idx}/${total}] ${svc.name} ⏭ skipping (${mins}m remaining)`);
    return;
  }

  console.log(`[Round] [${idx}/${total}] ${svc.name} — sending /bump…`);

  try {
    await channel.sendSlash(svc.botId, svc.command);
  } catch (err) {
    // Bot not in server or slash command unavailable — log but DON'T record a
    // timestamp so it retries next round instead of being locked out for 2h.
    console.error(`[Round] [${svc.name}] ❌ ${err.message}`);
    return;
  }

  console.log(`[Round] [${svc.name}] slash sent — waiting for reply…`);
  const hit = await waitForBotReply(channel, svc.botId, 12_000);

  if (!hit) {
    // No reply but slash was sent — record provisional success
    console.log(`[Round] [${svc.name}] ⚠ no reply in 12s — recording provisional success`);
    bumpManager.recordSuccess(svc.id);
    return;
  }

  if (hit.result === 'success') {
    bumpManager.recordSuccess(svc.id);
    console.log(`[Round] [${svc.name}] ✅ confirmed success`);
  } else if (hit.result === 'cooldown') {
    bumpManager.recordCooldown(svc.id, hit.remainingMs);
    const mins = hit.remainingMs ? Math.round(hit.remainingMs / 60_000) : '?';
    console.log(`[Round] [${svc.name}] ⏳ cooldown (~${mins}m)`);
  }
}

// ── full bump round ───────────────────────────────────────────────────────────

async function runBumpRound(channel) {
  const active = getAllServices().filter(s => s.botId);
  const due    = active.filter(s => bumpManager.isReady(s.id));

  console.log(`\n[Round] ▶  ${ts()} — ${due.length}/${active.length} due`);

  if (due.length === 0) {
    console.log('[Round]    Nothing due — sleeping until next service is ready.');
    return;
  }

  for (let i = 0; i < active.length; i++) {
    const svc = active[i];
    if (!bumpManager.isReady(svc.id)) continue;
    await bumpOne(channel, svc, i + 1, active.length);
    const moreReady = active.slice(i + 1).filter(s => bumpManager.isReady(s.id));
    if (moreReady.length > 0) {
      await sleep((settings.load().BETWEEN_BUMPS_DELAY_S || 8) * 1000);
    }
  }

  console.log(`[Round] ✔  Complete at ${ts()}`);
}

// ── main loop ─────────────────────────────────────────────────────────────────

async function mainLoop(channel) {
  loopRunning = true;
  while (loopRunning) {
    await runBumpRound(channel);

    const cfg    = settings.load();
    const minMs  = getAllServices()
      .filter(s => s.botId)
      .reduce((min, svc) => Math.min(min, bumpManager.msUntilReady(svc.id)), Infinity);

    const maxWait = (cfg.ROUND_COOLDOWN_MIN || 120) * 60_000 + (cfg.COOLDOWN_GRACE_S || 15) * 1000;
    const waitMs  = Math.min(Math.max(minMs === Infinity ? maxWait : minMs, 30_000), maxWait);
    const nextAt  = new Date(Date.now() + waitMs).toLocaleTimeString('en-GB', { hour12: false });

    console.log(`[Loop]  Sleeping ${Math.round(waitMs / 60_000)}m ${Math.round((waitMs % 60_000) / 1000)}s — next check ${nextAt}\n`);
    await sleep(waitMs);
  }
}

// ── start / restart ───────────────────────────────────────────────────────────

async function startBot() {
  if (client) {
    loopRunning = false;
    try { client.destroy(); } catch (_) {}
    await sleep(1500);
  }

  const cfg = settings.load();

  if (!cfg.USER_TOKEN) {
    console.error('[Bot] USER_TOKEN not set — configure at /admin');
    return;
  }
  if (!cfg.BUMP_CHANNEL_ID) {
    console.error('[Bot] BUMP_CHANNEL_ID not set — configure at /admin');
    return;
  }

  client = new Client({ checkUpdate: false });

  client.on('messageCreate', message => {
    if (!client.user) return;
    if (message.channelId !== cfg.BUMP_CHANNEL_ID) return;
    if (message.author.id !== client.user.id) return;
    if (message.content.trim().toLowerCase() !== '!bumpstatus') return;
    message.delete().catch(() => {});
    message.channel.send(buildStatusMessage()).catch(() => {});
  });

  client.on('ready', async () => {
    console.log(`[Bot] Logged in as ${client.user.tag}`);
    console.log(`[Bot] Channel: ${cfg.BUMP_CHANNEL_ID}`);
    console.log(`[Bot] Services: ${getAllServices().map(s => s.name).join(', ')}`);

    let channel;
    try {
      channel = await client.channels.fetch(cfg.BUMP_CHANNEL_ID);
    } catch (err) {
      console.error(`[Bot] Cannot fetch channel: ${err.message}`);
      return;
    }

    mainLoop(channel).catch(err => console.error('[Loop] Fatal:', err.message));
  });

  client.on('error', err => console.error('[Bot] Error:', err.message));

  try {
    await client.login(cfg.USER_TOKEN);
  } catch (err) {
    console.error('[Bot] Login failed:', err.message);
  }
}

// ── shutdown ──────────────────────────────────────────────────────────────────

process.on('SIGINT',  () => { loopRunning = false; if (client) client.destroy(); process.exit(0); });
process.on('SIGTERM', () => { loopRunning = false; if (client) client.destroy(); process.exit(0); });

// ── boot ──────────────────────────────────────────────────────────────────────

dashboard.start(startBot);
startBot();
