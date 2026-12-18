import { levelFromXp } from '../sim/progression';

export interface PlayerProfile {
  id: string;
  handle: string;
  total_xp: number;
  level: number;
  best_score: number;
  created_at: number;
}

export interface LeaderboardEntry {
  id: string;
  player_id: string;
  handle: string;
  seed: number;
  score: number;
  max_combo: number;
  buildings_collapsed: number;
  created_at: number;
}

export interface ScoreSubmitPayload {
  id: string;
  playerId: string;
  handle: string;
  seed: number;
  score: number;
  maxCombo: number;
  buildingsCollapsed: number;
  xpEarned: number;
}

export interface ScoreSubmitResult {
  runId: string;
  rank: number | null;
  isNewBest: boolean;
  profile: PlayerProfile;
  offline: boolean;
}

const STORAGE_PLAYER_ID = 'destructinate_player_id';
const STORAGE_HANDLE = 'destructinate_handle';
const STORAGE_PROFILE_CACHE = 'destructinate_profile_cache';

export function generateSafeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = '';
  for (let i = 0; i < 16; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function sanitizeHandle(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 20);
  return cleaned.length > 0 ? cleaned : 'HERO';
}

export class ApiClient {
  readonly playerId: string;
  private handle: string;
  private profile: PlayerProfile;

  constructor() {
    this.playerId = this.loadOrCreatePlayerId();
    this.handle = this.loadOrCreateHandle();
    this.profile = this.loadCachedProfile();
  }

  private loadOrCreatePlayerId(): string {
    try {
      const existing = localStorage.getItem(STORAGE_PLAYER_ID);
      if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
        return existing;
      }
      const created = generateSafeId();
      localStorage.setItem(STORAGE_PLAYER_ID, created);
      return created;
    } catch {
      return generateSafeId();
    }
  }

  private loadOrCreateHandle(): string {
    try {
      const existing = localStorage.getItem(STORAGE_HANDLE);
      if (existing && existing.trim().length > 0) {
        return sanitizeHandle(existing);
      }
      const suffix = this.playerId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase() || '01';
      const fallback = `HERO-${suffix}`;
      localStorage.setItem(STORAGE_HANDLE, fallback);
      return fallback;
    } catch {
      return 'HERO-01';
    }
  }

  private loadCachedProfile(): PlayerProfile {
    try {
      const raw = localStorage.getItem(STORAGE_PROFILE_CACHE);
      if (raw) {
        const parsed = JSON.parse(raw) as PlayerProfile;
        if (parsed && typeof parsed.id === 'string') {
          return parsed;
        }
      }
    } catch {
      // Ignore corrupt storage
    }
    return {
      id: this.playerId,
      handle: this.handle,
      total_xp: 0,
      level: 1,
      best_score: 0,
      created_at: 0,
    };
  }

  private saveCachedProfile(profile: PlayerProfile): void {
    this.profile = profile;
    try {
      localStorage.setItem(STORAGE_PROFILE_CACHE, JSON.stringify(profile));
    } catch {
      // Ignore storage quota errors
    }
  }

  getHandle(): string {
    return this.handle;
  }

  setHandle(next: string): string {
    this.handle = sanitizeHandle(next);
    this.profile = { ...this.profile, handle: this.handle };
    try {
      localStorage.setItem(STORAGE_HANDLE, this.handle);
      localStorage.setItem(STORAGE_PROFILE_CACHE, JSON.stringify(this.profile));
    } catch {
      // Ignore
    }
    return this.handle;
  }

  getCachedProfile(): PlayerProfile {
    return this.profile;
  }

  async loadProfile(): Promise<{ profile: PlayerProfile; offline: boolean }> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4000);
    try {
      const res = await fetch(`/api/profile/${encodeURIComponent(this.playerId)}`, {
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { profile: PlayerProfile; persisted: boolean };
      if (data.persisted && data.profile) {
        this.setHandle(data.profile.handle);
        this.saveCachedProfile(data.profile);
      }
      return { profile: this.profile, offline: false };
    } catch {
      return { profile: this.profile, offline: true };
    } finally {
      window.clearTimeout(timer);
    }
  }

  async submitScore(payload: ScoreSubmitPayload): Promise<ScoreSubmitResult> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch('/api/score', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        runId: string;
        rank: number;
        isNewBest: boolean;
        profile: PlayerProfile;
      };
      this.saveCachedProfile(data.profile);
      return {
        runId: data.runId,
        rank: data.rank,
        isNewBest: Boolean(data.isNewBest),
        profile: data.profile,
        offline: false,
      };
    } catch {
      // Offline fallback when running Vite alone without Wrangler D1
      const xpGain = Math.min(payload.xpEarned, payload.score);
      const nextTotalXp = this.profile.total_xp + xpGain;
      const isNewBest = payload.score > this.profile.best_score;
      const fallback: PlayerProfile = {
        id: this.playerId,
        handle: sanitizeHandle(payload.handle),
        total_xp: nextTotalXp,
        level: levelFromXp(nextTotalXp),
        best_score: Math.max(this.profile.best_score, payload.score),
        created_at: this.profile.created_at || Date.now(),
      };
      this.saveCachedProfile(fallback);
      return {
        runId: payload.id,
        rank: null,
        isNewBest,
        profile: fallback,
        offline: true,
      };
    } finally {
      window.clearTimeout(timer);
    }
  }

  async loadLeaderboard(): Promise<{ entries: LeaderboardEntry[]; offline: boolean }> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4000);
    try {
      const res = await fetch('/api/leaderboard', { signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { entries: LeaderboardEntry[] };
      return { entries: data.entries ?? [], offline: false };
    } catch {
      return { entries: [], offline: true };
    } finally {
      window.clearTimeout(timer);
    }
  }
}
