import type {
  D1Database,
  DurableObjectState,
  KVNamespace,
} from '@cloudflare/workers-types';
import {
  createEmptyCareerStats,
  evaluateProgressUnlocks,
  mergeCareerStats,
  sanitizeCareerStats,
  VALID_ACHIEVEMENT_IDS,
  VALID_MISSION_IDS,
  type PlayerCareerStats,
} from '../src/shared/missionsAndAchievements';

import {
  PUBLIC_SHARD_IDS,
  SHARD_MAX_PLAYERS,
  SocialShardDO,
} from './SocialShardDO';
export { SocialShardDO };

interface DomDurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
}

export interface Env {
  ASSETS: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
  DB: D1Database;
  PVP_ROOMS?: DomDurableObjectNamespace;
  SOCIAL_SHARDS?: DomDurableObjectNamespace;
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

interface PeerPresence {
  peerId: string;
  username: string;
  status: 'menu' | 'searching' | 'playing';
  lastSeen: number;
}

interface PvpRoomRow {
  room_id: string;
  room_name: string;
  host_peer_id: string;
  host_name: string;
  status: string;
  target_kos: number;
  player_count: number;
  max_players: number;
  is_quick_match: number;
  created_at: number;
  last_seen: number;
}

interface PresencePostPayload {
  peerId?: unknown;
  username?: unknown;
  status?: unknown;
  action?: unknown;
  roomId?: unknown;
  roomData?: {
    roomId?: unknown;
    roomName?: unknown;
    status?: unknown;
    targetKos?: unknown;
    playerCount?: unknown;
    maxPlayers?: unknown;
    isQuickMatch?: unknown;
  };
}

const LEADERBOARD_CACHE_KEY = 'top25:v1';
const LEADERBOARD_TTL_SECONDS = 30;
const ISOLATE_CACHE_TTL_MS = 15_000;
const ID_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/;
const PVP_PEER_PATTERN = /^dst3d-[a-z0-9]{3,20}$/;
const USERNAME_PATTERN = /^[a-zA-Z0-9_-]{3,20}$/;

const SESSION_COOKIE_NAME = 'dst_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days
const PBKDF2_ITERATIONS = 100_000;
const AUTH_RATE_WINDOW_MS = 10 * 60_000;
const AUTH_RATE_MAX_ATTEMPTS = 15;

const PEER_TTL_MS = 40_000;
const ROOM_TTL_MS = 50_000;
const MAX_ACTIVE_PEERS = 5000;
const ALLOWED_TARGET_KOS = [3, 5, 10];

let memCacheJson: string | null = null;
let memCacheExpiresAt = 0;
let scoreboardCacheJson: string | null = null;
let scoreboardCacheExpiresAt = 0;
let pvpSchemaReady = false;
let authSchemaReady = false;
let progressSchemaReady = false;
const activePeers = new Map<string, PeerPresence>();
const authRateLimiter = new Map<string, number[]>();

interface AccountRow {
  id: string;
  player_id: string;
  username: string;
  username_lower: string;
  password_hash: string;
  password_salt: string;
  created_at: number;
}

interface AuthenticatedUser {
  id: string;
  playerId: string;
  username: string;
  handle: string;
}

function jsonResponse(
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function hexToBytes(hex: string): Uint8Array {
  const len = Math.floor(hex.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return bytesToHex(new Uint8Array(buf));
}

async function hashPasswordPbkdf2(password: string, saltHex: string): Promise<string> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const saltBytes = hexToBytes(saltHex);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes.buffer as ArrayBuffer,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

function generateRandomHex(numBytes: number): string {
  const bytes = new Uint8Array(numBytes);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

function parseSessionCookie(request: Request): string | null {
  const header = request.headers.get('cookie');
  if (!header) return null;
  const parts = header.split(';');
  for (let i = 0; i < parts.length; i++) {
    const [rawKey, ...rest] = parts[i].trim().split('=');
    if (rawKey === SESSION_COOKIE_NAME) {
      const val = rest.join('=').trim();
      return /^[a-f0-9]{64}$/.test(val) ? val : null;
    }
  }
  return null;
}

function buildSessionSetCookie(token: string | null, request: Request): string {
  const isHttps = new URL(request.url).protocol === 'https:';
  const secureFlag = isHttps ? '; Secure' : '';
  if (!token) {
    return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax${secureFlag}; Max-Age=0`;
  }
  return `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax${secureFlag}; Max-Age=${SESSION_TTL_SECONDS}`;
}

function checkAuthRateLimit(request: Request): boolean {
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const now = Date.now();
  const prev = authRateLimiter.get(ip) || [];
  const recent = prev.filter((ts) => now - ts < AUTH_RATE_WINDOW_MS);
  if (recent.length >= AUTH_RATE_MAX_ATTEMPTS) {
    authRateLimiter.set(ip, recent);
    return false;
  }
  recent.push(now);
  authRateLimiter.set(ip, recent);
  if (authRateLimiter.size > 2000) {
    authRateLimiter.clear();
  }
  return true;
}

async function ensureAuthTables(db: D1Database): Promise<void> {
  if (authSchemaReady) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        player_id TEXT NOT NULL UNIQUE,
        username TEXT NOT NULL,
        username_lower TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        password_salt TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      )`
    )
    .run();
  await db
    .prepare('CREATE INDEX IF NOT EXISTS idx_sessions_account ON sessions(account_id)')
    .run();
  await db
    .prepare('CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at)')
    .run();
  authSchemaReady = true;
}

async function resolveSession(
  request: Request,
  env: Env
): Promise<{ user: AuthenticatedUser; profile: PlayerRow } | null> {
  const rawToken = parseSessionCookie(request);
  if (!rawToken) return null;

  await ensureAuthTables(env.DB);
  const tokenHash = await sha256Hex(rawToken);
  const now = Date.now();

  const row = await env.DB.prepare(
    `SELECT a.id AS account_id, a.player_id, a.username,
            p.handle, p.total_xp, p.level, p.best_score, p.created_at,
            s.expires_at
     FROM sessions s
     INNER JOIN accounts a ON a.id = s.account_id
     LEFT JOIN players p ON p.id = a.player_id
     WHERE s.token_hash = ?`
  )
    .bind(tokenHash)
    .first<{
      account_id: string;
      player_id: string;
      username: string;
      handle: string | null;
      total_xp: number | null;
      level: number | null;
      best_score: number | null;
      created_at: number | null;
      expires_at: number;
    }>();

  if (!row) return null;
  if (row.expires_at <= now) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    return null;
  }

  const handle = row.handle || row.username;
  const profile: PlayerRow = {
    id: row.player_id,
    handle,
    total_xp: row.total_xp ?? 0,
    level: row.level ?? 1,
    best_score: row.best_score ?? 0,
    created_at: row.created_at ?? now,
  };

  return {
    user: {
      id: row.account_id,
      playerId: row.player_id,
      username: row.username,
      handle,
    },
    profile,
  };
}

async function createSessionForAccount(
  db: D1Database,
  accountId: string,
  now: number
): Promise<string> {
  const rawToken = generateRandomHex(32);
  const tokenHash = await sha256Hex(rawToken);
  const expiresAt = now + SESSION_TTL_SECONDS * 1000;
  await db
    .prepare(
      'INSERT INTO sessions (token_hash, account_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
    )
    .bind(tokenHash, accountId, expiresAt, now)
    .run();
  // Best-effort prune expired sessions
  void db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now).run();
  return rawToken;
}

async function handleAuthRegister(request: Request, env: Env): Promise<Response> {
  if (!checkAuthRateLimit(request)) {
    return jsonResponse({ error: 'Too many attempts. Try again in a few minutes.' }, 429);
  }

  let body: {
    username?: unknown;
    password?: unknown;
    handle?: unknown;
    guestPlayerId?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  const username = typeof body?.username === 'string' ? body.username.trim() : '';
  if (!USERNAME_PATTERN.test(username)) {
    return jsonResponse(
      { error: 'Username must be 3–20 characters (letters, numbers, _ or -).' },
      400
    );
  }

  const password = typeof body?.password === 'string' ? body.password : '';
  if (password.length < 6 || password.length > 128) {
    return jsonResponse({ error: 'Password must be between 6 and 128 characters.' }, 400);
  }

  const handle = sanitizeHandle(body?.handle) || username;
  const usernameLower = username.toLowerCase();

  await ensureAuthTables(env.DB);

  const existing = await env.DB.prepare('SELECT id FROM accounts WHERE username_lower = ?')
    .bind(usernameLower)
    .first<{ id: string }>();
  if (existing) {
    return jsonResponse({ error: 'That username is already taken.' }, 409);
  }

  const now = Date.now();
  const accountId = crypto.randomUUID();
  const saltHex = generateRandomHex(16);
  const passwordHash = await hashPasswordPbkdf2(password, saltHex);

  // Seamlessly link anonymous guest progress if valid & not already claimed by another account
  let playerId: string = crypto.randomUUID();
  let existingGuestPlayer: PlayerRow | null = null;
  if (typeof body?.guestPlayerId === 'string' && ID_PATTERN.test(body.guestPlayerId)) {
    const claimed = await env.DB.prepare('SELECT id FROM accounts WHERE player_id = ?')
      .bind(body.guestPlayerId)
      .first<{ id: string }>();
    if (!claimed) {
      const guestRow = await env.DB.prepare(
        'SELECT id, handle, total_xp, level, best_score, created_at FROM players WHERE id = ?'
      )
        .bind(body.guestPlayerId)
        .first<PlayerRow>();
      if (guestRow) {
        playerId = guestRow.id;
        existingGuestPlayer = guestRow;
      }
    }
  }

  const playerStmt = existingGuestPlayer
    ? env.DB.prepare('UPDATE players SET handle = ? WHERE id = ?').bind(handle, playerId)
    : env.DB.prepare(
        'INSERT INTO players (id, handle, total_xp, level, best_score, created_at) VALUES (?, ?, 0, 1, 0, ?)'
      ).bind(playerId, handle, now);

  const accountStmt = env.DB.prepare(
    `INSERT INTO accounts (id, player_id, username, username_lower, password_hash, password_salt, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(accountId, playerId, username, usernameLower, passwordHash, saltHex, now);

  await env.DB.batch([playerStmt, accountStmt]);

  const rawToken = await createSessionForAccount(env.DB, accountId, now);
  const profile: PlayerRow = existingGuestPlayer
    ? { ...existingGuestPlayer, handle }
    : { id: playerId, handle, total_xp: 0, level: 1, best_score: 0, created_at: now };

  return jsonResponse(
    {
      authenticated: true,
      user: { id: accountId, playerId, username, handle },
      profile,
    },
    201,
    { 'set-cookie': buildSessionSetCookie(rawToken, request) }
  );
}

async function handleAuthLogin(request: Request, env: Env): Promise<Response> {
  if (!checkAuthRateLimit(request)) {
    return jsonResponse({ error: 'Too many attempts. Try again in a few minutes.' }, 429);
  }

  let body: { username?: unknown; password?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  const username = typeof body?.username === 'string' ? body.username.trim() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!username || !password) {
    return jsonResponse({ error: 'Enter your username and password.' }, 400);
  }

  await ensureAuthTables(env.DB);
  const account = await env.DB.prepare(
    'SELECT id, player_id, username, username_lower, password_hash, password_salt, created_at FROM accounts WHERE username_lower = ?'
  )
    .bind(username.toLowerCase())
    .first<AccountRow>();

  if (!account) {
    return jsonResponse({ error: 'Invalid username or password.' }, 401);
  }

  const computedHash = await hashPasswordPbkdf2(password, account.password_salt);
  if (!timingSafeEqualHex(computedHash, account.password_hash)) {
    return jsonResponse({ error: 'Invalid username or password.' }, 401);
  }

  const now = Date.now();
  const rawToken = await createSessionForAccount(env.DB, account.id, now);
  const playerRow = await env.DB.prepare(
    'SELECT id, handle, total_xp, level, best_score, created_at FROM players WHERE id = ?'
  )
    .bind(account.player_id)
    .first<PlayerRow>();

  const profile: PlayerRow = playerRow ?? {
    id: account.player_id,
    handle: account.username,
    total_xp: 0,
    level: 1,
    best_score: 0,
    created_at: account.created_at,
  };

  return jsonResponse(
    {
      authenticated: true,
      user: {
        id: account.id,
        playerId: account.player_id,
        username: account.username,
        handle: profile.handle,
      },
      profile,
    },
    200,
    { 'set-cookie': buildSessionSetCookie(rawToken, request) }
  );
}

async function handleAuthLogout(request: Request, env: Env): Promise<Response> {
  const rawToken = parseSessionCookie(request);
  if (rawToken) {
    await ensureAuthTables(env.DB);
    const tokenHash = await sha256Hex(rawToken);
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
  }
  return jsonResponse({ ok: true, authenticated: false }, 200, {
    'set-cookie': buildSessionSetCookie(null, request),
  });
}

async function handleAuthMe(request: Request, env: Env): Promise<Response> {
  const session = await resolveSession(request, env);
  if (!session) {
    return jsonResponse({ authenticated: false, user: null, profile: null });
  }
  return jsonResponse({
    authenticated: true,
    user: session.user,
    profile: session.profile,
  });
}

async function handleAuthUpdateHandle(request: Request, env: Env): Promise<Response> {
  const session = await resolveSession(request, env);
  if (!session) {
    return jsonResponse({ error: 'Sign in to update your account callsign.' }, 401);
  }
  let body: { handle?: unknown };
  try {
    body = (await request.json()) as { handle?: unknown };
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }
  const nextHandle = sanitizeHandle(body?.handle);
  if (!nextHandle) {
    return jsonResponse({ error: 'Callsign must be 1–20 characters.' }, 400);
  }

  await env.DB.prepare('UPDATE players SET handle = ? WHERE id = ?')
    .bind(nextHandle, session.user.playerId)
    .run();

  memCacheJson = null;
  memCacheExpiresAt = 0;
  scoreboardCacheJson = null;
  scoreboardCacheExpiresAt = 0;
  if (env.LEADERBOARD_KV) {
    await env.LEADERBOARD_KV.delete(LEADERBOARD_CACHE_KEY);
  }

  return jsonResponse({
    handle: nextHandle,
    user: { ...session.user, handle: nextHandle },
    profile: { ...session.profile, handle: nextHandle },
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

function clampText(raw: unknown, fallback: string, maxLen: number): string {
  const s = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  return (s || fallback).slice(0, maxLen);
}

function isIntInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function pruneActivePeers(now: number): void {
  for (const [id, peer] of activePeers.entries()) {
    if (now - peer.lastSeen > PEER_TTL_MS) {
      activePeers.delete(id);
    }
  }
}

async function ensurePvpRoomsTable(db: D1Database): Promise<void> {
  if (pvpSchemaReady) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS pvp_rooms (
        room_id TEXT PRIMARY KEY,
        room_name TEXT NOT NULL,
        host_peer_id TEXT NOT NULL,
        host_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'waiting',
        target_kos INTEGER NOT NULL DEFAULT 5,
        player_count INTEGER NOT NULL DEFAULT 1,
        max_players INTEGER NOT NULL DEFAULT 4,
        is_quick_match INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL
      )`
    )
    .run();
  await db
    .prepare('CREATE INDEX IF NOT EXISTS idx_pvp_rooms_seen ON pvp_rooms(last_seen DESC)')
    .run();
  pvpSchemaReady = true;
}

async function buildPresencePayload(db: D1Database, now: number): Promise<Response> {
  pruneActivePeers(now);
  await ensurePvpRoomsTable(db);
  await db.prepare('DELETE FROM pvp_rooms WHERE last_seen < ?').bind(now - ROOM_TTL_MS).run();

  const rows = await db
    .prepare(
      `SELECT room_id, room_name, host_peer_id, host_name, status, target_kos, player_count, max_players, is_quick_match, created_at, last_seen
       FROM pvp_rooms
       WHERE last_seen >= ?
       ORDER BY created_at DESC
       LIMIT 25`
    )
    .bind(now - ROOM_TTL_MS)
    .all<PvpRoomRow>();

  let lookingCount = 0;
  let playingCount = 0;
  for (const peer of activePeers.values()) {
    if (peer.status === 'searching') lookingCount += 1;
    else if (peer.status === 'playing') playingCount += 1;
  }

  const rooms = (rows.results ?? []).map((r) => ({
    roomId: r.room_id,
    roomName: r.room_name,
    hostPeerId: r.host_peer_id,
    hostName: r.host_name,
    status: r.status === 'full' ? 'full' : r.status === 'playing' ? 'playing' : 'waiting',
    targetKos: ALLOWED_TARGET_KOS.includes(r.target_kos) ? r.target_kos : 5,
    playerCount: Math.max(1, Math.min(4, r.player_count)),
    maxPlayers: Math.max(2, Math.min(4, r.max_players)),
    isQuickMatch: r.is_quick_match === 1,
    createdAt: r.created_at,
  }));

  return jsonResponse({
    onlineCount: Math.max(1, activePeers.size),
    lookingCount,
    playingCount,
    rooms,
  });
}

async function handlePresenceGet(env: Env): Promise<Response> {
  return buildPresencePayload(env.DB, Date.now());
}

async function handlePresencePost(request: Request, env: Env): Promise<Response> {
  let body: PresencePostPayload;
  try {
    const rawText = await request.text();
    body = JSON.parse(rawText) as PresencePostPayload;
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  if (!body || typeof body !== 'object') {
    return jsonResponse({ error: 'Invalid payload' }, 400);
  }

  const peerId = typeof body.peerId === 'string' ? body.peerId.trim().toLowerCase() : '';
  if (!PVP_PEER_PATTERN.test(peerId)) {
    return jsonResponse({ error: 'Invalid peerId' }, 400);
  }

  const now = Date.now();
  pruneActivePeers(now);
  await ensurePvpRoomsTable(env.DB);

  const username = clampText(body.username, 'Hero', 20);
  const rawStatus = typeof body.status === 'string' ? body.status : 'menu';
  const rawAction = typeof body.action === 'string' ? body.action : 'presence';

  if (rawStatus === 'leave' || rawAction === 'ROOM_CLOSED' || rawAction === 'close_room') {
    if (rawStatus === 'leave') {
      activePeers.delete(peerId);
    } else if (activePeers.has(peerId)) {
      const existing = activePeers.get(peerId)!;
      existing.status = 'menu';
      existing.lastSeen = now;
    }
    // Ownership enforcement: a peer may only delete rooms whose room_id matches its peerId
    await env.DB.prepare('DELETE FROM pvp_rooms WHERE room_id = ? OR host_peer_id = ?')
      .bind(peerId, peerId)
      .run();
    return buildPresencePayload(env.DB, now);
  }

  const status: PeerPresence['status'] =
    rawStatus === 'searching' || rawStatus === 'playing' ? rawStatus : 'menu';

  if (activePeers.has(peerId) || activePeers.size < MAX_ACTIVE_PEERS) {
    activePeers.set(peerId, {
      peerId,
      username,
      status,
      lastSeen: now,
    });
  }

  if (rawAction === 'create_room' || rawAction === 'update_room') {
    const rd = body.roomData ?? {};
    // Enforce room ownership (room_id === peerId)
    const roomId = peerId;
    const roomName = clampText(rd.roomName, `${username}'s Arena`, 32);
    const maxPlayers = Math.max(2, Math.min(4, Number(rd.maxPlayers) || 4));
    const playerCount = Math.max(1, Math.min(maxPlayers, Number(rd.playerCount) || 1));
    const rawTarget = Number(rd.targetKos);
    const targetKos = ALLOWED_TARGET_KOS.includes(rawTarget) ? rawTarget : 5;
    const roomStatus =
      playerCount >= maxPlayers
        ? 'full'
        : rd.status === 'playing'
          ? 'playing'
          : 'waiting';
    const isQuickMatch = rd.isQuickMatch === true ? 1 : 0;

    await env.DB.prepare(
      `INSERT INTO pvp_rooms (
         room_id, room_name, host_peer_id, host_name, status, target_kos, player_count, max_players, is_quick_match, created_at, last_seen
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(room_id) DO UPDATE SET
         room_name = excluded.room_name,
         host_name = excluded.host_name,
         status = excluded.status,
         target_kos = excluded.target_kos,
         player_count = excluded.player_count,
         max_players = excluded.max_players,
         is_quick_match = excluded.is_quick_match,
         last_seen = excluded.last_seen`
    )
      .bind(
        roomId,
        roomName,
        peerId,
        username,
        roomStatus,
        targetKos,
        playerCount,
        maxPlayers,
        isQuickMatch,
        now,
        now
      )
      .run();
  }

  return buildPresencePayload(env.DB, now);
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

  const session = await resolveSession(request, env);
  let targetPlayerId: string;
  if (session) {
    targetPlayerId = session.user.playerId;
  } else {
    if (typeof body.playerId !== 'string' || !ID_PATTERN.test(body.playerId)) {
      return jsonResponse({ error: 'Invalid playerId' }, 400);
    }
    await ensureAuthTables(env.DB);
    const owned = await env.DB.prepare('SELECT id FROM accounts WHERE player_id = ?')
      .bind(body.playerId)
      .first<{ id: string }>();
    if (owned) {
      return jsonResponse({ error: 'Sign in required to submit scores for this account' }, 401);
    }
    targetPlayerId = body.playerId;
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
    .bind(targetPlayerId)
    .first<PlayerRow>();

  const existingRun = await env.DB.prepare(
    'SELECT id, score FROM runs WHERE id = ? AND player_id = ?'
  )
    .bind(runId, targetPlayerId)
    .first<ExistingRunRow>();

  let resultProfile: PlayerRow;
  let isNewBest = false;

  if (existingRun) {
    // Idempotent retry or callsign update after run finish: update handle without double-counting XP
    await env.DB.prepare('UPDATE players SET handle = ? WHERE id = ?')
      .bind(handle, targetPlayerId)
      .run();

    resultProfile = {
      id: targetPlayerId,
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
        ).bind(handle, nextTotalXp, nextLevel, nextBestScore, targetPlayerId)
      : env.DB.prepare(
          'INSERT INTO players (id, handle, total_xp, level, best_score, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        ).bind(targetPlayerId, handle, nextTotalXp, nextLevel, nextBestScore, now);

    const runStmt = env.DB.prepare(
      'INSERT INTO runs (id, player_id, seed, score, max_combo, buildings_collapsed, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).bind(
      runId,
      targetPlayerId,
      body.seed,
      body.score,
      body.maxCombo,
      body.buildingsCollapsed,
      now
    );

    await env.DB.batch([playerStmt, runStmt]);

    resultProfile = {
      id: targetPlayerId,
      handle,
      total_xp: nextTotalXp,
      level: nextLevel,
      best_score: nextBestScore,
      created_at: existingPlayer?.created_at ?? now,
    };
  }

  memCacheJson = null;
  memCacheExpiresAt = 0;
  scoreboardCacheJson = null;
  scoreboardCacheExpiresAt = 0;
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

interface ProgressRow {
  player_id: string;
  stats_json: string;
  completed_missions_json: string;
  unlocked_achievements_json: string;
  missions_completed: number;
  achievements_unlocked: number;
  pvp_kos: number;
  pvp_wins: number;
  updated_at: number;
}

interface ScoreboardRunRow {
  id: string;
  player_id: string;
  handle: string;
  username: string | null;
  seed: number;
  score: number;
  max_combo: number;
  buildings_collapsed: number;
  created_at: number;
}

interface ScoreboardCareerRow {
  player_id: string;
  handle: string;
  username: string | null;
  level: number;
  total_xp: number;
  best_score: number;
  missions_completed: number;
  achievements_unlocked: number;
}

interface ScoreboardPvpRow {
  player_id: string;
  handle: string;
  username: string | null;
  pvp_wins: number;
  pvp_kos: number;
  missions_completed: number;
  achievements_unlocked: number;
}

async function ensureProgressTable(db: D1Database): Promise<void> {
  if (progressSchemaReady) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS player_progress (
        player_id TEXT PRIMARY KEY,
        stats_json TEXT NOT NULL DEFAULT '{}',
        completed_missions_json TEXT NOT NULL DEFAULT '[]',
        unlocked_achievements_json TEXT NOT NULL DEFAULT '[]',
        missions_completed INTEGER NOT NULL DEFAULT 0,
        achievements_unlocked INTEGER NOT NULL DEFAULT 0,
        pvp_kos INTEGER NOT NULL DEFAULT 0,
        pvp_wins INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )`
    )
    .run();
  await db
    .prepare(
      'CREATE INDEX IF NOT EXISTS idx_progress_pvp ON player_progress(pvp_wins DESC, pvp_kos DESC, updated_at ASC)'
    )
    .run();
  progressSchemaReady = true;
}

function parseIdList(jsonStr: string | undefined, allowSet: Set<string>): string[] {
  if (!jsonStr) return [];
  try {
    const arr = JSON.parse(jsonStr) as unknown;
    if (!Array.isArray(arr)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (let i = 0; i < arr.length; i++) {
      const id = arr[i];
      if (typeof id === 'string' && allowSet.has(id) && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function handleGetProgress(
  playerId: string,
  request: Request,
  env: Env
): Promise<Response> {
  const session = await resolveSession(request, env);
  const resolvedId = session ? session.user.playerId : playerId;
  if (!ID_PATTERN.test(resolvedId)) {
    return jsonResponse({ error: 'Invalid player id' }, 400);
  }

  await ensureProgressTable(env.DB);
  const row = await env.DB.prepare(
    `SELECT player_id, stats_json, completed_missions_json, unlocked_achievements_json,
            missions_completed, achievements_unlocked, pvp_kos, pvp_wins, updated_at
     FROM player_progress
     WHERE player_id = ?`
  )
    .bind(resolvedId)
    .first<ProgressRow>();

  if (!row) {
    return jsonResponse({
      progress: {
        stats: createEmptyCareerStats(),
        completedMissions: [],
        unlockedAchievements: [],
      },
      persisted: false,
    });
  }

  let parsedStats: PlayerCareerStats = createEmptyCareerStats();
  try {
    parsedStats = sanitizeCareerStats(JSON.parse(row.stats_json));
  } catch {
    // ignore corrupt json
  }
  const completedMissions = parseIdList(row.completed_missions_json, VALID_MISSION_IDS);
  const unlockedAchievements = parseIdList(row.unlocked_achievements_json, VALID_ACHIEVEMENT_IDS);

  return jsonResponse({
    progress: {
      stats: parsedStats,
      completedMissions,
      unlockedAchievements,
    },
    persisted: true,
  });
}

async function handlePostProgress(request: Request, env: Env): Promise<Response> {
  let body: {
    playerId?: unknown;
    handle?: unknown;
    stats?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  const session = await resolveSession(request, env);
  let targetPlayerId: string;
  if (session) {
    targetPlayerId = session.user.playerId;
  } else {
    if (typeof body?.playerId !== 'string' || !ID_PATTERN.test(body.playerId)) {
      return jsonResponse({ error: 'Invalid playerId' }, 400);
    }
    await ensureAuthTables(env.DB);
    const owned = await env.DB.prepare('SELECT id FROM accounts WHERE player_id = ?')
      .bind(body.playerId)
      .first<{ id: string }>();
    if (owned) {
      return jsonResponse({ error: 'Sign in required to update this account progress' }, 401);
    }
    targetPlayerId = body.playerId;
  }

  await ensureProgressTable(env.DB);
  const incomingStats = sanitizeCareerStats(body?.stats);

  const existing = await env.DB.prepare(
    `SELECT player_id, stats_json, completed_missions_json, unlocked_achievements_json,
            missions_completed, achievements_unlocked, pvp_kos, pvp_wins, updated_at
     FROM player_progress WHERE player_id = ?`
  )
    .bind(targetPlayerId)
    .first<ProgressRow>();

  let prevStats = createEmptyCareerStats();
  if (existing) {
    try {
      prevStats = sanitizeCareerStats(JSON.parse(existing.stats_json));
    } catch {
      prevStats = createEmptyCareerStats();
    }
  }

  const mergedStats = mergeCareerStats(prevStats, incomingStats);
  const completedMissions = parseIdList(existing?.completed_missions_json, VALID_MISSION_IDS);
  const unlockedAchievements = parseIdList(
    existing?.unlocked_achievements_json,
    VALID_ACHIEVEMENT_IDS
  );

  // Authoritatively evaluate mission & achievement unlocks from merged stats
  const progressState = {
    stats: mergedStats,
    completedMissions,
    unlockedAchievements,
  };
  evaluateProgressUnlocks(progressState);

  const now = Date.now();
  const handle = sanitizeHandle(body?.handle) || session?.user.handle || 'Hero';

  // Ensure players row exists and keep total_xp / level / best_score synced in real time
  const existingPlayer = await env.DB.prepare(
    'SELECT id, handle, total_xp, level, best_score, created_at FROM players WHERE id = ?'
  )
    .bind(targetPlayerId)
    .first<PlayerRow>();

  const nextTotalXp = Math.max(
    existingPlayer?.total_xp ?? 0,
    progressState.stats.totalXpEarned
  );
  const nextLevel = computeLevelFromXp(nextTotalXp);
  const nextBestScore = Math.max(
    existingPlayer?.best_score ?? 0,
    progressState.stats.bestRunScore
  );
  const resolvedHandle = existingPlayer?.handle || handle;

  const playerUpsertStmt = existingPlayer
    ? env.DB.prepare(
        'UPDATE players SET total_xp = ?, level = ?, best_score = ? WHERE id = ?'
      ).bind(nextTotalXp, nextLevel, nextBestScore, targetPlayerId)
    : env.DB.prepare(
        'INSERT INTO players (id, handle, total_xp, level, best_score, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).bind(targetPlayerId, resolvedHandle, nextTotalXp, nextLevel, nextBestScore, now);

  const progressUpsertStmt = env.DB.prepare(
    `INSERT INTO player_progress
      (player_id, stats_json, completed_missions_json, unlocked_achievements_json,
       missions_completed, achievements_unlocked, pvp_kos, pvp_wins, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(player_id) DO UPDATE SET
       stats_json = excluded.stats_json,
       completed_missions_json = excluded.completed_missions_json,
       unlocked_achievements_json = excluded.unlocked_achievements_json,
       missions_completed = excluded.missions_completed,
       achievements_unlocked = excluded.achievements_unlocked,
       pvp_kos = excluded.pvp_kos,
       pvp_wins = excluded.pvp_wins,
       updated_at = excluded.updated_at`
  ).bind(
    targetPlayerId,
    JSON.stringify(progressState.stats),
    JSON.stringify(progressState.completedMissions),
    JSON.stringify(progressState.unlockedAchievements),
    progressState.completedMissions.length,
    progressState.unlockedAchievements.length,
    progressState.stats.pvpKos,
    progressState.stats.pvpWins,
    now
  );

  await env.DB.batch([playerUpsertStmt, progressUpsertStmt]);

  scoreboardCacheJson = null;
  scoreboardCacheExpiresAt = 0;

  const updatedProfile: PlayerRow = {
    id: targetPlayerId,
    handle: resolvedHandle,
    total_xp: nextTotalXp,
    level: nextLevel,
    best_score: nextBestScore,
    created_at: existingPlayer?.created_at ?? now,
  };

  return jsonResponse({ ok: true, progress: progressState, profile: updatedProfile });
}

async function handleGetScoreboard(env: Env): Promise<Response> {
  if (scoreboardCacheJson && Date.now() < scoreboardCacheExpiresAt) {
    return new Response(scoreboardCacheJson, {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'public, max-age=10',
      },
    });
  }

  await ensureAuthTables(env.DB);
  await ensureProgressTable(env.DB);

  const [runsRes, careerRes, pvpRes] = await Promise.all([
    env.DB.prepare(
      `SELECT r.id, r.player_id, p.handle, a.username, r.seed, r.score, r.max_combo, r.buildings_collapsed, r.created_at
       FROM runs r
       INNER JOIN players p ON p.id = r.player_id
       LEFT JOIN accounts a ON a.player_id = p.id
       ORDER BY r.score DESC, r.created_at ASC
       LIMIT 25`
    ).all<ScoreboardRunRow>(),
    env.DB.prepare(
      `SELECT p.id AS player_id, p.handle, a.username, p.level, p.total_xp, p.best_score,
              COALESCE(pr.missions_completed, 0) AS missions_completed,
              COALESCE(pr.achievements_unlocked, 0) AS achievements_unlocked
       FROM players p
       LEFT JOIN accounts a ON a.player_id = p.id
       LEFT JOIN player_progress pr ON pr.player_id = p.id
       WHERE p.total_xp > 0 OR p.best_score > 0 OR COALESCE(pr.missions_completed, 0) > 0
       ORDER BY p.total_xp DESC, p.best_score DESC
       LIMIT 25`
    ).all<ScoreboardCareerRow>(),
    env.DB.prepare(
      `SELECT pr.player_id, p.handle, a.username, pr.pvp_wins, pr.pvp_kos,
              pr.missions_completed, pr.achievements_unlocked
       FROM player_progress pr
       INNER JOIN players p ON p.id = pr.player_id
       LEFT JOIN accounts a ON a.player_id = p.id
       WHERE pr.pvp_kos > 0 OR pr.pvp_wins > 0
       ORDER BY pr.pvp_wins DESC, pr.pvp_kos DESC, pr.updated_at ASC
       LIMIT 25`
    ).all<ScoreboardPvpRow>(),
  ]);

  const payload = JSON.stringify({
    topRuns: runsRes.results ?? [],
    topCareer: careerRes.results ?? [],
    topPvp: pvpRes.results ?? [],
  });
  scoreboardCacheJson = payload;
  scoreboardCacheExpiresAt = Date.now() + 10_000;

  return new Response(payload, {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=10',
    },
  });
}

// ============================================================================
// Real-Time 2-4 Player Cloudflare Durable Object Room Relay & Combat Referee
// ============================================================================
const PVP_PROTOCOL_VERSION = 1;
const MAX_TRACKED_DESTROYED_CELLS = 40_000;

interface RelaySessionPeer {
  ws: WebSocket;
  peerId: string;
  slot: number;
  handle: string;
  handshakeDone: boolean;
  hp: number;
  maxHp: number;
  invulnUntilMs: number;
  kos: number;
  deaths: number;
  lastHitClaimByTarget: Map<string, number>;
  lastPose: Record<string, unknown> | null;
}

interface RelayRosterEntry {
  peerId: string;
  handle: string;
  colorSlot: number;
  hp: number;
  maxHp: number;
  kos: number;
  deaths: number;
}

export class PvpRoomRelay {
  private readonly env: Env;
  private readonly sessions = new Map<WebSocket, RelaySessionPeer>();
  private readonly destroyedCellIds = new Set<number>();

  private roomCode = '';
  private roomId = '';
  private worldSeed = 20260405;
  private maxPlayers = 4;
  private targetKos = 5;
  private matchWinnerId: string | null = null;
  private initialized = false;

  constructor(_state: DurableObjectState, env: Env) {
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const upgrade = request.headers.get('Upgrade');
    if (!upgrade || upgrade.toLowerCase() !== 'websocket') {
      return jsonResponse({
        ok: true,
        activePlayers: this.getHandshakedCount(),
        maxPlayers: this.maxPlayers,
        roomCode: this.roomCode,
      });
    }

    const url = new URL(request.url);
    const mode = url.searchParams.get('mode') === 'host' ? 'host' : 'join';
    const rawCode = (url.searchParams.get('code') || '')
      .trim()
      .toLowerCase()
      .replace(/^dst3d-/, '')
      .replace(/[^a-z0-9]/g, '');
    const cleanCode = rawCode.slice(0, 20) || 'arena';

    const rawPeerId = (url.searchParams.get('peerId') || '').trim().toLowerCase();
    const peerId = PVP_PEER_PATTERN.test(rawPeerId)
      ? rawPeerId
      : `dst3d-${Math.random().toString(36).slice(2, 8)}`;

    const WebSocketPairCtor = (
      globalThis as unknown as {
        WebSocketPair: new () => { 0: WebSocket; 1: WebSocket };
      }
    ).WebSocketPair;
    const pair = new WebSocketPairCtor();
    const clientWs = pair[0];
    const serverWs = pair[1];
    (serverWs as unknown as { accept(): void }).accept();

    // Reject joiners if no active room exists yet in this Durable Object
    if (mode === 'join' && (!this.initialized || this.sessions.size === 0)) {
      this.safeSend(serverWs, {
        type: 'ROOM_FULL',
        reason: 'Room closed or expired',
      });
      try {
        serverWs.close(1000, 'Room inactive');
      } catch {
        // ignore
      }
      void this.deleteRoomFromD1(`dst3d-${cleanCode}`);
      return new Response(null, { status: 101, webSocket: clientWs } as ResponseInit);
    }

    if (mode === 'host' || !this.initialized || this.sessions.size === 0) {
      const seedParam = Number(url.searchParams.get('seed'));
      const maxParam = Number(url.searchParams.get('maxPlayers'));
      const kosParam = Number(url.searchParams.get('targetKos'));

      this.roomCode = cleanCode.toUpperCase();
      this.roomId = `dst3d-${cleanCode}`;
      if (this.sessions.size === 0) {
        this.worldSeed =
          Number.isFinite(seedParam) && seedParam > 0 ? seedParam >>> 0 : 20260405;
        this.maxPlayers = Math.max(2, Math.min(4, Number.isFinite(maxParam) ? maxParam : 4));
        this.targetKos = ALLOWED_TARGET_KOS.includes(kosParam) ? kosParam : 5;
        this.matchWinnerId = null;
        this.destroyedCellIds.clear();
        const preDestroyed = url.searchParams.get('destroyed');
        if (preDestroyed) {
          for (const part of preDestroyed.split(',')) {
            const cid = Number(part);
            if (Number.isInteger(cid) && cid >= 0 && this.destroyedCellIds.size < MAX_TRACKED_DESTROYED_CELLS) {
              this.destroyedCellIds.add(cid);
            }
          }
        }
      }
      this.initialized = true;
    }

    // Deduplicate same peerId reconnecting
    for (const [oldWs, existing] of this.sessions.entries()) {
      if (existing.peerId === peerId) {
        this.sessions.delete(oldWs);
        try {
          oldWs.close(1000, 'Reconnected');
        } catch {
          // ignore
        }
      }
    }

    const freeSlot = this.pickFreeSlot();
    if (freeSlot === null) {
      this.safeSend(serverWs, {
        type: 'ROOM_FULL',
        reason: `Room full (${this.maxPlayers}/${this.maxPlayers})`,
      });
      try {
        serverWs.close(1000, 'Room full');
      } catch {
        // ignore
      }
      return new Response(null, { status: 101, webSocket: clientWs } as ResponseInit);
    }

    const session: RelaySessionPeer = {
      ws: serverWs,
      peerId,
      slot: freeSlot,
      handle: `Hero-${freeSlot + 1}`,
      handshakeDone: false,
      hp: 100,
      maxHp: 100,
      invulnUntilMs: Date.now() + 2400,
      kos: 0,
      deaths: 0,
      lastHitClaimByTarget: new Map(),
      lastPose: null,
    };
    this.sessions.set(serverWs, session);

    serverWs.addEventListener('message', (ev: MessageEvent) => {
      try {
        const text = typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer);
        const msg = JSON.parse(text) as Record<string, unknown>;
        if (!msg || typeof msg.type !== 'string') return;
        this.handleMessage(session, msg);
      } catch {
        // ignore malformed packet
      }
    });

    const onDisconnect = () => {
      if (!this.sessions.has(serverWs)) return;
      this.sessions.delete(serverWs);
      if (this.sessions.size === 0) {
        this.initialized = false;
        this.destroyedCellIds.clear();
        void this.deleteRoomFromD1(this.roomId);
      } else {
        this.broadcastRoster();
        void this.syncRoomCountToD1();
      }
    };

    serverWs.addEventListener('close', onDisconnect);
    serverWs.addEventListener('error', onDisconnect);

    return new Response(null, { status: 101, webSocket: clientWs } as ResponseInit);
  }

  private pickFreeSlot(): number | null {
    const used = new Set<number>();
    for (const s of this.sessions.values()) {
      used.add(s.slot);
    }
    for (let i = 0; i < this.maxPlayers; i++) {
      if (!used.has(i)) return i;
    }
    return null;
  }

  private getHandshakedCount(): number {
    let count = 0;
    for (const s of this.sessions.values()) {
      if (s.handshakeDone) count += 1;
    }
    return count;
  }

  private buildRoster(): RelayRosterEntry[] {
    const list: RelayRosterEntry[] = [];
    for (const s of this.sessions.values()) {
      if (!s.handshakeDone) continue;
      list.push({
        peerId: s.peerId,
        handle: s.handle,
        colorSlot: s.slot,
        hp: s.hp,
        maxHp: s.maxHp,
        kos: s.kos,
        deaths: s.deaths,
      });
    }
    list.sort((a, b) => a.colorSlot - b.colorSlot);
    return list;
  }

  private safeSend(ws: WebSocket, payload: unknown): void {
    try {
      ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
    } catch {
      // ignore closing socket
    }
  }

  private broadcastAll(payload: unknown, excludeWs?: WebSocket): void {
    const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
    for (const [ws, s] of this.sessions.entries()) {
      if (!s.handshakeDone || ws === excludeWs) continue;
      try {
        ws.send(serialized);
      } catch {
        // ignore
      }
    }
  }

  private broadcastRoster(): void {
    const roster = this.buildRoster();
    this.broadcastAll({
      type: 'ROSTER_SYNC',
      roster,
      targetKos: this.targetKos,
      maxPlayers: this.maxPlayers,
      matchWinnerId: this.matchWinnerId,
    });
  }

  private handleMessage(sender: RelaySessionPeer, msg: Record<string, unknown>): void {
    const type = msg.type;

    if (type === 'PING') {
      this.safeSend(sender.ws, { type: 'PONG', t: Number(msg.t) || 0 });
      return;
    }

    if (type === 'HANDSHAKE') {
      if (Number(msg.protocolVersion) !== PVP_PROTOCOL_VERSION) {
        this.safeSend(sender.ws, {
          type: 'VERSION_MISMATCH',
          reason: 'Version mismatch — refresh the page to update Destructinate',
        });
        try {
          sender.ws.close(1000, 'Version mismatch');
        } catch {
          // ignore
        }
        return;
      }

      const wasHandshaked = sender.handshakeDone;
      sender.handle = clampText(msg.username, `Hero-${sender.slot + 1}`, 20);
      sender.handshakeDone = true;
      if (!wasHandshaked) {
        sender.invulnUntilMs = Date.now() + 2400;
      }

      const roster = this.buildRoster();
      this.safeSend(sender.ws, {
        type: 'WELCOME',
        protocolVersion: PVP_PROTOCOL_VERSION,
        roomCode: this.roomCode,
        worldSeed: this.worldSeed,
        targetKos: this.targetKos,
        maxPlayers: this.maxPlayers,
        assignedSlot: sender.slot,
        destroyedCellIds: Array.from(this.destroyedCellIds),
        roster,
        matchWinnerId: this.matchWinnerId,
      });

      // Immediately push every existing player's latest pose so newcomers see everyone right away
      for (const other of this.sessions.values()) {
        if (other !== sender && other.handshakeDone && other.lastPose) {
          this.safeSend(sender.ws, {
            type: 'POSE',
            pose: { ...other.lastPose, id: other.peerId, hp: other.hp },
          });
        }
      }

      this.broadcastRoster();
      void this.syncRoomCountToD1();
      return;
    }

    if (!sender.handshakeDone) return;

    if (type === 'POSE') {
      const rawPose = msg.pose;
      if (!rawPose || typeof rawPose !== 'object') return;
      const pose = {
        ...(rawPose as Record<string, unknown>),
        id: sender.peerId,
        hp: sender.hp,
      };
      sender.lastPose = pose;
      this.broadcastAll({ type: 'POSE', pose }, sender.ws);
      return;
    }

    if (type === 'WORLD_RADIAL') {
      if (Array.isArray(msg.cids)) {
        for (let i = 0; i < msg.cids.length && i < 600; i++) {
          const cid = Number(msg.cids[i]);
          if (
            Number.isInteger(cid) &&
            cid >= 0 &&
            this.destroyedCellIds.size < MAX_TRACKED_DESTROYED_CELLS
          ) {
            this.destroyedCellIds.add(cid);
          }
        }
      }
      this.broadcastAll(
        {
          type: 'WORLD_RADIAL',
          id: sender.peerId,
          pos: msg.pos,
          r: msg.r,
          dmg: msg.dmg,
          imp: msg.imp,
          dt: msg.dt,
        },
        sender.ws
      );
      return;
    }

    if (type === 'HIT_CLAIM') {
      this.resolveHitClaim(sender, msg);
      return;
    }

    if (type === 'PVP_RESPAWN') {
      sender.hp = sender.maxHp;
      sender.invulnUntilMs = Date.now() + 2200;
      if (sender.lastPose && Array.isArray(msg.pos) && msg.pos.length === 3) {
        sender.lastPose = { ...sender.lastPose, p: msg.pos, hp: sender.maxHp, ko: 0, inv: 2.2 };
      }
      this.broadcastAll(
        {
          type: 'PVP_RESPAWN',
          actorId: sender.peerId,
          pos: msg.pos,
          hp: sender.maxHp,
        },
        sender.ws
      );
      this.broadcastRoster();
      return;
    }

    if (type === 'REMATCH_REQ') {
      let lowestSlot = 99;
      for (const s of this.sessions.values()) {
        if (s.handshakeDone && s.slot < lowestSlot) lowestSlot = s.slot;
      }
      if (sender.slot !== lowestSlot && this.matchWinnerId === null) return;

      const nextSeed = (Number(msg.worldSeed) >>> 0) || ((Date.now() ^ 0x9e3779b9) >>> 0);
      this.worldSeed = nextSeed;
      this.matchWinnerId = null;
      this.destroyedCellIds.clear();

      for (const s of this.sessions.values()) {
        s.hp = 100;
        s.kos = 0;
        s.deaths = 0;
        s.invulnUntilMs = Date.now() + 2400;
        s.lastPose = null;
      }

      const roster = this.buildRoster();
      this.broadcastAll({
        type: 'PVP_REMATCH',
        worldSeed: this.worldSeed,
        targetKos: this.targetKos,
        roster,
      });
      this.broadcastRoster();
    }
  }

  private resolveHitClaim(attacker: RelaySessionPeer, msg: Record<string, unknown>): void {
    if (this.matchWinnerId) return;
    const targetId = typeof msg.targetId === 'string' ? msg.targetId : '';
    if (!targetId || targetId === attacker.peerId) return;

    let target: RelaySessionPeer | null = null;
    for (const s of this.sessions.values()) {
      if (s.handshakeDone && s.peerId === targetId) {
        target = s;
        break;
      }
    }
    if (!target) return;

    const now = Date.now();
    const lastHit = attacker.lastHitClaimByTarget.get(targetId) ?? 0;
    if (now - lastHit < 90) return;
    attacker.lastHitClaimByTarget.set(targetId, now);

    if (target.hp <= 0 || now < target.invulnUntilMs) return;

    const damage = Math.max(1, Math.min(45, Math.round(Number(msg.damage) || 10)));
    const rawImp = Array.isArray(msg.impulse) ? msg.impulse : [0, 8, 0];
    const clampComp = (v: unknown) => {
      const n = Number(v);
      return Math.max(-55, Math.min(55, Number.isFinite(n) ? n : 0));
    };
    const impulse: [number, number, number] = [
      clampComp(rawImp[0]),
      clampComp(rawImp[1]),
      clampComp(rawImp[2]),
    ];
    const rawPos = Array.isArray(msg.impactPos) ? msg.impactPos : [0, 1, 0];
    const impactPos: [number, number, number] = [
      Number(rawPos[0]) || 0,
      Number(rawPos[1]) || 0,
      Number(rawPos[2]) || 0,
    ];
    const move = typeof msg.move === 'string' ? msg.move : 'punch';

    target.hp = Math.max(0, target.hp - damage);
    this.broadcastAll({
      type: 'PVP_DAMAGE',
      attackerId: attacker.peerId,
      targetId: target.peerId,
      damage,
      newHp: target.hp,
      impulse,
      impactPos,
      move,
    });

    if (target.hp === 0) {
      target.deaths += 1;
      attacker.kos += 1;
      this.broadcastAll({
        type: 'PVP_KO',
        attackerId: attacker.peerId,
        attackerName: attacker.handle,
        targetId: target.peerId,
        targetName: target.handle,
        attackerKos: attacker.kos,
        targetDeaths: target.deaths,
        impactPos,
      });

      if (attacker.kos >= this.targetKos) {
        this.matchWinnerId = attacker.peerId;
        this.broadcastAll({
          type: 'PVP_MATCH_OVER',
          winnerId: attacker.peerId,
          winnerName: attacker.handle,
          winnerSlot: attacker.slot,
          roster: this.buildRoster(),
        });
      }
      this.broadcastRoster();
    }
  }

  private async syncRoomCountToD1(): Promise<void> {
    if (!this.roomId) return;
    try {
      const count = Math.max(1, this.getHandshakedCount());
      const st = count >= this.maxPlayers ? 'full' : count > 1 ? 'playing' : 'waiting';
      await this.env.DB.prepare(
        'UPDATE pvp_rooms SET player_count = ?, status = ?, last_seen = ? WHERE room_id = ?'
      )
        .bind(count, st, Date.now(), this.roomId)
        .run();
    } catch {
      // best effort
    }
  }

  private async deleteRoomFromD1(roomId: string): Promise<void> {
    if (!roomId) return;
    try {
      await this.env.DB.prepare('DELETE FROM pvp_rooms WHERE room_id = ?').bind(roomId).run();
    } catch {
      // best effort
    }
  }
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

        // Public Social Shard directory: GET /api/shards
        if (pathname === '/api/shards' && request.method === 'GET') {
          if (!env.SOCIAL_SHARDS) {
            return jsonResponse({ shards: [] });
          }
          const shards = await Promise.all(
            PUBLIC_SHARD_IDS.map(async (shardId) => {
              try {
                const id = env.SOCIAL_SHARDS!.idFromName(shardId);
                const stub = env.SOCIAL_SHARDS!.get(id);
                const res = await stub.fetch(
                  `https://shard.internal/status?shard=${encodeURIComponent(shardId)}`
                );
                if (res.ok) {
                  return (await res.json()) as Record<string, unknown>;
                }
              } catch {
                // fallback
              }
              return {
                shardId,
                worldSeed: 0x534d4153,
                players: 0,
                maxPlayers: SHARD_MAX_PLAYERS,
                trackedDestroyedCells: 0,
              };
            })
          );
          return jsonResponse({ shards });
        }

        // Social Shard WebSocket: /api/shard/:id/ws
        if (pathname.startsWith('/api/shard/') && pathname.endsWith('/ws')) {
          if (!env.SOCIAL_SHARDS) {
            return jsonResponse({ error: 'Social shards unavailable' }, 503);
          }
          const middle = pathname.slice('/api/shard/'.length, -'/ws'.length);
          const cleanShard = decodeURIComponent(middle)
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9-]/g, '')
            .slice(0, 20);
          if (cleanShard.length < 2) {
            return jsonResponse({ error: 'Invalid shard id' }, 400);
          }
          const id = env.SOCIAL_SHARDS.idFromName(cleanShard);
          const stub = env.SOCIAL_SHARDS.get(id);
          const doUrl = new URL(request.url);
          doUrl.searchParams.set('shard', cleanShard);
          return stub.fetch(new Request(doUrl.toString(), request));
        }

        // Real-time WebSocket room relay via Cloudflare Durable Object: /api/room/:code/ws
        if (pathname.startsWith('/api/room/') && pathname.endsWith('/ws')) {
          if (!env.PVP_ROOMS) {
            return jsonResponse({ error: 'Room relay unavailable' }, 503);
          }
          const middle = pathname.slice('/api/room/'.length, -'/ws'.length);
          const cleanCode = decodeURIComponent(middle)
            .trim()
            .toLowerCase()
            .replace(/^dst3d-/, '')
            .replace(/[^a-z0-9]/g, '');
          if (cleanCode.length < 3 || cleanCode.length > 20) {
            return jsonResponse({ error: 'Invalid room code' }, 400);
          }
          const id = env.PVP_ROOMS.idFromName(cleanCode);
          const stub = env.PVP_ROOMS.get(id);
          const doUrl = new URL(request.url);
          doUrl.searchParams.set('code', cleanCode);
          return stub.fetch(new Request(doUrl.toString(), request));
        }

        if (pathname === '/api/presence') {
          if (request.method === 'GET') {
            return await handlePresenceGet(env);
          }
          if (request.method === 'POST') {
            return await handlePresencePost(request, env);
          }
        }

        if (pathname === '/api/auth/register' && request.method === 'POST') {
          return await handleAuthRegister(request, env);
        }

        if (pathname === '/api/auth/login' && request.method === 'POST') {
          return await handleAuthLogin(request, env);
        }

        if (pathname === '/api/auth/logout' && request.method === 'POST') {
          return await handleAuthLogout(request, env);
        }

        if (pathname === '/api/auth/me' && request.method === 'GET') {
          return await handleAuthMe(request, env);
        }

        if (pathname === '/api/auth/handle' && request.method === 'POST') {
          return await handleAuthUpdateHandle(request, env);
        }

        if (pathname === '/api/score' && request.method === 'POST') {
          return await handlePostScore(request, env);
        }

        if (pathname === '/api/leaderboard' && request.method === 'GET') {
          return await handleGetLeaderboard(env);
        }

        if (pathname === '/api/scoreboard' && request.method === 'GET') {
          return await handleGetScoreboard(env);
        }

        if (pathname === '/api/progress' && request.method === 'POST') {
          return await handlePostProgress(request, env);
        }

        if (pathname.startsWith('/api/progress/') && request.method === 'GET') {
          const id = decodeURIComponent(pathname.slice('/api/progress/'.length));
          return await handleGetProgress(id, request, env);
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
