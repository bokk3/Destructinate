import { ARENA_HALF_EXTENT } from '../shared/constants';
import { DebrisVisualKind } from './CityTypes';
import type { DebrisPool } from './DebrisPool';
import type { Mulberry32 } from './prng';

export const MAX_TRAFFIC = 28;

const AVENUE_COORDS = [-54, -18, 18, 54];
const TRAFFIC_PALETTE = [0xffbe0b, 0xff4d4d, 0x00bbf9, 0x06d6a0, 0xf8fafc, 0x9b5de5];
const GOLD_TRUCK_COLOR = 0xffd700;

export interface TrafficHitResult {
  xpEarned: number;
  vehiclesHit: number;
  goldTrucksHit: number;
  hitX: number;
  hitY: number;
  hitZ: number;
}

export class TrafficSystem {
  readonly capacity = MAX_TRAFFIC;
  readonly active = new Uint8Array(MAX_TRAFFIC);
  readonly isGoldTruck = new Uint8Array(MAX_TRAFFIC);
  readonly posX = new Float32Array(MAX_TRAFFIC);
  readonly posY = new Float32Array(MAX_TRAFFIC);
  readonly posZ = new Float32Array(MAX_TRAFFIC);
  readonly velX = new Float32Array(MAX_TRAFFIC);
  readonly velZ = new Float32Array(MAX_TRAFFIC);
  readonly rotY = new Float32Array(MAX_TRAFFIC);
  readonly speed = new Float32Array(MAX_TRAFFIC);
  readonly respawnTimer = new Float32Array(MAX_TRAFFIC);
  readonly colorHex = new Uint32Array(MAX_TRAFFIC);

  private readonly avenueAxis = new Uint8Array(MAX_TRAFFIC); // 0 = along Z, 1 = along X
  private readonly dirSign = new Int8Array(MAX_TRAFFIC);

  constructor(rng: Mulberry32) {
    for (let i = 0; i < MAX_TRAFFIC; i++) {
      const gold = i < 4;
      const alongX = (i & 1) === 1;
      const avenueCoord = AVENUE_COORDS[(i >> 1) % AVENUE_COORDS.length];
      const sign = ((i >> 2) & 1) === 0 ? 1 : -1;
      const laneOffset = sign * 1.9;
      const spd = gold ? rng.nextRange(9.5, 11.5) : rng.nextRange(12.5, 16.5);
      const startAlong = rng.nextRange(-ARENA_HALF_EXTENT + 6, ARENA_HALF_EXTENT - 6);

      this.active[i] = 1;
      this.isGoldTruck[i] = gold ? 1 : 0;
      this.avenueAxis[i] = alongX ? 1 : 0;
      this.dirSign[i] = sign;
      this.speed[i] = spd;
      this.posY[i] = gold ? 0.85 : 0.68;
      this.colorHex[i] = gold
        ? GOLD_TRUCK_COLOR
        : TRAFFIC_PALETTE[rng.nextInt(0, TRAFFIC_PALETTE.length - 1)];

      if (alongX) {
        this.posX[i] = startAlong;
        this.posZ[i] = avenueCoord + laneOffset;
        this.velX[i] = sign * spd;
        this.velZ[i] = 0;
        this.rotY[i] = sign > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
      } else {
        this.posX[i] = avenueCoord - laneOffset;
        this.posZ[i] = startAlong;
        this.velX[i] = 0;
        this.velZ[i] = sign * spd;
        this.rotY[i] = sign > 0 ? 0 : Math.PI;
      }
    }
  }

  step(dt: number): void {
    const limit = ARENA_HALF_EXTENT - 2;

    for (let i = 0; i < MAX_TRAFFIC; i++) {
      if (this.active[i] === 0) {
        this.respawnTimer[i] -= dt;
        if (this.respawnTimer[i] <= 0) {
          this.active[i] = 1;
          const sign = this.dirSign[i];
          if (this.avenueAxis[i] === 1) {
            this.posX[i] = sign > 0 ? -limit : limit;
          } else {
            this.posZ[i] = sign > 0 ? -limit : limit;
          }
        }
        continue;
      }

      this.posX[i] += this.velX[i] * dt;
      this.posZ[i] += this.velZ[i] * dt;

      if (this.avenueAxis[i] === 1) {
        if (this.posX[i] > limit) this.posX[i] = -limit;
        else if (this.posX[i] < -limit) this.posX[i] = limit;
      } else {
        if (this.posZ[i] > limit) this.posZ[i] = -limit;
        else if (this.posZ[i] < -limit) this.posZ[i] = limit;
      }
    }
  }

  damageInRadius(
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    impX: number,
    impY: number,
    impZ: number,
    debrisPool: DebrisPool,
    rng: Mulberry32,
    outResult: TrafficHitResult
  ): void {
    outResult.xpEarned = 0;
    outResult.vehiclesHit = 0;
    outResult.goldTrucksHit = 0;
    outResult.hitX = cx;
    outResult.hitY = cy;
    outResult.hitZ = cz;

    for (let i = 0; i < MAX_TRAFFIC; i++) {
      if (this.active[i] === 0) continue;

      const gold = this.isGoldTruck[i] === 1;
      const reach = radius + (gold ? 2.2 : 1.7);
      const dx = this.posX[i] - cx;
      const dz = this.posZ[i] - cz;
      const dy = Math.abs(this.posY[i] - cy);

      if (dy > reach + 1.2 || dx * dx + dz * dz > reach * reach) continue;

      this.active[i] = 0;
      this.respawnTimer[i] = gold ? 14.0 : 6.0;

      const dist = Math.hypot(dx, dz) || 1;
      const dirX = impX !== 0 || impZ !== 0 ? impX : (dx / dist) * 24;
      const dirZ = impX !== 0 || impZ !== 0 ? impZ : (dz / dist) * 24;

      debrisPool.spawn(
        DebrisVisualKind.CarBody,
        this.posX[i],
        this.posY[i] + 0.2,
        this.posZ[i],
        dirX * 1.25 + rng.nextRange(-3, 3),
        Math.max(11, impY * 1.15 + rng.nextRange(6, 12)),
        dirZ * 1.25 + rng.nextRange(-3, 3),
        0,
        this.rotY[i],
        0,
        rng.nextRange(-6, 6),
        rng.nextRange(-5, 5),
        rng.nextRange(-6, 6),
        gold ? 1.32 : 1,
        gold ? 1.42 : 1,
        gold ? 1.25 : 1,
        this.colorHex[i],
        3.4
      );

      if (gold) {
        for (let g = 0; g < 6; g++) {
          const ang = (g / 6) * Math.PI * 2;
          debrisPool.spawn(
            DebrisVisualKind.SolidChunk,
            this.posX[i],
            this.posY[i] + 0.8,
            this.posZ[i],
            Math.cos(ang) * 11 + dirX * 0.4,
            rng.nextRange(8, 16),
            Math.sin(ang) * 11 + dirZ * 0.4,
            rng.nextRange(0, 6.28),
            rng.nextRange(0, 6.28),
            rng.nextRange(0, 6.28),
            rng.nextRange(-12, 12),
            rng.nextRange(-12, 12),
            rng.nextRange(-12, 12),
            0.55,
            0.45,
            0.55,
            0xfacc15,
            2.2
          );
        }
      }

      outResult.xpEarned += gold ? 750 : 160;
      outResult.vehiclesHit += 1;
      if (gold) outResult.goldTrucksHit += 1;
      outResult.hitX = this.posX[i];
      outResult.hitY = this.posY[i];
      outResult.hitZ = this.posZ[i];
    }
  }
}
