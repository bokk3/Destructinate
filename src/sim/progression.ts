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
