'use strict';

/**
 * storage.js — JSON persistence for per-service bump state.
 *
 * Shape of bump_state.json:
 * {
 *   "<serviceId>": {
 *     "lastBumpAt":  <ISO string | null>,
 *     "nextBumpAt":  <ISO string | null>,
 *     "totalBumps":  <number>,
 *     "lastResult":  "success" | "cooldown" | "skipped" | null
 *   }
 * }
 */

const fs   = require('fs');
const path = require('path');
const { DATA_FILE } = require('../config');

function ensureDir() {
  const dir = path.dirname(DATA_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function readAll() {
  ensureDir();
  if (!fs.existsSync(DATA_FILE)) return {};
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    console.warn('[Storage] Could not parse bump_state.json — starting fresh.');
    return {};
  }
}

function writeAll(data) {
  ensureDir();
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
}

const DEFAULTS = { lastBumpAt: null, nextBumpAt: null, totalBumps: 0, lastResult: null };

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
