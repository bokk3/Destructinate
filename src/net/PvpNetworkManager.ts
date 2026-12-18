import { Peer, type DataConnection } from 'peerjs';
import type { PvpMoveKind, Vec3Tuple } from '../sim/types';
import {
  ALLOWED_TARGET_KOS,
  PEER_PREFIX,
  PVP_PROTOCOL_VERSION,
  type PvpLobbyRoom,
  type PvpLobbySnapshot,
  type PvpNetworkMessage,
  type PvpPlayerPosePacket,
  type PvpRosterPlayer,
} from './PvpProtocol';

// Free global public pub/sub relay (same pattern as Spin Pong 3D, scoped to Destructinate topic)
const GLOBAL_ROOMS_ENDPOINT = 'https://ntfy.sh/destructinate_pvp_rooms_v1';
const GLOBAL_ROOMS_WS = 'wss://ntfy.sh/destructinate_pvp_rooms_v1/ws';
const ROOM_HEARTBEAT_MS = 20_000;
const ROOM_STALE_MS = 50_000;
const ROOM_HISTORY_WINDOW = '60s';
const PRESENCE_INTERVAL_MS = 15_000;
const HANDSHAKE_TIMEOUT_MS = 8_000;
const CONNECT_TIMEOUT_MS = 9_000;
const DEAD_PEER_TIMEOUT_MS = 9_500;

const STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
];

const TURN_CREDENTIALS_URL =
  'https://truyens.metered.live/api/v1/turn/credentials?apiKey=97d7d915ac3f892523687af25b24cf8f51e6';
const TURN_FETCH_TIMEOUT_MS = 4_000;
const TURN_FALLBACK: RTCIceServer[] = [
  'turn:global.relay.metered.ca:80',
  'turn:global.relay.metered.ca:80?transport=tcp',
  'turn:global.relay.metered.ca:443',
  'turns:global.relay.metered.ca:443?transport=tcp',
].map((urls) => ({
  urls,
  username: '01ece1d1286f2002236f4164',
  credential: 'V+UQ5Ewas7iiZNUW',
}));
const TURN_CACHE_MS = 30 * 60_000;

export type PvpRole = 'HOST' | 'CLIENT';

export interface PvpMatchContext {
  getWorldSeed: () => number;
  getDestroyedCellIds: () => number[];
  getNextRematchSeed: () => number;
}

export interface PvpCallbacks {
  onPresenceUpdated?: (snapshot: PvpLobbySnapshot) => void;
  onStatusChange?: (status: 'searching' | 'hosting' | 'connected' | 'disconnected', detail?: string) => void;
  onWelcome?: (msg: Extract<PvpNetworkMessage, { type: 'WELCOME' }>) => void;
  onRosterSync?: (roster: PvpRosterPlayer[], targetKos: number, maxPlayers: number, matchWinnerId: string | null) => void;
  onRemotePose?: (pose: PvpPlayerPosePacket) => void;
  onRemoteWorldRadial?: (msg: Extract<PvpNetworkMessage, { type: 'WORLD_RADIAL' }>) => void;
  onPvpDamage?: (msg: Extract<PvpNetworkMessage, { type: 'PVP_DAMAGE' }>) => void;
  onPvpKo?: (msg: Extract<PvpNetworkMessage, { type: 'PVP_KO' }>) => void;
  onPvpRespawn?: (msg: Extract<PvpNetworkMessage, { type: 'PVP_RESPAWN' }>) => void;
  onMatchOver?: (msg: Extract<PvpNetworkMessage, { type: 'PVP_MATCH_OVER' }>) => void;
  onRematch?: (msg: Extract<PvpNetworkMessage, { type: 'PVP_REMATCH' }>) => void;
  onPingUpdated?: (pingMs: number) => void;
}

interface HostPeerSlot {
  conn: DataConnection;
  peerId: string;
  slot: number;
  handle: string;
  handshakeDone: boolean;
  lastSeenMs: number;
  lastHitClaimByTarget: Map<string, number>;
  pendingOut: string[];
  hp: number;
  maxHp: number;
  invulnUntilMs: number;
  kos: number;
  deaths: number;
}

function ensureDataConnOpen(conn: DataConnection): boolean {
  const raw = conn as unknown as {
    open?: boolean;
    _open?: boolean;
    dataChannel?: RTCDataChannel;
  };
  if (!raw.open && raw.dataChannel && raw.dataChannel.readyState === 'open') {
    raw._open = true;
  }
  return Boolean(raw.open);
}

function clampText(raw: unknown, fallback: string, maxLen: number): string {
  const s = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  return (s || fallback).slice(0, maxLen);
}

function isAllowedTargetKos(n: number): n is (typeof ALLOWED_TARGET_KOS)[number] {
  return (ALLOWED_TARGET_KOS as readonly number[]).includes(n);
}

/**
 * Validates and sanitizes room records received from `/api/presence` or the public `ntfy.sh` relay.
 */
export function sanitizeRoom(raw: unknown, now = Date.now()): PvpLobbyRoom | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const roomId = typeof r.roomId === 'string' ? r.roomId.trim().toLowerCase() : '';
  if (!/^dst3d-[a-z0-9]{3,20}$/.test(roomId)) return null;

  const maxPlayers = Math.max(2, Math.min(4, Number(r.maxPlayers) || 4));
  const playerCount = Math.max(1, Math.min(maxPlayers, Number(r.playerCount) || 1));
  const rawTarget = Number(r.targetKos);
  const targetKos = isAllowedTargetKos(rawTarget) ? rawTarget : 5;
  const createdAt = Number.isFinite(Number(r.createdAt ?? r.timestamp))
    ? Number(r.createdAt ?? r.timestamp)
    : now;

  const status: PvpLobbyRoom['status'] =
    playerCount >= maxPlayers || r.status === 'full'
      ? 'full'
      : r.status === 'playing'
        ? 'playing'
        : 'waiting';

  return {
    roomId,
    roomName: clampText(r.roomName, 'Smash Arena', 32),
    hostPeerId: typeof r.hostPeerId === 'string' ? r.hostPeerId.toLowerCase() : roomId,
    hostName: clampText(r.hostName, 'Hero', 20),
    status,
    targetKos,
    playerCount,
    maxPlayers,
    createdAt,
    isQuickMatch: r.isQuickMatch === true,
  };
}

export class PvpNetworkManager {
  readonly callbacks: PvpCallbacks;
  private readonly matchCtx: PvpMatchContext;

  peer: Peer | null = null;
  role: PvpRole = 'HOST';
  localPeerId = '';
  localHandle = 'HERO';
  assignedSlot = 0;

  inMatch = false;
  isSearching = false;
  pingMs = 0;

  hostedRoomId: string | null = null;
  hostedRoomCode = '';
  hostedRoomName = '';
  hostedMaxPlayers = 4;
  hostedTargetKos = 5;
  hostedRoomCreatedAt = 0;
  matchWinnerId: string | null = null;

  private hostPeers = new Map<string, HostPeerSlot>();
  private hostSelfState = {
    hp: 100,
    maxHp: 100,
    invulnUntilMs: 0,
    kos: 0,
    deaths: 0,
  };
  private clientConn: DataConnection | null = null;
  private clientHandshakeDone = false;
  private clientHandshakeTimer: number | null = null;
  private clientHandshakeRetryTimer: number | null = null;
  private clientWelcomeResolver: ((ok: boolean) => void) | null = null;
  private clientRosterCount = 1;
  private connectingMutex = false;

  // Cloudflare Edge Durable Object WebSocket Relay (primary real-time transport)
  private edgeWs: WebSocket | null = null;
  private usingEdgeRelay = false;
  private edgeHandshakeDone = false;
  private edgeIsHostInit = false;

  private pingInterval: number | null = null;
  private presenceInterval: number | null = null;
  private roomHeartbeatTimer: number | null = null;
  private broadcastChannel: BroadcastChannel | null = null;

  private turnServers: RTCIceServer[] = [];
  private turnFetchedAt = 0;
  private readonly anonPresenceId = `${PEER_PREFIX}anon${Math.random().toString(36).slice(2, 9)}`;

  private latestPresence: PvpLobbySnapshot = {
    onlineCount: 1,
    lookingCount: 0,
    playingCount: 0,
    rooms: [],
  };

  constructor(
    initialHandle: string,
    matchCtx: PvpMatchContext,
    callbacks: PvpCallbacks
  ) {
    this.localHandle = clampText(initialHandle, 'HERO', 20);
    this.matchCtx = matchCtx;
    this.callbacks = callbacks;

    this.setupBroadcastChannel();
    this.startPresenceReporting();

    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => {
        const id = this.hostedRoomId || this.peer?.id || this.anonPresenceId;
        const payload = JSON.stringify({
          peerId: id,
          status: 'leave',
          action: 'ROOM_CLOSED',
          roomId: this.hostedRoomId ?? undefined,
        });
        navigator.sendBeacon?.('/api/presence', payload);
        if (this.hostedRoomId) {
          navigator.sendBeacon?.(
            GLOBAL_ROOMS_ENDPOINT,
            JSON.stringify({ action: 'ROOM_CLOSED', roomId: this.hostedRoomId })
          );
        }
      });
    }
  }

  setHandle(handle: string): void {
    this.localHandle = clampText(handle, 'HERO', 20);
    if (this.usingEdgeRelay && this.edgeWs && this.edgeWs.readyState === WebSocket.OPEN && this.inMatch) {
      try {
        this.edgeWs.send(
          JSON.stringify({
            type: 'HANDSHAKE',
            username: this.localHandle,
            protocolVersion: PVP_PROTOCOL_VERSION,
          })
        );
      } catch {
        // ignore
      }
      return;
    }
    if (this.role === 'HOST' && this.inMatch) {
      this.broadcastRoster();
    }
  }

  getLatestPresence(): PvpLobbySnapshot {
    return this.latestPresence;
  }

  getTotalPlayerCount(): number {
    if (!this.inMatch) return 1;
    if (this.usingEdgeRelay) return this.clientRosterCount;
    if (this.role === 'HOST') return 1 + this.hostPeers.size;
    return this.clientRosterCount;
  }

  private ensureLocalIdentity(customCode?: string): string {
    const cleanCustom = customCode
      ? customCode.trim().toLowerCase().replace(PEER_PREFIX, '').replace(/[^a-z0-9]/g, '')
      : '';
    if (cleanCustom.length >= 3) {
      const code = cleanCustom.slice(0, 16);
      this.localPeerId = `${PEER_PREFIX}${code}`;
      return code;
    }
    if (this.localPeerId && this.localPeerId.startsWith(PEER_PREFIX)) {
      return this.localPeerId.slice(PEER_PREFIX.length);
    }
    const randomCode = Math.random().toString(36).substring(2, 7).padEnd(5, 'x');
    this.localPeerId = `${PEER_PREFIX}${randomCode}`;
    return randomCode;
  }

  // --- Same-browser multi-tab discovery ---
  private setupBroadcastChannel(): void {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      this.broadcastChannel = new BroadcastChannel('destructinate_p2p_channel');
      this.broadcastChannel.onmessage = (event) => {
        const data = event.data as {
          type?: string;
          peerId?: string;
          roomId?: string;
          createdAt?: number;
        } | null;
        if (
          (data?.type !== 'ROOM_READY' && data?.type !== 'SEARCHING') ||
          !this.isSearching ||
          this.connectingMutex ||
          this.getTotalPlayerCount() > 1 ||
          (this.role === 'CLIENT' && this.inMatch)
        ) {
          return;
        }
        const remoteRoomId = data.roomId || data.peerId;
        const myId = this.hostedRoomId || this.localPeerId;
        if (!remoteRoomId || !myId || remoteRoomId === myId) return;

        // Tie-breaker: newer room (or lexicographically greater peerId) joins the older room
        const remoteCreated = Number(data.createdAt) || 0;
        const myCreated = this.hostedRoomCreatedAt || Date.now();
        const shouldJoin =
          remoteCreated > 0 && this.hostedRoomCreatedAt > 0 && remoteCreated !== myCreated
            ? myCreated > remoteCreated
            : myId > remoteRoomId;
        if (shouldJoin) {
          void this.connectToPeer(remoteRoomId);
        }
      };
    } catch {
      this.broadcastChannel = null;
    }
  }

  private broadcastLocalSearch(): void {
    const activeId = this.hostedRoomId || this.localPeerId;
    if (this.broadcastChannel && activeId) {
      this.broadcastChannel.postMessage({
        type: this.hostedRoomId ? 'ROOM_READY' : 'SEARCHING',
        roomId: this.hostedRoomId || undefined,
        peerId: activeId,
        createdAt: this.hostedRoomCreatedAt || Date.now(),
        username: this.localHandle,
      });
    }
  }

  private async getIceServers(): Promise<RTCIceServer[]> {
    if (this.turnServers.length === 0 || Date.now() - this.turnFetchedAt > TURN_CACHE_MS) {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), TURN_FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(TURN_CREDENTIALS_URL, {
          signal: controller.signal,
          cache: 'no-store',
        });
        if (res.ok) {
          const data = (await res.json()) as unknown;
          if (Array.isArray(data)) {
            const turn = data.filter((s): s is RTCIceServer => {
              if (!s || typeof s !== 'object') return false;
              const urls = (s as RTCIceServer).urls;
              const list = Array.isArray(urls) ? urls : [urls];
              return (
                list.length > 0 &&
                list.every((u) => typeof u === 'string' && /^turns?:/.test(u))
              );
            });
            if (turn.length > 0) {
              this.turnServers = turn;
              this.turnFetchedAt = Date.now();
            }
          }
        }
      } catch {
        // fallback to TURN_FALLBACK
      } finally {
        clearTimeout(timer);
      }
    }
    return [
      ...STUN_SERVERS,
      ...(this.turnServers.length > 0 ? this.turnServers : TURN_FALLBACK),
    ];
  }

  async initPeer(customCode?: string): Promise<string> {
    const cleanCustom = customCode
      ? customCode.trim().toLowerCase().replace(PEER_PREFIX, '').replace(/[^a-z0-9]/g, '')
      : undefined;

    if (this.peer && !this.peer.destroyed && this.peer.open) {
      const currentCode = this.peer.id.replace(PEER_PREFIX, '');
      if (!cleanCustom || currentCode === cleanCustom) {
        this.localPeerId = this.peer.id;
        return currentCode;
      }
      this.peer.destroy();
      this.peer = null;
    }

    if (this.peer && !this.peer.destroyed && this.peer.disconnected) {
      this.peer.destroy();
      this.peer = null;
    }

    const iceServers = await this.getIceServers();

    return new Promise((resolve, reject) => {
      const randomCode = Math.random().toString(36).substring(2, 7).padEnd(5, 'x');
      const fullId = cleanCustom ? `${PEER_PREFIX}${cleanCustom}` : `${PEER_PREFIX}${randomCode}`;
      const peer = new Peer(fullId, { config: { iceServers }, debug: 0 });
      this.peer = peer;

      peer.on('open', (id) => {
        this.localPeerId = id;
        this.setupIncomingConnections(peer);
        resolve(id.replace(PEER_PREFIX, ''));
      });

      peer.on('disconnected', () => {
        if (!peer.destroyed) {
          try {
            peer.reconnect();
          } catch {
            // ignore
          }
        }
      });

      peer.on('error', (err: Error & { type?: string }) => {
        if (err.type === 'unavailable-id') {
          peer.destroy();
          if (this.peer === peer) this.peer = null;
          this.initPeer().then(resolve).catch(reject);
        } else if (!peer.open) {
          reject(err);
        }
      });
    });
  }

  private getFreeSlot(): number | null {
    const used = new Set<number>([0]);
    for (const entry of this.hostPeers.values()) {
      used.add(entry.slot);
    }
    for (let s = 1; s < this.hostedMaxPlayers; s++) {
      if (!used.has(s)) return s;
    }
    return null;
  }

  private setupIncomingConnections(peer: Peer): void {
    peer.on('connection', (conn) => {
      // Accept incoming connections when hosting OR actively searching in Quick Match
      if (this.usingEdgeRelay || this.role !== 'HOST' || (!this.hostedRoomId && !this.isSearching)) {
        const reject = () => {
          if (!ensureDataConnOpen(conn)) return;
          try {
            conn.send(JSON.stringify({ type: 'ROOM_FULL', reason: 'Not hosting' }));
          } catch {
            // ignore
          }
          setTimeout(() => {
            try {
              conn.close();
            } catch {
              // ignore
            }
          }, 80);
        };
        if (ensureDataConnOpen(conn)) reject();
        else conn.on('open', reject);
        return;
      }

      if (!this.hostedRoomId) {
        const code = peer.id.replace(PEER_PREFIX, '');
        this.hostedRoomId = peer.id;
        this.hostedRoomCode = code.toUpperCase();
        this.hostedRoomName = `${this.localHandle}'s Arena`;
        this.hostedRoomCreatedAt = Date.now();
        this.inMatch = true;
      }

      const assignedSlot = this.getFreeSlot();
      if (assignedSlot === null) {
        const rejectFull = () => {
          if (!ensureDataConnOpen(conn)) return;
          try {
            conn.send(
              JSON.stringify({
                type: 'ROOM_FULL',
                reason: `Room full (${this.hostedMaxPlayers}/${this.hostedMaxPlayers})`,
              })
            );
          } catch {
            // ignore
          }
          setTimeout(() => {
            try {
              conn.close();
            } catch {
              // ignore
            }
          }, 120);
        };
        if (ensureDataConnOpen(conn)) rejectFull();
        else conn.on('open', rejectFull);
        return;
      }

      const peerId = conn.peer;
      const slotEntry: HostPeerSlot = {
        conn,
        peerId,
        slot: assignedSlot,
        handle: 'Challenger',
        handshakeDone: false,
        lastSeenMs: Date.now(),
        lastHitClaimByTarget: new Map(),
        pendingOut: [],
        hp: 100,
        maxHp: 100,
        invulnUntilMs: Date.now() + 2400,
        kos: 0,
        deaths: 0,
      };
      this.hostPeers.set(peerId, slotEntry);

      const flushPending = () => {
        if (!ensureDataConnOpen(conn) || slotEntry.pendingOut.length === 0) return;
        const queued = slotEntry.pendingOut.splice(0, slotEntry.pendingOut.length);
        for (let i = 0; i < queued.length; i++) {
          try {
            conn.send(queued[i]);
          } catch {
            // ignore
          }
        }
      };

      conn.on('open', flushPending);

      conn.on('data', (raw: unknown) => {
        slotEntry.lastSeenMs = Date.now();
        ensureDataConnOpen(conn);
        flushPending();
        try {
          const msg = (typeof raw === 'string' ? JSON.parse(raw) : raw) as PvpNetworkMessage;
          if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
          this.handleHostMessage(slotEntry, msg);
        } catch {
          // ignore malformed packet
        }
      });

      const onDrop = () => {
        if (this.hostPeers.get(peerId) !== slotEntry) return;
        this.hostPeers.delete(peerId);
        this.broadcastRoster();
        void this.publishRoomHeartbeat();
        this.callbacks.onStatusChange?.(
          'connected',
          `${slotEntry.handle} left (${this.getTotalPlayerCount()}/${this.hostedMaxPlayers})`
        );
      };

      conn.on('close', onDrop);
      conn.on('iceStateChanged', (state: RTCIceConnectionState) => {
        if (state === 'failed' || state === 'closed') {
          onDrop();
        }
      });
    });
  }

  private buildRoster(): PvpRosterPlayer[] {
    const list: PvpRosterPlayer[] = [
      {
        peerId: this.localPeerId || 'host',
        handle: this.localHandle,
        colorSlot: 0,
        hp: this.hostSelfState.hp,
        maxHp: this.hostSelfState.maxHp,
        kos: this.hostSelfState.kos,
        deaths: this.hostSelfState.deaths,
      },
    ];
    for (const p of this.hostPeers.values()) {
      if (!p.handshakeDone) continue;
      list.push({
        peerId: p.peerId,
        handle: p.handle,
        colorSlot: p.slot,
        hp: p.hp,
        maxHp: p.maxHp,
        kos: p.kos,
        deaths: p.deaths,
      });
    }
    list.sort((a, b) => a.colorSlot - b.colorSlot);
    return list;
  }

  private sendToConn(conn: DataConnection, msg: PvpNetworkMessage): void {
    const serialized = JSON.stringify(msg);
    if (ensureDataConnOpen(conn)) {
      try {
        conn.send(serialized);
        return;
      } catch {
        // fall through to queue if host slot exists
      }
    }
    const slot = this.hostPeers.get(conn.peer);
    if (slot && slot.pendingOut.length < 32) {
      slot.pendingOut.push(serialized);
      window.setTimeout(() => {
        if (ensureDataConnOpen(slot.conn) && slot.pendingOut.length > 0) {
          const queued = slot.pendingOut.splice(0, slot.pendingOut.length);
          for (let i = 0; i < queued.length; i++) {
            try {
              slot.conn.send(queued[i]);
            } catch {
              // ignore
            }
          }
        }
      }, 40);
    }
  }

  private broadcastAllAsHost(msg: PvpNetworkMessage, excludePeerId?: string): void {
    const serialized = JSON.stringify(msg);
    for (const entry of this.hostPeers.values()) {
      if (!entry.handshakeDone || entry.peerId === excludePeerId) continue;
      if (ensureDataConnOpen(entry.conn)) {
        try {
          entry.conn.send(serialized);
        } catch {
          // ignore
        }
      } else if (msg.type !== 'POSE' && entry.pendingOut.length < 32) {
        entry.pendingOut.push(serialized);
      }
    }
  }

  private broadcastRoster(): void {
    if (this.role !== 'HOST') return;
    const roster = this.buildRoster();
    this.broadcastAllAsHost({
      type: 'ROSTER_SYNC',
      roster,
      targetKos: this.hostedTargetKos,
      maxPlayers: this.hostedMaxPlayers,
      matchWinnerId: this.matchWinnerId,
    });
    this.callbacks.onRosterSync?.(
      roster,
      this.hostedTargetKos,
      this.hostedMaxPlayers,
      this.matchWinnerId
    );
  }

  private handleHostMessage(sender: HostPeerSlot, msg: PvpNetworkMessage): void {
    if (msg.type === 'PING') {
      this.sendToConn(sender.conn, { type: 'PONG', t: msg.t });
      return;
    }

    if (msg.type === 'PONG') {
      this.pingMs = Math.max(1, Math.round(performance.now() - msg.t));
      this.callbacks.onPingUpdated?.(this.pingMs);
      return;
    }

    if (msg.type === 'HANDSHAKE') {
      if (msg.protocolVersion !== PVP_PROTOCOL_VERSION) {
        this.sendToConn(sender.conn, {
          type: 'VERSION_MISMATCH',
          reason: 'Version mismatch — refresh the page to update Destructinate',
        });
        setTimeout(() => {
          try {
            sender.conn.close();
          } catch {
            // ignore
          }
        }, 120);
        return;
      }

      const wasDone = sender.handshakeDone;
      sender.handle = clampText(msg.username, `Hero-${sender.slot + 1}`, 20);
      sender.handshakeDone = true;
      if (!wasDone) {
        sender.invulnUntilMs = Date.now() + 2400;
      }
      this.isSearching = false;
      this.inMatch = true;

      const roster = this.buildRoster();
      this.sendToConn(sender.conn, {
        type: 'WELCOME',
        protocolVersion: PVP_PROTOCOL_VERSION,
        roomCode: this.hostedRoomCode,
        worldSeed: this.matchCtx.getWorldSeed(),
        targetKos: this.hostedTargetKos,
        maxPlayers: this.hostedMaxPlayers,
        assignedSlot: sender.slot,
        destroyedCellIds: this.matchCtx.getDestroyedCellIds(),
        roster,
        matchWinnerId: this.matchWinnerId,
      });

      this.broadcastRoster();
      if (!wasDone) {
        void this.publishRoomHeartbeat();
        this.callbacks.onStatusChange?.(
          'connected',
          `${sender.handle} joined (${this.getTotalPlayerCount()}/${this.hostedMaxPlayers})`
        );
        void this.reportPresence('playing');
      }
      return;
    }

    if (!sender.handshakeDone) return;

    if (msg.type === 'POSE') {
      // Force authoritative peer ID & latest HP
      const pose: PvpPlayerPosePacket = {
        ...msg.pose,
        id: sender.peerId,
        hp: sender.hp,
      };
      this.broadcastAllAsHost({ type: 'POSE', pose }, sender.peerId);
      this.callbacks.onRemotePose?.(pose);
      return;
    }

    if (msg.type === 'WORLD_RADIAL') {
      const fwd = { ...msg, id: sender.peerId };
      this.broadcastAllAsHost(fwd, sender.peerId);
      this.callbacks.onRemoteWorldRadial?.(fwd);
      return;
    }

    if (msg.type === 'PVP_RESPAWN') {
      sender.hp = sender.maxHp;
      sender.invulnUntilMs = Date.now() + 2200;
      const respMsg: PvpNetworkMessage = {
        type: 'PVP_RESPAWN',
        actorId: sender.peerId,
        pos: msg.pos,
        hp: sender.maxHp,
      };
      this.broadcastAllAsHost(respMsg, sender.peerId);
      this.callbacks.onPvpRespawn?.(respMsg);
      this.broadcastRoster();
      return;
    }

    if (msg.type === 'HIT_CLAIM') {
      this.resolveHostHitClaim(sender.peerId, msg.targetId, msg.damage, msg.impulse, msg.impactPos, msg.move);
    }
  }

  private resolveHostHitClaim(
    attackerId: string,
    targetId: string,
    rawDamage: number,
    impulse: Vec3Tuple,
    impactPos: Vec3Tuple,
    move: PvpMoveKind
  ): void {
    if (this.matchWinnerId) return;
    if (attackerId === targetId) return;

    const now = Date.now();
    const attackerSlot = attackerId === this.localPeerId ? null : this.hostPeers.get(attackerId);
    if (attackerId !== this.localPeerId && !attackerSlot) return;

    // 100ms per-attacker-target debounce to prevent duplicate hit bursts
    if (attackerSlot) {
      const lastHit = attackerSlot.lastHitClaimByTarget.get(targetId) ?? 0;
      if (now - lastHit < 90) return;
      attackerSlot.lastHitClaimByTarget.set(targetId, now);
    }

    const damage = Math.max(1, Math.min(45, Math.round(rawDamage)));
    const clampComp = (v: number) => Math.max(-55, Math.min(55, Number.isFinite(v) ? v : 0));
    const safeImpulse: Vec3Tuple = [
      clampComp(impulse[0]),
      clampComp(impulse[1]),
      clampComp(impulse[2]),
    ];

    const isTargetHost = targetId === this.localPeerId;
    const targetPeer = isTargetHost ? null : this.hostPeers.get(targetId);
    if (!isTargetHost && !targetPeer) return;

    const targetState = isTargetHost ? this.hostSelfState : targetPeer!;
    if (targetState.hp <= 0 || now < targetState.invulnUntilMs) return;

    targetState.hp = Math.max(0, targetState.hp - damage);
    const dmgMsg: Extract<PvpNetworkMessage, { type: 'PVP_DAMAGE' }> = {
      type: 'PVP_DAMAGE',
      attackerId,
      targetId,
      damage,
      newHp: targetState.hp,
      impulse: safeImpulse,
      impactPos,
      move,
    };

    this.broadcastAllAsHost(dmgMsg);
    this.callbacks.onPvpDamage?.(dmgMsg);

    if (targetState.hp === 0) {
      targetState.deaths += 1;
      const attackerState = attackerId === this.localPeerId ? this.hostSelfState : attackerSlot!;
      attackerState.kos += 1;

      const attackerName =
        attackerId === this.localPeerId ? this.localHandle : attackerSlot!.handle;
      const attackerColor = attackerId === this.localPeerId ? 0 : attackerSlot!.slot;
      const targetName = isTargetHost ? this.localHandle : targetPeer!.handle;

      const koMsg: Extract<PvpNetworkMessage, { type: 'PVP_KO' }> = {
        type: 'PVP_KO',
        attackerId,
        attackerName,
        targetId,
        targetName,
        attackerKos: attackerState.kos,
        targetDeaths: targetState.deaths,
        impactPos,
      };
      this.broadcastAllAsHost(koMsg);
      this.callbacks.onPvpKo?.(koMsg);

      if (attackerState.kos >= this.hostedTargetKos) {
        this.matchWinnerId = attackerId;
        const roster = this.buildRoster();
        const overMsg: Extract<PvpNetworkMessage, { type: 'PVP_MATCH_OVER' }> = {
          type: 'PVP_MATCH_OVER',
          winnerId: attackerId,
          winnerName: attackerName,
          winnerSlot: attackerColor,
          roster,
        };
        this.broadcastAllAsHost(overMsg);
        this.callbacks.onMatchOver?.(overMsg);
      }
      this.broadcastRoster();
    }
  }

  // --- Cloudflare Edge Durable Object WebSocket Relay ---
  private connectEdgeRelay(
    cleanCode: string,
    mode: 'host' | 'join',
    hostInit?: { seed: number; maxPlayers: number; targetKos: number; destroyedIds: number[] }
  ): Promise<'connected' | 'rejected' | 'unavailable'> {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      return Promise.resolve('unavailable');
    }

    const myCode =
      mode === 'host' ? this.ensureLocalIdentity(cleanCode) : this.ensureLocalIdentity();
    const myPeerId = `${PEER_PREFIX}${myCode}`;
    if (mode === 'join' && myCode === cleanCode) {
      // Avoid peerId collision with host's room code
      this.localPeerId = '';
      this.ensureLocalIdentity();
    }

    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const params = new URLSearchParams({
      mode,
      peerId: this.localPeerId || myPeerId,
    });
    if (mode === 'host' && hostInit) {
      params.set('seed', String(hostInit.seed >>> 0));
      params.set('maxPlayers', String(hostInit.maxPlayers));
      params.set('targetKos', String(hostInit.targetKos));
      if (hostInit.destroyedIds.length > 0 && hostInit.destroyedIds.length <= 450) {
        params.set('destroyed', hostInit.destroyedIds.join(','));
      }
    }

    const wsUrl = `${wsProto}//${window.location.host}/api/room/${encodeURIComponent(cleanCode)}/ws?${params.toString()}`;

    return new Promise((resolve) => {
      let settled = false;
      let opened = false;
      let retryTimer: number | null = null;

      const finish = (outcome: 'connected' | 'rejected' | 'unavailable') => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (retryTimer !== null) {
          clearInterval(retryTimer);
          retryTimer = null;
        }
        resolve(outcome);
      };

      let ws: WebSocket;
      try {
        ws = new WebSocket(wsUrl);
      } catch {
        finish('unavailable');
        return;
      }

      this.edgeWs = ws;
      this.usingEdgeRelay = true;
      this.edgeHandshakeDone = false;
      this.edgeIsHostInit = mode === 'host';
      this.role = mode === 'host' ? 'HOST' : 'CLIENT';

      const sendHandshake = () => {
        if (ws.readyState !== WebSocket.OPEN) return;
        try {
          ws.send(
            JSON.stringify({
              type: 'HANDSHAKE',
              username: this.localHandle,
              protocolVersion: PVP_PROTOCOL_VERSION,
            })
          );
        } catch {
          // ignore
        }
      };

      const timeout = window.setTimeout(() => {
        if (!this.edgeHandshakeDone) {
          if (this.edgeWs === ws) {
            this.edgeWs = null;
            this.usingEdgeRelay = false;
          }
          try {
            ws.close();
          } catch {
            // ignore
          }
          finish(opened ? 'rejected' : 'unavailable');
        }
      }, 3800);

      ws.onopen = () => {
        if (this.edgeWs !== ws) return;
        opened = true;
        sendHandshake();
        retryTimer = window.setInterval(() => {
          if (!this.edgeHandshakeDone && this.edgeWs === ws) {
            sendHandshake();
          }
        }, 900);
      };

      ws.onmessage = (ev) => {
        if (this.edgeWs !== ws) return;
        try {
          const msg = JSON.parse(String(ev.data)) as PvpNetworkMessage;
          if (!msg || typeof msg.type !== 'string') return;

          if (msg.type === 'ROOM_FULL' || msg.type === 'VERSION_MISMATCH') {
            this.edgeWs = null;
            this.usingEdgeRelay = false;
            this.inMatch = false;
            try {
              ws.close();
            } catch {
              // ignore
            }
            finish('rejected');
            if (settled && this.edgeHandshakeDone) {
              this.callbacks.onStatusChange?.('disconnected', msg.reason);
            }
            return;
          }

          if (msg.type === 'WELCOME') {
            const firstWelcome = !this.edgeHandshakeDone;
            this.edgeHandshakeDone = true;
            this.isSearching = false;
            this.inMatch = true;
            this.assignedSlot = msg.assignedSlot;
            this.hostedRoomCode = msg.roomCode;
            this.hostedMaxPlayers = msg.maxPlayers;
            this.hostedTargetKos = msg.targetKos;
            this.matchWinnerId = msg.matchWinnerId;
            this.clientRosterCount = Math.max(1, msg.roster.length);

            if (firstWelcome) {
              this.startPingHeartbeat();
              if (!this.edgeIsHostInit) {
                this.callbacks.onWelcome?.(msg);
                this.callbacks.onStatusChange?.('connected', `Joined room ${msg.roomCode}`);
                void this.reportPresence('playing');
              }
              this.callbacks.onRosterSync?.(
                msg.roster,
                msg.targetKos,
                msg.maxPlayers,
                msg.matchWinnerId
              );
              finish('connected');
            }
            return;
          }

          this.handleEdgeOrClientGameplayMessage(msg);
        } catch {
          // ignore malformed packet
        }
      };

      ws.onclose = () => {
        if (this.edgeWs !== ws) return;
        this.edgeWs = null;
        const wasActive = this.edgeHandshakeDone && this.inMatch;
        this.usingEdgeRelay = false;
        this.edgeHandshakeDone = false;
        if (!settled) {
          finish(opened ? 'rejected' : 'unavailable');
          return;
        }
        if (wasActive) {
          this.inMatch = false;
          this.stopPingHeartbeat();
          void this.closeHostedRoom();
          this.callbacks.onStatusChange?.('disconnected', 'Connection to arena closed');
          void this.reportPresence('menu');
        }
      };

      ws.onerror = () => {
        if (!settled && !opened) {
          if (this.edgeWs === ws) {
            this.edgeWs = null;
            this.usingEdgeRelay = false;
          }
          finish('unavailable');
        }
      };
    });
  }

  private handleEdgeOrClientGameplayMessage(msg: PvpNetworkMessage): void {
    if (msg.type === 'PING') {
      if (this.usingEdgeRelay && this.edgeWs?.readyState === WebSocket.OPEN) {
        this.edgeWs.send(JSON.stringify({ type: 'PONG', t: msg.t }));
      } else if (this.clientConn) {
        this.sendToConn(this.clientConn, { type: 'PONG', t: msg.t });
      }
      return;
    }
    if (msg.type === 'PONG') {
      this.pingMs = Math.max(1, Math.round(performance.now() - msg.t));
      this.callbacks.onPingUpdated?.(this.pingMs);
      return;
    }

    switch (msg.type) {
      case 'ROSTER_SYNC': {
        const prevCount = this.clientRosterCount;
        this.matchWinnerId = msg.matchWinnerId;
        this.hostedTargetKos = msg.targetKos;
        this.hostedMaxPlayers = msg.maxPlayers;
        this.clientRosterCount = Math.max(1, msg.roster.length);
        // If using Edge Relay and original host left, promote lowest-slot survivor to room leader
        if (
          this.usingEdgeRelay &&
          msg.roster.length > 0 &&
          msg.roster[0].peerId === this.localPeerId &&
          this.role !== 'HOST'
        ) {
          this.role = 'HOST';
        }
        if (this.usingEdgeRelay && this.role === 'HOST' && msg.roster.length !== prevCount) {
          if (msg.roster.length > 1) {
            this.isSearching = false;
            this.callbacks.onStatusChange?.(
              'connected',
              `Arena active (${msg.roster.length}/${msg.maxPlayers})`
            );
          }
          void this.publishRoomHeartbeat();
        }
        this.callbacks.onRosterSync?.(
          msg.roster,
          msg.targetKos,
          msg.maxPlayers,
          msg.matchWinnerId
        );
        break;
      }
      case 'POSE':
        this.callbacks.onRemotePose?.(msg.pose);
        break;
      case 'WORLD_RADIAL':
        this.callbacks.onRemoteWorldRadial?.(msg);
        break;
      case 'PVP_DAMAGE':
        this.callbacks.onPvpDamage?.(msg);
        break;
      case 'PVP_KO':
        this.callbacks.onPvpKo?.(msg);
        break;
      case 'PVP_RESPAWN':
        this.callbacks.onPvpRespawn?.(msg);
        break;
      case 'PVP_MATCH_OVER':
        this.matchWinnerId = msg.winnerId;
        this.callbacks.onMatchOver?.(msg);
        this.callbacks.onRosterSync?.(
          msg.roster,
          this.hostedTargetKos,
          this.hostedMaxPlayers,
          msg.winnerId
        );
        break;
      case 'PVP_REMATCH':
        this.matchWinnerId = null;
        this.hostedTargetKos = msg.targetKos;
        this.callbacks.onRematch?.(msg);
        this.callbacks.onRosterSync?.(msg.roster, msg.targetKos, this.hostedMaxPlayers, null);
        break;
    }
  }

  // --- Client connection (Edge WebSocket primary + PeerJS WebRTC fallback) ---
  async connectToPeer(roomCodeOrId: string): Promise<boolean> {
    if (this.connectingMutex) return false;
    const cleanCode = roomCodeOrId
      .trim()
      .toLowerCase()
      .replace(PEER_PREFIX, '')
      .replace(/[^a-z0-9]/g, '');
    if (cleanCode.length < 3) return false;

    const prevRole = this.role;
    this.connectingMutex = true;

    try {
      await this.closeHostedRoom();
      if (this.edgeWs) {
        const old = this.edgeWs;
        this.edgeWs = null;
        this.usingEdgeRelay = false;
        try {
          old.close();
        } catch {
          // ignore
        }
      }

      // 1. Try ultra-reliable Cloudflare Edge Durable Object WebSocket Relay first (~25ms)
      const edgeOutcome = await this.connectEdgeRelay(cleanCode, 'join');
      if (edgeOutcome === 'connected') {
        return true;
      }
      if (edgeOutcome === 'rejected') {
        this.role = prevRole;
        return false;
      }

      // 2. Fallback to direct PeerJS WebRTC DataChannel (e.g. standalone local Vite dev)
      const targetPeerId = `${PEER_PREFIX}${cleanCode}`;
      await this.initPeer();
      if (!this.peer || !this.peer.open) {
        this.role = prevRole;
        return false;
      }
      if (this.peer.id === targetPeerId) {
        this.role = prevRole;
        return false;
      }

      if (this.clientConn) {
        try {
          this.clientConn.close();
        } catch {
          // ignore
        }
        this.clientConn = null;
      }

      const ok = await new Promise<boolean>((resolve) => {
        const outgoing = this.peer!.connect(targetPeerId, { reliable: true });
        this.role = 'CLIENT';
        this.clientConn = outgoing;
        this.clientHandshakeDone = false;
        let settled = false;

        const finish = (res: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          if (this.clientWelcomeResolver) {
            this.clientWelcomeResolver = null;
          }
          if (!res) {
            this.role = prevRole;
          }
          resolve(res);
        };

        this.clientWelcomeResolver = finish;

        const timeout = window.setTimeout(() => {
          if (!this.clientHandshakeDone) {
            try {
              outgoing.close();
            } catch {
              // ignore
            }
            if (this.clientConn === outgoing) this.clientConn = null;
            finish(false);
          }
        }, CONNECT_TIMEOUT_MS + 2000);

        outgoing.on('open', () => {
          this.attachClientHandlers(outgoing);
        });

        outgoing.on('error', () => {
          if (!this.clientHandshakeDone) {
            if (this.clientConn === outgoing) this.clientConn = null;
            finish(false);
          }
        });
      });

      return ok;
    } finally {
      this.connectingMutex = false;
    }
  }

  private attachClientHandlers(conn: DataConnection): void {
    const sendHandshake = () => {
      this.sendToConn(conn, {
        type: 'HANDSHAKE',
        username: this.localHandle,
        protocolVersion: PVP_PROTOCOL_VERSION,
      });
    };

    sendHandshake();
    if (this.clientHandshakeRetryTimer !== null) {
      clearInterval(this.clientHandshakeRetryTimer);
    }
    this.clientHandshakeRetryTimer = window.setInterval(() => {
      if (!this.clientHandshakeDone && this.clientConn === conn) {
        sendHandshake();
      }
    }, 1000);

    if (this.clientHandshakeTimer !== null) clearTimeout(this.clientHandshakeTimer);
    this.clientHandshakeTimer = window.setTimeout(() => {
      if (!this.clientHandshakeDone) {
        this.handleClientDisconnect('Host did not respond');
      }
    }, HANDSHAKE_TIMEOUT_MS);

    conn.on('data', (raw: unknown) => {
      if (conn !== this.clientConn) return;
      try {
        const msg = (typeof raw === 'string' ? JSON.parse(raw) : raw) as PvpNetworkMessage;
        if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
        this.handleClientMessage(msg);
      } catch {
        // ignore
      }
    });

    conn.on('close', () => {
      if (conn === this.clientConn) this.handleClientDisconnect('Host closed the room');
    });

    conn.on('iceStateChanged', (state: RTCIceConnectionState) => {
      if ((state === 'failed' || state === 'closed') && conn === this.clientConn) {
        this.handleClientDisconnect('Connection lost');
      }
    });
  }

  private handleClientMessage(msg: PvpNetworkMessage): void {
    if (msg.type === 'PING' || msg.type === 'PONG') {
      this.handleEdgeOrClientGameplayMessage(msg);
      return;
    }
    if (msg.type === 'ROOM_FULL' || msg.type === 'VERSION_MISMATCH') {
      this.handleClientDisconnect(msg.reason);
      return;
    }

    if (msg.type === 'WELCOME') {
      if (this.clientHandshakeDone) return;
      this.clientHandshakeDone = true;
      if (this.clientHandshakeTimer !== null) {
        clearTimeout(this.clientHandshakeTimer);
        this.clientHandshakeTimer = null;
      }
      if (this.clientHandshakeRetryTimer !== null) {
        clearInterval(this.clientHandshakeRetryTimer);
        this.clientHandshakeRetryTimer = null;
      }
      this.isSearching = false;
      this.inMatch = true;
      this.assignedSlot = msg.assignedSlot;
      this.hostedRoomCode = msg.roomCode;
      this.hostedMaxPlayers = msg.maxPlayers;
      this.hostedTargetKos = msg.targetKos;
      this.matchWinnerId = msg.matchWinnerId;
      this.clientRosterCount = Math.max(1, msg.roster.length);

      this.startPingHeartbeat();
      this.callbacks.onWelcome?.(msg);
      this.callbacks.onRosterSync?.(
        msg.roster,
        msg.targetKos,
        msg.maxPlayers,
        msg.matchWinnerId
      );
      this.callbacks.onStatusChange?.('connected', `Joined room ${msg.roomCode}`);
      void this.reportPresence('playing');
      if (this.clientWelcomeResolver) {
        const res = this.clientWelcomeResolver;
        this.clientWelcomeResolver = null;
        res(true);
      }
      return;
    }

    if (!this.clientHandshakeDone) return;
    this.handleEdgeOrClientGameplayMessage(msg);
  }

  private handleClientDisconnect(reason: string): void {
    if (this.clientWelcomeResolver) {
      const res = this.clientWelcomeResolver;
      this.clientWelcomeResolver = null;
      res(false);
    }
    const wasInMatch = this.inMatch;
    this.inMatch = false;
    this.isSearching = false;
    this.clientHandshakeDone = false;
    this.clientRosterCount = 1;
    if (this.clientHandshakeTimer !== null) {
      clearTimeout(this.clientHandshakeTimer);
      this.clientHandshakeTimer = null;
    }
    if (this.clientHandshakeRetryTimer !== null) {
      clearInterval(this.clientHandshakeRetryTimer);
      this.clientHandshakeRetryTimer = null;
    }
    this.stopPingHeartbeat();
    if (this.clientConn) {
      const c = this.clientConn;
      this.clientConn = null;
      try {
        c.close();
      } catch {
        // ignore
      }
    }
    if (wasInMatch) {
      this.callbacks.onStatusChange?.('disconnected', reason);
    }
    void this.reportPresence('menu');
  }

  // --- Outbound gameplay senders (used by main.ts) ---
  private sendEdge(msg: PvpNetworkMessage): boolean {
    if (!this.usingEdgeRelay || !this.edgeWs || this.edgeWs.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      this.edgeWs.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  sendPose(pose: PvpPlayerPosePacket): void {
    if (!this.inMatch) return;
    if (this.sendEdge({ type: 'POSE', pose })) return;
    if (this.role === 'HOST') {
      this.broadcastAllAsHost({ type: 'POSE', pose });
    } else if (this.clientConn) {
      this.sendToConn(this.clientConn, { type: 'POSE', pose });
    }
  }

  sendWorldRadial(
    pos: Vec3Tuple,
    radius: number,
    maxDamage: number,
    baseImpulse: number,
    damageType: 'punch' | 'slam' | 'wallkick',
    destroyedCellIds?: number[]
  ): void {
    if (!this.inMatch) return;
    const msg: PvpNetworkMessage = {
      type: 'WORLD_RADIAL',
      id: this.localPeerId,
      pos,
      r: radius,
      dmg: maxDamage,
      imp: baseImpulse,
      dt: damageType,
      cids:
        destroyedCellIds && destroyedCellIds.length > 0 && destroyedCellIds.length <= 500
          ? destroyedCellIds
          : undefined,
    };
    if (this.sendEdge(msg)) return;
    if (this.role === 'HOST') {
      this.broadcastAllAsHost(msg);
    } else if (this.clientConn) {
      this.sendToConn(this.clientConn, msg);
    }
  }

  sendHitClaim(
    targetId: string,
    damage: number,
    impulse: Vec3Tuple,
    impactPos: Vec3Tuple,
    move: PvpMoveKind
  ): void {
    if (!this.inMatch || this.matchWinnerId) return;
    const claim: PvpNetworkMessage = {
      type: 'HIT_CLAIM',
      attackerId: this.localPeerId,
      targetId,
      damage,
      impulse,
      impactPos,
      move,
    };
    if (this.sendEdge(claim)) return;
    if (this.role === 'HOST') {
      this.resolveHostHitClaim(this.localPeerId, targetId, damage, impulse, impactPos, move);
    } else if (this.clientConn) {
      this.sendToConn(this.clientConn, claim);
    }
  }

  sendRespawn(pos: Vec3Tuple): void {
    if (!this.inMatch) return;
    if (
      this.sendEdge({
        type: 'PVP_RESPAWN',
        actorId: this.localPeerId,
        pos,
        hp: 100,
      })
    ) {
      return;
    }
    if (this.role === 'HOST') {
      this.hostSelfState.hp = this.hostSelfState.maxHp;
      this.hostSelfState.invulnUntilMs = Date.now() + 2200;
      const msg: Extract<PvpNetworkMessage, { type: 'PVP_RESPAWN' }> = {
        type: 'PVP_RESPAWN',
        actorId: this.localPeerId,
        pos,
        hp: this.hostSelfState.maxHp,
      };
      this.broadcastAllAsHost(msg);
      this.callbacks.onPvpRespawn?.(msg);
      this.broadcastRoster();
    } else if (this.clientConn) {
      this.sendToConn(this.clientConn, {
        type: 'PVP_RESPAWN',
        actorId: this.localPeerId,
        pos,
        hp: 100,
      });
    }
  }

  requestRematch(): void {
    if (!this.inMatch) return;
    if (this.usingEdgeRelay) {
      if (this.role !== 'HOST' && this.matchWinnerId === null) return;
      const nextSeed = this.matchCtx.getNextRematchSeed();
      this.sendEdge({ type: 'REMATCH_REQ', worldSeed: nextSeed });
      return;
    }
    if (this.role !== 'HOST') return;
    this.matchWinnerId = null;
    this.hostSelfState.hp = 100;
    this.hostSelfState.kos = 0;
    this.hostSelfState.deaths = 0;
    this.hostSelfState.invulnUntilMs = Date.now() + 2400;

    for (const p of this.hostPeers.values()) {
      p.hp = 100;
      p.kos = 0;
      p.deaths = 0;
      p.invulnUntilMs = Date.now() + 2400;
    }

    const nextSeed = this.matchCtx.getNextRematchSeed();
    const roster = this.buildRoster();
    const msg: Extract<PvpNetworkMessage, { type: 'PVP_REMATCH' }> = {
      type: 'PVP_REMATCH',
      worldSeed: nextSeed,
      targetKos: this.hostedTargetKos,
      roster,
    };
    this.broadcastAllAsHost(msg);
    this.callbacks.onRematch?.(msg);
    this.broadcastRoster();
  }

  // --- Hosting & Quick Match (Edge WebSocket primary + PeerJS WebRTC fallback) ---
  async createLobbyRoom(
    roomName?: string,
    maxPlayers = 4,
    targetKos = 5,
    isQuickMatch = false
  ): Promise<string> {
    await this.disconnectMatchOnly();

    const safeMax = Math.max(2, Math.min(4, maxPlayers));
    const safeKos = isAllowedTargetKos(targetKos) ? targetKos : 5;
    const candidateCode = this.ensureLocalIdentity();

    // 1. Try Cloudflare Edge Durable Object WebSocket Relay first
    const edgeOutcome = await this.connectEdgeRelay(candidateCode, 'host', {
      seed: this.matchCtx.getWorldSeed(),
      maxPlayers: safeMax,
      targetKos: safeKos,
      destroyedIds: this.matchCtx.getDestroyedCellIds(),
    });

    let code = candidateCode;
    if (edgeOutcome !== 'connected') {
      // 2. Fallback to PeerJS WebRTC host (e.g. local Vite dev without Worker)
      this.usingEdgeRelay = false;
      code = await this.initPeer();
      this.role = 'HOST';
      this.assignedSlot = 0;
      this.inMatch = true;
      this.matchWinnerId = null;
      this.hostSelfState = {
        hp: 100,
        maxHp: 100,
        invulnUntilMs: Date.now() + 2200,
        kos: 0,
        deaths: 0,
      };
    }

    this.hostedRoomId = `${PEER_PREFIX}${code}`;
    this.hostedRoomCode = code.toUpperCase();
    this.hostedRoomName = clampText(roomName, `${this.localHandle}'s Arena`, 32);
    this.hostedMaxPlayers = safeMax;
    this.hostedTargetKos = safeKos;
    this.hostedRoomCreatedAt = Date.now();

    await this.publishRoomHeartbeat(isQuickMatch);
    this.broadcastLocalSearch();

    if (this.roomHeartbeatTimer !== null) clearInterval(this.roomHeartbeatTimer);
    this.roomHeartbeatTimer = window.setInterval(() => {
      if (this.hostedRoomId && this.role === 'HOST') {
        if (!this.usingEdgeRelay) {
          const now = Date.now();
          let evicted = false;
          for (const [pid, slot] of this.hostPeers.entries()) {
            if (now - slot.lastSeenMs > DEAD_PEER_TIMEOUT_MS && !ensureDataConnOpen(slot.conn)) {
              this.hostPeers.delete(pid);
              evicted = true;
            }
          }
          if (evicted) this.broadcastRoster();
        }
        void this.publishRoomHeartbeat(isQuickMatch);
      }
    }, ROOM_HEARTBEAT_MS);

    this.startPingHeartbeat();
    if (!this.usingEdgeRelay) {
      this.broadcastRoster();
    }
    this.callbacks.onStatusChange?.('hosting', `Room ${this.hostedRoomCode}`);
    void this.reportPresence('searching');
    return this.hostedRoomCode;
  }

  private async publishRoomHeartbeat(isQuickMatch = false): Promise<void> {
    if (!this.hostedRoomId) return;
    const playerCount = this.getTotalPlayerCount();
    const manifest = {
      action: 'ROOM_ANNOUNCE',
      roomId: this.hostedRoomId,
      roomName: this.hostedRoomName,
      hostPeerId: this.hostedRoomId,
      hostName: this.localHandle,
      status: playerCount >= this.hostedMaxPlayers ? 'full' : playerCount > 1 ? 'playing' : 'waiting',
      targetKos: this.hostedTargetKos,
      playerCount,
      maxPlayers: this.hostedMaxPlayers,
      isQuickMatch,
      createdAt: this.hostedRoomCreatedAt,
      timestamp: Date.now(),
    };

    try {
      await fetch(GLOBAL_ROOMS_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify(manifest),
      });
    } catch {
      // ntfy unreachable; /api/presence below persists to D1
    }

    await this.reportPresence(
      playerCount > 1 ? 'playing' : 'searching',
      'update_room',
      {
        roomId: this.hostedRoomId,
        roomName: this.hostedRoomName,
        status: manifest.status,
        targetKos: this.hostedTargetKos,
        playerCount,
        maxPlayers: this.hostedMaxPlayers,
        isQuickMatch,
      }
    );
  }

  async closeHostedRoom(): Promise<void> {
    if (this.roomHeartbeatTimer !== null) {
      clearInterval(this.roomHeartbeatTimer);
      this.roomHeartbeatTimer = null;
    }
    if (this.hostedRoomId) {
      const roomId = this.hostedRoomId;
      this.hostedRoomId = null;
      this.hostedRoomCode = '';
      try {
        await fetch(GLOBAL_ROOMS_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain' },
          body: JSON.stringify({ action: 'ROOM_CLOSED', roomId }),
        });
      } catch {
        // ignore
      }
      await this.reportPresence('menu', 'close_room', { roomId });
    }
  }

  async quickMatch(
    onStatus: (title: string, sub: string) => void,
    isCancelled: () => boolean
  ): Promise<void> {
    this.isSearching = true;
    this.callbacks.onStatusChange?.('searching', 'Finding 2-4P room...');
    onStatus('Connecting to Arena Relay...', 'Allocating hero callsign & room slot...');

    const myCode = this.ensureLocalIdentity();
    const myPeerId = `${PEER_PREFIX}${myCode}`;

    const tryJoinOpen = async (onlyOlderThan?: number): Promise<boolean> => {
      const { rooms } = await this.fetchLobbyRooms();
      const myCurrentRoom = this.hostedRoomId || myPeerId;
      const open = rooms
        .filter(
          (r) =>
            r.status !== 'full' &&
            r.playerCount < r.maxPlayers &&
            r.roomId !== myCurrentRoom &&
            r.roomId !== myPeerId
        )
        .filter(
          (r) =>
            onlyOlderThan === undefined ||
            r.createdAt < onlyOlderThan ||
            (r.createdAt === onlyOlderThan && r.roomId < myCurrentRoom)
        )
        .sort(
          (a, b) =>
            Number(b.playerCount > 1) - Number(a.playerCount > 1) ||
            Number(b.isQuickMatch) - Number(a.isQuickMatch) ||
            a.createdAt - b.createdAt
        )
        .slice(0, 4);

      for (const room of open) {
        if (
          isCancelled() ||
          this.getTotalPlayerCount() > 1 ||
          (this.role === 'CLIENT' && this.inMatch)
        ) {
          return this.inMatch;
        }
        onStatus('Arena found!', `Joining ${room.hostName} (${room.playerCount}/${room.maxPlayers})...`);
        const wasHosting = this.hostedRoomId !== null;
        if (wasHosting) {
          await this.disconnectMatchOnly();
          this.isSearching = true;
        }
        if (await this.connectToPeer(room.roomId)) {
          this.isSearching = false;
          return true;
        }
        if (wasHosting && !isCancelled()) {
          await this.createLobbyRoom(`${this.localHandle}'s Quick Match`, 4, 5, true);
        }
      }
      return false;
    };

    onStatus('Scanning open arenas...', 'Looking for 2-4 player battles...');
    if (await tryJoinOpen()) return;
    if (isCancelled()) {
      this.isSearching = false;
      return;
    }

    // Nobody waiting: host a 4-player Quick Match room immediately and keep checking for older rooms
    await this.createLobbyRoom(`${this.localHandle}'s Quick Match`, 4, 5, true);
    this.isSearching = true;
    const myCreatedAt = this.hostedRoomCreatedAt;
    onStatus(
      `Hosting Room ${this.hostedRoomCode} (1/4)`,
      'Play solo in the city while challengers warp in! Up to 4 players.'
    );

    while (!isCancelled() && this.getTotalPlayerCount() <= 1 && this.role === 'HOST') {
      await new Promise((r) => window.setTimeout(r, 6_000));
      if (isCancelled() || this.getTotalPlayerCount() > 1 || this.role !== 'HOST') break;
      this.broadcastLocalSearch();
      if (await tryJoinOpen(myCreatedAt)) return;
    }
    this.isSearching = false;
  }

  async fetchLobbyRooms(): Promise<PvpLobbySnapshot> {
    const rooms = new Map<string, PvpLobbyRoom>();
    const now = Date.now();

    // 1. ntfy.sh global relay replay
    try {
      const res = await fetch(
        `${GLOBAL_ROOMS_ENDPOINT}/json?poll=1&since=${ROOM_HISTORY_WINDOW}`,
        { cache: 'no-store' }
      );
      if (res.ok) {
        const text = await res.text();
        for (const line of text.split('\n')) {
          if (!line.trim()) continue;
          try {
            const ev = JSON.parse(line) as { event?: string; time?: number; message?: unknown };
            if (ev.event !== 'message' || typeof ev.message !== 'string') continue;
            const msgData = JSON.parse(ev.message) as Record<string, unknown>;
            if (msgData.action === 'ROOM_ANNOUNCE') {
              const age = ev.time ? now - ev.time * 1000 : now - Number(msgData.timestamp || 0);
              const room = sanitizeRoom(msgData, now);
              if (room && age < ROOM_STALE_MS) rooms.set(room.roomId, room);
            } else if (msgData.action === 'ROOM_CLOSED' && typeof msgData.roomId === 'string') {
              rooms.delete(msgData.roomId.toLowerCase());
            }
          } catch {
            // skip malformed lines
          }
        }
      }
    } catch {
      // relay unreachable
    }

    // 2. D1-backed /api/presence global fallback
    let edge: Partial<PvpLobbySnapshot> | null = null;
    try {
      const res = await fetch('/api/presence', { method: 'GET', cache: 'no-store' });
      if (res.ok) {
        edge = (await res.json()) as Partial<PvpLobbySnapshot>;
        for (const raw of edge.rooms || []) {
          const room = sanitizeRoom(raw, now);
          if (room && !rooms.has(room.roomId)) rooms.set(room.roomId, room);
        }
      }
    } catch {
      // ignore
    }

    const roomList = Array.from(rooms.values()).sort((a, b) => b.createdAt - a.createdAt);
    const waitingRooms = roomList.filter((r) => r.status !== 'full').length;
    const lookingCount = Math.max(edge?.lookingCount || 0, waitingRooms);
    const playingCount = edge?.playingCount || (this.inMatch ? this.getTotalPlayerCount() : 0);

    const snapshot: PvpLobbySnapshot = {
      onlineCount: Math.max(1, edge?.onlineCount || 0, lookingCount + playingCount),
      lookingCount,
      playingCount,
      rooms: roomList,
    };
    this.latestPresence = snapshot;
    this.callbacks.onPresenceUpdated?.(snapshot);
    return snapshot;
  }

  subscribeToLobbyUpdates(onUpdate: (rooms: PvpLobbyRoom[]) => void): () => void {
    let ws: WebSocket | null = null;
    let disposed = false;
    let timer: number | null = null;

    try {
      ws = new WebSocket(GLOBAL_ROOMS_WS);
      ws.onmessage = (event) => {
        if (disposed) return;
        try {
          const ev = JSON.parse(event.data as string) as { event?: string };
          if (ev.event !== 'message' || timer !== null) return;
          timer = window.setTimeout(() => {
            timer = null;
            if (disposed) return;
            void this.fetchLobbyRooms().then((snap) => {
              if (!disposed) onUpdate(snap.rooms);
            });
          }, 1400);
        } catch {
          // ignore
        }
      };
    } catch {
      ws = null;
    }

    return () => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
        ws = null;
      }
    };
  }

  private startPresenceReporting(): void {
    void this.reportPresence('menu');
    this.presenceInterval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const st = this.inMatch ? 'playing' : this.isSearching ? 'searching' : 'menu';
      void this.reportPresence(st);
    }, PRESENCE_INTERVAL_MS);
  }

  private async reportPresence(
    status: 'menu' | 'searching' | 'playing' | 'leave',
    action?: string,
    roomData?: Record<string, unknown>
  ): Promise<void> {
    try {
      const peerId = this.hostedRoomId || this.localPeerId || this.peer?.id || this.anonPresenceId;
      const res = await fetch('/api/presence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          peerId,
          username: this.localHandle,
          status,
          action: action || (this.hostedRoomId ? 'update_room' : 'presence'),
          roomData:
            roomData ||
            (this.hostedRoomId
              ? {
                  roomId: this.hostedRoomId,
                  roomName: this.hostedRoomName,
                  targetKos: this.hostedTargetKos,
                  playerCount: this.getTotalPlayerCount(),
                  maxPlayers: this.hostedMaxPlayers,
                  status: this.getTotalPlayerCount() >= this.hostedMaxPlayers ? 'full' : 'waiting',
                }
              : undefined),
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as Partial<PvpLobbySnapshot>;
        const snap: PvpLobbySnapshot = {
          onlineCount: Math.max(1, data.onlineCount || 0),
          lookingCount: data.lookingCount || 0,
          playingCount: data.playingCount || 0,
          rooms: (data.rooms || [])
            .map((r) => sanitizeRoom(r))
            .filter((r): r is PvpLobbyRoom => r !== null),
        };
        this.latestPresence = snap;
        this.callbacks.onPresenceUpdated?.(snap);
      }
    } catch {
      // best effort
    }
  }

  private startPingHeartbeat(): void {
    this.stopPingHeartbeat();
    this.pingInterval = window.setInterval(() => {
      if (!this.inMatch) return;
      if (this.usingEdgeRelay) {
        this.sendEdge({ type: 'PING', t: performance.now() });
        return;
      }
      if (this.role === 'CLIENT' && this.clientConn) {
        this.sendToConn(this.clientConn, { type: 'PING', t: performance.now() });
      } else if (this.role === 'HOST') {
        for (const p of this.hostPeers.values()) {
          this.sendToConn(p.conn, { type: 'PING', t: performance.now() });
        }
      }
    }, 1000);
  }

  private stopPingHeartbeat(): void {
    if (this.pingInterval !== null) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }

  private async disconnectMatchOnly(): Promise<void> {
    this.inMatch = false;
    this.isSearching = false;
    this.matchWinnerId = null;
    this.clientRosterCount = 1;
    this.edgeHandshakeDone = false;
    if (this.clientWelcomeResolver) {
      const res = this.clientWelcomeResolver;
      this.clientWelcomeResolver = null;
      res(false);
    }
    if (this.clientHandshakeTimer !== null) {
      clearTimeout(this.clientHandshakeTimer);
      this.clientHandshakeTimer = null;
    }
    if (this.clientHandshakeRetryTimer !== null) {
      clearInterval(this.clientHandshakeRetryTimer);
      this.clientHandshakeRetryTimer = null;
    }
    this.stopPingHeartbeat();
    await this.closeHostedRoom();

    if (this.edgeWs) {
      const ws = this.edgeWs;
      this.edgeWs = null;
      this.usingEdgeRelay = false;
      try {
        ws.close(1000, 'Left match');
      } catch {
        // ignore
      }
    }

    for (const p of this.hostPeers.values()) {
      try {
        p.conn.close();
      } catch {
        // ignore
      }
    }
    this.hostPeers.clear();

    if (this.clientConn) {
      const c = this.clientConn;
      this.clientConn = null;
      try {
        c.close();
      } catch {
        // ignore
      }
    }
  }

  async disconnect(): Promise<void> {
    await this.disconnectMatchOnly();
    this.callbacks.onStatusChange?.('disconnected', 'Left PvP arena');
    void this.reportPresence('menu');
  }

  dispose(): void {
    if (this.presenceInterval !== null) {
      clearInterval(this.presenceInterval);
      this.presenceInterval = null;
    }
    void this.disconnectMatchOnly();
    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // ignore
      }
      this.peer = null;
    }
    if (this.broadcastChannel) {
      this.broadcastChannel.close();
      this.broadcastChannel = null;
    }
  }
}
