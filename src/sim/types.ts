export type Vec3Tuple = [number, number, number];

export const CellDamageState = {
  Intact: 0,
  Cracked: 1,
  Shattered: 2,
} as const;

export type CellDamageStateValue = (typeof CellDamageState)[keyof typeof CellDamageState];

export type RunMode = 'blitz' | 'sandbox';

export type PvpMoveKind =
  | 'punch'
  | 'finisher'
  | 'stomp'
  | 'slam'
  | 'dash'
  | 'wallkick'
  | 'explosion'
  | 'hypernova'
  | 'wave'
  | 'shot';

export interface PlayerSimState {
  actorId: string;
  colorSlot: number;
  hp: number;
  maxHp: number;
  invulnTimer: number;
  koRespawnTimer: number;
  kos: number;
  deaths: number;
  pos: Vec3Tuple;
  prevPos: Vec3Tuple;
  vel: Vec3Tuple;
  yaw: number;
  grounded: boolean;
  onWall: boolean;
  canWallKick: boolean;
  wallNormal: Vec3Tuple;
  jumpCharge: number;
  jumpsUsed: number;
  maxJumps: number;
  jumpBoostTimer: number;
  airDashesLeft: number;
  maxAirDashes: number;
  isSlamming: boolean;
  dashTimer: number;
  dashCooldown: number;
  overdrive: number;
  overdriveTimer: number;
  punchComboStep: number;
  punchAnimTimer: number;
  xp: number;
  level: number;
  score: number;
  combo: number;
  comboTimer: number;
  maxCombo: number;
  buildingsCollapsed: number;
  ammo: number;
  maxAmmo: number;
  fireCooldown: number;
  grip: number;
  maxGrip: number;
}

export interface AmmoDrop {
  x: number;
  y: number;
  z: number;
  amount: number;
  ttl: number;
  phase: number;
}

export interface RemoteHeroState {
  actorId: string;
  handle: string;
  colorSlot: number;
  pos: Vec3Tuple;
  prevPos: Vec3Tuple;
  targetPos: Vec3Tuple;
  vel: Vec3Tuple;
  yaw: number;
  targetYaw: number;
  grounded: boolean;
  onWall: boolean;
  jumpsUsed: number;
  jumpCharge: number;
  isSlamming: boolean;
  dashTimer: number;
  overdriveTimer: number;
  punchComboStep: number;
  punchAnimTimer: number;
  hp: number;
  maxHp: number;
  invulnTimer: number;
  koRespawnTimer: number;
  kos: number;
  deaths: number;
}

export interface PvpHitEvent {
  attackerId: string;
  targetId: string;
  damage: number;
  impulse: Vec3Tuple;
  impactPos: Vec3Tuple;
  move: PvpMoveKind;
}

export interface WorldRadialEvent {
  pos: Vec3Tuple;
  radius: number;
  maxDamage: number;
  baseImpulse: number;
  damageType: 'punch' | 'slam' | 'wallkick';
}

export interface SimWorldState {
  seed: number;
  tick: number;
  timeRemaining: number;
  mode: RunMode;
  runFinished: boolean;
  bountyBuildings: [number, number];
  nearestBuildingId: number;
  nearestBuildingIntegrity: number;
  player: PlayerSimState;
}
