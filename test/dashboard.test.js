'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('../dashboard/server');

test('dashboard and public status endpoint respond', async t => {
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const { port } = server.address();
  const page = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Your bump network/);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]);
  assert.doesNotThrow(() => new Function(scripts.join('\n')), 'embedded dashboard script must be valid JavaScript');
  const status = await fetch(`http://127.0.0.1:${port}/api/status`);
  const body = await status.json();
  assert.equal(body.ok, true);
  assert.ok(Array.isArray(body.services));
});

test('private endpoints reject missing credentials', async t => {
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/settings`);
  assert.equal(response.status, 403);
});
