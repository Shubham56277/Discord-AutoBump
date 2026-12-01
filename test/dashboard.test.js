'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('../dashboard/server');
const settings = require('../src/settings');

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

test('saved bots appear in the dashboard and remain editable', async t => {
  const saved = {
    ADMIN_PASSWORD: 'test-password',
    EXTRA_SERVICES: [{
      id: 'custom_saved_bot',
      name: 'Saved bump bot',
      botId: '999999999999999999',
      command: 'bump',
      successPatterns: ['bumped'],
      cooldownPatterns: ['wait'],
      isExtra: true,
    }],
    SERVICE_OVERRIDES: {},
    DISABLED_SERVICE_IDS: [],
    BUMP_STATE: {},
  };
  const originalLoad = settings.load;
  const originalSave = settings.save;
  const originalGet = settings.get;
  settings.load = () => ({ ...saved });
  settings.save = update => Object.assign(saved, update);
  settings.get = key => saved[key];

  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    settings.load = originalLoad;
    settings.save = originalSave;
    settings.get = originalGet;
  });
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'content-type': 'application/json', 'x-admin-password': 'test-password' };

  const initial = await fetch(`${base}/api/status`);
  const initialData = await initial.json();
  assert.ok(initialData.services.some(service => service.id === 'custom_saved_bot'));

  const update = await fetch(`${base}/api/bots/custom_saved_bot`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      name: 'Renamed bump bot',
      botId: '999999999999999999',
      command: 'bumpnow',
      successPatterns: ['completed'],
      cooldownPatterns: ['cooldown'],
    }),
  });
  assert.equal(update.status, 200);

  const updated = await fetch(`${base}/api/status`);
  const updatedData = await updated.json();
  const bot = updatedData.services.find(service => service.id === 'custom_saved_bot');
  assert.equal(bot.name, 'Renamed bump bot');
  assert.equal(bot.command, 'bumpnow');
});
