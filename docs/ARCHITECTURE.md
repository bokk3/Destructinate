# DESTRUCTINATE — Architecture

DESTRUCTINATE is engineered for locked 60 FPS mobile and desktop play with a strict simulation/render split, zero per-frame heap allocations in the hot loop, and a Cloudflare Free-Tier full-stack backend.

## 1. Strict Simulation / Render Split

| Layer | Directory | Responsibilities | Hard Constraints |
| :--- | :--- | :--- | :--- |
| **Simulation** | `src/sim/` | Fixed 60Hz deterministic physics, `Mulberry32` seeded city generator, CSR spatial hash, 2×2×2 sub-cube structural collapse cascades, `DebrisPool`, `TrafficSystem`, ability progression, hitscan & melee PvP hitboxes | **Zero imports from `three` or `peerjs`; zero DOM (`window` / `document`) access** |
| **Rendering** | `src/render/` | Three.js WebGL2 scene, `THREE.InstancedMesh` city & fracture debris, sculpted `HeroModel` with 4 color palettes + cloth cape, 2120 floating city platform + mist, smart occlusion camera, pooled VFX | **Zero per-frame `new THREE.*` allocations**; DPR capped up to `2.0` (`MAX_FRAMEBUFFER_PIXELS = 6_200_000`) |
| **Audio** | `src/audio/` | 100% procedural Web Audio API synth (layered impacts, pentatonic combo chimes, dynamic wind rush, synthwave sequencer, PvP hit/KO cues) | Zero external audio downloads; instant mobile tap unlock |
| **Networking** | `src/net/` | Dual-transport 2–4P PvP (`PvpNetworkManager`), D1 auth & scoreboard client (`ApiClient`), lobby discovery (`ntfy.sh` + `/api/presence` + `BroadcastChannel`) | Pre-allocated outbound `POSE` packet reused at `20Hz` |
| **Edge Backend** | `worker/` & `migrations/` | Cloudflare Workers Static Assets, Cloudflare D1 SQLite (`players`, `runs`, `pvp_rooms`, `accounts`, `sessions`, `player_progress`), and Durable Object `PvpRoomRelay` | Runs entirely on Cloudflare Workers Free Tier |

---

## 2. Procedural City & Modular Destruction Engine

- **Deterministic Seeded World (`Mulberry32`):** The entire 5×5 floating city district—roads, crosswalks, sidewalks, skyscraper footprints, glass curtain walls, concrete pillars, rooftop generators, water towers, street props, and parked cars—is 100% reproducible from a single 32-bit `worldSeed`.
- **Subdivided 2×2×2 Structural Grid (`CELL_SIZE = 1.5m`):** Every `3.0m` building module is subdivided into 8 destructible `1.5m` sub-cubes stored in flat typed arrays (`Float32Array` / `Int32Array` / `Uint8Array`) indexed by a static 2D CSR spatial hash for allocation-free AABB/sphere queries.
- **Cascading Structural Collapse:** Each building floor tracks load-bearing pillar/wall support. When a floor loses critical support, upper floors queue into a staggered collapse ring buffer (capped per tick to prevent frame spikes), feeding the 1,200-slot pooled `DebrisPool`.
- **Hot-Join Delta Sync:** Late-joining PvP players only need `worldSeed` + the compact `destroyedCellIds` array to reconstruct the exact battle-scarred skyline.

---

## 3. 2–4 Player Real-Time Multiplayer (`PvpRoomRelay` + WebRTC Fallback)

```mermaid
flowchart LR
  P1["Player 1 (Slot 0 · Crimson)"] <-->|"WSS /api/room/CODE/ws (20Hz POSE + Events)"| DO["Cloudflare Durable Object: PvpRoomRelay"]
  P2["Player 2 (Slot 1 · Cobalt)"] <-->|"WSS (~25ms Edge RTT)"| DO
  P3["Player 3 (Slot 2 · Emerald)"] <-->|"WSS (~25ms Edge RTT)"| DO
  P4["Player 4 (Slot 3 · Amethyst)"] <-->|"WSS (~25ms Edge RTT)"| DO
  DO -->|"Room count & cleanup"| D1[("Cloudflare D1")]
  P1 -.->|"Fallback if WS unavailable"| RTC["PeerJS WebRTC Star Mesh"]
```

- **Primary Transport (Cloudflare Durable Object `PvpRoomRelay`):** Every room (`GET /api/room/:code/ws`) runs inside an isolated Durable Object on Cloudflare's edge. It assigns slots `0..3`, caches each hero's latest `POSE` and `destroyedCellIds` for instant hot-join sync, fans out `20Hz` poses and `WORLD_RADIAL` building destruction, and authoritatively referees `HIT_CLAIM -> PVP_DAMAGE -> PVP_KO -> PVP_MATCH_OVER` (with `90ms` per-target debounce, damage/impulse clamping, and `2.2s–2.4s` spawn shields).
- **Automatic WebRTC P2P Fallback:** When running standalone without a Worker (e.g., local Vite preview), `PvpNetworkManager` falls back to a PeerJS WebRTC star mesh with STUN + Metered TURN, passive-side `DataChannel.readyState` sync, pre-open packet queuing, and `1s` handshake retries.
- **Look-At 3D Nameplates:** `GameRenderer.projectWorldWithLookFactor` computes screen coordinates and `camForward · toRival` with zero allocations, fading in each rival's colored callsign and live HP bar above their head when you look toward them.

---

## 4. Accounts, Persistence & Security

- **Password Hashing:** Native Web Crypto `PBKDF2-SHA256` (`100,000` iterations) with a random `16-byte` per-user salt, verified via constant-time hex comparison.
- **Sessions:** `256-bit` random tokens issued in `HttpOnly; Secure; SameSite=Lax` cookies (`dst_session`, 30-day TTL); only the `SHA-256` hash of each token is stored in D1 `sessions`.
- **Ownership & Rate Limiting:** Per-IP sliding-window throttling (`15` auth attempts / `10 min`) protects `/api/auth/login` and `/api/auth/register`. Authenticated sessions bind `/api/score`, `/api/progress`, and `/api/auth/handle` to the session's `player_id`, blocking unauthenticated spoofing (`401`) while keeping anonymous guest play friction-free.
- **Seamless Career Sync:** Progress syncs every `5s` when dirty, immediately on level-ups/missions/achievements/PvP KOs, and via `navigator.sendBeacon('/api/progress', ...)` on `pagehide`.
