'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const detector = require('../src/responseDetector');

test('detects a success response from content', () => {
  const result = detector.detect({
    author: { id: '302050872383242240' },
    content: 'Bump done! Your server has been bumped.',
    embeds: [],
  });
  assert.equal(result.result, 'success');
});

test('detects cooldown duration from embeds', () => {
  const result = detector.detect({
    author: { id: '302050872383242240' },
    content: '',
    embeds: [{ description: 'Please wait 1 hour 12 minutes before trying again.' }],
  });
  assert.equal(result.result, 'cooldown');
  assert.equal(result.remainingMs, 4_320_000);
});

test('ignores unknown authors', () => {
  assert.equal(detector.detect({ author: { id: '1' }, content: 'bumped', embeds: [] }), null);
});
