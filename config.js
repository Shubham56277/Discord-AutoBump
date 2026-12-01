'use strict';

/**
 * config.js
 *
 * Static service registry (10 built-in bots).
 * Extra bots added via the admin dashboard are stored in data/settings.json
 * under EXTRA_SERVICES and merged in by getAllServices().
 */

const STATIC_SERVICES = [
  {
    id: 'disboard',
    name: 'DISBOARD',
    botId: '302050872383242240',
    command: 'bump',
    successPatterns: ['bump done', 'bumped', 'server has been bumped'],
    cooldownPatterns: ['please wait', 'you need to wait', 'try again in'],
  },
  {
    id: 'discadia',
    name: 'Discadia',
    botId: '1222548162741538938',
    command: 'bump',
    successPatterns: ['has been bumped', 'successfully bumped', 'bump successful'],
    cooldownPatterns: ['you can bump again', 'please wait', 'hours remaining'],
  },
  {
    id: 'discodus',
    name: 'Discodus',
    botId: '1159147139960676422',
    command: 'bump',
    successPatterns: ['server appear', 'bumped', 'successfully bumped'],
    cooldownPatterns: ['please wait', 'try again in', 'cooldown'],
  },
  {
    id: 'dsme',
    name: 'DS.ME',
    botId: '493224032167002123',
    command: 'bump',
    successPatterns: ['successfully bumped', 'bump successful', 'bumped'],
    cooldownPatterns: ['please wait', 'you can bump again in', 'cooldown'],
  },
  {
    id: 'carlbot',
    name: 'Carl-bot',
    botId: '235148962103951360',
    command: 'bump',
    successPatterns: ['bumped', 'server has been bumped', 'successfully bumped'],
    cooldownPatterns: ['please wait', 'try again in', 'cooldown'],
  },
  {
    id: 'dify',
    name: 'D-ify.net',
    botId: '1326784586696626176',
    command: 'bump',
    successPatterns: ['bumped', 'server bumped', 'successfully bumped'],
    cooldownPatterns: ['2 hour cooldown', 'please wait', 'try again in', 'cooldown'],
  },
  {
    id: 'dhbump',
    name: 'DH Bump',
    botId: '826100334534328340',
    command: 'bump',
    successPatterns: ['bump sent', 'bumped successfully', 'your server has been bumped', 'bumped'],
    cooldownPatterns: ['please wait', 'try again', 'cooldown'],
  },
  {
    id: 'dls',
    name: 'DLS',
    botId: '341738423134060544',
    command: 'bump',
    successPatterns: ['bumped', 'successfully bumped', 'server bumped'],
    cooldownPatterns: ['please wait', 'try again in', 'cooldown'],
  },
  {
    id: 'greed',
    name: 'greed',
    botId: '1149535834756874250',
    command: 'bump',
    successPatterns: ['bumped', 'bump your server', 'successfully bumped'],
    cooldownPatterns: ['please wait', 'try again in', 'cooldown'],
  },
  {
    id: 'servermonitoring',
    name: 'Server Monitoring',
    botId: '315926021457051650',
    command: 'bump',
    successPatterns: ['rank increased', 'bumped', 'successfully bumped'],
    cooldownPatterns: ['please wait', 'try again in', 'cooldown'],
  },
];

const DATA_FILE = require('path').join(__dirname, 'data', 'bump_state.json');

/**
 * Returns the full merged service list: static built-ins + any extras added
 * via the admin dashboard.  Called at runtime so extras are always current.
 */
function getAllServices() {
  let extras = [], overrides = {}, disabled = [];
  try {
    const s = require('./src/settings').load();
    extras = Array.isArray(s.EXTRA_SERVICES) ? s.EXTRA_SERVICES : [];
    overrides = s.SERVICE_OVERRIDES || {};
    disabled = Array.isArray(s.DISABLED_SERVICE_IDS) ? s.DISABLED_SERVICE_IDS : [];
  } catch (_) {}
  const disabledSet = new Set(disabled);
  const seenIds = new Set();
  const seenBotIds = new Set();
  return [...STATIC_SERVICES, ...extras]
    .filter(svc => !seenIds.has(svc.id) && seenIds.add(svc.id))
    .filter(svc => !disabledSet.has(svc.id))
    .map(svc => ({ ...svc, ...(overrides[svc.id] || {}), isExtra: !!svc.isExtra }))
    .filter(svc => svc.botId && !seenBotIds.has(svc.botId) && seenBotIds.add(svc.botId));
}

// SERVICES kept for files that import it directly (storage, bumpManager, responseDetector)
// — they should call getAllServices() instead, but this avoids a breaking change.
Object.defineProperty(module.exports, 'SERVICES', {
  get: getAllServices,
  enumerable: true,
});

module.exports.STATIC_SERVICES = STATIC_SERVICES;
module.exports.getAllServices   = getAllServices;
module.exports.DATA_FILE        = DATA_FILE;
