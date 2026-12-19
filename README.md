<p align="center">
  <img src="docs/assets/banner.png" alt="DESTRUCTINATE — 3D Superhero City-Smasher" width="100%" />
</p>

<p align="center">
  <a href="https://destroy.truyens.pro"><strong>Play Live at destroy.truyens.pro</strong></a>
  &nbsp;·&nbsp;
  <a href="docs/GAMEPLAY.md">Gameplay Guide</a>
  &nbsp;·&nbsp;
  <a href="docs/ARCHITECTURE.md">Architecture</a>
  &nbsp;·&nbsp;
  <a href="docs/DEPLOYMENT.md">Deployment</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/TypeScript-Strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript Strict" />
  <img src="https://img.shields.io/badge/Three.js-WebGL2%2060FPS-000000?style=for-the-badge&logo=threedotjs&logoColor=white" alt="Three.js WebGL2" />
  <img src="https://img.shields.io/badge/Cloudflare-Workers%20%2B%20D1%20%2B%20DO-F38020?style=for-the-badge&logo=cloudflare&logoColor=white" alt="Cloudflare Workers + D1 + Durable Objects" />
  <img src="https://img.shields.io/badge/Multiplayer-2--4P%20Edge%20PvP-ff4b3e?style=for-the-badge" alt="2-4P PvP" />
</p>

---

**DESTRUCTINATE** is a mobile-first, 60 FPS 3D browser superhero city-smasher set on a floating 2120 neon skyline. Tear through procedurally generated skyscrapers in real time, unlock superhero powers as you level up, brawl 2–4 players online with sub-30ms Cloudflare Edge WebSockets, and climb the global scoreboards.

## Highlights

- **Modular 2×2×2 Skyscraper Destruction:** Seeded `Mulberry32` 5×5 floating city with `1.5m` destructible sub-cubes, staggered structural collapse cascades, 1,200-chunk pooled angular debris, explosive generators, fire hydrant geysers, and launchable street traffic.
- **9-Level Superhero Progression:** Start agile with jump, landing stomp, and grip-based wall climbing, then unlock **Mega Punch**, **Double/Triple/Quad Jump**, **3D Camera-Aimed Air Dash**, **Wall-Breaking Wall-Kicks**, **Meteor Ground Slam**, **Hitscan Blaster**, and **Hypernova Overdrive**.
- **2–4 Player Online PvP Arenas:** Quick Match, global Public Lobbies, 5-character Private Room Codes, and `?room=CODE` invite links powered by a **Cloudflare Durable Object WebSocket Relay (`PvpRoomRelay`)** with automatic PeerJS WebRTC fallback, 4 hero color palettes, live health/KO refereeing, and 3D look-at player nameplates.
- **Accounts, Scoreboard, 10 Missions & 20 Achievements:** Zero-friction guest play or PBKDF2-SHA256 + `HttpOnly` session-cookie accounts that sync your career XP, unlocked abilities, 10 Missions, 20 Achievements, and 3 global scoreboards (**Top Runs**, **Career XP**, **PvP KOs**) across every device.
- **100% Procedural Web Audio:** Zero external audio downloads—layered sub-bass impacts, pentatonic combo chimes, dynamic wind rush, synthwave soundtrack, and PvP combat cues.

---

## Controls

| Action | Desktop | Mobile / Touch |
| :--- | :--- | :--- |
| **Move / Sprint** | `W A S D` / Arrow Keys | Floating left-thumb joystick |
| **Camera Orbit / Zoom** | Mouse Look / Right-Drag / Scroll | Swipe right half / drag on action buttons |
| **Jump / Multi-Jump / Wall-Kick** | `Space` (hold in air to boost) | `JUMP` button (`••••` pips) |
| **Mega Punch** | `Left Click` | `PUNCH` button |
| **Quake Stomp / Meteor Slam** | `Right Click` or `C` | `STOMP / SLAM` button |
| **3D Air Dash** | `Shift` or `E` | `DASH` button / double-tap right half |
| **Hitscan Blaster** | `G` | `FIRE` button |
| **Hypernova Overdrive** | `Q` or `F` | `ULT` button |

See [docs/GAMEPLAY.md](docs/GAMEPLAY.md) for the full 9-level unlock table, PvP damage matrix, 10 Missions, and 20 Achievements.

---

## Quick Start

```bash
npm install
npm run db:migrate:local
npm run cf:dev
```

For fast frontend HMR (proxies `/api/*` to local Wrangler):

```bash
npm run dev
```

### Deploy to Cloudflare Free Tier

```bash
npx wrangler d1 migrations apply destructinate-db --remote
npm run build
npx wrangler deploy
```

Full setup, D1 migrations, and API endpoint reference are documented in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
