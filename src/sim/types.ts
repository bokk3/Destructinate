export type Vec3Tuple = [number, number, number];

export const CellDamageState = {
  Intact: 0,
  Cracked: 1,
  Shattered: 2,
} as const;

export type CellDamageStateValue = (typeof CellDamageState)[keyof typeof CellDamageState];

export type RunMode = 'blitz' | 'sandbox';

export interface PlayerSimState {
  actorId: string;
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
