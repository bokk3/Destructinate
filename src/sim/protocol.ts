import type { Vec3Tuple } from './types';

export type MoveCmd = {
  type: 'move';
  tick: number;
  actorId: string;
  moveX: number;
  moveZ: number;
  yaw: number;
  sprint: boolean;
  jumpCharging: boolean;
};

export type JumpCmd = {
  type: 'jump';
  tick: number;
  actorId: string;
  /** 0 = snappy tap jump, (0..1] = charged Super Jump */
  chargeRatio: number;
};

export type PunchCmd = {
  type: 'punch';
  tick: number;
  actorId: string;
  dir: Vec3Tuple;
  airSlam: boolean;
};

export type WallKickCmd = {
  type: 'wallkick';
  tick: number;
  actorId: string;
  normal: Vec3Tuple;
  aimDir: Vec3Tuple;
};

export type DashCmd = {
  type: 'dash';
  tick: number;
  actorId: string;
  dir: Vec3Tuple;
};

export type OverdriveCmd = {
  type: 'overdrive';
  tick: number;
  actorId: string;
};

export type FireCmd = {
  type: 'fire';
  tick: number;
  actorId: string;
  /** Horizontal aim direction (hero facing); the sim auto-aims at remote heroes within a cone */
  dir: Vec3Tuple;
};

export type PlayerCommand =
  | MoveCmd
  | JumpCmd
  | PunchCmd
  | WallKickCmd
  | DashCmd
  | OverdriveCmd
  | FireCmd;

export type DamageType = 'punch' | 'slam' | 'wallkick' | 'collapse';

export type DestructionEvent = {
  tick: number;
  cellId: number;
  impactPos: Vec3Tuple;
  impulse: Vec3Tuple;
  actorId: string;
  damageType: DamageType;
};

export type HeroActionEvent = {
  type:
    | 'jump'
    | 'super_jump'
    | 'punch'
    | 'slam'
    | 'dash'
    | 'wallkick'
    | 'level_up'
    | 'building_collapse'
    | 'explosion'
    | 'hypernova'
    | 'bounty_collapse'
    | 'jackpot'
    | 'car_bowling';
  tick: number;
  actorId: string;
  pos: Vec3Tuple;
  power: number;
};

export type SimEvent = DestructionEvent | HeroActionEvent;
