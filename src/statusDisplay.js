'use strict';

/**
 * statusDisplay.js — builds the !bumpstatus ANSI code block for Discord.
 */

const bumpManager = require('./bumpManager');

const R  = '\x1b[0m';
const B  = '\x1b[1m';
const G  = '\x1b[32m';
const RD = '\x1b[31m';
const YL = '\x1b[33m';
const GR = '\x1b[90m';
const CY = '\x1b[36m';

function fmtDuration(ms) {
  if (ms <= 0) return '0s';
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1_000);
  const p = [];
  if (h) p.push(`${h}h`);
  if (m) p.push(`${m}m`);
  if (s || !p.length) p.push(`${s}s`);
  return p.join(' ');
}

function fmtAgo(lastBumpAt) {
  if (!lastBumpAt) return `${GR}never${R}`;
  const diff = Date.now() - new Date(lastBumpAt).getTime();
  const h = Math.floor(diff / 3_600_000);
  const m = Math.floor((diff % 3_600_000) / 60_000);
  if (h > 0) return `${GR}${h}h ${m}m ago${R}`;
  if (m > 0) return `${GR}${m}m ago${R}`;
  return `${GR}just now${R}`;
}

function buildStatusMessage() {
  const rows    = bumpManager.getStatusAll();
  const divider = `${GR}${'─'.repeat(46)}${R}`;
  const lines   = [];

  lines.push(`${B}${CY}  ⚡ Bump Status Dashboard${R}`);
  lines.push(divider);

  for (const { service, state, ready, msRemaining } of rows) {
    let badge, timer = '';
    if (ready) {
      badge = `${G}${B}🟢 READY   ${R}`;
    } else {
      badge = `${RD}🔴 WAITING ${R}`;
      timer = `${YL}${fmtDuration(msRemaining)}${R}`;
    }
    const name  = `${B}${service.name.padEnd(18)}${R}`;
    const total = `${CY}${String(state.totalBumps ?? 0).padStart(3)} bumps${R}`;
    lines.push(`${name} ${badge} ${timer}`);
    lines.push(`${GR}  bumps: ${R}${total}  ${GR}last: ${R}${fmtAgo(state.lastBumpAt)}`);
  }

  lines.push(divider);
  lines.push(`${GR}  Updated ${new Date().toLocaleTimeString('en-GB', { hour12: false })}${R}`);

  return '```ansi\n' + lines.join('\n') + '\n```';
}

module.exports = { buildStatusMessage };
