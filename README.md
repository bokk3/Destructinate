# DESTRUCTINATE — Mobile 3D Superhero City-Smasher

**Live Demo:** https://destroy.truyens.pro

A high-juice, 60 FPS mobile-first 3D browser game built with **TypeScript**, **Three.js (WebGL2)**, **procedural Web Audio**, and **Cloudflare Workers Static Assets + D1**.

## Architecture
- `src/sim/` — Pure deterministic 60Hz TypeScript simulation (`Mulberry32` seeded 5x5 procedural city, CSR spatial hash, modular cell HP & staggered building collapse cascades, `DebrisPool`, superhero movement & wall-breaking wall-jumps, `INetworkTransport` with `LocalLoopbackTransport` + `DurableObjectWebSocketTransport` hook). Zero imports from `three` or DOM APIs.
- `src/render/` — Multi-material `THREE.InstancedMesh` city & debris rendering, procedural vertex-colored geometries, pooled shockwaves/flashes/sparks/dust/hydrant geysers, trauma screen shake, dynamic FOV, and automatic DPR/particle performance scaling.
- `src/audio/` — 100% procedural Web Audio API synthesizer (layered impacts, pentatonic combo escalator, dynamic wind rush, collapse rumbles, level-up fanfare).
- `src/input/` & `src/ui/` — Floating dynamic thumb joystick, right-half swipe camera orbit, ergonomic thumb buttons + desktop `WASD`/Mouse Look fallback, 24-slot pooled floating `+XP` labels, and Top-25 Leaderboard + Career Profile modal.
- `worker/` & `migrations/` — Cloudflare Worker serving `dist/` static assets alongside `/api/health`, `/api/profile/:id`, `/api/score`, and `/api/leaderboard` backed by D1 SQLite (plus optional KV caching).

## Local Development

```bash
npm install
npm run db:migrate:local
npm run cf:dev
```

For fast frontend-only iteration (with `/api` proxied to `127.0.0.1:8787`):

```bash
npm run dev
```

## Deploy to Cloudflare Free Tier

1. Create your D1 database and copy the generated `database_id` into `wrangler.toml`:
   ```bash
   npx wrangler d1 create destructinate-db
   ```
2. Apply remote D1 schema migrations:
   ```bash
   npm run db:migrate:remote
   ```
3. Build and deploy the Worker + Static Assets bundle:
   ```bash
   npm run cf:deploy
   ```
