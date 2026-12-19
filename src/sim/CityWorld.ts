import { BLOCK_PITCH, CELL_SIZE, CITY_GRID_RADIUS, SIDEWALK_HEIGHT } from '../shared/constants';
import { generateCity } from './CityGenerator';
import {
  CELL_KIND_COUNT,
  CellKind,
  type BlockCellRange,
  type BuildingBlueprint,
  type CellKindValue,
  type RoadMarking,
  type SidewalkSlab,
} from './CityTypes';
import type { DebrisPool } from './DebrisPool';
import type { Mulberry32 } from './prng';
import type { DamageType, DestructionEvent, HeroActionEvent } from './protocol';
import { CellDamageState, type Vec3Tuple } from './types';

const HASH_BUCKET_SIZE = 2.5;

function getLoadBearingWeight(kind: CellKindValue): number {
  if (kind === CellKind.Pillar) return 2;
  if (kind === CellKind.Wall) return 1;
  return 0;
}

export class CityWorld {
  readonly seed: number;
  readonly centerGx: number;
  readonly centerGz: number;
  readonly minGx: number;
  readonly maxGx: number;
  readonly minGz: number;
  readonly maxGz: number;
  readonly blockRanges: readonly BlockCellRange[];
  readonly sidewalks: readonly SidewalkSlab[];
  readonly roadMarkings: readonly RoadMarking[];
  readonly buildings: readonly BuildingBlueprint[];
  readonly cellCount: number;

  private readonly hashMinX: number;
  private readonly hashMinZ: number;
  private readonly hashGridDimX: number;
  private readonly hashGridDimZ: number;

  // SoA cell buffers
  readonly kind: Uint8Array;
  readonly damageState: Uint8Array;
  readonly hp: Uint8Array;
  readonly maxHp: Uint8Array;
  readonly xpValue: Uint16Array;

  readonly buildingId: Int16Array;
  readonly floor: Int16Array;
  readonly localX: Int8Array;
  readonly localZ: Int8Array;

  readonly cx: Float32Array;
  readonly cy: Float32Array;
  readonly cz: Float32Array;
  readonly hx: Float32Array;
  readonly hy: Float32Array;
  readonly hz: Float32Array;
  readonly rotY: Float32Array;

  readonly colorHex: Uint32Array;
  readonly renderSlot: Int32Array;
  readonly kindCounts = new Int32Array(CELL_KIND_COUNT);

  // Dirty cells for InstancedMesh partial sync
  readonly dirtyFlags: Uint8Array;
  readonly dirtyList: Int32Array;
  dirtyCount = 0;

  // Static 2D CSR spatial hash
  private readonly bucketOffsets: Int32Array;
  private readonly bucketCells: Int32Array;
  private readonly visitedStamp: Uint32Array;
  private currentStamp = 1;

  // Structural integrity & per-building lookup
  private readonly buildingCount: number;
  private readonly buildingCollapsed: Uint8Array;
  private readonly buildingFloorOffset: Int32Array;
  private readonly floorInitialSupport: Int32Array;
  private readonly floorRemainingSupport: Int32Array;
  private readonly buildingGridOffset: Int32Array;
  private readonly gridHeadCell: Int32Array;
  private readonly gridNextCell: Int32Array;
  private readonly buildingCellOffsets: Int32Array;
  private readonly buildingCellList: Int32Array;

  // Pre-allocated staggered collapse queue
  private readonly collapseCellIds: Int32Array;
  private readonly collapseDueTick: Int32Array;
  private readonly collapseQueued: Uint8Array;
  private collapseCount = 0;

  // Non-recursive pending Generator chain-explosion queue
  private readonly pendingExpX = new Float32Array(64);
  private readonly pendingExpY = new Float32Array(64);
  private readonly pendingExpZ = new Float32Array(64);
  private pendingExpCount = 0;

  shatteredCount = 0;
  collapsedBuildingsCount = 0;

  constructor(
    worldSeed: number,
    centerGx = 0,
    centerGz = 0,
    windowRadius = CITY_GRID_RADIUS,
    maxWorldRadius = CITY_GRID_RADIUS,
    persistedDestroyed?: ReadonlyMap<string, ReadonlySet<number>>
  ) {
    this.seed = worldSeed >>> 0;
    this.centerGx = centerGx;
    this.centerGz = centerGz;
    const generated = generateCity(
      this.seed,
      centerGx,
      centerGz,
      windowRadius,
      maxWorldRadius
    );
    this.minGx = generated.minGx;
    this.maxGx = generated.maxGx;
    this.minGz = generated.minGz;
    this.maxGz = generated.maxGz;
    this.blockRanges = generated.blockRanges;
    this.sidewalks = generated.sidewalks;
    this.roadMarkings = generated.roadMarkings;
    this.buildings = generated.buildings;

    const hashMinX = (this.minGx - 0.5) * BLOCK_PITCH - 14;
    const hashMaxX = (this.maxGx + 0.5) * BLOCK_PITCH + 14;
    const hashMinZ = (this.minGz - 0.5) * BLOCK_PITCH - 14;
    const hashMaxZ = (this.maxGz + 0.5) * BLOCK_PITCH + 14;
    this.hashMinX = hashMinX;
    this.hashMinZ = hashMinZ;
    this.hashGridDimX = Math.max(1, Math.ceil((hashMaxX - hashMinX) / HASH_BUCKET_SIZE));
    this.hashGridDimZ = Math.max(1, Math.ceil((hashMaxZ - hashMinZ) / HASH_BUCKET_SIZE));
    const hashBucketCount = this.hashGridDimX * this.hashGridDimZ;

    const n = generated.cells.length;
    this.cellCount = n;
    this.buildingCount = generated.buildings.length;

    this.kind = new Uint8Array(n);
    this.damageState = new Uint8Array(n);
    this.hp = new Uint8Array(n);
    this.maxHp = new Uint8Array(n);
    this.xpValue = new Uint16Array(n);

    this.buildingId = new Int16Array(n);
    this.floor = new Int16Array(n);
    this.localX = new Int8Array(n);
    this.localZ = new Int8Array(n);

    this.cx = new Float32Array(n);
    this.cy = new Float32Array(n);
    this.cz = new Float32Array(n);
    this.hx = new Float32Array(n);
    this.hy = new Float32Array(n);
    this.hz = new Float32Array(n);
    this.rotY = new Float32Array(n);

    this.colorHex = new Uint32Array(n);
    this.renderSlot = new Int32Array(n);

    this.dirtyFlags = new Uint8Array(n);
    this.dirtyList = new Int32Array(n);
    this.visitedStamp = new Uint32Array(n);

    this.collapseCellIds = new Int32Array(n);
    this.collapseDueTick = new Int32Array(n);
    this.collapseQueued = new Uint8Array(n);

    // Populate SoA cell arrays
    for (let i = 0; i < n; i++) {
      const c = generated.cells[i];
      this.kind[i] = c.kind;
      this.damageState[i] = CellDamageState.Intact;
      this.hp[i] = c.maxHp;
      this.maxHp[i] = c.maxHp;
      this.xpValue[i] = c.xpValue;

      this.buildingId[i] = c.buildingId;
      this.floor[i] = c.floor;
      this.localX[i] = c.localX;
      this.localZ[i] = c.localZ;

      this.cx[i] = c.cx;
      this.cy[i] = c.cy;
      this.cz[i] = c.cz;
      this.hx[i] = c.hx;
      this.hy[i] = c.hy;
      this.hz[i] = c.hz;
      this.rotY[i] = c.rotY;
      this.colorHex[i] = c.colorHex;

      this.renderSlot[i] = this.kindCounts[c.kind];
      this.kindCounts[c.kind] += 1;
    }

    // Build per-building metadata & grid lookup
    this.buildingCollapsed = new Uint8Array(this.buildingCount);
    this.buildingFloorOffset = new Int32Array(this.buildingCount + 1);
    this.buildingGridOffset = new Int32Array(this.buildingCount + 1);
    this.buildingCellOffsets = new Int32Array(this.buildingCount + 1);

    for (let b = 0; b < this.buildingCount; b++) {
      const meta = this.buildings[b];
      const floorSlots = meta.maxFloors + 4;
      this.buildingFloorOffset[b + 1] = this.buildingFloorOffset[b] + floorSlots;
      this.buildingGridOffset[b + 1] =
        this.buildingGridOffset[b] + floorSlots * meta.gridW * meta.gridD;
    }

    const totalFloorSlots = this.buildingFloorOffset[this.buildingCount];
    this.floorInitialSupport = new Int32Array(totalFloorSlots);
    this.floorRemainingSupport = new Int32Array(totalFloorSlots);

    const totalGridSlots = this.buildingGridOffset[this.buildingCount];
    this.gridHeadCell = new Int32Array(totalGridSlots).fill(-1);
    this.gridNextCell = new Int32Array(n).fill(-1);

    const buildingCounts = new Int32Array(this.buildingCount);
    for (let i = 0; i < n; i++) {
      const b = this.buildingId[i];
      if (b < 0) continue;
      buildingCounts[b] += 1;

      const meta = this.buildings[b];
      const f = this.floor[i];
      const lx = this.localX[i];
      const lz = this.localZ[i];

      const weight = getLoadBearingWeight(this.kind[i] as CellKindValue);
      if (weight > 0) {
        const floorSlot = this.buildingFloorOffset[b] + f;
        this.floorInitialSupport[floorSlot] += weight;
        this.floorRemainingSupport[floorSlot] += weight;
      }

      const gSlot =
        this.buildingGridOffset[b] +
        (f * meta.gridW * meta.gridD + lx * meta.gridD + lz);
      this.gridNextCell[i] = this.gridHeadCell[gSlot];
      this.gridHeadCell[gSlot] = i;
    }

    for (let b = 0; b < this.buildingCount; b++) {
      this.buildingCellOffsets[b + 1] = this.buildingCellOffsets[b] + buildingCounts[b];
    }
    this.buildingCellList = new Int32Array(this.buildingCellOffsets[this.buildingCount]);
    const writeCursor = new Int32Array(this.buildingCellOffsets);
    for (let i = 0; i < n; i++) {
      const b = this.buildingId[i];
      if (b < 0) continue;
      this.buildingCellList[writeCursor[b]++] = i;
    }

    // Build static 2D CSR spatial hash
    const bucketCounts = new Int32Array(hashBucketCount);
    for (let i = 0; i < n; i++) {
      const minBx = this.toBucketX(this.cx[i] - this.hx[i]);
      const maxBx = this.toBucketX(this.cx[i] + this.hx[i]);
      const minBz = this.toBucketZ(this.cz[i] - this.hz[i]);
      const maxBz = this.toBucketZ(this.cz[i] + this.hz[i]);
      for (let bx = minBx; bx <= maxBx; bx++) {
        for (let bz = minBz; bz <= maxBz; bz++) {
          bucketCounts[bx * this.hashGridDimZ + bz] += 1;
        }
      }
    }

    this.bucketOffsets = new Int32Array(hashBucketCount + 1);
    for (let b = 0; b < hashBucketCount; b++) {
      this.bucketOffsets[b + 1] = this.bucketOffsets[b] + bucketCounts[b];
    }

    this.bucketCells = new Int32Array(this.bucketOffsets[hashBucketCount]);
    const bucketCursor = new Int32Array(this.bucketOffsets);
    for (let i = 0; i < n; i++) {
      const minBx = this.toBucketX(this.cx[i] - this.hx[i]);
      const maxBx = this.toBucketX(this.cx[i] + this.hx[i]);
      const minBz = this.toBucketZ(this.cz[i] - this.hz[i]);
      const maxBz = this.toBucketZ(this.cz[i] + this.hz[i]);
      for (let bx = minBx; bx <= maxBx; bx++) {
        for (let bz = minBz; bz <= maxBz; bz++) {
          const bIdx = bx * this.hashGridDimZ + bz;
          this.bucketCells[bucketCursor[bIdx]++] = i;
        }
      }
    }

    // Re-apply previously destroyed cells for any blocks revisiting this sector
    if (persistedDestroyed && persistedDestroyed.size > 0) {
      for (let r = 0; r < this.blockRanges.length; r++) {
        const range = this.blockRanges[r];
        const saved = persistedDestroyed.get(range.key);
        if (!saved || saved.size === 0) continue;
        saved.forEach((localIdx) => {
          const cid = range.startCell + localIdx;
          if (cid < range.startCell || cid >= range.endCell) return;
          if (this.damageState[cid] === CellDamageState.Shattered) return;
          this.damageState[cid] = CellDamageState.Shattered;
          this.hp[cid] = 0;
          this.shatteredCount += 1;
          const b = this.buildingId[cid];
          if (b >= 0) {
            const weight = getLoadBearingWeight(this.kind[cid] as CellKindValue);
            if (weight > 0) {
              const fSlot = this.buildingFloorOffset[b] + this.floor[cid];
              this.floorRemainingSupport[fSlot] = Math.max(
                0,
                this.floorRemainingSupport[fSlot] - weight
              );
            }
          }
        });
      }
    }
  }

  saveDestroyedToMap(target: Map<string, Set<number>>): void {
    for (let r = 0; r < this.blockRanges.length; r++) {
      const range = this.blockRanges[r];
      let set = target.get(range.key);
      for (let cid = range.startCell; cid < range.endCell; cid++) {
        if (this.damageState[cid] === CellDamageState.Shattered) {
          if (!set) {
            set = new Set<number>();
            target.set(range.key, set);
          }
          set.add(cid - range.startCell);
        }
      }
    }
  }

  private toBucketX(val: number): number {
    const idx = Math.floor((val - this.hashMinX) / HASH_BUCKET_SIZE);
    if (idx < 0) return 0;
    if (idx >= this.hashGridDimX) return this.hashGridDimX - 1;
    return idx;
  }

  private toBucketZ(val: number): number {
    const idx = Math.floor((val - this.hashMinZ) / HASH_BUCKET_SIZE);
    if (idx < 0) return 0;
    if (idx >= this.hashGridDimZ) return this.hashGridDimZ - 1;
    return idx;
  }

  private markDirty(cellId: number): void {
    if (this.dirtyFlags[cellId] === 0) {
      this.dirtyFlags[cellId] = 1;
      this.dirtyList[this.dirtyCount++] = cellId;
    }
  }

  clearDirty(): void {
    for (let i = 0; i < this.dirtyCount; i++) {
      this.dirtyFlags[this.dirtyList[i]] = 0;
    }
    this.dirtyCount = 0;
  }

  /**
   * Queries non-shattered cells overlapping the XZ AABB into pre-allocated `outIds`.
   * Zero heap allocations.
   */
  queryAABB(
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
    outIds: Int32Array
  ): number {
    this.currentStamp += 1;
    if (this.currentStamp === 0xffffffff) {
      this.visitedStamp.fill(0);
      this.currentStamp = 1;
    }
    const stamp = this.currentStamp;

    const minBx = this.toBucketX(minX);
    const maxBx = this.toBucketX(maxX);
    const minBz = this.toBucketZ(minZ);
    const maxBz = this.toBucketZ(maxZ);

    let count = 0;
    const maxOut = outIds.length;

    for (let bx = minBx; bx <= maxBx; bx++) {
      for (let bz = minBz; bz <= maxBz; bz++) {
        const bIdx = bx * this.hashGridDimZ + bz;
        const start = this.bucketOffsets[bIdx];
        const end = this.bucketOffsets[bIdx + 1];
        for (let k = start; k < end; k++) {
          const cellId = this.bucketCells[k];
          if (this.visitedStamp[cellId] === stamp) continue;
          this.visitedStamp[cellId] = stamp;
          if (this.damageState[cellId] === CellDamageState.Shattered) continue;

          if (
            this.cx[cellId] + this.hx[cellId] >= minX &&
            this.cx[cellId] - this.hx[cellId] <= maxX &&
            this.cz[cellId] + this.hz[cellId] >= minZ &&
            this.cz[cellId] - this.hz[cellId] <= maxZ
          ) {
            if (count < maxOut) {
              outIds[count++] = cellId;
            }
          }
        }
      }
    }

    return count;
  }

  private queueCollapseCell(cellId: number, dueTick: number): void {
    if (this.damageState[cellId] === CellDamageState.Shattered) return;
    if (this.collapseQueued[cellId] === 1) return;
    this.collapseQueued[cellId] = 1;
    this.collapseCellIds[this.collapseCount] = cellId;
    this.collapseDueTick[this.collapseCount] = dueTick;
    this.collapseCount += 1;
  }

  private checkBuildingIntegrity(cellId: number, tick: number): void {
    const b = this.buildingId[cellId];
    if (b < 0) return;

    const meta = this.buildings[b];
    const f = this.floor[cellId];
    const lx = this.localX[cellId];
    const lz = this.localZ[cellId];

    // 1. Update floor load-bearing support ratio
    const weight = getLoadBearingWeight(this.kind[cellId] as CellKindValue);
    if (weight > 0) {
      const floorSlot = this.buildingFloorOffset[b] + f;
      this.floorRemainingSupport[floorSlot] = Math.max(
        0,
        this.floorRemainingSupport[floorSlot] - weight
      );

      const initial = this.floorInitialSupport[floorSlot];
      if (initial > 0 && this.floorRemainingSupport[floorSlot] / initial < 0.42) {
        const start = this.buildingCellOffsets[b];
        const end = this.buildingCellOffsets[b + 1];
        for (let i = start; i < end; i++) {
          const cid = this.buildingCellList[i];
          const cf = this.floor[cid];
          if (cf >= f && this.damageState[cid] !== CellDamageState.Shattered) {
            this.queueCollapseCell(cid, tick + 2 + (cf - f) * 3 + (cid % 4));
          }
        }

        if (
          this.buildingCollapsed[b] === 0 &&
          meta.maxFloors - f >= Math.max(4, Math.floor(meta.maxFloors * 0.5))
        ) {
          this.buildingCollapsed[b] = 1;
          this.collapsedBuildingsCount += 1;
        }
      }
    }

    // 2. Local column overhang check on floor directly above
    const aboveF = f + 1;
    if (aboveF > meta.maxFloors + 3) return;

    const gSlotAbove =
      this.buildingGridOffset[b] +
      (aboveF * meta.gridW * meta.gridD + lx * meta.gridD + lz);
    let aboveCell = this.gridHeadCell[gSlotAbove];

    while (aboveCell !== -1) {
      if (
        this.damageState[aboveCell] !== CellDamageState.Shattered &&
        this.collapseQueued[aboveCell] === 0
      ) {
        const aboveKind = this.kind[aboveCell] as CellKindValue;
        if (
          aboveKind === CellKind.AcUnit ||
          aboveKind === CellKind.WaterTower ||
          aboveKind === CellKind.Billboard
        ) {
          // Rooftop prop loses its slab directly beneath -> immediate cascade
          this.queueCollapseCell(aboveCell, tick + 2 + (aboveCell % 3));
        } else {
          const supportNeighbors = this.countHorizontalLoadNeighbors(
            b,
            aboveF,
            lx,
            lz
          );
          if (supportNeighbors < 2) {
            this.queueCollapseCell(aboveCell, tick + 5 + (aboveCell % 3));
          }
        }
      }
      aboveCell = this.gridNextCell[aboveCell];
    }
  }

  private countHorizontalLoadNeighbors(
    b: number,
    f: number,
    lx: number,
    lz: number
  ): number {
    const meta = this.buildings[b];
    let neighbors = 0;

    const offsets: [number, number][] = [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ];
    for (let i = 0; i < 4; i++) {
      const nx = lx + offsets[i][0];
      const nz = lz + offsets[i][1];
      if (nx < 0 || nx >= meta.gridW || nz < 0 || nz >= meta.gridD) continue;

      const gSlot =
        this.buildingGridOffset[b] +
        (f * meta.gridW * meta.gridD + nx * meta.gridD + nz);
      let cid = this.gridHeadCell[gSlot];
      while (cid !== -1) {
        if (this.damageState[cid] !== CellDamageState.Shattered) {
          const w = getLoadBearingWeight(this.kind[cid] as CellKindValue);
          if (w > 0) {
            neighbors += 1;
            break;
          }
        }
        cid = this.gridNextCell[cid];
      }
    }

    return neighbors;
  }

  damageCell(
    cellId: number,
    amount: number,
    impactPos: Vec3Tuple,
    impulseX: number,
    impulseY: number,
    impulseZ: number,
    actorId: string,
    damageType: DamageType,
    tick: number,
    eventsOut: DestructionEvent[],
    debrisPool: DebrisPool,
    rng: Mulberry32
  ): number {
    if (cellId < 0 || cellId >= this.cellCount) return 0;
    if (this.damageState[cellId] === CellDamageState.Shattered) return 0;

    const nextHp = this.hp[cellId] - amount;
    this.markDirty(cellId);

    if (nextHp > 0) {
      this.hp[cellId] = nextHp;
      this.damageState[cellId] = CellDamageState.Cracked;
      debrisPool.spawnFromCell(
        this.kind[cellId] as CellKindValue,
        this.cx[cellId],
        this.cy[cellId],
        this.cz[cellId],
        this.rotY[cellId],
        this.colorHex[cellId],
        impulseX,
        impulseY,
        impulseZ,
        rng,
        true
      );
      return Math.ceil(this.xpValue[cellId] * 0.25);
    }

    this.hp[cellId] = 0;
    this.damageState[cellId] = CellDamageState.Shattered;
    this.shatteredCount += 1;

    eventsOut.push({
      tick,
      cellId,
      impactPos: [impactPos[0], impactPos[1], impactPos[2]],
      impulse: [impulseX, impulseY, impulseZ],
      actorId,
      damageType,
    });

    debrisPool.spawnFromCell(
      this.kind[cellId] as CellKindValue,
      this.cx[cellId],
      this.cy[cellId],
      this.cz[cellId],
      this.rotY[cellId],
      this.colorHex[cellId],
      impulseX,
      impulseY,
      impulseZ,
      rng,
      false
    );

    if (this.kind[cellId] === CellKind.Generator && this.pendingExpCount < 64) {
      const idx = this.pendingExpCount++;
      this.pendingExpX[idx] = this.cx[cellId];
      this.pendingExpY[idx] = this.cy[cellId];
      this.pendingExpZ[idx] = this.cz[cellId];
    }

    this.checkBuildingIntegrity(cellId, tick);
    return this.xpValue[cellId];
  }

  flushExplosions(
    actorId: string,
    tick: number,
    eventsOut: DestructionEvent[],
    actionEventsOut: HeroActionEvent[],
    debrisPool: DebrisPool,
    rng: Mulberry32,
    scratchIds: Int32Array
  ): { xpEarned: number; count: number; hitCount: number } {
    if (this.pendingExpCount === 0) {
      return { xpEarned: 0, count: 0, hitCount: 0 };
    }

    let xpEarned = 0;
    let hitCount = 0;
    let idx = 0;
    const posScratch: Vec3Tuple = [0, 0, 0];

    // Iteratively drains queue so secondary generators hit by blasts also detonate cleanly
    while (idx < this.pendingExpCount) {
      posScratch[0] = this.pendingExpX[idx];
      posScratch[1] = this.pendingExpY[idx];
      posScratch[2] = this.pendingExpZ[idx];
      idx += 1;

      const res = this.applyRadialDamage(
        posScratch,
        7.8,
        3,
        34,
        actorId,
        'slam',
        tick,
        eventsOut,
        debrisPool,
        rng,
        scratchIds
      );
      xpEarned += res.xpEarned;
      hitCount += res.hitCount;

      actionEventsOut.push({
        type: 'explosion',
        tick,
        actorId,
        pos: [posScratch[0], posScratch[1], posScratch[2]],
        power: 1,
      });
    }

    const total = this.pendingExpCount;
    this.pendingExpCount = 0;
    return { xpEarned, count: total, hitCount };
  }

  isBuildingCollapsed(b: number): boolean {
    if (b < 0 || b >= this.buildingCount) return true;
    return this.buildingCollapsed[b] === 1;
  }

  getBuildingCenterXZ(b: number, out: [number, number]): void {
    const meta = this.buildings[b];
    out[0] = meta.originX + (meta.gridW - 1) * CELL_SIZE * 0.5;
    out[1] = meta.originZ + (meta.gridD - 1) * CELL_SIZE * 0.5;
  }

  getBuildingRoofY(b: number): number {
    return SIDEWALK_HEIGHT + this.buildings[b].maxFloors * CELL_SIZE + 0.6;
  }

  getBuildingMinFloorIntegrity(b: number): number {
    if (b < 0 || b >= this.buildingCount) return 1;
    if (this.buildingCollapsed[b] === 1) return 0;

    const meta = this.buildings[b];
    const baseOffset = this.buildingFloorOffset[b];
    let minRatio = 1;
    for (let f = 0; f < meta.maxFloors; f++) {
      const init = this.floorInitialSupport[baseOffset + f];
      if (init <= 0) continue;
      const ratio = this.floorRemainingSupport[baseOffset + f] / init;
      if (ratio < minRatio) {
        minRatio = ratio;
      }
    }
    return minRatio;
  }

  applyRadialDamage(
    center: Vec3Tuple,
    radius: number,
    maxDamage: number,
    baseImpulse: number,
    actorId: string,
    damageType: DamageType,
    tick: number,
    eventsOut: DestructionEvent[],
    debrisPool: DebrisPool,
    rng: Mulberry32,
    scratchIds: Int32Array
  ): { xpEarned: number; hitCount: number } {
    const count = this.queryAABB(
      center[0] - radius,
      center[2] - radius,
      center[0] + radius,
      center[2] + radius,
      scratchIds
    );

    let xpEarned = 0;
    let hitCount = 0;
    const radiusSq = radius * radius;

    for (let i = 0; i < count; i++) {
      const cellId = scratchIds[i];
      const dx = Math.max(
        0,
        Math.abs(center[0] - this.cx[cellId]) - this.hx[cellId]
      );
      const dy = Math.max(
        0,
        Math.abs(center[1] - this.cy[cellId]) - this.hy[cellId]
      );
      const dz = Math.max(
        0,
        Math.abs(center[2] - this.cz[cellId]) - this.hz[cellId]
      );
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq > radiusSq) continue;

      const dist = Math.sqrt(distSq);
      const falloff = 1 - dist / Math.max(0.01, radius);
      const dmg = falloff > 0.36 ? maxDamage : 1;

      let dirX = this.cx[cellId] - center[0];
      let dirY = this.cy[cellId] - center[1] + 0.45;
      let dirZ = this.cz[cellId] - center[2];
      const len = Math.sqrt(dirX * dirX + dirY * dirY + dirZ * dirZ) || 1;
      dirX /= len;
      dirY /= len;
      dirZ /= len;

      const mag = baseImpulse * (0.55 + falloff * 0.65);
      const xp = this.damageCell(
        cellId,
        dmg,
        center,
        dirX * mag,
        Math.max(4, dirY * mag),
        dirZ * mag,
        actorId,
        damageType,
        tick,
        eventsOut,
        debrisPool,
        rng
      );
      if (xp > 0) {
        xpEarned += xp;
        hitCount += 1;
      }
    }

    return { xpEarned, hitCount };
  }

  stepCollapses(
    tick: number,
    actorId: string,
    eventsOut: DestructionEvent[],
    debrisPool: DebrisPool,
    rng: Mulberry32
  ): number {
    if (this.collapseCount === 0) return 0;

    let xpEarned = 0;
    let i = 0;
    // Cap collapses processed per tick to prevent single-frame spikes while keeping cascades snappy
    let processedThisTick = 0;

    while (i < this.collapseCount && processedThisTick < 140) {
      if (this.collapseDueTick[i] <= tick) {
        const cellId = this.collapseCellIds[i];
        // Swap-remove from active queue
        this.collapseCount -= 1;
        this.collapseCellIds[i] = this.collapseCellIds[this.collapseCount];
        this.collapseDueTick[i] = this.collapseDueTick[this.collapseCount];

        if (this.damageState[cellId] !== CellDamageState.Shattered) {
          const impact: Vec3Tuple = [
            this.cx[cellId],
            this.cy[cellId],
            this.cz[cellId],
          ];
          xpEarned += this.damageCell(
            cellId,
            99,
            impact,
            rng.nextRange(-5, 5),
            rng.nextRange(-3, 4),
            rng.nextRange(-5, 5),
            actorId,
            'collapse',
            tick,
            eventsOut,
            debrisPool,
            rng
          );
          processedThisTick += 1;
        }
      } else {
        i += 1;
      }
    }

    return xpEarned;
  }

  getDestroyedCellIds(): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.cellCount; i++) {
      if (this.damageState[i] === CellDamageState.Shattered) {
        out.push(i);
      }
    }
    return out;
  }

  applyDestroyedCellIds(ids: readonly number[]): void {
    for (let i = 0; i < ids.length; i++) {
      const cellId = ids[i];
      if (cellId < 0 || cellId >= this.cellCount) continue;
      if (this.damageState[cellId] === CellDamageState.Shattered) continue;
      this.hp[cellId] = 0;
      this.damageState[cellId] = CellDamageState.Shattered;
      this.shatteredCount += 1;
      this.markDirty(cellId);
    }
  }
}
