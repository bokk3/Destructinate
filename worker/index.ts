import type { D1Database, KVNamespace } from '@cloudflare/workers-types';

export interface Env {
  ASSETS: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
  DB: D1Database;
  LEADERBOARD_KV?: KVNamespace;
}

interface ScoreSubmission {
  id?: string;
  playerId: string;
  handle: string;
  seed: number;
  score: number;
  maxCombo: number;
  buildingsCollapsed: number;
  xpEarned?: number;
}

interface PlayerRow {
  id: string;
  handle: string;
  total_xp: number;
  level: number;
  best_score: number;
  created_at: number;
}

interface ExistingRunRow {
  id: string;
  score: number;
}

interface LeaderboardEntry {
  id: string;
  player_id: string;
  handle: string;
  seed: number;
  score: number;
  max_combo: number;
  buildings_collapsed: number;
  created_at: number;
}

const LEADERBOARD_CACHE_KEY = 'top25:v1';
const LEADERBOARD_TTL_SECONDS = 30;
const ISOLATE_CACHE_TTL_MS = 15_000;
const ID_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/;

let memCacheJson: string | null = null;
let memCacheExpiresAt = 0;

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function computeLevelFromXp(totalXp: number): number {
  return Math.max(1, Math.floor(1 + Math.sqrt(Math.max(0, totalXp) / 250)));
}

function sanitizeHandle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (trimmed.length < 1 || trimmed.length > 20) return null;
  return trimmed;
}

function isIntInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

async function handlePostScore(request: Request, env: Env): Promise<Response> {
  let body: ScoreSubmission;
  try {
    body = (await request.json()) as ScoreSubmission;
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  if (!body || typeof body !== 'object') {
    return jsonResponse({ error: 'Invalid payload' }, 400);
  }

  if (typeof body.playerId !== 'string' || !ID_PATTERN.test(body.playerId)) {
    return jsonResponse({ error: 'Invalid playerId' }, 400);
  }

  const handle = sanitizeHandle(body.handle);
  if (!handle) {
    return jsonResponse({ error: 'Handle must be 1-20 characters' }, 400);
  }

  if (
    !isIntInRange(body.score, 0, 50_000_000) ||
    !isIntInRange(body.maxCombo, 0, 50_000) ||
    !isIntInRange(body.buildingsCollapsed, 0, 5_000) ||
    !isIntInRange(body.seed, -2_147_483_648, 4_294_967_295)
  ) {
    return jsonResponse({ error: 'Score payload out of bounds' }, 400);
  }

  const runId =
    typeof body.id === 'string' && ID_PATTERN.test(body.id) ? body.id : crypto.randomUUID();
  const rawXp = isIntInRange(body.xpEarned, 0, 10_000_000)
    ? body.xpEarned
    : Math.floor(body.score / 2);
  // Plausibility clamp: score >= xp when multiplier >= 1.0
  const xpGain = Math.min(rawXp, body.score);
  const now = Date.now();

  const existingPlayer = await env.DB.prepare(
    'SELECT id, handle, total_xp, level, best_score, created_at FROM players WHERE id = ?'
  )
    .bind(body.playerId)
    .first<PlayerRow>();

  const existingRun = await env.DB.prepare(
    'SELECT id, score FROM runs WHERE id = ? AND player_id = ?'
  )
    .bind(runId, body.playerId)
    .first<ExistingRunRow>();

  let resultProfile: PlayerRow;
  let isNewBest = false;

  if (existingRun) {
    // Idempotent retry or callsign update after run finish: update handle without double-counting XP
    await env.DB.prepare('UPDATE players SET handle = ? WHERE id = ?')
      .bind(handle, body.playerId)
      .run();

    resultProfile = {
      id: body.playerId,
      handle,
      total_xp: existingPlayer?.total_xp ?? xpGain,
      level: existingPlayer?.level ?? computeLevelFromXp(xpGain),
      best_score: existingPlayer?.best_score ?? existingRun.score,
      created_at: existingPlayer?.created_at ?? now,
    };
  } else {
    const prevBest = existingPlayer?.best_score ?? 0;
    isNewBest = body.score > prevBest;
    const nextTotalXp = (existingPlayer?.total_xp ?? 0) + xpGain;
    const nextLevel = computeLevelFromXp(nextTotalXp);
    const nextBestScore = Math.max(prevBest, body.score);

    const playerStmt = existingPlayer
      ? env.DB.prepare(
          'UPDATE players SET handle = ?, total_xp = ?, level = ?, best_score = ? WHERE id = ?'
        ).bind(handle, nextTotalXp, nextLevel, nextBestScore, body.playerId)
      : env.DB.prepare(
          'INSERT INTO players (id, handle, total_xp, level, best_score, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        ).bind(body.playerId, handle, nextTotalXp, nextLevel, nextBestScore, now);

    const runStmt = env.DB.prepare(
      'INSERT INTO runs (id, player_id, seed, score, max_combo, buildings_collapsed, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).bind(
      runId,
      body.playerId,
      body.seed,
      body.score,
      body.maxCombo,
      body.buildingsCollapsed,
      now
    );

    await env.DB.batch([playerStmt, runStmt]);

    resultProfile = {
      id: body.playerId,
      handle,
      total_xp: nextTotalXp,
      level: nextLevel,
      best_score: nextBestScore,
      created_at: existingPlayer?.created_at ?? now,
    };
  }

  memCacheJson = null;
  memCacheExpiresAt = 0;
  if (env.LEADERBOARD_KV) {
    await env.LEADERBOARD_KV.delete(LEADERBOARD_CACHE_KEY);
  }

  const rankRow = await env.DB.prepare('SELECT COUNT(*) + 1 AS rank FROM runs WHERE score > ?')
    .bind(existingRun ? existingRun.score : body.score)
    .first<{ rank: number }>();

  return jsonResponse({
    runId,
    rank: rankRow?.rank ?? 1,
    isNewBest,
    profile: resultProfile,
  });
}

async function handleGetLeaderboard(env: Env): Promise<Response> {
  if (env.LEADERBOARD_KV) {
    const cached = await env.LEADERBOARD_KV.get(LEADERBOARD_CACHE_KEY);
    if (cached) {
      return new Response(cached, {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'public, max-age=15',
        },
      });
    }
  } else if (memCacheJson && Date.now() < memCacheExpiresAt) {
    return new Response(memCacheJson, {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'public, max-age=15',
      },
    });
  }

  const result = await env.DB.prepare(
    `SELECT r.id, r.player_id, p.handle, r.seed, r.score, r.max_combo, r.buildings_collapsed, r.created_at
     FROM runs r
     INNER JOIN players p ON p.id = r.player_id
     ORDER BY r.score DESC, r.created_at ASC
     LIMIT 25`
  ).all<LeaderboardEntry>();

  const payload = JSON.stringify({ entries: result.results ?? [] });

  if (env.LEADERBOARD_KV) {
    await env.LEADERBOARD_KV.put(LEADERBOARD_CACHE_KEY, payload, {
      expirationTtl: LEADERBOARD_TTL_SECONDS,
    });
  } else {
    memCacheJson = payload;
    memCacheExpiresAt = Date.now() + ISOLATE_CACHE_TTL_MS;
  }

  return new Response(payload, {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=15',
    },
  });
}

async function handleGetProfile(playerId: string, env: Env): Promise<Response> {
  if (!ID_PATTERN.test(playerId)) {
    return jsonResponse({ error: 'Invalid player id' }, 400);
  }

  const row = await env.DB.prepare(
    'SELECT id, handle, total_xp, level, best_score, created_at FROM players WHERE id = ?'
  )
    .bind(playerId)
    .first<PlayerRow>();

  if (!row) {
    return jsonResponse({
      profile: {
        id: playerId,
        handle: 'Hero',
        total_xp: 0,
        level: 1,
        best_score: 0,
        created_at: 0,
      },
      persisted: false,
    });
  }

  return jsonResponse({ profile: row, persisted: true });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname.startsWith('/api/')) {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204 });
      }

      try {
        if (pathname === '/api/health' && request.method === 'GET') {
          return jsonResponse({ ok: true, timestamp: Date.now() });
        }

        if (pathname === '/api/score' && request.method === 'POST') {
          return await handlePostScore(request, env);
        }

        if (pathname === '/api/leaderboard' && request.method === 'GET') {
          return await handleGetLeaderboard(env);
        }

        if (pathname.startsWith('/api/profile/') && request.method === 'GET') {
          const id = decodeURIComponent(pathname.slice('/api/profile/'.length));
          return await handleGetProfile(id, env);
        }

        return jsonResponse({ error: 'Not found' }, 404);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Internal server error';
        return jsonResponse({ error: message }, 500);
      }
    }

    return env.ASSETS.fetch(request);
  },
};
