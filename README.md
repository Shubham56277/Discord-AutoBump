# Discord AutoBump

Lightweight multi-bot Discord bump scheduler with a modern, responsive dashboard.

Automatically bumps 10 bump-listing services sequentially, records timestamps so it never double-bumps on restart, and exposes a web UI for monitoring and configuration.

---

## Features

- **10 bump bots** supported out of the box (DISBOARD, Discadia, Discodus, DS.ME, Carl-bot, D-ify.net, DH Bump, DLS, greed, Server Monitoring)
- **Restart-safe** — timestamps are persisted to disk; bots still on cooldown are skipped
- **Smart sleep** — wakes exactly when the next service is due, not on a fixed 2-hour clock
- **Web dashboard** — live monitoring with auto-refresh, countdown timers, bump counts
- **Admin panel** — update token, channel, timing, password, and add/remove extra bots — all without touching files
- **`!bumpstatus`** — type in the bump channel for an ANSI colour dashboard
- **Wispbyte-compatible** — respects `$PORT`, no native addons

---

## Setup

### 1. Clone and install

```bash
git clone https://github.com/Shubham56277/Discord-AutoBump.git
cd Discord-AutoBump
npm install
```

### 2. Configure

```bash
cp .env.example .env
```

Edit `.env`:

```env
USER_TOKEN=your_discord_user_token
BUMP_CHANNEL_ID=your_channel_id
ADMIN_PASSWORD=changeme
```

> **How to get your user token:** Discord → Settings → Advanced → enable Developer Mode, then open DevTools (F12) → Network tab → send any message → find a request → copy the `Authorization` header value.

> **How to get channel ID:** Right-click the bump channel → Copy Channel ID.

### 3. Run

```bash
npm start
```

Open **http://localhost:3000** for the dashboard.  
Open **http://localhost:3000/admin** for the admin panel.

---

## Adding more bump bots

1. Go to `/admin` → log in
2. Scroll to **Manage Bump Bots**
3. Paste the bot's Discord user ID → click **Add**

The bot's name is resolved automatically. No restart needed.

---

## Hosting on Wispbyte

1. Upload the project (without `node_modules` and `.env`)
2. Set start command: `node index.js`
3. Set environment variables: `USER_TOKEN`, `BUMP_CHANNEL_ID`, `ADMIN_PASSWORD`
4. Wispbyte injects `$PORT` automatically — the dashboard binds to it

---

## Project structure

```
├── index.js              Entry point — Discord client + bump loop
├── config.js             Static service registry (10 built-in bots)
├── dashboard/
│   └── server.js         Express web dashboard + admin panel
├── src/
│   ├── bumpManager.js    Cooldown tracking and timestamp recording
│   ├── responseDetector.js  Parses bump-bot replies
│   ├── settings.js       Runtime-writable settings store
│   ├── statusDisplay.js  ANSI !bumpstatus message builder
│   └── storage.js        JSON persistence layer
├── data/                 Created at runtime (bump_state.json, settings.json)
├── .env.example          Template — copy to .env
└── package.json
```

---

## Default admin password

`admin123` — change it immediately in the admin panel.
