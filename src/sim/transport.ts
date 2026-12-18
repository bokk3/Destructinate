import type { DestructionEvent, PlayerCommand } from './protocol';

export interface INetworkTransport {
  readonly worldSeed: number;
  readonly localActorId: string;
  sendCommand(cmd: PlayerCommand): void;
  drainCommands(out: PlayerCommand[]): void;
  publishEvents(events: readonly DestructionEvent[]): void;
  dispose(): void;
}

/**
 * Single-player loopback transport.
 * Reuses a pre-allocated ring/array buffer so draining commands allocates nothing per tick.
 */
export class LocalLoopbackTransport implements INetworkTransport {
  readonly worldSeed: number;
  readonly localActorId: string;
  private readonly queue: PlayerCommand[] = [];

  constructor(worldSeed: number, localActorId = 'hero-local') {
    this.worldSeed = worldSeed >>> 0;
    this.localActorId = localActorId;
  }

  sendCommand(cmd: PlayerCommand): void {
    this.queue.push(cmd);
  }

  drainCommands(out: PlayerCommand[]): void {
    for (let i = 0; i < this.queue.length; i++) {
      out.push(this.queue[i]);
    }
    this.queue.length = 0;
  }

  publishEvents(_events: readonly DestructionEvent[]): void {
    // No-op in local single-player mode; Phase 2 DO transport relays destruction deltas.
  }

  dispose(): void {
    this.queue.length = 0;
  }
}

export interface MultiplayerJoinSnapshot {
  worldSeed: number;
  tick: number;
  destroyedCellIds: number[];
}

/**
 * Phase 2 Multiplayer Hook: Cloudflare Durable Object WebSocket transport.
 * On connect, receives { worldSeed, tick, destroyedCellIds } to replay deterministic state,
 * then streams compact PlayerCommands and DestructionEvents over WebSocket.
 */
export class DurableObjectWebSocketTransport implements INetworkTransport {
  readonly worldSeed: number;
  readonly localActorId: string;
  readonly endpointUrl: string;
  private readonly inboundQueue: PlayerCommand[] = [];
  private socket: WebSocket | null = null;
  onJoinSnapshot?: (snapshot: MultiplayerJoinSnapshot) => void;

  constructor(endpointUrl: string, worldSeed: number, localActorId: string) {
    this.endpointUrl = endpointUrl;
    this.worldSeed = worldSeed >>> 0;
    this.localActorId = localActorId;
  }

  connect(): void {
    if (typeof WebSocket === 'undefined') {
      throw new Error('WebSocket is unavailable in this environment.');
    }
    const ws = new WebSocket(this.endpointUrl);
    ws.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') return;
      const msg = JSON.parse(ev.data) as
        | { kind: 'snapshot'; payload: MultiplayerJoinSnapshot }
        | { kind: 'cmd'; payload: PlayerCommand };
      if (msg.kind === 'snapshot') {
        this.onJoinSnapshot?.(msg.payload);
      } else if (msg.kind === 'cmd') {
        this.inboundQueue.push(msg.payload);
      }
    });
    this.socket = ws;
  }

  sendCommand(cmd: PlayerCommand): void {
    this.inboundQueue.push(cmd);
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ kind: 'cmd', payload: cmd }));
    }
  }

  drainCommands(out: PlayerCommand[]): void {
    for (let i = 0; i < this.inboundQueue.length; i++) {
      out.push(this.inboundQueue[i]);
    }
    this.inboundQueue.length = 0;
  }

  publishEvents(events: readonly DestructionEvent[]): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || events.length === 0) {
      return;
    }
    this.socket.send(JSON.stringify({ kind: 'events', payload: events }));
  }

  dispose(): void {
    this.inboundQueue.length = 0;
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
  }
}
