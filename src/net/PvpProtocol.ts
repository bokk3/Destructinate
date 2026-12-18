import type { PvpMoveKind, Vec3Tuple } from '../sim/types';

export const PVP_PROTOCOL_VERSION = 1;
export const PEER_PREFIX = 'dst3d-';
export const ALLOWED_TARGET_KOS = [3, 5, 10] as const;

export interface PvpLobbyRoom {
  roomId: string;
  roomName: string;
  hostPeerId: string;
  hostName: string;
  status: 'waiting' | 'playing' | 'full';
  targetKos: number;
  playerCount: number;
  maxPlayers: number;
  createdAt: number;
  isQuickMatch: boolean;
}

export interface PvpLobbySnapshot {
  onlineCount: number;
  lookingCount: number;
  playingCount: number;
  rooms: PvpLobbyRoom[];
}

export interface PvpRosterPlayer {
  peerId: string;
  handle: string;
  colorSlot: number;
  hp: number;
  maxHp: number;
  kos: number;
  deaths: number;
}

export interface PvpPlayerPosePacket {
  id: string;
  p: Vec3Tuple;
  v: Vec3Tuple;
  y: number;
  /** Bitflags: 1=grounded, 2=onWall, 4=isSlamming */
  f: number;
  jc: number;
  ju: number;
  ps: number;
  pt: number;
  dt: number;
  ot: number;
  hp: number;
  inv: number;
  ko: number;
}

export type PvpNetworkMessage =
  | {
      type: 'HANDSHAKE';
      username: string;
      protocolVersion: number;
    }
  | {
      type: 'WELCOME';
      protocolVersion: number;
      roomCode: string;
      worldSeed: number;
      targetKos: number;
      maxPlayers: number;
      assignedSlot: number;
      destroyedCellIds: number[];
      roster: PvpRosterPlayer[];
      matchWinnerId: string | null;
    }
  | {
      type: 'ROOM_FULL';
      reason: string;
    }
  | {
      type: 'VERSION_MISMATCH';
      reason: string;
    }
  | {
      type: 'ROSTER_SYNC';
      roster: PvpRosterPlayer[];
      targetKos: number;
      maxPlayers: number;
      matchWinnerId: string | null;
    }
  | {
      type: 'POSE';
      pose: PvpPlayerPosePacket;
    }
  | {
      type: 'WORLD_RADIAL';
      id: string;
      pos: Vec3Tuple;
      r: number;
      dmg: number;
      imp: number;
      dt: 'punch' | 'slam' | 'wallkick';
      cids?: number[];
    }
  | {
      type: 'REMATCH_REQ';
      worldSeed: number;
    }
  | {
      type: 'HIT_CLAIM';
      attackerId: string;
      targetId: string;
      damage: number;
      impulse: Vec3Tuple;
      impactPos: Vec3Tuple;
      move: PvpMoveKind;
    }
  | {
      type: 'PVP_DAMAGE';
      attackerId: string;
      targetId: string;
      damage: number;
      newHp: number;
      impulse: Vec3Tuple;
      impactPos: Vec3Tuple;
      move: PvpMoveKind;
    }
  | {
      type: 'PVP_KO';
      attackerId: string;
      attackerName: string;
      targetId: string;
      targetName: string;
      attackerKos: number;
      targetDeaths: number;
      impactPos: Vec3Tuple;
    }
  | {
      type: 'PVP_RESPAWN';
      actorId: string;
      pos: Vec3Tuple;
      hp: number;
    }
  | {
      type: 'PVP_MATCH_OVER';
      winnerId: string;
      winnerName: string;
      winnerSlot: number;
      roster: PvpRosterPlayer[];
    }
  | {
      type: 'PVP_REMATCH';
      worldSeed: number;
      targetKos: number;
      roster: PvpRosterPlayer[];
    }
  | {
      type: 'PING';
      t: number;
    }
  | {
      type: 'PONG';
      t: number;
    };
