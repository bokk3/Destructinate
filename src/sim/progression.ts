export interface HeroLevelStats {
  punchRadius: number;
  slamRadius: number;
  superJumpBonus: number;
  knockbackMult: number;
  speedMult: number;
  punchDamage: number;
}

export function xpForLevel(level: number): number {
  if (level <= 1) return 0;
  const n = level - 1;
  return 250 * n * n;
}

export function levelFromXp(xp: number): number {
  return Math.max(1, Math.floor(1 + Math.sqrt(Math.max(0, xp) / 250)));
}

export function getComboMultiplier(combo: number): number {
  return 1 + Math.min(9, Math.floor(Math.max(0, combo) / 4) * 0.5);
}

export function getHeroLevelStats(level: number): HeroLevelStats {
  const lv = Math.max(0, level - 1);
  return {
    punchRadius: 4.4 + Math.min(3.2, lv * 0.38),
    slamRadius: 6.8 + Math.min(4.5, lv * 0.52),
    superJumpBonus: 23.5 + Math.min(12, lv * 1.5),
    knockbackMult: 1 + Math.min(1.5, lv * 0.15),
    speedMult: 1 + Math.min(0.4, lv * 0.045),
    punchDamage: level >= 6 ? 3 : 2,
  };
}

/** Abilities gated behind hero level. Level 1 = jump (and landing stomp) only. */
export type Ability = 'punch' | 'doubleJump' | 'dash' | 'wallKick' | 'slam' | 'gun' | 'quadJump' | 'overdrive';

export const ABILITY_UNLOCK_LEVEL: Record<Ability, number> = {
  punch: 2,
  doubleJump: 3,
  dash: 4,
  wallKick: 5,
  slam: 6,
  gun: 7,
  quadJump: 8,
  overdrive: 9,
};

export const ABILITY_LABEL: Record<Ability, string> = {
  punch: 'PUNCH',
  doubleJump: 'DOUBLE JUMP',
  dash: 'AIR DASH',
  wallKick: 'WALL KICK',
  slam: 'GROUND SLAM + TRIPLE JUMP',
  gun: 'BLASTER',
  quadJump: 'QUAD JUMP',
  overdrive: 'HYPERNOVA OVERDRIVE',
};

export function isUnlocked(ability: Ability, level: number): boolean {
  return level >= ABILITY_UNLOCK_LEVEL[ability];
}

/** Ability (if any) that unlocks exactly at this level, for level-up callouts. */
export function abilitiesUnlockedAt(level: number): Ability[] {
  return (Object.keys(ABILITY_UNLOCK_LEVEL) as Ability[]).filter(
    (a) => ABILITY_UNLOCK_LEVEL[a] === level
  );
}

export function maxJumpsForLevel(level: number): number {
  if (level >= ABILITY_UNLOCK_LEVEL.quadJump) return 4;
  if (level >= ABILITY_UNLOCK_LEVEL.slam) return 3;
  if (level >= ABILITY_UNLOCK_LEVEL.doubleJump) return 2;
  return 1;
}

export function maxAirDashesForLevel(level: number): number {
  return isUnlocked('dash', level) ? 2 : 0;
}

/** Jump launch speed grows with experience (apex is its square: ~38% at level 1, full by level ~8). */
export function jumpPowerMult(level: number): number {
  return Math.min(1.12, 0.62 + Math.max(0, level - 1) * 0.055);
}
