import { GRAVITY, MAX_ACTIVE_DEBRIS } from '../shared/constants';
import { CellKind, DebrisVisualKind, type CellKindValue, type DebrisVisualKindValue } from './CityTypes';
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
    if (isCrackedChip) {
      const count = this.activeCount > 240 ? 1 : 2;
      const vKind =
        kind === CellKind.Glass || kind === CellKind.Billboard
          ? DebrisVisualKind.GlassShard
          : DebrisVisualKind.SolidChunk;
      for (let i = 0; i < count; i++) {
        this.spawn(
          vKind,
          cx + rng.nextRange(-0.7, 0.7),
          cy + rng.nextRange(-0.4, 0.6),
          cz + rng.nextRange(-0.7, 0.7),
          impulseX * 0.45 + rng.nextRange(-5, 5),
          Math.max(3, impulseY * 0.4 + rng.nextRange(2, 7)),
          impulseZ * 0.45 + rng.nextRange(-5, 5),
          rng.nextRange(0, 6.28),
          rng.nextRange(0, 6.28),
          rng.nextRange(0, 6.28),
          rng.nextRange(-9, 9),
          rng.nextRange(-9, 9),
          rng.nextRange(-9, 9),
          rng.nextRange(0.28, 0.5),
          rng.nextRange(0.22, 0.45),
          rng.nextRange(0.28, 0.5),
          colorHex,
          rng.nextRange(1.0, 1.5)
        );
      }
      return;
    }

    const crowded = this.activeCount > 220;

    if (kind === CellKind.Car) {
      // Launch intact stylized car body spinning dramatically down the street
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
        3.2
      );

      const sparkCount = crowded ? 1 : 3;
      for (let i = 0; i < sparkCount; i++) {
        this.spawn(
          DebrisVisualKind.SolidChunk,
          cx + rng.nextRange(-0.8, 0.8),
          cy + 0.4,
          cz + rng.nextRange(-0.8, 0.8),
          impulseX * 0.8 + rng.nextRange(-8, 8),
          rng.nextRange(5, 13),
          impulseZ * 0.8 + rng.nextRange(-8, 8),
          rng.nextRange(0, 6.28),
          rng.nextRange(0, 6.28),
          rng.nextRange(0, 6.28),
          rng.nextRange(-12, 12),
          rng.nextRange(-12, 12),
          rng.nextRange(-12, 12),
          0.45,
          0.35,
          0.45,
          0xfacc15,
          rng.nextRange(1.4, 2.0)
        );
      }
      return;
    }

    if (kind === CellKind.Glass || kind === CellKind.Billboard) {
      const count = crowded ? 2 : rng.nextInt(4, 6);
      for (let i = 0; i < count; i++) {
        const s = rng.nextRange(0.45, 0.85);
        this.spawn(
          DebrisVisualKind.GlassShard,
          cx + rng.nextRange(-1.0, 1.0),
          cy + rng.nextRange(-1.0, 1.0),
          cz + rng.nextRange(-1.0, 1.0),
          impulseX * rng.nextRange(0.6, 1.15) + rng.nextRange(-8, 8),
          Math.max(2, impulseY * 0.8 + rng.nextRange(3, 11)),
          impulseZ * rng.nextRange(0.6, 1.15) + rng.nextRange(-8, 8),
          rng.nextRange(0, 6.28),
          rng.nextRange(0, 6.28),
          rng.nextRange(0, 6.28),
          rng.nextRange(-14, 14),
          rng.nextRange(-14, 14),
          rng.nextRange(-14, 14),
          s,
          s,
          s,
          colorHex,
          rng.nextRange(1.5, 2.2)
        );
      }
      return;
    }

    const chunkCount = crowded ? 2 : rng.nextInt(3, 5);
    const resolvedColor =
      kind === CellKind.Tree
        ? 0x22c55e
        : kind === CellKind.Hydrant
          ? 0xef4444
          : colorHex;

    for (let i = 0; i < chunkCount; i++) {
      const sx = rng.nextRange(0.5, 0.95);
      const sy = rng.nextRange(0.45, 0.9);
      const sz = rng.nextRange(0.5, 0.95);
      this.spawn(
        DebrisVisualKind.SolidChunk,
        cx + rng.nextRange(-0.9, 0.9),
        cy + rng.nextRange(-0.9, 0.9),
        cz + rng.nextRange(-0.9, 0.9),
        impulseX * rng.nextRange(0.5, 1.05) + rng.nextRange(-7, 7),
        Math.max(2.5, impulseY * 0.75 + rng.nextRange(3, 10)),
        impulseZ * rng.nextRange(0.5, 1.05) + rng.nextRange(-7, 7),
        rng.nextRange(0, 6.28),
        rng.nextRange(0, 6.28),
        rng.nextRange(0, 6.28),
        rng.nextRange(-11, 11),
        rng.nextRange(-11, 11),
        rng.nextRange(-11, 11),
        sx,
        sy,
        sz,
        resolvedColor,
        rng.nextRange(1.8, 2.8)
      );
    }
  }

  step(dt: number): void {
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

      this.velY[i] += GRAVITY * dt;

      let ny = this.posY[i] + this.velY[i] * dt;
      this.posX[i] += this.velX[i] * dt;
      this.posZ[i] += this.velZ[i] * dt;

      this.rotX[i] += this.angVelX[i] * dt;
      this.rotY[i] += this.angVelY[i] * dt;
      this.rotZ[i] += this.angVelZ[i] * dt;

      const vKind = this.visualKind[i];
      const floorY =
        vKind === DebrisVisualKind.CarBody
          ? 0.58
          : Math.max(0.14, this.scaleY[i] * 0.35);

      if (ny < floorY) {
        ny = floorY;
        if (this.velY[i] < -1.5) {
          const restitution =
            vKind === DebrisVisualKind.CarBody
              ? 0.42
              : vKind === DebrisVisualKind.SolidChunk
                ? 0.34
                : 0.22;
          this.velY[i] = -this.velY[i] * restitution;
          this.velX[i] *= 0.8;
          this.velZ[i] *= 0.8;
          this.angVelX[i] *= 0.78;
          this.angVelY[i] *= 0.82;
          this.angVelZ[i] *= 0.78;
        } else {
          this.velY[i] = 0;
          this.velX[i] *= 0.88;
          this.velZ[i] *= 0.88;
          this.angVelX[i] *= 0.8;
          this.angVelY[i] *= 0.8;
          this.angVelZ[i] *= 0.8;
        }
      }

      this.posY[i] = ny;
    }
  }
}
