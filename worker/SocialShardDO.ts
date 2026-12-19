import type { DurableObjectState } from '@cloudflare/workers-types';

export const SHARD_PROTOCOL_VERSION = 1;
export const SHARD_MAX_PLAYERS = 24;
export const PUBLIC_SHARD_IDS = ['alpha', 'beta', 'gamma'] as const;

const SHARD_SEEDS: Record<string, number> = {
  alpha: 0x534d4153, // "SMAS"
  beta: 0x2120b37a,
  gamma: 0x2120c0de,
};

const INTEREST_BLOCK_RADIUS = 5; // Relay poses & block breaks within 5 blocks (~180m)
const MAX_SHARD_TRACKED_CELLS = 40_000;
const REBUILD_IDLE_MS = 4 * 60 * 1000; // 4 minutes idle before Nanite Rebuild Wave
const REBUILD_MIN_CELLS = 140;

interface ShardPeerSession {
  ws: WebSocket;
  peerId: string;
  handle: string;
  colorSlot: number;
  handshakeDone: boolean;
  gx: number;
  gz: number;
  pos: [number, number, number];
  hp: number;
  maxHp: number;
  pvpFlagged: boolean;
  invulnUntilMs: number;
  lastHitClaimByTarget: Map<string, number>;
  lastPose: Record<string, unknown> | null;
}

export class SocialShardDO {
  private readonly sessions = new Map<WebSocket, ShardPeerSession>();
  private readonly destroyedByBlock = new Map<string, Set<number>>();
  private readonly blockLastBrokenMs = new Map<string, number>();
  private totalTrackedCells = 0;
  private shardId = 'alpha';
  private worldSeed = 0x534d4153;
  private lastRebuildSweepMs = 0;

  constructor(_state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const rawShard = (url.searchParams.get('shard') || 'alpha')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '')
      .slice(0, 20);
    if (rawShard.length >= 2) {
      this.shardId = rawShard;
      this.worldSeed = SHARD_SEEDS[rawShard] ?? this.hashStringSeed(rawShard);
    }

    const upgrade = request.headers.get('Upgrade');
    if (!upgrade || upgrade.toLowerCase() !== 'websocket') {
      return new Response(
        JSON.stringify({
          shardId: this.shardId,
          worldSeed: this.worldSeed,
          players: this.getHandshakedCount(),
          maxPlayers: SHARD_MAX_PLAYERS,
          trackedDestroyedCells: this.totalTrackedCells,
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        }
      );
    }

    const rawPeerId = (url.searchParams.get('peerId') || '').trim().toLowerCase();
    const peerId =
      /^[a-z0-9_-]{4,36}$/.test(rawPeerId)
        ? rawPeerId
        : `hero-${Math.random().toString(36).slice(2, 10)}`;

    const WebSocketPairCtor = (
      globalThis as unknown as {
        WebSocketPair: new () => { 0: WebSocket; 1: WebSocket };
      }
    ).WebSocketPair;
    const pair = new WebSocketPairCtor();
    const clientWs = pair[0];
    const serverWs = pair[1];
    (serverWs as unknown as { accept(): void }).accept();

    // Deduplicate reconnects for same peerId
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

    const slot = this.pickFreeSlot();
    if (slot === null) {
      this.safeSend(serverWs, {
        type: 'SHARD_FULL',
        reason: `Shard ${this.shardId.toUpperCase()} is full (${SHARD_MAX_PLAYERS}/${SHARD_MAX_PLAYERS})`,
      });
      try {
        serverWs.close(1000, 'Shard full');
      } catch {
        // ignore
      }
      return new Response(null, { status: 101, webSocket: clientWs } as ResponseInit);
    }

    const session: ShardPeerSession = {
      ws: serverWs,
      peerId,
      handle: `Hero-${slot + 1}`,
      colorSlot: slot,
      handshakeDone: false,
      gx: 0,
      gz: 0,
      pos: [0, 2, 6],
      hp: 100,
      maxHp: 100,
      pvpFlagged: false,
      invulnUntilMs: Date.now() + 2000,
      lastHitClaimByTarget: new Map(),
      lastPose: null,
    };
    this.sessions.set(serverWs, session);

    serverWs.addEventListener('message', (ev: MessageEvent) => {
      try {
        const text =
          typeof ev.data === 'string'
            ? ev.data
            : new TextDecoder().decode(ev.data as ArrayBuffer);
        const msg = JSON.parse(text) as Record<string, unknown>;
        if (!msg || typeof msg.type !== 'string') return;
        this.handleMessage(session, msg);
      } catch {
        // ignore malformed packets
      }
    });

    const onDisconnect = () => {
      if (!this.sessions.has(serverWs)) return;
      this.sessions.delete(serverWs);
      if (this.sessions.size > 0) {
        this.broadcastRoster();
      }
    };
    serverWs.addEventListener('close', onDisconnect);
    serverWs.addEventListener('error', onDisconnect);

    return new Response(null, { status: 101, webSocket: clientWs } as ResponseInit);
  }

  private hashStringSeed(str: string): number {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) || 0x534d4153;
  }

  private pickFreeSlot(): number | null {
    const used = new Set<number>();
    for (const s of this.sessions.values()) {
      used.add(s.colorSlot);
    }
    for (let i = 0; i < SHARD_MAX_PLAYERS; i++) {
      if (!used.has(i)) return i;
    }
    return null;
  }

  private getHandshakedCount(): number {
    let n = 0;
    for (const s of this.sessions.values()) {
      if (s.handshakeDone) n += 1;
    }
    return n;
  }

  private buildRoster(): Array<{
    peerId: string;
    handle: string;
    colorSlot: number;
    gx: number;
    gz: number;
    hp: number;
    maxHp: number;
    pvpFlagged: boolean;
  }> {
    const list: Array<{
      peerId: string;
      handle: string;
      colorSlot: number;
      gx: number;
      gz: number;
      hp: number;
      maxHp: number;
      pvpFlagged: boolean;
    }> = [];
    for (const s of this.sessions.values()) {
      if (!s.handshakeDone) continue;
      list.push({
        peerId: s.peerId,
        handle: s.handle,
        colorSlot: s.colorSlot,
        gx: s.gx,
        gz: s.gz,
        hp: s.hp,
        maxHp: s.maxHp,
        pvpFlagged: s.pvpFlagged,
      });
    }
    return list;
  }

  private safeSend(ws: WebSocket, payload: unknown): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // ignore closed socket
    }
  }

  private broadcastAll(payload: unknown, exclude?: WebSocket): void {
    const raw = JSON.stringify(payload);
    for (const s of this.sessions.values()) {
      if (!s.handshakeDone || s.ws === exclude) continue;
      try {
        s.ws.send(raw);
      } catch {
        // ignore
      }
    }
  }

  private broadcastNearby(
    originGx: number,
    originGz: number,
    payload: unknown,
    exclude?: WebSocket
  ): void {
    const raw = JSON.stringify(payload);
    for (const s of this.sessions.values()) {
      if (!s.handshakeDone || s.ws === exclude) continue;
      if (
        Math.abs(s.gx - originGx) <= INTEREST_BLOCK_RADIUS &&
        Math.abs(s.gz - originGz) <= INTEREST_BLOCK_RADIUS
      ) {
        try {
          s.ws.send(raw);
        } catch {
          // ignore
        }
      }
    }
  }

  private broadcastRoster(): void {
    this.broadcastAll({
      type: 'SHARD_ROSTER',
      roster: this.buildRoster(),
    });
  }

  private sendSectorDeltas(
    session: ShardPeerSession,
    minGx: number,
    maxGx: number,
    minGz: number,
    maxGz: number
  ): void {
    const blocks: Record<string, number[]> = {};
    let count = 0;
    for (let gx = minGx; gx <= maxGx; gx++) {
      for (let gz = minGz; gz <= maxGz; gz++) {
        const key = `${gx},${gz}`;
        const set = this.destroyedByBlock.get(key);
        if (set && set.size > 0) {
          blocks[key] = Array.from(set);
          count += 1;
        }
      }
    }
    if (count > 0) {
      this.safeSend(session.ws, {
        type: 'SECTOR_DELTAS',
        blocks,
      });
    }
  }

  private maybeRunNaniteRebuild(): void {
    const now = Date.now();
    if (now - this.lastRebuildSweepMs < 20_000) return;
    this.lastRebuildSweepMs = now;

    const rebuiltKeys: string[] = [];
    for (const [key, set] of this.destroyedByBlock.entries()) {
      const lastTouched = this.blockLastBrokenMs.get(key) ?? 0;
      const idleExpired = set.size >= REBUILD_MIN_CELLS && now - lastTouched >= REBUILD_IDLE_MS;
      const overCap = this.totalTrackedCells > MAX_SHARD_TRACKED_CELLS && now - lastTouched >= 60_000;
      if (idleExpired || overCap) {
        this.totalTrackedCells = Math.max(0, this.totalTrackedCells - set.size);
        this.destroyedByBlock.delete(key);
        this.blockLastBrokenMs.delete(key);
        rebuiltKeys.push(key);
      }
    }

    if (rebuiltKeys.length > 0) {
      this.broadcastAll({
        type: 'BLOCK_REBUILD',
        keys: rebuiltKeys,
      });
    }
  }

  private handleMessage(session: ShardPeerSession, msg: Record<string, unknown>): void {
    const type = msg.type as string;

    if (type === 'PING') {
      this.safeSend(session.ws, { type: 'PONG', ts: msg.ts });
      return;
    }

    if (type === 'SHARD_HELLO') {
      const rawHandle = typeof msg.handle === 'string' ? msg.handle.trim() : '';
      if (rawHandle.length > 0) {
        session.handle = rawHandle.replace(/[^\w\s-]/g, '').slice(0, 20) || session.handle;
      }
      session.handshakeDone = true;

      this.safeSend(session.ws, {
        type: 'SHARD_WELCOME',
        protocolVersion: SHARD_PROTOCOL_VERSION,
        shardId: this.shardId,
        worldSeed: this.worldSeed,
        peerId: session.peerId,
        assignedSlot: session.colorSlot,
        maxPlayers: SHARD_MAX_PLAYERS,
        pvpFlagged: session.pvpFlagged,
        roster: this.buildRoster(),
      });

      this.sendSectorDeltas(session, -2, 2, -2, 2);

      // Push nearby peers' latest poses immediately
      for (const other of this.sessions.values()) {
        if (other === session || !other.handshakeDone || !other.lastPose) continue;
        if (
          Math.abs(other.gx - session.gx) <= INTEREST_BLOCK_RADIUS &&
          Math.abs(other.gz - session.gz) <= INTEREST_BLOCK_RADIUS
        ) {
          this.safeSend(session.ws, { type: 'POSE', pose: other.lastPose });
        }
      }

      this.broadcastRoster();
      return;
    }

    if (!session.handshakeDone) return;

    if (type === 'POSE') {
      const pose = msg.pose as Record<string, unknown> | undefined;
      if (!pose || !Array.isArray(pose.p) || pose.p.length < 3) return;
      const px = Number(pose.p[0]) || 0;
      const py = Number(pose.p[1]) || 0;
      const pz = Number(pose.p[2]) || 0;
      const nextGx = Math.round(px / 36);
      const nextGz = Math.round(pz / 36);
      const movedBlock = nextGx !== session.gx || nextGz !== session.gz;

      session.pos = [px, py, pz];
      session.gx = nextGx;
      session.gz = nextGz;
      pose.id = session.peerId;
      pose.hp = session.hp;
      session.lastPose = pose;

      this.broadcastNearby(session.gx, session.gz, { type: 'POSE', pose }, session.ws);
      if (movedBlock) {
        this.broadcastRoster();
      }
      return;
    }

    if (type === 'SUB_SECTOR') {
      const minGx = Math.max(-12, Math.min(12, Math.floor(Number(msg.minGx) || -2)));
      const maxGx = Math.max(minGx, Math.min(12, Math.floor(Number(msg.maxGx) || 2)));
      const minGz = Math.max(-12, Math.min(12, Math.floor(Number(msg.minGz) || -2)));
      const maxGz = Math.max(minGz, Math.min(12, Math.floor(Number(msg.maxGz) || 2)));
      this.sendSectorDeltas(session, minGx, maxGx, minGz, maxGz);
      return;
    }

    if (type === 'BLOCK_BREAK') {
      const blocks = msg.blocks as Record<string, unknown> | undefined;
      if (!blocks || typeof blocks !== 'object') return;
      const now = Date.now();
      const sanitized: Record<string, number[]> = {};
      let anyAdded = false;

      for (const [key, rawIds] of Object.entries(blocks)) {
        if (!/^-?\d{1,2},-?\d{1,2}$/.test(key) || !Array.isArray(rawIds)) continue;
        let set = this.destroyedByBlock.get(key);
        if (!set) {
          set = new Set<number>();
          this.destroyedByBlock.set(key, set);
        }
        const added: number[] = [];
        const limit = Math.min(rawIds.length, 320);
        for (let i = 0; i < limit; i++) {
          const idx = Math.floor(Number(rawIds[i]));
          if (idx >= 0 && idx < 8000 && !set.has(idx)) {
            set.add(idx);
            added.push(idx);
            this.totalTrackedCells += 1;
          }
        }
        if (added.length > 0) {
          sanitized[key] = added;
          this.blockLastBrokenMs.set(key, now);
          anyAdded = true;
        }
      }

      if (anyAdded) {
        this.broadcastNearby(
          session.gx,
          session.gz,
          {
            type: 'BLOCK_BREAK',
            actorId: session.peerId,
            blocks: sanitized,
          },
          session.ws
        );
      }

      this.maybeRunNaniteRebuild();
      return;
    }

    if (type === 'PVP_FLAG') {
      session.pvpFlagged = Boolean(msg.enabled);
      this.broadcastRoster();
      return;
    }

    if (type === 'HIT_CLAIM') {
      // Safe Central Plaza (|gx| <= 1 && |gz| <= 1) & opt-in PvP enforcement
      if (!session.pvpFlagged) return;
      if (Math.abs(session.gx) <= 1 && Math.abs(session.gz) <= 1) return;
      const targetId = typeof msg.targetId === 'string' ? msg.targetId : '';
      let target: ShardPeerSession | null = null;
      for (const s of this.sessions.values()) {
        if (s.peerId === targetId && s.handshakeDone) {
          target = s;
          break;
        }
      }
      if (!target || target === session || !target.pvpFlagged) return;
      if (Math.abs(target.gx) <= 1 && Math.abs(target.gz) <= 1) return;

      const now = Date.now();
      if (now < target.invulnUntilMs) return;
      const lastHit = session.lastHitClaimByTarget.get(targetId) ?? 0;
      if (now - lastHit < 220) return;
      session.lastHitClaimByTarget.set(targetId, now);

      const dmg = Math.max(1, Math.min(35, Math.round(Number(msg.damage) || 12)));
      target.hp = Math.max(0, target.hp - dmg);
      if (target.hp === 0) {
        target.hp = target.maxHp;
        target.invulnUntilMs = now + 2600;
      }

      this.broadcastNearby(target.gx, target.gz, {
        type: 'PVP_DAMAGE',
        attackerId: session.peerId,
        targetId: target.peerId,
        damage: dmg,
        newHp: target.hp,
        impulse: Array.isArray(msg.impulse) ? msg.impulse : [0, 12, 0],
        impactPos: Array.isArray(msg.impactPos) ? msg.impactPos : target.pos,
        move: typeof msg.move === 'string' ? msg.move : 'punch',
      });
      this.broadcastRoster();
    }
  }
}
