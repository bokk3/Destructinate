export interface PlayerCareerStats {
  cellsDestroyed: number;
  windowsShattered: number;
  carsLaunched: number;
  hydrantsBurst: number;
  generatorsDetonated: number;
  buildingsCollapsed: number;
  bountiesCollapsed: number;
  vaultTrucksHit: number;
  punchesLanded: number;
  slamsLanded: number;
  wallKicks: number;
  dashesUsed: number;
  shotsFired: number;
  hypernovasUsed: number;
  bestCombo: number;
  bestRunScore: number;
  bestRunLevel: number;
  maxAltitude: number;
  pvpHits: number;
  pvpKos: number;
  pvpWins: number;
  totalXpEarned: number;
}

export type StatKey = keyof PlayerCareerStats;

export interface MissionDef {
  id: string;
  order: number;
  title: string;
  description: string;
  stat: StatKey;
  target: number;
  rewardXp: number;
}

export type AchievementCategory = 'destruction' | 'movement' | 'combat' | 'mastery';

export interface AchievementDef {
  id: string;
  icon: string;
  title: string;
  description: string;
  category: AchievementCategory;
  stat: StatKey;
  target: number;
  rewardXp: number;
}

export interface PlayerProgressState {
  stats: PlayerCareerStats;
  completedMissions: string[];
  unlockedAchievements: string[];
}

export function createEmptyCareerStats(): PlayerCareerStats {
  return {
    cellsDestroyed: 0,
    windowsShattered: 0,
    carsLaunched: 0,
    hydrantsBurst: 0,
    generatorsDetonated: 0,
    buildingsCollapsed: 0,
    bountiesCollapsed: 0,
    vaultTrucksHit: 0,
    punchesLanded: 0,
    slamsLanded: 0,
    wallKicks: 0,
    dashesUsed: 0,
    shotsFired: 0,
    hypernovasUsed: 0,
    bestCombo: 0,
    bestRunScore: 0,
    bestRunLevel: 1,
    maxAltitude: 0,
    pvpHits: 0,
    pvpKos: 0,
    pvpWins: 0,
    totalXpEarned: 0,
  };
}

export function sanitizeCareerStats(raw: unknown): PlayerCareerStats {
  const base = createEmptyCareerStats();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(base) as StatKey[]) {
    const val = Number(obj[key]);
    if (Number.isFinite(val) && val >= 0) {
      base[key] = Math.min(100_000_000, Math.floor(val));
    }
  }
  base.bestRunLevel = Math.max(1, base.bestRunLevel);
  return base;
}

export function mergeCareerStats(
  a: PlayerCareerStats,
  b: PlayerCareerStats
): PlayerCareerStats {
  const out = createEmptyCareerStats();
  for (const key of Object.keys(out) as StatKey[]) {
    out[key] = Math.max(a[key], b[key]);
  }
  return out;
}

export const MISSIONS: readonly MissionDef[] = [
  {
    id: 'm01_first_fracture',
    order: 1,
    title: 'First Fracture',
    description: 'Shatter 25 destructible city blocks.',
    stat: 'cellsDestroyed',
    target: 25,
    rewardXp: 200,
  },
  {
    id: 'm02_street_sweeper',
    order: 2,
    title: 'Street Sweeper',
    description: 'Launch 5 parked cars across the avenues.',
    stat: 'carsLaunched',
    target: 5,
    rewardXp: 300,
  },
  {
    id: 'm03_glass_storm',
    order: 3,
    title: 'Glass Storm',
    description: 'Shatter 30 skyscraper glass windows.',
    stat: 'windowsShattered',
    target: 30,
    rewardXp: 350,
  },
  {
    id: 'm04_skyline_parkour',
    order: 4,
    title: 'Skyline Parkour',
    description: 'Perform 10 wall-kicks off building facades.',
    stat: 'wallKicks',
    target: 10,
    rewardXp: 400,
  },
  {
    id: 'm05_wrecking_ball',
    order: 5,
    title: 'Wrecking Ball',
    description: 'Collapse 3 full skyscrapers.',
    stat: 'buildingsCollapsed',
    target: 3,
    rewardXp: 500,
  },
  {
    id: 'm06_chain_reaction',
    order: 6,
    title: 'Chain Reaction',
    description: 'Detonate 3 explosive power generators.',
    stat: 'generatorsDetonated',
    target: 3,
    rewardXp: 550,
  },
  {
    id: 'm07_unstoppable_flow',
    order: 7,
    title: 'Unstoppable Flow',
    description: 'Reach a 20x destruction combo.',
    stat: 'bestCombo',
    target: 20,
    rewardXp: 600,
  },
  {
    id: 'm08_bounty_hunter',
    order: 8,
    title: 'Bounty Hunter',
    description: 'Demolish 2 golden Bounty Towers.',
    stat: 'bountiesCollapsed',
    target: 2,
    rewardXp: 750,
  },
  {
    id: 'm09_supernova_protocol',
    order: 9,
    title: 'Supernova Protocol',
    description: 'Unleash 2 Hypernova Overdrives.',
    stat: 'hypernovasUsed',
    target: 2,
    rewardXp: 850,
  },
  {
    id: 'm10_arena_brawler',
    order: 10,
    title: 'PvP Challenger',
    description: 'Score 3 PvP KOs against rival heroes.',
    stat: 'pvpKos',
    target: 3,
    rewardXp: 1000,
  },
];

export const ACHIEVEMENTS: readonly AchievementDef[] = [
  // Destruction (5)
  {
    id: 'a01_demolition_rookie',
    icon: '🧱',
    title: 'Demolition Rookie',
    description: 'Destroy 100 city blocks.',
    category: 'destruction',
    stat: 'cellsDestroyed',
    target: 100,
    rewardXp: 150,
  },
  {
    id: 'a02_city_breaker',
    icon: '🏙️',
    title: 'City Breaker',
    description: 'Destroy 1,000 city blocks.',
    category: 'destruction',
    stat: 'cellsDestroyed',
    target: 1000,
    rewardXp: 500,
  },
  {
    id: 'a03_skyline_eraser',
    icon: '💥',
    title: 'Skyline Eraser',
    description: 'Collapse 10 skyscrapers.',
    category: 'destruction',
    stat: 'buildingsCollapsed',
    target: 10,
    rewardXp: 600,
  },
  {
    id: 'a04_car_bowler',
    icon: '🚗',
    title: 'Car Bowler',
    description: 'Launch 25 parked cars.',
    category: 'destruction',
    stat: 'carsLaunched',
    target: 25,
    rewardXp: 300,
  },
  {
    id: 'a05_splash_zone',
    icon: '💦',
    title: 'Splash Zone',
    description: 'Burst 10 fire hydrants.',
    category: 'destruction',
    stat: 'hydrantsBurst',
    target: 10,
    rewardXp: 250,
  },

  // Movement & Parkour (5)
  {
    id: 'a06_cloud_walker',
    icon: '☁️',
    title: 'Cloud Walker',
    description: 'Reach 35m altitude above the city.',
    category: 'movement',
    stat: 'maxAltitude',
    target: 35,
    rewardXp: 200,
  },
  {
    id: 'a07_stratosphere',
    icon: '🚀',
    title: 'Stratosphere Hero',
    description: 'Reach 65m altitude above the city.',
    category: 'movement',
    stat: 'maxAltitude',
    target: 65,
    rewardXp: 450,
  },
  {
    id: 'a08_twin_scar_sprinter',
    icon: '⚡',
    title: 'Twin-Scar Sprinter',
    description: 'Perform 25 wall-kicks.',
    category: 'movement',
    stat: 'wallKicks',
    target: 25,
    rewardXp: 350,
  },
  {
    id: 'a09_sonic_blur',
    icon: '💨',
    title: 'Sonic Blur',
    description: 'Trigger 30 air or ground dashes.',
    category: 'movement',
    stat: 'dashesUsed',
    target: 30,
    rewardXp: 300,
  },
  {
    id: 'a10_meteor_impact',
    icon: '☄️',
    title: 'Meteor Impact',
    description: 'Land 15 ground slams or stomps.',
    category: 'movement',
    stat: 'slamsLanded',
    target: 15,
    rewardXp: 350,
  },

  // Combat & PvP (5)
  {
    id: 'a11_heavy_hitter',
    icon: '🥊',
    title: 'Heavy Hitter',
    description: 'Throw 50 mega punches.',
    category: 'combat',
    stat: 'punchesLanded',
    target: 50,
    rewardXp: 250,
  },
  {
    id: 'a12_blaster_trigger',
    icon: '🔫',
    title: 'Blaster Trigger',
    description: 'Fire 20 hitscan blaster shots.',
    category: 'combat',
    stat: 'shotsFired',
    target: 20,
    rewardXp: 300,
  },
  {
    id: 'a13_first_blood',
    icon: '⚔️',
    title: 'First Blood',
    description: 'Score your first PvP KO.',
    category: 'combat',
    stat: 'pvpKos',
    target: 1,
    rewardXp: 400,
  },
  {
    id: 'a14_arena_menace',
    icon: '🔥',
    title: 'Arena Menace',
    description: 'Score 10 career PvP KOs.',
    category: 'combat',
    stat: 'pvpKos',
    target: 10,
    rewardXp: 800,
  },
  {
    id: 'a15_skyline_champion',
    icon: '👑',
    title: 'Skyline Champion',
    description: 'Win a 2–4 player PvP match.',
    category: 'combat',
    stat: 'pvpWins',
    target: 1,
    rewardXp: 750,
  },

  // Mastery & Progression (5)
  {
    id: 'a16_combo_royalty',
    icon: '⭐',
    title: 'Combo Royalty',
    description: 'Reach a 35x hit combo.',
    category: 'mastery',
    stat: 'bestCombo',
    target: 35,
    rewardXp: 450,
  },
  {
    id: 'a17_vault_heist',
    icon: '💰',
    title: 'Vault Heist',
    description: 'Smash 3 Golden Vault Trucks.',
    category: 'mastery',
    stat: 'vaultTrucksHit',
    target: 3,
    rewardXp: 400,
  },
  {
    id: 'a18_bounty_reaper',
    icon: '🎯',
    title: 'Bounty Reaper',
    description: 'Demolish 5 Bounty Towers.',
    category: 'mastery',
    stat: 'bountiesCollapsed',
    target: 5,
    rewardXp: 650,
  },
  {
    id: 'a19_apex_awakening',
    icon: '🌟',
    title: 'Apex Awakening',
    description: 'Reach Level 9 in a run (all abilities unlocked).',
    category: 'mastery',
    stat: 'bestRunLevel',
    target: 9,
    rewardXp: 600,
  },
  {
    id: 'a20_score_titan',
    icon: '🏆',
    title: 'Score Titan',
    description: 'Reach 25,000+ score in a single run.',
    category: 'mastery',
    stat: 'bestRunScore',
    target: 25000,
    rewardXp: 750,
  },
];

export const VALID_MISSION_IDS = new Set(MISSIONS.map((m) => m.id));
export const VALID_ACHIEVEMENT_IDS = new Set(ACHIEVEMENTS.map((a) => a.id));

export interface ProgressEvaluationResult {
  newlyCompletedMissions: MissionDef[];
  newlyUnlockedAchievements: AchievementDef[];
  bonusXp: number;
}

export function evaluateProgressUnlocks(
  state: PlayerProgressState
): ProgressEvaluationResult {
  const doneMissions = new Set(state.completedMissions);
  const doneAchievements = new Set(state.unlockedAchievements);
  const newlyCompletedMissions: MissionDef[] = [];
  const newlyUnlockedAchievements: AchievementDef[] = [];
  let bonusXp = 0;

  for (let i = 0; i < MISSIONS.length; i++) {
    const m = MISSIONS[i];
    if (doneMissions.has(m.id)) continue;
    if (state.stats[m.stat] >= m.target) {
      doneMissions.add(m.id);
      state.completedMissions.push(m.id);
      newlyCompletedMissions.push(m);
      bonusXp += m.rewardXp;
    }
  }

  for (let i = 0; i < ACHIEVEMENTS.length; i++) {
    const a = ACHIEVEMENTS[i];
    if (doneAchievements.has(a.id)) continue;
    if (state.stats[a.stat] >= a.target) {
      doneAchievements.add(a.id);
      state.unlockedAchievements.push(a.id);
      newlyUnlockedAchievements.push(a);
      bonusXp += a.rewardXp;
    }
  }

  return { newlyCompletedMissions, newlyUnlockedAchievements, bonusXp };
}
