'use strict';

/**
 * storage.js
 *
 * Persists bump state inside data/settings.json under the key "BUMP_STATE"
 * so it survives restarts on ephemeral hosts (Wispbyte free tier).
 *
 * Shape stored:
 * {
 *   BUMP_STATE: {
 *     "<serviceId>": {
 *       lastBumpAt:  <ISO string | null>,
 *       nextBumpAt:  <ISO string | null>,
 *       totalBumps:  <number>,
 *       lastResult:  "success" | "cooldown" | "skipped" | null
 *     }
 *   }
 * }
 */

const settings = require('./settings');

const DEFAULTS = { lastBumpAt: null, nextBumpAt: null, totalBumps: 0, lastResult: null, lastError: null, consecutiveFailures: 0 };

function readAll() {
  const s = settings.load();
  return (s.BUMP_STATE && typeof s.BUMP_STATE === 'object') ? s.BUMP_STATE : {};
}

function writeAll(data) {
  settings.save({ BUMP_STATE: data });
}

function loadService(id) {
  return Object.assign({}, DEFAULTS, readAll()[id] || {});
}

function saveService(id, data) {
  const all = readAll();
  all[id]   = Object.assign(all[id] || {}, data);
  writeAll(all);
}

function loadAll() {
  const { getAllServices } = require('../config');
  const all = readAll();
  const out = {};
  for (const svc of getAllServices()) {
    out[svc.id] = Object.assign({}, DEFAULTS, all[svc.id] || {});
  }
  return out;
}

function patch(id, fields) {
  saveService(id, fields);
}

module.exports = { loadService, saveService, loadAll, patch };
