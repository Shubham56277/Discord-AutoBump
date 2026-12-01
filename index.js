'use strict';

require('dotenv').config();
const { Client } = require('discord.js-selfbot-v13');
const settings = require('./src/settings');
const bumpManager = require('./src/bumpManager');
const responseDetector = require('./src/responseDetector');
const { buildStatusMessage } = require('./src/statusDisplay');
const { getAllServices } = require('./config');
const dashboard = require('./dashboard/server');

let runtime = null;
let restarting = null;

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new Error('Cancelled'));
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason || new Error('Cancelled'));
    }, { once: true });
  });
}

function waitForReply(client, channelId, botId, timeoutMs, signal) {
  let cancel = () => {};
  const promise = new Promise(resolve => {
    let timer;
    const finish = value => {
      clearTimeout(timer);
      client.removeListener('messageCreate', onCreate);
      client.removeListener('messageUpdate', onUpdate);
      signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const inspect = message => {
      if (message?.channelId !== channelId || message?.author?.id !== botId) return;
      const result = responseDetector.detect(message);
      if (result?.result !== 'unknown') finish(result);
    };
    const onCreate = message => inspect(message);
    const onUpdate = (_, message) => inspect(message);
    const onAbort = () => finish(null);
    cancel = () => finish(null);
    client.on('messageCreate', onCreate);
    client.on('messageUpdate', onUpdate);
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish(null), timeoutMs);
    timer.unref?.();
  });
  return { promise, cancel };
}

async function diagnoseCommand(channel, service) {
  const index = await channel.searchInteraction();
  const application = index.applications?.find(app => app.id === service.botId || app.bot?.id === service.botId);
  if (!application) throw new Error('Bot application is unavailable in this server or channel.');
  const root = service.command.trim().split(/\s+/)[0];
  const commands = (index.application_commands || []).filter(command => command.application_id === application.id);
  if (commands.some(command => command.name === root || command.name_default === root)) return null;
  const available = [...new Set(commands.map(command => command.name_default || command.name))].slice(0, 8);
  return new Error(`Command /${root} is unavailable${available.length ? `; available: ${available.map(name => `/${name}`).join(', ')}` : '; this bot exposes no slash commands here'}.`);
}

async function bumpOne(ctx, channel, service) {
  const reply = waitForReply(ctx.client, channel.id, service.botId, 15000, ctx.controller.signal);
  try {
    await channel.sendSlash(service.botId, service.command);
  } catch (error) {
    reply.cancel();
    let failure = error;
    try { failure = (await diagnoseCommand(channel, service)) || error; } catch (_) {}
    console.error(`[Worker] ${service.name}: command failed: ${failure.message}`);
    bumpManager.recordFailure(service.id, failure);
    return false;
  }
  const result = await reply.promise;
  if (!result) {
    const error = new Error('No recognized response received within 15 seconds.');
    console.warn(`[Worker] ${service.name}: ${error.message}`);
    bumpManager.recordFailure(service.id, error);
    return false;
  }
  if (result.result === 'success') bumpManager.recordSuccess(service.id);
  else bumpManager.recordCooldown(service.id, result.remainingMs);
  return true;
}

async function run(ctx, channel) {
  while (!ctx.controller.signal.aborted) {
    const services = getAllServices();
    const due = services.filter(service => bumpManager.isReady(service.id));
    for (let i = 0; i < due.length && !ctx.controller.signal.aborted; i++) {
      await bumpOne(ctx, channel, due[i]);
      if (i < due.length - 1) await delay(settings.get('BETWEEN_BUMPS_DELAY_S') * 1000, ctx.controller.signal);
    }
    const live = getAllServices();
    const nearest = live.reduce((min, service) => Math.min(min, bumpManager.msUntilReady(service.id)), Infinity);
    const maximum = settings.get('ROUND_COOLDOWN_MIN') * 60000 + settings.get('COOLDOWN_GRACE_S') * 1000;
    // Failed services remain due, but a one-minute floor prevents hot retry loops.
    const wait = Math.min(Math.max(Number.isFinite(nearest) ? nearest : maximum, 60000), maximum);
    await delay(wait, ctx.controller.signal);
  }
}

async function stopRuntime() {
  const old = runtime;
  runtime = null;
  if (!old) return;
  old.controller.abort(new Error('Runtime stopped'));
  old.client.removeAllListeners();
  try { old.client.destroy(); } catch (_) {}
  try { await old.loop; } catch (_) {}
}

async function startBot() {
  if (restarting) return restarting;
  restarting = (async () => {
    await stopRuntime();
    const cfg = settings.load();
    if (!cfg.USER_TOKEN || !cfg.BUMP_CHANNEL_ID) {
      console.warn('[Worker] Waiting for USER_TOKEN and BUMP_CHANNEL_ID configuration.');
      return;
    }
    const ctx = { client: new Client({ checkUpdate: false }), controller: new AbortController(), loop: null };
    runtime = ctx;
    ctx.client.on('messageCreate', message => {
      if (message.channelId !== settings.get('BUMP_CHANNEL_ID') || message.author?.id !== ctx.client.user?.id || message.content.trim().toLowerCase() !== '!bumpstatus') return;
      message.delete().catch(() => {});
      message.channel.send(buildStatusMessage()).catch(error => console.error('[Status]', error.message));
    });
    ctx.client.once('ready', async () => {
      try {
        const channel = await ctx.client.channels.fetch(settings.get('BUMP_CHANNEL_ID'));
        if (!channel?.sendSlash) throw new Error('Configured channel does not support slash commands.');
        console.log(`[Worker] Connected as ${ctx.client.user.tag}; ${getAllServices().length} services active.`);
        ctx.loop = run(ctx, channel).catch(error => {
          if (!ctx.controller.signal.aborted) console.error('[Worker] Loop failed:', error.stack || error.message);
        });
      } catch (error) { console.error('[Worker] Startup failed:', error.message); }
    });
    ctx.client.on('error', error => console.error('[Discord]', error.message));
    ctx.client.on('disconnect', event => console.warn('[Discord] Disconnected:', event?.reason || 'unknown'));
    try { await ctx.client.login(cfg.USER_TOKEN); }
    catch (error) { console.error('[Worker] Login failed:', error.message); await stopRuntime(); }
  })().finally(() => { restarting = null; });
  return restarting;
}

async function shutdown() {
  await stopRuntime();
  process.exit(0);
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
process.on('unhandledRejection', error => console.error('[Process] Unhandled rejection:', error));
process.on('uncaughtException', error => console.error('[Process] Uncaught exception:', error));

dashboard.start(startBot, async botId => {
  if (!runtime?.client?.user) throw new Error('Discord is not connected yet; wait a moment and try again.');
  const user = await runtime.client.users.fetch(botId, { force: true });
  if (!user?.bot) throw new Error('That Discord ID belongs to a user, not a bot.');
  return { name: user.globalName || user.username || `Bot ${botId}` };
});
startBot();
