'use strict';

const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'data', 'settings.json');
const BOTS_BACKUP_FILE = path.join(__dirname, '..', 'data', 'bots.json');
const ENV_FILE = path.join(__dirname, '..', '.env');
const SECRET_KEYS = new Set(['USER_TOKEN', 'ADMIN_PASSWORD']);
const DEFAULTS = Object.freeze({ BUMP_CHANNEL_ID: '', BETWEEN_BUMPS_DELAY_S: 8, ROUND_COOLDOWN_MIN: 120, COOLDOWN_GRACE_S: 15, DEBUG: false, EXTRA_SERVICES: [], SERVICE_OVERRIDES: {}, DISABLED_SERVICE_IDS: [], BUMP_STATE: {} });
let cache = null;

function ensureDir() { fs.mkdirSync(path.dirname(FILE), { recursive: true }); }
function atomicWrite(file, content) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, file);
}
function finiteInt(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}
function normalize(input = {}) {
  return {
    ...DEFAULTS, ...input,
    BUMP_CHANNEL_ID: String(input.BUMP_CHANNEL_ID ?? process.env.BUMP_CHANNEL_ID ?? '').trim(),
    BETWEEN_BUMPS_DELAY_S: finiteInt(input.BETWEEN_BUMPS_DELAY_S ?? process.env.BETWEEN_BUMPS_DELAY_S, 8, 3, 300),
    ROUND_COOLDOWN_MIN: finiteInt(input.ROUND_COOLDOWN_MIN ?? process.env.ROUND_COOLDOWN_MIN, 120, 1, 1440),
    COOLDOWN_GRACE_S: finiteInt(input.COOLDOWN_GRACE_S ?? process.env.COOLDOWN_GRACE_S, 15, 0, 300),
    DEBUG: input.DEBUG === true || input.DEBUG === 'true' || (input.DEBUG == null && process.env.DEBUG === 'true'),
    EXTRA_SERVICES: Array.isArray(input.EXTRA_SERVICES) ? input.EXTRA_SERVICES : [],
    SERVICE_OVERRIDES: input.SERVICE_OVERRIDES && typeof input.SERVICE_OVERRIDES === 'object' ? input.SERVICE_OVERRIDES : {},
    DISABLED_SERVICE_IDS: Array.isArray(input.DISABLED_SERVICE_IDS) ? input.DISABLED_SERVICE_IDS : [],
    BUMP_STATE: input.BUMP_STATE && typeof input.BUMP_STATE === 'object' ? input.BUMP_STATE : {},
  };
}
function withSecrets(data) { return { ...data, USER_TOKEN: process.env.USER_TOKEN || '', ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || '' }; }
function persist() { ensureDir(); atomicWrite(FILE, `${JSON.stringify(cache, null, 2)}\n`); }
function persistBotsBackup() {
  atomicWrite(BOTS_BACKUP_FILE, `${JSON.stringify({
    EXTRA_SERVICES: cache.EXTRA_SERVICES,
    SERVICE_OVERRIDES: cache.SERVICE_OVERRIDES,
    DISABLED_SERVICE_IDS: cache.DISABLED_SERVICE_IDS,
  }, null, 2)}\n`);
}
function load() {
  if (cache) return withSecrets(cache);
  ensureDir();
  let parsed = {};
  if (fs.existsSync(FILE)) {
    try { parsed = JSON.parse(fs.readFileSync(FILE, 'utf8')); }
    catch (error) {
      const backup = `${FILE}.corrupt-${Date.now()}`;
      try { fs.renameSync(FILE, backup); } catch (_) {}
      console.error(`[Settings] Invalid JSON moved to ${path.basename(backup)}: ${error.message}`);
    }
  }
  if (fs.existsSync(BOTS_BACKUP_FILE)) {
    try {
      const backup = JSON.parse(fs.readFileSync(BOTS_BACKUP_FILE, 'utf8'));
      for (const key of ['EXTRA_SERVICES', 'SERVICE_OVERRIDES', 'DISABLED_SERVICE_IDS']) {
        const primaryEmpty = Array.isArray(parsed[key]) ? parsed[key].length === 0 : parsed[key] && Object.keys(parsed[key]).length === 0;
        const backupHasData = Array.isArray(backup[key]) ? backup[key].length > 0 : backup[key] && Object.keys(backup[key]).length > 0;
        if (parsed[key] == null || (primaryEmpty && backupHasData)) parsed[key] = backup[key];
      }
    } catch (error) { console.error(`[Settings] Invalid bots.json backup: ${error.message}`); }
  }
  let migrated = false;
  for (const key of SECRET_KEYS) {
    if (!process.env[key] && parsed[key]) process.env[key] = String(parsed[key]);
    if (Object.hasOwn(parsed, key)) { delete parsed[key]; migrated = true; }
  }
  cache = normalize(parsed);
  if (!fs.existsSync(FILE) || migrated) persist();
  if (!fs.existsSync(BOTS_BACKUP_FILE) && (cache.EXTRA_SERVICES.length || Object.keys(cache.SERVICE_OVERRIDES).length || cache.DISABLED_SERVICE_IDS.length)) persistBotsBackup();
  return withSecrets(cache);
}
function save(data = {}) {
  load();
  const safe = { ...data };
  for (const key of SECRET_KEYS) delete safe[key];
  cache = normalize({ ...cache, ...safe });
  persist();
  if (['EXTRA_SERVICES', 'SERVICE_OVERRIDES', 'DISABLED_SERVICE_IDS'].some(key => Object.hasOwn(safe, key))) persistBotsBackup();
  return withSecrets(cache);
}
function saveSecrets(values = {}) {
  const existing = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8') : '';
  const lines = existing.split(/\r?\n/);
  for (const key of SECRET_KEYS) {
    if (values[key] == null || values[key] === '') continue;
    const value = String(values[key]).replace(/[\r\n]/g, '');
    const entry = `${key}=${value}`;
    const index = lines.findIndex(line => line.trimStart().startsWith(`${key}=`));
    if (index >= 0) lines[index] = entry; else lines.push(entry);
    process.env[key] = value;
  }
  atomicWrite(ENV_FILE, `${lines.join('\n').replace(/\n+$/, '')}\n`);
}
function get(key) { return load()[key]; }
function resetCache() { cache = null; }
module.exports = { load, save, saveSecrets, get, resetCache, FILE };
