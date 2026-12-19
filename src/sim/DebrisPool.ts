import { GRAVITY, MAX_ACTIVE_DEBRIS, PLATFORM_HALF_EXTENT, VOID_Y } from '../shared/constants';
import {
  CellKind,
  DebrisVisualKind,
  type CellKindValue,
  type DebrisVisualKindValue,
} from './CityTypes';
import type { Mulberry32 } from './prng';

export class DebrisPool {
  readonly capacity = MAX_ACTIVE_DEBRIS;
  readonly active = new Uint8Array(MAX_ACTIVE_DEBRIS);
  readonly visualKind = new Uint8Array(MAX_ACTIVE_DEBRIS);

  readonly posX = new Float32Array(MAX_ACTIVE_DEBRIS);
  readonly posY = new Float32Array(MAX_ACTIVE_DEBRIS);
  readonly posZ = new Float32Array(MAX_ACTIVE_DEBRIS);

  readonly velX = new Float32Array(MAX_ACTIVE_DEBRIS);
  readonly velY = new Float32Array(MAX_ACTIVE_DEBRIS);
  readonly velZ = new Float32Array(MAX_ACTIVE_DEBRIS);

  readonly rotX = new Float32Array(MAX_ACTIVE_DEBRIS);
  readonly rotY = new Float32Array(MAX_ACTIVE_DEBRIS);
  readonly rotZ = new Float32Array(MAX_ACTIVE_DEBRIS);

  readonly angVelX = new Float32Array(MAX_ACTIVE_DEBRIS);
  readonly angVelY = new Float32Array(MAX_ACTIVE_DEBRIS);
  readonly angVelZ = new Float32Array(MAX_ACTIVE_DEBRIS);

  readonly scaleX = new Float32Array(MAX_ACTIVE_DEBRIS);
  readonly scaleY = new Float32Array(MAX_ACTIVE_DEBRIS);
  readonly scaleZ = new Float32Array(MAX_ACTIVE_DEBRIS);

  readonly colorHex = new Uint32Array(MAX_ACTIVE_DEBRIS);
  readonly age = new Float32Array(MAX_ACTIVE_DEBRIS);
  readonly maxAge = new Float32Array(MAX_ACTIVE_DEBRIS);

  activeCount = 0;
  private cursor = 0;

  clear(): void {
    this.active.fill(0);
    this.activeCount = 0;
    this.cursor = 0;
  }

  spawn(
    vKind: DebrisVisualKindValue,
    px: number,
    py: number,
    pz: number,
    vx: number,
    vy: number,
    vz: number,
    rx: number,
    ry: number,
    rz: number,
    avx: number,
    avy: number,
    avz: number,
    sx: number,
    sy: number,
    sz: number,
    color: number,
    lifetime: number
  ): void {
    const slot = this.cursor;
    this.cursor = (this.cursor + 1) % this.capacity;

    if (this.active[slot] === 0) {
      this.active[slot] = 1;
      this.activeCount += 1;
    }

    this.visualKind[slot] = vKind;
    this.posX[slot] = px;
    this.posY[slot] = py;
    this.posZ[slot] = pz;

    this.velX[slot] = vx;
    this.velY[slot] = vy;
    this.velZ[slot] = vz;

    this.rotX[slot] = rx;
    this.rotY[slot] = ry;
    this.rotZ[slot] = rz;

    this.angVelX[slot] = avx;
    this.angVelY[slot] = avy;
    this.angVelZ[slot] = avz;

    this.scaleX[slot] = sx;
    this.scaleY[slot] = sy;
    this.scaleZ[slot] = sz;

    this.colorHex[slot] = color;
    this.age[slot] = 0;
    this.maxAge[slot] = lifetime;
  }

  spawnFromCell(
    kind: CellKindValue,
    cx: number,
    cy: number,
    cz: number,
    rotY: number,
    colorHex: number,
    impulseX: number,
    impulseY: number,
    impulseZ: number,
    rng: Mulberry32,
    isCrackedChip = false
  ): void {
    const crowded = this.activeCount > 1750;

    if (isCrackedChip) {
      const count = crowded ? 2 : rng.nextInt(3, 5);
      const vKind =
        kind === CellKind.Glass || kind === CellKind.Billboard
          ? DebrisVisualKind.GlassShard
          : DebrisVisualKind.SolidChunk;
      for (let i = 0; i < count; i++) {
        const s = rng.nextRange(0.16, 0.34);
        this.spawn(
          vKind,
          cx + rng.nextRange(-0.6, 0.6),
          cy + rng.nextRange(-0.5, 0.55),
          cz + rng.nextRange(-0.6, 0.6),
          impulseX * 0.55 + rng.nextRange(-7, 7),
          Math.max(3.5, impulseY * 0.45 + rng.nextRange(2.5, 9)),
          impulseZ * 0.55 + rng.nextRange(-7, 7),
          rng.nextRange(0, 6.28),
          rng.nextRange(0, 6.28),
          rng.nextRange(0, 6.28),
          rng.nextRange(-16, 16),
          rng.nextRange(-16, 16),
          rng.nextRange(-16, 16),
          s,
          s * rng.nextRange(0.7, 1.3),
          s,
          i % 3 === 0 ? 0x94a3b8 : colorHex,
          rng.nextRange(3.2, 5.4)
        );
      }
      return;
    }

    if (kind === CellKind.Car) {
      this.spawn(
        DebrisVisualKind.CarBody,
        cx,
        cy + 0.15,
        cz,
        impulseX * 1.35 + rng.nextRange(-3, 3),
        Math.max(10, impulseY * 1.1 + rng.nextRange(7, 13)),
        impulseZ * 1.35 + rng.nextRange(-3, 3),
        0,
        rotY,
        0,
        rng.nextRange(-5.5, 5.5),
        rng.nextRange(-4.5, 4.5),
        rng.nextRange(-6.5, 6.5),
        1,
        1,
        1,
        colorHex,
        9.5
      );

      // Flying bumper/glass/wheel fragments that scatter and linger on the street
      const partCount = crowded ? 4 : 11;
      for (let i = 0; i < partCount; i++) {
        const isGlassPart = i < 4;
        const s = rng.nextRange(0.24, 0.48);
        this.spawn(
          isGlassPart ? DebrisVisualKind.GlassShard : DebrisVisualKind.SolidChunk,
          cx + rng.nextRange(-1.0, 1.0),
          cy + rng.nextRange(0.1, 0.8),
          cz + rng.nextRange(-1.2, 1.2),
          impulseX * 0.9 + rng.nextRange(-10, 10),
          rng.nextRange(5, 15),
          impulseZ * 0.9 + rng.nextRange(-10, 10),
          rng.nextRange(0, 6.28),
          rng.nextRange(0, 6.28),
          rng.nextRange(0, 6.28),
          rng.nextRange(-18, 18),
          rng.nextRange(-18, 18),
          rng.nextRange(-18, 18),
          s,
          s * 0.8,
          s * 1.25,
          isGlassPart ? 0x7dd3fc : i % 2 === 0 ? colorHex : 0x1e293b,
          rng.nextRange(5.0, 8.2)
        );
      }
      return;
    }

    if (kind === CellKind.Glass || kind === CellKind.Billboard) {
      const isBillboard = kind === CellKind.Billboard;
      const count = isBillboard
        ? crowded
          ? 7
          : rng.nextInt(15, 20)
        : crowded
          ? 3
          : rng.nextInt(6, 9);
      const spreadXZ = isBillboard ? 1.3 : 0.65;
      const spreadY = isBillboard ? 1.0 : 0.65;
      for (let i = 0; i < count; i++) {
        const isPane = i < 2;
        const s = isPane ? rng.nextRange(0.32, 0.54) : rng.nextRange(0.16, 0.34);
        const shardColor =
          i % 4 === 0 ? 0xffffff : i % 3 === 0 ? 0xbae6fd : colorHex;
        this.spawn(
          DebrisVisualKind.GlassShard,
          cx + rng.nextRange(-spreadXZ, spreadXZ),
          cy + rng.nextRange(-spreadY, spreadY),
          cz + rng.nextRange(-spreadXZ, spreadXZ),
          impulseX * rng.nextRange(0.7, 1.45) + rng.nextRange(-12, 12),
          Math.max(3, impulseY * 0.9 + rng.nextRange(3, 14)),
          impulseZ * rng.nextRange(0.7, 1.45) + rng.nextRange(-12, 12),
          rng.nextRange(0, 6.28),
          rng.nextRange(0, 6.28),
          rng.nextRange(0, 6.28),
          rng.nextRange(-24, 24),
          rng.nextRange(-24, 24),
          rng.nextRange(-24, 24),
          s * rng.nextRange(0.75, 1.4),
          s * (isPane ? 0.55 : 0.9),
          s * rng.nextRange(0.65, 1.3),
          shardColor,
          isPane ? rng.nextRange(5.0, 8.0) : rng.nextRange(3.2, 5.8)
        );
      }
      return;
    }

    // Multi-scale structural rubble & prop remnants that settle into real street debris piles
    const isStructuralSubCube =
      kind === CellKind.Wall || kind === CellKind.Pillar || kind === CellKind.Roof;
    const totalChunks = isStructuralSubCube
      ? crowded
        ? 3
        : rng.nextInt(5, 8)
      : crowded
        ? 5
        : rng.nextInt(10, 15);
    const spawnRange = isStructuralSubCube ? 0.68 : 1.15;

    for (let i = 0; i < totalChunks; i++) {
      const isSlab = i < (isStructuralSubCube ? 2 : 4);
      const baseS = isStructuralSubCube
        ? isSlab
          ? rng.nextRange(0.42, 0.72)
          : rng.nextRange(0.18, 0.36)
        : isSlab
          ? rng.nextRange(0.46, 0.78)
          : rng.nextRange(0.2, 0.38);
      const sx = baseS * rng.nextRange(0.78, 1.42);
      const sy = baseS * rng.nextRange(0.55, 1.15);
      const sz = baseS * rng.nextRange(0.78, 1.42);

      let chunkColor = colorHex;
      if (kind === CellKind.Tree) {
        chunkColor = i < 4 ? 0x7c4a27 : i % 2 === 0 ? 0x16a34a : 0x4ade80;
      } else if (kind === CellKind.Hydrant) {
        chunkColor = i % 3 === 0 ? 0xe2e8f0 : 0xef4444;
      } else if (kind === CellKind.Generator) {
        chunkColor = i % 3 === 0 ? 0xfacc15 : i % 2 === 0 ? 0xff3b30 : 0x1e293b;
      } else if (!isSlab && i % 3 === 0) {
        // Inner concrete aggregate / rebar dark gray accent
        chunkColor = i % 6 === 0 ? 0x475569 : 0xcbd5e1;
      }

      const speedBoost = isSlab ? 0.85 : 1.32;
      this.spawn(
        DebrisVisualKind.SolidChunk,
        cx + rng.nextRange(-spawnRange, spawnRange),
        cy + rng.nextRange(-spawnRange, spawnRange),
        cz + rng.nextRange(-spawnRange, spawnRange),
        impulseX * rng.nextRange(0.5, 1.2) * speedBoost + rng.nextRange(-10, 10),
        Math.max(3.0, impulseY * 0.82 + rng.nextRange(3.5, 14)),
        impulseZ * rng.nextRange(0.5, 1.2) * speedBoost + rng.nextRange(-10, 10),
        rng.nextRange(0, 6.28),
        rng.nextRange(0, 6.28),
        rng.nextRange(0, 6.28),
        rng.nextRange(-20, 20),
        rng.nextRange(-20, 20),
        rng.nextRange(-20, 20),
        sx,
        sy,
        sz,
        chunkColor,
        isSlab ? rng.nextRange(6.5, 11.0) : rng.nextRange(3.8, 6.8)
      );
    }
  }

  step(dt: number, platformHalfExtent = PLATFORM_HALF_EXTENT): void {
    if (this.activeCount === 0) return;

    for (let i = 0; i < this.capacity; i++) {
      if (this.active[i] === 0) continue;

      const nextAge = this.age[i] + dt;
      if (nextAge >= this.maxAge[i]) {
        this.active[i] = 0;
        this.activeCount -= 1;
        continue;
      }
      this.age[i] = nextAge;

      // Snappier 1.25x debris gravity so shattered chunks arc & slam crisply instead of floating
      this.velY[i] += GRAVITY * 1.25 * dt;

      let ny = this.posY[i] + this.velY[i] * dt;
      this.posX[i] += this.velX[i] * dt;
      this.posZ[i] += this.velZ[i] * dt;

      this.rotX[i] += this.angVelX[i] * dt;
      this.rotY[i] += this.angVelY[i] * dt;
      this.rotZ[i] += this.angVelZ[i] * dt;

      if (ny < VOID_Y) {
        this.active[i] = 0;
        this.activeCount -= 1;
        continue;
      }

      const vKind = this.visualKind[i];
      const overPlatform =
        Math.abs(this.posX[i]) <= platformHalfExtent && Math.abs(this.posZ[i]) <= platformHalfExtent;
      const floorY = !overPlatform
        ? -1e6
        : vKind === DebrisVisualKind.CarBody
          ? 0.58
          : Math.max(0.07, this.scaleY[i] * 0.25);

      if (ny < floorY) {
        ny = floorY;
        if (this.velY[i] < -1.4) {
          const restitution =
            vKind === DebrisVisualKind.CarBody
              ? 0.36
              : vKind === DebrisVisualKind.SolidChunk
                ? 0.32
                : 0.24;
          this.velY[i] = -this.velY[i] * restitution;
          this.velX[i] *= 0.72;
          this.velZ[i] *= 0.72;
          this.angVelX[i] *= 0.65;
          this.angVelY[i] *= 0.72;
          this.angVelZ[i] *= 0.65;
        } else {
          // Settle cleanly into resting rubble on the street
          this.velY[i] = 0;
          this.velX[i] *= 0.78;
          this.velZ[i] *= 0.78;
          this.angVelX[i] *= 0.62;
          this.angVelY[i] *= 0.62;
          this.angVelZ[i] *= 0.62;
        }
      }

      this.posY[i] = ny;
    }
  }
}
