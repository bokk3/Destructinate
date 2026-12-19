# DESTRUCTINATE — Deployment & Operations Guide

DESTRUCTINATE runs 100% on the **Cloudflare Workers Free Tier** using Static Assets, D1 SQLite, and SQLite-backed Durable Objects (`PvpRoomRelay`).

## Prerequisites
- Node.js 20+
- Cloudflare account + Wrangler CLI (`npx wrangler login`)

## 1. Local Development

Install dependencies and initialize the local D1 database:

```bash
npm install
npm run db:migrate:local
npm run cf:dev
```

For fast frontend HMR (proxies `/api/*` to local Wrangler on `127.0.0.1:8787`):

```bash
npm run dev
```

## 2. Production Database Setup (Cloudflare D1)

1. Create the D1 database once and copy its `database_id` into `wrangler.toml`:
   ```bash
   npx wrangler d1 create destructinate-db
   ```
2. Apply all 4 SQL migrations to remote D1:
   - `migrations/0001_init.sql` — `players`, `runs`
   - `migrations/0002_pvp_rooms.sql` — `pvp_rooms`
   - `migrations/0003_accounts.sql` — `accounts`, `sessions`
   - `migrations/0004_progress_scoreboard.sql` — `player_progress`

   ```bash
   npx wrangler d1 migrations apply destructinate-db --remote
   ```

## 3. Build & Deploy to Cloudflare Workers

```bash
npm run build
npx wrangler deploy
```

Wrangler uploads the Vite `dist/` bundle to Workers Static Assets, deploys `worker/index.ts` alongside the `PvpRoomRelay` Durable Object (`new_sqlite_classes`), and binds your custom domain configured in `wrangler.toml` (`destroy.truyens.pro`).

## 4. API Endpoints Reference

| Method & Route | Description |
| :--- | :--- |
| `GET /api/health` | Worker health & timestamp check |
| `GET / POST /api/presence` | Online player count & global 2–4P public room directory (D1-backed) |
| `GET /api/room/:code/ws` | Cloudflare Durable Object WebSocket relay & combat referee (`PvpRoomRelay`) |
| `POST /api/auth/register` | Create PBKDF2-SHA256 account, migrate guest progress, issue `HttpOnly` session cookie |
| `POST /api/auth/login` | Verify credentials in constant time, issue 30-day `HttpOnly` session cookie |
| `POST /api/auth/logout` | Delete session hash from D1 and clear cookie |
| `GET /api/auth/me` | Resolve active session user & persisted `PlayerProfile` |
| `POST /api/auth/handle` | Persist updated in-game callsign for authenticated account |
| `GET / POST /api/progress` | Load or merge career stats, 10 missions, 20 achievements, and career XP/level |
| `POST /api/score` | Submit a Blitz/Sandbox run score (auth-enforced for registered accounts) |
| `GET /api/scoreboard` | Fetch 3-board global scoreboard (`topRuns`, `topCareer`, `topPvp`) |
| `GET /api/leaderboard` | Legacy Top-25 single-run leaderboard endpoint |
| `GET /api/profile/:id` | Fetch player profile by ID |
