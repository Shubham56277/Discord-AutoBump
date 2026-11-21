'use strict';

require('dotenv').config();

const { Client }         = require('discord.js-selfbot-v13');
const settings           = require('./src/settings');
const bumpManager        = require('./src/bumpManager');
const responseDetector   = require('./src/responseDetector');
const { buildStatusMessage } = require('./src/statusDisplay');
const { getAllServices } = require('./config');
const dashboard          = require('./dashboard/server');

// ── utility ───────────────────────────────────────────────────────────────────

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function ts() { return new Date().toLocaleTimeString('en-GB', { hour12: false }); }

// ── Discord client ────────────────────────────────────────────────────────────

let client   = null;
let loopRunning = false;

function createClient() {
  return new Client({ checkUpdate: false });
}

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

    function tryDetect(message) {
      if (message.channelId !== channel.id)   return;
      if (message.author?.id !== botId)        return;
      const hit = responseDetector.detect(message);
      if (!hit || hit.result === 'unknown')    return;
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
  // Guard: skip if still on cooldown (protects against restart re-bumping)
  if (!bumpManager.isReady(svc.id)) {
    const mins = Math.round(bumpManager.msUntilReady(svc.id) / 60_000);
    console.log(`[Round] [${idx}/${total}] ${svc.name} — ⏭ skipping (${mins}m remaining)`);
    return;
  }

  console.log(`[Round] [${idx}/${total}] ${svc.name} — sending /bump…`);

  try {
    await channel.sendSlash(svc.botId, svc.command);
  } catch (err) {
    console.error(`[Round] [${svc.name}] ❌ sendSlash failed: ${err.message}`);
    bumpManager.recordSkipped(svc.id);
    return;
  }

  console.log(`[Round] [${svc.name}] slash sent — waiting for reply…`);

  const hit = await waitForBotReply(channel, svc.botId, 12_000);

  if (!hit) {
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
    console.log(`[Round] [${svc.name}] ⏳ on cooldown (~${mins}m)`);
  }
}

// ── full bump round ───────────────────────────────────────────────────────────

async function runBumpRound(channel) {
  const active  = getAllServices().filter(s => s.botId);
  const skipped = getAllServices().filter(s => !s.botId);

  // Count how many are actually due right now
  const due = active.filter(s => bumpManager.isReady(s.id));

  console.log(`\n[Round] ▶  Starting at ${ts()} — ${due.length}/${active.length} due, ${skipped.length} skipped`);
  for (const svc of skipped) bumpManager.recordSkipped(svc.id);

  if (due.length === 0) {
    console.log(`[Round]    Nothing due — will sleep until next service is ready.`);
    return;
  }

  for (let i = 0; i < active.length; i++) {
    const svc = active[i];
    if (!bumpManager.isReady(svc.id)) continue; // already logged inside bumpOne

    await bumpOne(channel, svc, i + 1, active.length);

    // Only delay if there is another ready service coming after this one
    const remaining = active.slice(i + 1).filter(s => bumpManager.isReady(s.id));
    if (remaining.length > 0) {
      const delay = (settings.load().BETWEEN_BUMPS_DELAY_S || 8) * 1000;
      await sleep(delay);
    }
  }

  console.log(`[Round] ✔  Round complete at ${ts()}`);
}

// ── main bump loop ────────────────────────────────────────────────────────────

async function mainLoop(channel) {
  loopRunning = true;
  while (loopRunning) {
    await runBumpRound(channel);

    // Sleep until the soonest service becomes ready, not a fixed 2 hours.
    // This means after a restart mid-cooldown we wake exactly when the first
    // service is due rather than waiting another full 2 hours.
    const cfg = settings.load();
    const minMs = getAllServices()
      .filter(s => s.botId)
      .reduce((min, svc) => {
        const ms = bumpManager.msUntilReady(svc.id);
        return ms < min ? ms : min;
      }, Infinity);

    // Clamp: at least 30s (avoid tight loop), at most configured cooldown
    const maxWait = (cfg.ROUND_COOLDOWN_MIN || 120) * 60_000 + (cfg.COOLDOWN_GRACE_S || 15) * 1000;
    const waitMs  = Math.min(Math.max(minMs, 30_000), maxWait);

    const nextAt = new Date(Date.now() + waitMs).toLocaleTimeString('en-GB', { hour12: false });
    console.log(`[Loop]  Sleeping ${Math.round(waitMs / 60_000)}m ${Math.round((waitMs % 60_000) / 1000)}s — next check at ${nextAt}\n`);
    await sleep(waitMs);
  }
}

// ── start / restart the Discord client ───────────────────────────────────────

async function startBot() {
  // Destroy any previous client cleanly
  if (client) {
    loopRunning = false;
    try { client.destroy(); } catch (_) {}
    await sleep(1500);
  }

  const cfg = settings.load();

  if (!cfg.USER_TOKEN) {
    console.error('[Bot] USER_TOKEN not set — go to /admin to configure.');
    return;
  }
  if (!cfg.BUMP_CHANNEL_ID) {
    console.error('[Bot] BUMP_CHANNEL_ID not set — go to /admin to configure.');
    return;
  }

  client = createClient();

  // Persist the messageCreate listener reference so !bumpstatus works
  client.on('messageCreate', message => {
    if (!client.user) return;
    if (message.channelId !== cfg.BUMP_CHANNEL_ID) return;
    if (message.author.id !== client.user.id) return;
    if (message.content.trim().toLowerCase() !== '!bumpstatus') return;
    message.delete().catch(() => {});
    message.channel.send(buildStatusMessage()).catch(err =>
      console.error('[Status] Send failed:', err.message),
    );
  });

  client.on('ready', async () => {
    console.log(`[Bot] Logged in as ${client.user.tag}`);
    console.log(`[Bot] Bump channel : ${cfg.BUMP_CHANNEL_ID}`);
    console.log(`[Bot] Services     : ${getAllServices().map(s => s.name).join(', ')}`);

    let channel;
    try {
      channel = await client.channels.fetch(cfg.BUMP_CHANNEL_ID);
    } catch (err) {
      console.error(`[Bot] Cannot fetch channel ${cfg.BUMP_CHANNEL_ID}: ${err.message}`);
      return;
    }

    mainLoop(channel).catch(err => {
      console.error('[Loop] Fatal error:', err.message);
    });
  });

  client.on('error', err => {
    console.error('[Bot] Client error:', err.message);
  });

  try {
    await client.login(cfg.USER_TOKEN);
  } catch (err) {
    console.error('[Bot] Login failed:', err.message);
  }
}

// ── graceful shutdown ─────────────────────────────────────────────────────────

process.on('SIGINT', () => {
  console.log('\n[Init] Shutting down…');
  loopRunning = false;
  if (client) client.destroy();
  process.exit(0);
});

process.on('SIGTERM', () => {
  loopRunning = false;
  if (client) client.destroy();
  process.exit(0);
});

// ── boot ──────────────────────────────────────────────────────────────────────

// Start dashboard first (always runs, even if token is missing)
dashboard.start(startBot);   // passes startBot as the restart callback

// Then start the bot
startBot();
