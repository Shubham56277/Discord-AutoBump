'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getAllServices } = require('../config');

test('service registry has valid, unique runtime identifiers', () => {
  const services = getAllServices();
  assert.ok(services.length > 0);
  assert.equal(new Set(services.map(s => s.id)).size, services.length);
  assert.equal(new Set(services.map(s => s.botId)).size, services.length);
  for (const service of services) {
    assert.match(service.botId, /^\d{17,20}$/);
    assert.ok(service.name);
    assert.ok(service.command);
  }
});
