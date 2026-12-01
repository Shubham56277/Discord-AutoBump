'use strict';

/**
 * responseDetector.js
 * Rebuilds the bot map on every call so extras added via dashboard are always included.
 */

const { getAllServices } = require('../config');

function getBotMap() {
  return new Map(getAllServices().map(s => [s.botId, s]));
}

function extractText(message) {
  const parts = [];
  if (message.content) parts.push(message.content);
  for (const embed of message.embeds || []) {
    if (embed.title)        parts.push(embed.title);
    if (embed.description)  parts.push(embed.description);
    if (embed.footer?.text) parts.push(embed.footer.text);
    for (const f of embed.fields || []) parts.push(f.name, f.value);
  }
  return parts.join(' ').toLowerCase();
}

function parseCooldownMs(text) {
  let ms = 0, found = false;
  const h = text.match(/(\d+)\s*h(?:ours?)?/);             if (h) { ms += +h[1] * 3_600_000; found = true; }
  const m = text.match(/(\d+)\s*m(?:in(?:utes?)?)?/);      if (m) { ms += +m[1] * 60_000;    found = true; }
  const s = text.match(/(\d+)\s*s(?:ec(?:onds?)?)?/);      if (s) { ms += +s[1] * 1_000;     found = true; }
  return found ? ms : null;
}

function matches(text, patterns) {
  return patterns.some(p => p instanceof RegExp ? p.test(text) : text.includes(p.toLowerCase()));
}

function detect(message) {
  const service = getBotMap().get(message.author?.id);
  if (!service) return null;
  const text = extractText(message);
  if (matches(text, service.cooldownPatterns)) return { service, result: 'cooldown', remainingMs: parseCooldownMs(text) };
  if (matches(text, service.successPatterns))  return { service, result: 'success',  remainingMs: null };
  return { service, result: 'unknown', remainingMs: null };
}

module.exports = { detect };
