export const CellKind = {
  Pillar: 0,
  Wall: 1,
  Glass: 2,
  Roof: 3,
  AcUnit: 4,
  WaterTower: 5,
  Billboard: 6,
  Car: 7,
  Lamppost: 8,
  Hydrant: 9,
  Bench: 10,
  Tree: 11,
  Generator: 12,
} as const;

export type CellKindValue = (typeof CellKind)[keyof typeof CellKind];
export const CELL_KIND_COUNT = 13;

export const DebrisVisualKind = {
  SolidChunk: 0,
  GlassShard: 1,
  CarBody: 2,
} as const;

export type DebrisVisualKindValue =
  (typeof DebrisVisualKind)[keyof typeof DebrisVisualKind];

export type BuildingArchetype = 'glass_tower' | 'terraced_apt' | 'neon_midrise';

export interface SidewalkSlab {
  x: number;
  z: number;
  width: number;
  depth: number;
  height: number;
  colorHex: number;
}

export interface RoadMarking {
  x: number;
  z: number;
  width: number;
  depth: number;
  colorHex: number;
}

export interface BuildingBlueprint {
  id: number;
  archetype: BuildingArchetype;
  maxFloors: number;
  originX: number;
  originZ: number;
  gridW: number;
  gridD: number;
}

export interface CellBlueprint {
  kind: CellKindValue;
  buildingId: number;
  floor: number;
  localX: number;
  localZ: number;
  cx: number;
  cy: number;
  cz: number;
  hx: number;
  hy: number;
  hz: number;
  rotY: number;
  colorHex: number;
  maxHp: number;
  xpValue: number;
}

export interface BlockCellRange {
  key: string;
  gx: number;
  gz: number;
  startCell: number;
  endCell: number;
}

export interface GeneratedCityData {
  sidewalks: SidewalkSlab[];
  roadMarkings: RoadMarking[];
  buildings: BuildingBlueprint[];
  cells: CellBlueprint[];
  blockRanges: BlockCellRange[];
  minGx: number;
  maxGx: number;
  minGz: number;
  maxGz: number;
}
