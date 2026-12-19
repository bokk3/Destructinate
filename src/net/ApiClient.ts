import { levelFromXp } from '../sim/progression';
import {
  createEmptyCareerStats,
  evaluateProgressUnlocks,
  mergeCareerStats,
  sanitizeCareerStats,
  VALID_ACHIEVEMENT_IDS,
  VALID_MISSION_IDS,
  type PlayerProgressState,
} from '../shared/missionsAndAchievements';

export interface PlayerProfile {
  id: string;
  handle: string;
  total_xp: number;
  level: number;
  best_score: number;
  created_at: number;
}

export interface AuthUser {
  id: string;
  playerId: string;
  username: string;
  handle: string;
}

export interface AuthResult {
  ok: boolean;
  user: AuthUser | null;
  profile: PlayerProfile;
  error?: string;
}

export interface LeaderboardEntry {
  id: string;
  player_id: string;
  handle: string;
  username?: string | null;
  seed: number;
  score: number;
  max_combo: number;
  buildings_collapsed: number;
  created_at: number;
}

export interface ScoreboardCareerEntry {
  player_id: string;
  handle: string;
  username?: string | null;
  level: number;
  total_xp: number;
  best_score: number;
  missions_completed: number;
  achievements_unlocked: number;
}

export interface ScoreboardPvpEntry {
  player_id: string;
  handle: string;
  username?: string | null;
  pvp_wins: number;
  pvp_kos: number;
  missions_completed: number;
  achievements_unlocked: number;
}

export interface ScoreboardPayload {
  topRuns: LeaderboardEntry[];
  topCareer: ScoreboardCareerEntry[];
  topPvp: ScoreboardPvpEntry[];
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
const STORAGE_PROGRESS_CACHE = 'destructinate_progress_cache';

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
  playerId: string;
  private handle: string;
  private profile: PlayerProfile;
  private progress: PlayerProgressState;
  private authUser: AuthUser | null = null;

  constructor() {
    this.playerId = this.loadOrCreatePlayerId();
    this.handle = this.loadOrCreateHandle();
    this.profile = this.loadCachedProfile();
    this.progress = this.loadCachedProgress();
  }

  private loadCachedProgress(): PlayerProgressState {
    try {
      const raw = localStorage.getItem(STORAGE_PROGRESS_CACHE);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PlayerProgressState>;
        const state: PlayerProgressState = {
          stats: sanitizeCareerStats(parsed.stats),
          completedMissions: Array.isArray(parsed.completedMissions)
            ? parsed.completedMissions.filter((id): id is string => VALID_MISSION_IDS.has(id))
            : [],
          unlockedAchievements: Array.isArray(parsed.unlockedAchievements)
            ? parsed.unlockedAchievements.filter((id): id is string => VALID_ACHIEVEMENT_IDS.has(id))
            : [],
        };
        evaluateProgressUnlocks(state);
        return state;
      }
    } catch {
      // Ignore corrupt storage
    }
    return {
      stats: createEmptyCareerStats(),
      completedMissions: [],
      unlockedAchievements: [],
    };
  }

  saveLocalProgress(next: PlayerProgressState): void {
    this.progress = next;
    try {
      localStorage.setItem(STORAGE_PROGRESS_CACHE, JSON.stringify(next));
    } catch {
      // ignore
    }
  }

  getProgress(): PlayerProgressState {
    return this.progress;
  }

  resetLocalProgress(): void {
    this.saveLocalProgress({
      stats: createEmptyCareerStats(),
      completedMissions: [],
      unlockedAchievements: [],
    });
  }

  getAuthUser(): AuthUser | null {
    return this.authUser;
  }

  isSignedIn(): boolean {
    return this.authUser !== null;
  }

  private adoptAccount(user: AuthUser, profile: PlayerProfile): void {
    this.authUser = user;
    this.playerId = user.playerId;
    this.handle = sanitizeHandle(profile.handle || user.handle || user.username);
    this.profile = { ...profile, handle: this.handle };
    try {
      localStorage.setItem(STORAGE_PLAYER_ID, this.playerId);
      localStorage.setItem(STORAGE_HANDLE, this.handle);
      localStorage.setItem(STORAGE_PROFILE_CACHE, JSON.stringify(this.profile));
    } catch {
      // ignore
    }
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

  async loadAuthSession(): Promise<{
    authenticated: boolean;
    user: AuthUser | null;
    profile: PlayerProfile;
    offline: boolean;
  }> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4000);
    try {
      const res = await fetch('/api/auth/me', {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        authenticated: boolean;
        user: AuthUser | null;
        profile: PlayerProfile | null;
      };
      if (data.authenticated && data.user && data.profile) {
        this.adoptAccount(data.user, data.profile);
        return { authenticated: true, user: this.authUser, profile: this.profile, offline: false };
      }
      this.authUser = null;
      const fallback = await this.loadProfile();
      return {
        authenticated: false,
        user: null,
        profile: fallback.profile,
        offline: fallback.offline,
      };
    } catch {
      return {
        authenticated: this.authUser !== null,
        user: this.authUser,
        profile: this.profile,
        offline: true,
      };
    } finally {
      window.clearTimeout(timer);
    }
  }

  async registerAccount(
    username: string,
    password: string,
    handle?: string
  ): Promise<AuthResult> {
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: username.trim(),
          password,
          handle: handle?.trim() || this.handle,
          guestPlayerId: this.authUser ? undefined : this.playerId,
        }),
      });
      const data = (await res.json()) as {
        user?: AuthUser;
        profile?: PlayerProfile;
        error?: string;
      };
      if (!res.ok || !data.user || !data.profile) {
        return {
          ok: false,
          user: this.authUser,
          profile: this.profile,
          error: data.error || `Sign up failed (HTTP ${res.status})`,
        };
      }
      this.adoptAccount(data.user, data.profile);
      return { ok: true, user: this.authUser, profile: this.profile };
    } catch {
      return {
        ok: false,
        user: this.authUser,
        profile: this.profile,
        error: 'Account server unreachable. Try again when online.',
      };
    }
  }

  async loginAccount(username: string, password: string): Promise<AuthResult> {
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = (await res.json()) as {
        user?: AuthUser;
        profile?: PlayerProfile;
        error?: string;
      };
      if (!res.ok || !data.user || !data.profile) {
        return {
          ok: false,
          user: this.authUser,
          profile: this.profile,
          error: data.error || `Login failed (HTTP ${res.status})`,
        };
      }
      this.adoptAccount(data.user, data.profile);
      return { ok: true, user: this.authUser, profile: this.profile };
    } catch {
      return {
        ok: false,
        user: this.authUser,
        profile: this.profile,
        error: 'Account server unreachable. Try again when online.',
      };
    }
  }

  async logoutAccount(): Promise<{ profile: PlayerProfile }> {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
      });
    } catch {
      // ignore offline logout error
    }
    this.authUser = null;
    const freshGuestId = generateSafeId();
    const suffix = freshGuestId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase() || '01';
    this.playerId = freshGuestId;
    this.handle = `HERO-${suffix}`;
    this.profile = {
      id: this.playerId,
      handle: this.handle,
      total_xp: 0,
      level: 1,
      best_score: 0,
      created_at: 0,
    };
    this.resetLocalProgress();
    try {
      localStorage.setItem(STORAGE_PLAYER_ID, this.playerId);
      localStorage.setItem(STORAGE_HANDLE, this.handle);
      localStorage.setItem(STORAGE_PROFILE_CACHE, JSON.stringify(this.profile));
    } catch {
      // ignore
    }
    return { profile: this.profile };
  }

  async saveAccountHandle(
    nextHandle: string
  ): Promise<{ ok: boolean; handle: string; profile: PlayerProfile; error?: string }> {
    const cleaned = this.setHandle(nextHandle);
    if (!this.authUser) {
      return { ok: true, handle: cleaned, profile: this.profile };
    }
    try {
      const res = await fetch('/api/auth/handle', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ handle: cleaned }),
      });
      const data = (await res.json()) as {
        user?: AuthUser;
        profile?: PlayerProfile;
        error?: string;
      };
      if (!res.ok || !data.user || !data.profile) {
        return {
          ok: false,
          handle: cleaned,
          profile: this.profile,
          error: data.error || 'Could not save callsign to account',
        };
      }
      this.adoptAccount(data.user, data.profile);
      return { ok: true, handle: this.handle, profile: this.profile };
    } catch {
      return { ok: true, handle: cleaned, profile: this.profile };
    }
  }

  async loadProfile(): Promise<{ profile: PlayerProfile; offline: boolean }> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4000);
    try {
      const res = await fetch(`/api/profile/${encodeURIComponent(this.playerId)}`, {
        credentials: 'same-origin',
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
        credentials: 'same-origin',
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

  async loadProgress(replaceLocal = false): Promise<{ progress: PlayerProgressState; offline: boolean }> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4000);
    try {
      const res = await fetch(`/api/progress/${encodeURIComponent(this.playerId)}`, {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        progress: PlayerProgressState;
        persisted: boolean;
      };
      if (data.progress) {
        const remoteStats = sanitizeCareerStats(data.progress.stats);
        const merged: PlayerProgressState = replaceLocal
          ? {
              stats: remoteStats,
              completedMissions: [...(data.progress.completedMissions ?? [])],
              unlockedAchievements: [...(data.progress.unlockedAchievements ?? [])],
            }
          : {
              stats: mergeCareerStats(this.progress.stats, remoteStats),
              completedMissions: Array.from(
                new Set([
                  ...this.progress.completedMissions,
                  ...(data.progress.completedMissions ?? []),
                ])
              ),
              unlockedAchievements: Array.from(
                new Set([
                  ...this.progress.unlockedAchievements,
                  ...(data.progress.unlockedAchievements ?? []),
                ])
              ),
            };
        evaluateProgressUnlocks(merged);
        this.saveLocalProgress(merged);
      }
      return { progress: this.progress, offline: false };
    } catch {
      return { progress: this.progress, offline: true };
    } finally {
      window.clearTimeout(timer);
    }
  }

  async syncProgressToServer(): Promise<{
    progress: PlayerProgressState;
    profile: PlayerProfile;
    offline: boolean;
  }> {
    this.saveLocalProgress(this.progress);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4500);
    try {
      const res = await fetch('/api/progress', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          playerId: this.playerId,
          handle: this.handle,
          stats: this.progress.stats,
        }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        progress?: PlayerProgressState;
        profile?: PlayerProfile;
      };
      if (data.progress) {
        this.saveLocalProgress({
          stats: sanitizeCareerStats(data.progress.stats),
          completedMissions: data.progress.completedMissions ?? [],
          unlockedAchievements: data.progress.unlockedAchievements ?? [],
        });
      }
      if (data.profile) {
        this.saveCachedProfile(data.profile);
      }
      return { progress: this.progress, profile: this.profile, offline: false };
    } catch {
      return { progress: this.progress, profile: this.profile, offline: true };
    } finally {
      window.clearTimeout(timer);
    }
  }

  flushProgressBeacon(): void {
    this.saveLocalProgress(this.progress);
    if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') return;
    try {
      const payload = JSON.stringify({
        playerId: this.playerId,
        handle: this.handle,
        stats: this.progress.stats,
      });
      navigator.sendBeacon(
        '/api/progress',
        new Blob([payload], { type: 'application/json' })
      );
    } catch {
      // best effort
    }
  }

  async loadScoreboard(): Promise<{ scoreboard: ScoreboardPayload; offline: boolean }> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4000);
    try {
      const res = await fetch('/api/scoreboard', {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as Partial<ScoreboardPayload>;
      return {
        scoreboard: {
          topRuns: data.topRuns ?? [],
          topCareer: data.topCareer ?? [],
          topPvp: data.topPvp ?? [],
        },
        offline: false,
      };
    } catch {
      return {
        scoreboard: { topRuns: [], topCareer: [], topPvp: [] },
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
