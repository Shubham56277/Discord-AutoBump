'use strict';

/**
 * bumpManager.js — records per-service bump results with timestamps.
 * Timing is controlled by the main loop in index.js; this module only
 * records what happened and answers status queries.
 */

const storage  = require('./storage');
const settings = require('./settings');
const config   = require('../config');

// Always fetch live list (includes extras added via dashboard)
function SVCS() { return config.getAllServices(); }

function now() { return Date.now(); }
function toISO(ts) { return new Date(ts).toISOString(); }

function getRoundCooldownMs() {
  const s = settings.load();
  return (s.ROUND_COOLDOWN_MIN || 120) * 60 * 1000;
}
function getGraceMs() {
  const s = settings.load();
  return (s.COOLDOWN_GRACE_S || 15) * 1000;
}

function recordSuccess(serviceId) {
  const svc = SVCS().find(s => s.id === serviceId);
  if (!svc) return;
  const state      = storage.loadService(serviceId);
  const lastBumpAt = toISO(now());
  const nextBumpAt = toISO(now() + getRoundCooldownMs() + getGraceMs());
  storage.patch(serviceId, {
    lastBumpAt,
    nextBumpAt,
    totalBumps: (state.totalBumps || 0) + 1,
    lastResult: 'success',
    lastError: null,
    consecutiveFailures: 0,
  });
  console.log(`[BumpManager] [${svc.name}] ✅ success  next=${nextBumpAt}`);
}

function recordCooldown(serviceId, remainingMs) {
  const svc = SVCS().find(s => s.id === serviceId);
  if (!svc) return;
  const wait       = typeof remainingMs === 'number' && remainingMs > 0
    ? remainingMs : getRoundCooldownMs();
  const nextBumpAt = toISO(now() + wait + getGraceMs());
  storage.patch(serviceId, { nextBumpAt, lastResult: 'cooldown', lastError: null, consecutiveFailures: 0 });
  console.log(`[BumpManager] [${svc.name}] ⏳ cooldown  next=${nextBumpAt}`);
}

function recordFailure(serviceId, error) {
  const state = storage.loadService(serviceId);
  const failures = Math.min((state.consecutiveFailures || 0) + 1, 6);
  const wait = Math.min(15 * 60_000 * (2 ** (failures - 1)), 6 * 60 * 60_000);
  const nextBumpAt = toISO(now() + wait);
  storage.patch(serviceId, {
    nextBumpAt,
    lastResult: 'error',
    lastError: String(error?.message || error || 'Command failed').slice(0, 240),
    consecutiveFailures: failures,
  });
  console.error(`[BumpManager] [${serviceId}] failure ${failures}; retry=${nextBumpAt}`);
}

function recordSkipped(serviceId) {
  storage.patch(serviceId, { lastResult: 'skipped' });
}

/**
 * Returns true when the service's cooldown has expired and it is safe to bump.
 * nextBumpAt = null means it has never been bumped → always ready.
 */
function isReady(serviceId) {
  const state = storage.loadService(serviceId);
  if (!state.nextBumpAt) return true;
  return Date.now() >= new Date(state.nextBumpAt).getTime();
}

/**
 * Returns milliseconds until the given service is ready (0 if already ready).
 */
function msUntilReady(serviceId) {
  const state = storage.loadService(serviceId);
  if (!state.nextBumpAt) return 0;
  return Math.max(0, new Date(state.nextBumpAt).getTime() - Date.now());
}

function getStatusAll() {
  const allState = storage.loadAll();
  const n = now();
  return SVCS().map(svc => {
    const state  = allState[svc.id] || { lastBumpAt: null, nextBumpAt: null, totalBumps: 0, lastResult: null };
    const nextTs = state.nextBumpAt ? new Date(state.nextBumpAt).getTime() : 0;
    const msLeft = Math.max(0, nextTs - n);
    return { service: svc, state, ready: msLeft === 0, msRemaining: msLeft };
  });
}

module.exports = { recordSuccess, recordCooldown, recordFailure, recordSkipped, isReady, msUntilReady, getStatusAll };
