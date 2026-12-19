import { BLOCK_PITCH, SIDEWALK_HEIGHT } from '../shared/constants';
import { Mulberry32, hashGridSeed } from './prng';

export type DistrictId =
  | 'sky_plaza'
  | 'neon_core'
  | 'cyber_docks'
  | 'sunset_terrace'
  | 'sky_gardens';

export interface DistrictInfo {
  id: DistrictId;
  name: string;
  shortName: string;
  tagline: string;
  accentHex: number;
  cssColor: string;
  sidewalkEvenHex: number;
  sidewalkOddHex: number;
  /** Fast-travel landing block coordinates (gx, gz) */
  warpBlock: [number, number];
  /** Floor count bonus for buildings in this district */
  floorBonus: number;
  /** Extra explosive generators per block */
  extraGenerators: number;
  /** Extra trees/park props per block */
  extraTrees: number;
  /** Extra parked cars per block */
  extraCars: number;
}

export const MEGACITY_BLOCK_RADIUS = 10; // 21x21 blocks = 756m x 756m
export const ACTIVE_WINDOW_RADIUS = 2; // 5x5 active destructible blocks (180m x 180m)

export const DISTRICTS: Record<DistrictId, DistrictInfo> = {
  sky_plaza: {
    id: 'sky_plaza',
    name: 'SKY-PLAZA CENTRAL',
    shortName: 'PLAZA',
    tagline: 'Central Social Hub & Skyline Gateway',
    accentHex: 0x38f9ff,
    cssColor: '#38f9ff',
    sidewalkEvenHex: 0x475569,
    sidewalkOddHex: 0x526075,
    warpBlock: [0, 0],
    floorBonus: 0,
    extraGenerators: 0,
    extraTrees: 1,
    extraCars: 0,
  },
  neon_core: {
    id: 'neon_core',
    name: 'NEON FINANCIAL CORE',
    shortName: 'NEON CORE',
    tagline: 'Ultra-Tall Glass Skyscrapers & Holo-Billboards',
    accentHex: 0x22d3ee,
    cssColor: '#22d3ee',
    sidewalkEvenHex: 0x334155,
    sidewalkOddHex: 0x3f4f66,
    warpBlock: [0, -6],
    floorBonus: 3,
    extraGenerators: 0,
    extraTrees: 0,
    extraCars: 1,
  },
  cyber_docks: {
    id: 'cyber_docks',
    name: 'CYBER-INDUSTRIAL DOCKS',
    shortName: 'DOCKS',
    tagline: 'High-Voltage Power Grids & Chain Explosions',
    accentHex: 0xf59e0b,
    cssColor: '#f59e0b',
    sidewalkEvenHex: 0x3f3f46,
    sidewalkOddHex: 0x4b4b55,
    warpBlock: [6, 0],
    floorBonus: 0,
    extraGenerators: 2,
    extraTrees: 0,
    extraCars: 1,
  },
  sunset_terrace: {
    id: 'sunset_terrace',
    name: 'SUNSET TERRACE',
    shortName: 'TERRACE',
    tagline: 'Vibrant Coral Mid-Rises & Street Racing Avenues',
    accentHex: 0xff5e3a,
    cssColor: '#ff5e3a',
    sidewalkEvenHex: 0x4c4057,
    sidewalkOddHex: 0x594b66,
    warpBlock: [0, 6],
    floorBonus: 1,
    extraGenerators: 0,
    extraTrees: 0,
    extraCars: 2,
  },
  sky_gardens: {
    id: 'sky_gardens',
    name: 'SKY-GARDEN HEIGHTS',
    shortName: 'GARDENS',
    tagline: 'Emerald Terraced Parks & Glass Conservatories',
    accentHex: 0x34d399,
    cssColor: '#34d399',
    sidewalkEvenHex: 0x365359,
    sidewalkOddHex: 0x3f6166,
    warpBlock: [-6, 0],
    floorBonus: 1,
    extraGenerators: 0,
    extraTrees: 3,
    extraCars: 0,
  },
};

export const DISTRICT_LIST: readonly DistrictInfo[] = [
  DISTRICTS.sky_plaza,
  DISTRICTS.neon_core,
  DISTRICTS.cyber_docks,
  DISTRICTS.sunset_terrace,
  DISTRICTS.sky_gardens,
];

/**
 * Deterministically maps any city block (gx, gz) to one of the 5 named districts.
 */
export function getDistrictIdForBlock(gx: number, gz: number): DistrictId {
  if (Math.abs(gx) <= 2 && Math.abs(gz) <= 2) {
    return 'sky_plaza';
  }
  if (Math.abs(gz) >= Math.abs(gx)) {
    return gz < 0 ? 'neon_core' : 'sunset_terrace';
  }
  return gx > 0 ? 'cyber_docks' : 'sky_gardens';
}

export function getDistrictForBlock(gx: number, gz: number): DistrictInfo {
  return DISTRICTS[getDistrictIdForBlock(gx, gz)];
}

export function worldToBlockCoord(v: number): number {
  return Math.round(v / BLOCK_PITCH);
}

export function getDistrictAtWorldPos(x: number, z: number): DistrictInfo {
  return getDistrictForBlock(worldToBlockCoord(x), worldToBlockCoord(z));
}

export interface DistantTowerLod {
  gx: number;
  gz: number;
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  d: number;
  bodyHex: number;
  accentHex: number;
}

const LOD_BODY_PALETTE: Record<DistrictId, readonly number[]> = {
  sky_plaza: [0x60a5fa, 0x94a3b8, 0x38bdf8, 0xcbd5e1],
  neon_core: [0x0ea5e9, 0x38bdf8, 0x7dd3fc, 0xe2e8f0],
  cyber_docks: [0x64748b, 0x78716c, 0xf59e0b, 0x475569],
  sunset_terrace: [0xff6b4a, 0xfb7185, 0xf59e0b, 0xe056fd],
  sky_gardens: [0x10b981, 0x14b8a6, 0x34d399, 0x94a3b8],
};

/**
 * Generates deterministic low-poly skyline silhouettes for every block in the
 * megacity so distant districts render in 2-3 InstancedMesh draw calls.
 */
export function generateDistrictLodManifest(
  worldSeed: number,
  worldBlockRadius: number
): DistantTowerLod[] {
  const towers: DistantTowerLod[] = [];

  for (let gx = -worldBlockRadius; gx <= worldBlockRadius; gx++) {
    for (let gz = -worldBlockRadius; gz <= worldBlockRadius; gz++) {
      if (gx === 0 && gz === 0) continue; // Central Hero Plaza is open
      const district = getDistrictForBlock(gx, gz);
      const rng = new Mulberry32(hashGridSeed(worldSeed, gx, gz));
      const bx = gx * BLOCK_PITCH;
      const bz = gz * BLOCK_PITCH;
      const palette = LOD_BODY_PALETTE[district.id];

      const singleTower = rng.next() < 0.58;
      if (singleTower) {
        const w = 13 + rng.next() * 5.5;
        const d = 13 + rng.next() * 5.5;
        const floors = 5 + Math.floor(rng.next() * 6) + district.floorBonus;
        const h = floors * 3.0;
        const bodyHex = palette[rng.nextInt(0, palette.length - 1)];
        towers.push({
          gx,
          gz,
          x: bx,
          y: SIDEWALK_HEIGHT + h * 0.5,
          z: bz,
          w,
          h,
          d,
          bodyHex,
          accentHex: district.accentHex,
        });
      } else {
        const splitH = rng.next() < 0.5;
        for (let k = 0; k < 2; k++) {
          const offset = k === 0 ? -6.2 : 6.2;
          const w = splitH ? 9.2 : 15.0;
          const d = splitH ? 15.0 : 9.2;
          const floors = 4 + Math.floor(rng.next() * 5) + district.floorBonus;
          const h = floors * 3.0;
          const bodyHex = palette[rng.nextInt(0, palette.length - 1)];
          towers.push({
            gx,
            gz,
            x: splitH ? bx + offset : bx,
            y: SIDEWALK_HEIGHT + h * 0.5,
            z: splitH ? bz : bz + offset,
            w,
            h,
            d,
            bodyHex,
            accentHex: district.accentHex,
          });
        }
      }
    }
  }

  return towers;
}
