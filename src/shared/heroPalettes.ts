export interface HeroColorPalette {
  slot: number;
  name: string;
  suitHex: number;
  darkHex: number;
  trimHex: number;
  capeHex: number;
  coreHex: number;
  cssColor: string;
}

export const HERO_PALETTES: readonly HeroColorPalette[] = [
  {
    slot: 0,
    name: 'Crimson Blaze',
    suitHex: 0xff3b30,
    darkHex: 0x172133,
    trimHex: 0xffc82c,
    capeHex: 0xffb703,
    coreHex: 0x38f9ff,
    cssColor: '#ff4b3e',
  },
  {
    slot: 1,
    name: 'Cobalt Volt',
    suitHex: 0x0ea5e9,
    darkHex: 0x0f172a,
    trimHex: 0xfacc15,
    capeHex: 0x38f9ff,
    coreHex: 0xfef08a,
    cssColor: '#38bdf8',
  },
  {
    slot: 2,
    name: 'Emerald Viper',
    suitHex: 0x10b981,
    darkHex: 0x06281e,
    trimHex: 0xfef08a,
    capeHex: 0xa3e635,
    coreHex: 0x67e8f9,
    cssColor: '#34d399',
  },
  {
    slot: 3,
    name: 'Amethyst Nova',
    suitHex: 0xa855f7,
    darkHex: 0x1e1035,
    trimHex: 0x38f9ff,
    capeHex: 0xf43f5e,
    coreHex: 0xfef08a,
    cssColor: '#c084fc',
  },
  {
    slot: 4,
    name: 'Solar Apex',
    suitHex: 0xf59e0b,
    darkHex: 0x1f1608,
    trimHex: 0xfff7ed,
    capeHex: 0xef4444,
    coreHex: 0x38f9ff,
    cssColor: '#fbbf24',
  },
  {
    slot: 5,
    name: 'Neon Pulse',
    suitHex: 0xec4899,
    darkHex: 0x240b1d,
    trimHex: 0x22d3ee,
    capeHex: 0xfacc15,
    coreHex: 0x67e8f9,
    cssColor: '#f472b6',
  },
];

export function getHeroPalette(slot: number): HeroColorPalette {
  const safeIdx = ((slot % HERO_PALETTES.length) + HERO_PALETTES.length) % HERO_PALETTES.length;
  return HERO_PALETTES[safeIdx];
}

// 8 safe plaza & inner-avenue spawn pads [x, y, z, yaw]
export const PVP_SPAWN_POINTS: readonly [number, number, number, number][] = [
  [0, 0.35, -7.2, Math.PI],
  [0, 0.35, 7.2, 0],
  [-7.2, 0.35, 0, Math.PI * 0.5],
  [7.2, 0.35, 0, -Math.PI * 0.5],
  [-18, 0.1, -18, -Math.PI * 0.75],
  [18, 0.1, 18, Math.PI * 0.25],
  [18, 0.1, -18, Math.PI * 0.75],
  [-18, 0.1, 18, -Math.PI * 0.25],
];
