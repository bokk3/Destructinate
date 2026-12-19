import type { PvpMoveKind, Vec3Tuple } from '../sim/types';
import type { PvpPlayerPosePacket } from './PvpProtocol';

export interface ShardDirectoryEntry {
  shardId: string;
  worldSeed: number;
  players: number;
  maxPlayers: number;
  trackedDestroyedCells: number;
}

export interface ShardPeerInfo {
  peerId: string;
  handle: string;
  colorSlot: number;
  gx: number;
  gz: number;
  hp: number;
  maxHp: number;
  pvpFlagged: boolean;
}

export interface ShardCallbacks {
  onJoined: (info: {
    shardId: string;
    worldSeed: number;
    peerId: string;
    assignedSlot: number;
    maxPlayers: number;
    roster: ShardPeerInfo[];
  }) => void;
  onRosterUpdated: (roster: ShardPeerInfo[]) => void;
  onRemotePose: (pose: PvpPlayerPosePacket) => void;
  onBlockBreaks: (blocks: Record<string, number[]>, actorId?: string) => void;
  onBlockRebuild: (keys: string[]) => void;
  onPvpDamage: (msg: {
    attackerId: string;
    targetId: string;
    damage: number;
    newHp: number;
    impulse: Vec3Tuple;
    impactPos: Vec3Tuple;
    move: PvpMoveKind;
  }) => void;
  onPingUpdated: (pingMs: number) => void;
  onDisconnected: (reason: string) => void;
}

export class ShardClient {
  inShard = false;
  shardId = '';
  localPeerId = '';
  assignedSlot = 0;
  pvpFlagged = false;
  pingMs = 0;
  roster: ShardPeerInfo[] = [];

  private ws: WebSocket | null = null;
  private pingTimer: number | null = null;
  private readonly callbacks: ShardCallbacks;

  constructor(callbacks: ShardCallbacks) {
    this.callbacks = callbacks;
  }

  async fetchShards(): Promise<ShardDirectoryEntry[]> {
    try {
      const res = await fetch('/api/shards', { cache: 'no-store' });
      if (!res.ok) return [];
      const data = (await res.json()) as { shards?: ShardDirectoryEntry[] };
      return Array.isArray(data.shards) ? data.shards : [];
    } catch {
      return [];
    }
  }

  async joinAutoShard(handle: string): Promise<boolean> {
    const shards = await this.fetchShards();
    // Pick the most populated non-full shard so players naturally meet!
    const available = shards
      .filter((s) => s.players < s.maxPlayers)
      .sort((a, b) => b.players - a.players);
    const chosen = available[0]?.shardId ?? 'alpha';
    return this.joinShard(chosen, handle);
  }

  joinShard(shardId: string, handle: string): Promise<boolean> {
    this.leaveShard(false);

    const cleanShard = shardId.trim().toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 20) || 'alpha';
    const peerId = `hero-${Math.random().toString(36).slice(2, 9)}`;
    this.localPeerId = peerId;
    this.shardId = cleanShard;

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/api/shard/${encodeURIComponent(cleanShard)}/ws?peerId=${encodeURIComponent(peerId)}`;

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      const timeout = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          this.leaveShard(false);
          resolve(false);
        }
      }, 6500);

      ws.addEventListener('open', () => {
        this.safeSend({
          type: 'SHARD_HELLO',
          handle: handle.trim().slice(0, 20) || 'Hero',
        });
      });

      ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          if (!msg || typeof msg.type !== 'string') return;

          if (msg.type === 'SHARD_WELCOME') {
            window.clearTimeout(timeout);
            this.inShard = true;
            this.shardId = String(msg.shardId || cleanShard);
            this.localPeerId = String(msg.peerId || peerId);
            this.assignedSlot = Number(msg.assignedSlot) || 0;
            this.pvpFlagged = Boolean(msg.pvpFlagged);
            this.roster = Array.isArray(msg.roster) ? (msg.roster as ShardPeerInfo[]) : [];
            this.startPingLoop();
            this.callbacks.onJoined({
              shardId: this.shardId,
              worldSeed: (Number(msg.worldSeed) || 0x534d4153) >>> 0,
              peerId: this.localPeerId,
              assignedSlot: this.assignedSlot,
              maxPlayers: Number(msg.maxPlayers) || 24,
              roster: this.roster,
            });
            if (!settled) {
              settled = true;
              resolve(true);
            }
            return;
          }

          if (msg.type === 'SHARD_FULL') {
            window.clearTimeout(timeout);
            if (!settled) {
              settled = true;
              resolve(false);
            }
            this.leaveShard(false);
            return;
          }

          if (msg.type === 'SHARD_ROSTER' && Array.isArray(msg.roster)) {
            this.roster = msg.roster as ShardPeerInfo[];
            this.callbacks.onRosterUpdated(this.roster);
            return;
          }

          if (msg.type === 'POSE' && msg.pose) {
            this.callbacks.onRemotePose(msg.pose as PvpPlayerPosePacket);
            return;
          }

          if (
            (msg.type === 'SECTOR_DELTAS' || msg.type === 'BLOCK_BREAK') &&
            msg.blocks &&
            typeof msg.blocks === 'object'
          ) {
            this.callbacks.onBlockBreaks(
              msg.blocks as Record<string, number[]>,
              typeof msg.actorId === 'string' ? msg.actorId : undefined
            );
            return;
          }

          if (msg.type === 'BLOCK_REBUILD' && Array.isArray(msg.keys)) {
            this.callbacks.onBlockRebuild(msg.keys as string[]);
            return;
          }

          if (msg.type === 'PVP_DAMAGE') {
            this.callbacks.onPvpDamage({
              attackerId: String(msg.attackerId || ''),
              targetId: String(msg.targetId || ''),
              damage: Number(msg.damage) || 0,
              newHp: Number(msg.newHp) || 100,
              impulse: (msg.impulse as Vec3Tuple) || [0, 12, 0],
              impactPos: (msg.impactPos as Vec3Tuple) || [0, 2, 0],
              move: (msg.move as PvpMoveKind) || 'punch',
            });
            return;
          }

          if (msg.type === 'PONG' && typeof msg.ts === 'number') {
            this.pingMs = Math.max(1, Math.round(performance.now() - msg.ts));
            this.callbacks.onPingUpdated(this.pingMs);
          }
        } catch {
          // ignore malformed packet
        }
      });

      const handleClose = () => {
        window.clearTimeout(timeout);
        const wasIn = this.inShard;
        this.cleanupSocket();
        if (!settled) {
          settled = true;
          resolve(false);
        } else if (wasIn) {
          this.callbacks.onDisconnected('Disconnected from Social Shard');
        }
      };

      ws.addEventListener('close', handleClose);
      ws.addEventListener('error', handleClose);
    });
  }

  sendPose(pose: PvpPlayerPosePacket): void {
    if (!this.inShard) return;
    this.safeSend({ type: 'POSE', pose });
  }

  sendSectorSubscription(minGx: number, maxGx: number, minGz: number, maxGz: number): void {
    if (!this.inShard) return;
    this.safeSend({ type: 'SUB_SECTOR', minGx, maxGx, minGz, maxGz });
  }

  sendBlockBreaks(blocks: Record<string, number[]>): void {
    if (!this.inShard) return;
    this.safeSend({ type: 'BLOCK_BREAK', blocks });
  }

  setPvpFlag(enabled: boolean): void {
    this.pvpFlagged = enabled;
    if (!this.inShard) return;
    this.safeSend({ type: 'PVP_FLAG', enabled });
  }

  sendHitClaim(
    targetId: string,
    damage: number,
    impulse: Vec3Tuple,
    impactPos: Vec3Tuple,
    move: PvpMoveKind
  ): void {
    if (!this.inShard || !this.pvpFlagged) return;
    this.safeSend({
      type: 'HIT_CLAIM',
      targetId,
      damage,
      impulse,
      impactPos,
      move,
    });
  }

  leaveShard(notify = true): void {
    const wasIn = this.inShard;
    this.cleanupSocket();
    if (notify && wasIn) {
      this.callbacks.onDisconnected('Left Social Shard');
    }
  }

  private startPingLoop(): void {
    if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
    this.safeSend({ type: 'PING', ts: performance.now() });
    this.pingTimer = window.setInterval(() => {
      if (this.inShard) {
        this.safeSend({ type: 'PING', ts: performance.now() });
      }
    }, 5000);
  }

  private cleanupSocket(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    this.inShard = false;
    this.roster = [];
    if (ws) {
      try {
        ws.close(1000, 'Leave');
      } catch {
        // ignore
      }
    }
  }

  private safeSend(payload: unknown): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(payload));
    } catch {
      // ignore
    }
  }
}
