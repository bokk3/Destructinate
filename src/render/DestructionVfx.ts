import * as THREE from 'three';
import { CellKind, type CellKindValue } from '../sim/CityTypes';
import type { Simulation } from '../sim/Simulation';
import type { DestructionEvent, HeroActionEvent } from '../sim/protocol';
import {
  TMP_COLOR,
  TMP_MAT4,
  TMP_QUAT,
  TMP_VEC3_A,
  TMP_VEC3_B,
  TMP_VEC3_C,
} from './scratch';

const MAX_RINGS = 20;
const MAX_FLASHES = 16;
const MAX_STREAKS = 160;
const MAX_DUST = 96;
const MAX_GEYSERS = 8;

const UNIT_UP = new THREE.Vector3(0, 1, 0);
const UNIT_FWD = new THREE.Vector3(0, 0, 1);

export class DestructionVfx {
  readonly group = new THREE.Group();

  // 1. Expanding Emissive Shockwave Rings
  private readonly ringMesh: THREE.InstancedMesh;
  private readonly ringActive = new Uint8Array(MAX_RINGS);
  private readonly ringX = new Float32Array(MAX_RINGS);
  private readonly ringY = new Float32Array(MAX_RINGS);
  private readonly ringZ = new Float32Array(MAX_RINGS);
  private readonly ringQuat = new Float32Array(MAX_RINGS * 4);
  private readonly ringStartR = new Float32Array(MAX_RINGS);
  private readonly ringEndR = new Float32Array(MAX_RINGS);
  private readonly ringAge = new Float32Array(MAX_RINGS);
  private readonly ringMaxAge = new Float32Array(MAX_RINGS);
  private readonly ringColor = new Uint32Array(MAX_RINGS);
  private ringCursor = 0;

  // 2. Additive Impact Flash Spheres
  private readonly flashMesh: THREE.InstancedMesh;
  private readonly flashActive = new Uint8Array(MAX_FLASHES);
  private readonly flashX = new Float32Array(MAX_FLASHES);
  private readonly flashY = new Float32Array(MAX_FLASHES);
  private readonly flashZ = new Float32Array(MAX_FLASHES);
  private readonly flashRadius = new Float32Array(MAX_FLASHES);
  private readonly flashAge = new Float32Array(MAX_FLASHES);
  private readonly flashMaxAge = new Float32Array(MAX_FLASHES);
  private readonly flashColor = new Uint32Array(MAX_FLASHES);
  private flashCursor = 0;

  // 3. Burst Streaks, Glass Glints & Hydrant Water Droplets
  private readonly streakMesh: THREE.InstancedMesh;
  private readonly streakActive = new Uint8Array(MAX_STREAKS);
  private readonly streakX = new Float32Array(MAX_STREAKS);
  private readonly streakY = new Float32Array(MAX_STREAKS);
  private readonly streakZ = new Float32Array(MAX_STREAKS);
  private readonly streakVx = new Float32Array(MAX_STREAKS);
  private readonly streakVy = new Float32Array(MAX_STREAKS);
  private readonly streakVz = new Float32Array(MAX_STREAKS);
  private readonly streakGravity = new Float32Array(MAX_STREAKS);
  private readonly streakScale = new Float32Array(MAX_STREAKS);
  private readonly streakAge = new Float32Array(MAX_STREAKS);
  private readonly streakMaxAge = new Float32Array(MAX_STREAKS);
  private readonly streakColor = new Uint32Array(MAX_STREAKS);
  private streakCursor = 0;

  // 4. Concrete Dust Plumes
  private readonly dustMesh: THREE.InstancedMesh;
  private readonly dustActive = new Uint8Array(MAX_DUST);
  private readonly dustX = new Float32Array(MAX_DUST);
  private readonly dustY = new Float32Array(MAX_DUST);
  private readonly dustZ = new Float32Array(MAX_DUST);
  private readonly dustVx = new Float32Array(MAX_DUST);
  private readonly dustVy = new Float32Array(MAX_DUST);
  private readonly dustVz = new Float32Array(MAX_DUST);
  private readonly dustBaseScale = new Float32Array(MAX_DUST);
  private readonly dustAge = new Float32Array(MAX_DUST);
  private readonly dustMaxAge = new Float32Array(MAX_DUST);
  private readonly dustColor = new Uint32Array(MAX_DUST);
  private dustCursor = 0;

  // Fire-Hydrant Water Geyser Emitters
  private readonly geyserTimeLeft = new Float32Array(MAX_GEYSERS);
  private readonly geyserX = new Float32Array(MAX_GEYSERS);
  private readonly geyserY = new Float32Array(MAX_GEYSERS);
  private readonly geyserZ = new Float32Array(MAX_GEYSERS);
  private geyserCursor = 0;

  // Bounty Tower Sky Beacons & Ranged Overdrive Shockwave Projectiles
  private readonly bountyBeaconMesh: THREE.InstancedMesh;
  private readonly waveMesh: THREE.InstancedMesh;
  private readonly centerScratch: [number, number] = [0, 0];
  private beaconClock = 0;

  private readonly disposableGeoms: THREE.BufferGeometry[] = [];
  private readonly disposableMats: THREE.Material[] = [];

  constructor() {
    const ringGeom = new THREE.RingGeometry(0.76, 1.0, 28);
    ringGeom.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ringMesh = new THREE.InstancedMesh(ringGeom, ringMat, MAX_RINGS);
    this.ringMesh.frustumCulled = false;
    this.ringMesh.count = 0;

    const flashGeom = new THREE.SphereGeometry(1, 10, 8);
    const flashMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.flashMesh = new THREE.InstancedMesh(flashGeom, flashMat, MAX_FLASHES);
    this.flashMesh.frustumCulled = false;
    this.flashMesh.count = 0;

    const streakGeom = new THREE.BoxGeometry(0.14, 0.14, 0.85);
    const streakMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
    });
    this.streakMesh = new THREE.InstancedMesh(streakGeom, streakMat, MAX_STREAKS);
    this.streakMesh.frustumCulled = false;
    this.streakMesh.count = 0;

    const dustGeom = new THREE.IcosahedronGeometry(0.65, 1);
    const dustMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
    });
    this.dustMesh = new THREE.InstancedMesh(dustGeom, dustMat, MAX_DUST);
    this.dustMesh.frustumCulled = false;
    this.dustMesh.count = 0;

    this.group.add(this.ringMesh, this.flashMesh, this.streakMesh, this.dustMesh);

    const beaconGeom = new THREE.CylinderGeometry(1.7, 2.4, 92, 12, 1, true);
    beaconGeom.translate(0, 46, 0);
    const beaconMat = new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.bountyBeaconMesh = new THREE.InstancedMesh(beaconGeom, beaconMat, 2);
    this.bountyBeaconMesh.frustumCulled = false;
    this.bountyBeaconMesh.count = 0;

    const waveGeom = new THREE.TorusGeometry(2.1, 0.28, 8, 18);
    const waveMat = new THREE.MeshBasicMaterial({
      color: 0x38f9ff,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.waveMesh = new THREE.InstancedMesh(waveGeom, waveMat, 6);
    this.waveMesh.frustumCulled = false;
    this.waveMesh.count = 0;

    this.group.add(this.bountyBeaconMesh, this.waveMesh);

    this.disposableGeoms.push(ringGeom, flashGeom, streakGeom, dustGeom, beaconGeom, waveGeom);
    this.disposableMats.push(ringMat, flashMat, streakMat, dustMat, beaconMat, waveMat);
  }

  private spawnRing(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    startR: number,
    endR: number,
    maxAge: number,
    colorHex: number
  ): void {
    const slot = this.ringCursor;
    this.ringCursor = (this.ringCursor + 1) % MAX_RINGS;

    this.ringActive[slot] = 1;
    this.ringX[slot] = x;
    this.ringY[slot] = y;
    this.ringZ[slot] = z;
    this.ringStartR[slot] = startR;
    this.ringEndR[slot] = endR;
    this.ringAge[slot] = 0;
    this.ringMaxAge[slot] = maxAge;
    this.ringColor[slot] = colorHex;

    TMP_VEC3_C.set(nx, ny, nz).normalize();
    if (TMP_VEC3_C.y > 0.999) {
      TMP_QUAT.identity();
    } else if (TMP_VEC3_C.y < -0.999) {
      TMP_QUAT.setFromAxisAngle(UNIT_FWD, Math.PI);
    } else {
      TMP_QUAT.setFromUnitVectors(UNIT_UP, TMP_VEC3_C);
    }
    const qOff = slot * 4;
    this.ringQuat[qOff] = TMP_QUAT.x;
    this.ringQuat[qOff + 1] = TMP_QUAT.y;
    this.ringQuat[qOff + 2] = TMP_QUAT.z;
    this.ringQuat[qOff + 3] = TMP_QUAT.w;
  }

  private spawnFlash(
    x: number,
    y: number,
    z: number,
    radius: number,
    maxAge: number,
    colorHex: number
  ): void {
    const slot = this.flashCursor;
    this.flashCursor = (this.flashCursor + 1) % MAX_FLASHES;

    this.flashActive[slot] = 1;
    this.flashX[slot] = x;
    this.flashY[slot] = y;
    this.flashZ[slot] = z;
    this.flashRadius[slot] = radius;
    this.flashAge[slot] = 0;
    this.flashMaxAge[slot] = maxAge;
    this.flashColor[slot] = colorHex;
  }

  private spawnStreak(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    gravity: number,
    scale: number,
    maxAge: number,
    colorHex: number
  ): void {
    const slot = this.streakCursor;
    this.streakCursor = (this.streakCursor + 1) % MAX_STREAKS;

    this.streakActive[slot] = 1;
    this.streakX[slot] = x;
    this.streakY[slot] = y;
    this.streakZ[slot] = z;
    this.streakVx[slot] = vx;
    this.streakVy[slot] = vy;
    this.streakVz[slot] = vz;
    this.streakGravity[slot] = gravity;
    this.streakScale[slot] = scale;
    this.streakAge[slot] = 0;
    this.streakMaxAge[slot] = maxAge;
    this.streakColor[slot] = colorHex;
  }

  private spawnDust(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    baseScale: number,
    maxAge: number,
    colorHex: number
  ): void {
    const slot = this.dustCursor;
    this.dustCursor = (this.dustCursor + 1) % MAX_DUST;

    this.dustActive[slot] = 1;
    this.dustX[slot] = x;
    this.dustY[slot] = y;
    this.dustZ[slot] = z;
    this.dustVx[slot] = vx;
    this.dustVy[slot] = vy;
    this.dustVz[slot] = vz;
    this.dustBaseScale[slot] = baseScale;
    this.dustAge[slot] = 0;
    this.dustMaxAge[slot] = maxAge;
    this.dustColor[slot] = colorHex;
  }

  private spawnHydrantGeyser(x: number, y: number, z: number): void {
    const slot = this.geyserCursor;
    this.geyserCursor = (this.geyserCursor + 1) % MAX_GEYSERS;
    this.geyserX[slot] = x;
    this.geyserY[slot] = y;
    this.geyserZ[slot] = z;
    this.geyserTimeLeft[slot] = 3.5;
  }

  update(
    sim: Simulation,
    destructionEvents: readonly DestructionEvent[],
    actionEvents: readonly HeroActionEvent[],
    dt: number,
    particleScale: number
  ): void {
    const p = sim.state.player;

    // 1. Spawn VFX from HeroActionEvents
    for (let i = 0; i < actionEvents.length; i++) {
      const ev = actionEvents[i];
      if (ev.type === 'punch') {
        const fx = Math.sin(p.yaw);
        const fz = Math.cos(p.yaw);
        this.spawnRing(ev.pos[0], ev.pos[1], ev.pos[2], fx, 0.15, fz, 0.8, 4.6, 0.28, 0xff6b35);
        this.spawnFlash(ev.pos[0], ev.pos[1], ev.pos[2], 2.4, 0.09, 0xfef08a);
      } else if (ev.type === 'slam' && ev.power >= 0.9) {
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.15, ev.pos[2], 0, 1, 0, 1.2, 8.2, 0.42, 0xff5e3a);
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.22, ev.pos[2], 0, 1, 0, 0.8, 5.2, 0.32, 0xfacc15);
        this.spawnFlash(ev.pos[0], ev.pos[1] + 0.8, ev.pos[2], 4.2, 0.11, 0xfff3b0);

        const dustCount = Math.max(4, Math.round(12 * particleScale));
        for (let d = 0; d < dustCount; d++) {
          const ang = (d / dustCount) * Math.PI * 2;
          this.spawnDust(
            ev.pos[0] + Math.cos(ang) * 1.4,
            ev.pos[1] + 0.5,
            ev.pos[2] + Math.sin(ang) * 1.4,
            Math.cos(ang) * 9.5,
            2.2 + (d % 3),
            Math.sin(ang) * 9.5,
            1.4,
            0.75,
            0xcbd5e1
          );
        }
      } else if (ev.type === 'super_jump') {
        this.spawnRing(
          ev.pos[0],
          ev.pos[1] + 0.12,
          ev.pos[2],
          0,
          1,
          0,
          0.9,
          4.5 + ev.power * 2.5,
          0.34,
          0xfacc15
        );
        this.spawnFlash(ev.pos[0], ev.pos[1] + 0.5, ev.pos[2], 2.5, 0.08, 0x38f9ff);
      } else if (ev.type === 'wallkick') {
        this.spawnRing(
          ev.pos[0],
          ev.pos[1] + 0.9,
          ev.pos[2],
          p.vel[0],
          0.2,
          p.vel[2],
          0.6,
          3.4,
          0.26,
          0x38f9ff
        );
      } else if (ev.type === 'level_up') {
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.4, ev.pos[2], 0, 1, 0, 1.0, 9.5, 0.52, 0xfacc15);
        this.spawnRing(ev.pos[0], ev.pos[1] + 1.0, ev.pos[2], 0, 1, 0, 0.8, 7.2, 0.42, 0x38f9ff);
        this.spawnFlash(ev.pos[0], ev.pos[1] + 1.1, ev.pos[2], 3.8, 0.14, 0xfef08a);
      } else if (ev.type === 'building_collapse') {
        this.spawnRing(ev.pos[0], 0.6, ev.pos[2], 0, 1, 0, 2.5, 16.0, 0.68, 0xffb703);
        const plumeCount = Math.max(6, Math.round(16 * particleScale));
        for (let d = 0; d < plumeCount; d++) {
          const ang = (d / plumeCount) * Math.PI * 2;
          this.spawnDust(
            ev.pos[0] + Math.cos(ang) * 4.0,
            1.5 + (d % 4) * 2.2,
            ev.pos[2] + Math.sin(ang) * 4.0,
            Math.cos(ang) * 7.5,
            3.5 + (d % 3) * 1.6,
            Math.sin(ang) * 7.5,
            2.4,
            1.25,
            0x94a3b8
          );
        }
      } else if (ev.type === 'explosion') {
        this.spawnRing(ev.pos[0], ev.pos[1], ev.pos[2], 0, 1, 0, 1.0, 9.5, 0.45, 0xff4500);
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.5, ev.pos[2], 0, 1, 0, 0.6, 6.8, 0.32, 0xfacc15);
        this.spawnFlash(ev.pos[0], ev.pos[1] + 0.4, ev.pos[2], 4.8, 0.14, 0xfef08a);
        const plumeCount = Math.max(4, Math.round(10 * particleScale));
        for (let d = 0; d < plumeCount; d++) {
          const ang = (d / plumeCount) * Math.PI * 2;
          this.spawnDust(
            ev.pos[0] + Math.cos(ang) * 1.2,
            ev.pos[1] + 0.6,
            ev.pos[2] + Math.sin(ang) * 1.2,
            Math.cos(ang) * 11,
            4 + (d % 3) * 2.5,
            Math.sin(ang) * 11,
            1.9,
            0.95,
            d % 2 === 0 ? 0xff6b35 : 0x64748b
          );
        }
      } else if (ev.type === 'hypernova') {
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.4, ev.pos[2], 0, 1, 0, 1.5, 15.5, 0.55, 0xfacc15);
        this.spawnRing(ev.pos[0], ev.pos[1] + 1.0, ev.pos[2], 0, 1, 0, 1.0, 12.0, 0.42, 0x38f9ff);
        this.spawnFlash(ev.pos[0], ev.pos[1] + 0.8, ev.pos[2], 6.0, 0.18, 0xffffff);
        const burstCount = Math.max(6, Math.round(16 * particleScale));
        for (let s = 0; s < burstCount; s++) {
          const ang = (s / burstCount) * Math.PI * 2;
          this.spawnStreak(
            ev.pos[0],
            ev.pos[1] + 0.8,
            ev.pos[2],
            Math.cos(ang) * 24,
            5 + (s % 4) * 3,
            Math.sin(ang) * 24,
            16,
            1.35,
            0.45,
            s % 2 === 0 ? 0xfacc15 : 0x38f9ff
          );
        }
      } else if (ev.type === 'jackpot' || ev.type === 'bounty_collapse') {
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.4, ev.pos[2], 0, 1, 0, 1.2, 10.5, 0.5, 0xffd700);
        this.spawnFlash(ev.pos[0], ev.pos[1] + 0.8, ev.pos[2], 3.8, 0.12, 0xfacc15);
      }
    }

    // 2. Spawn VFX from DestructionEvents (throttled per frame for mobile speed)
    const maxSampledEvents = Math.min(destructionEvents.length, Math.max(6, Math.round(18 * particleScale)));
    const stride = destructionEvents.length > maxSampledEvents
      ? Math.max(1, Math.floor(destructionEvents.length / maxSampledEvents))
      : 1;

    for (let i = 0; i < destructionEvents.length; i += stride) {
      const ev = destructionEvents[i];
      const cid = ev.cellId;
      const cx = sim.city.cx[cid];
      const cy = sim.city.cy[cid];
      const cz = sim.city.cz[cid];
      const kind = sim.city.kind[cid] as CellKindValue;

      if (kind === CellKind.Hydrant) {
        this.spawnHydrantGeyser(cx, cy - 0.1, cz);
        this.spawnFlash(cx, cy, cz, 1.5, 0.08, 0x38bdf8);
      } else if (kind === CellKind.Car) {
        this.spawnFlash(cx, cy + 0.3, cz, 2.8, 0.11, 0xfacc15);
        for (let s = 0; s < 5; s++) {
          const ang = (s / 5) * Math.PI * 2 + (cid % 3);
          this.spawnStreak(
            cx,
            cy + 0.4,
            cz,
            Math.cos(ang) * 14 + ev.impulse[0] * 0.4,
            6 + s * 2,
            Math.sin(ang) * 14 + ev.impulse[2] * 0.4,
            24,
            1.2,
            0.38,
            0xfacc15
          );
        }
      } else if (kind === CellKind.Glass || kind === CellKind.Billboard) {
        const glintColor = kind === CellKind.Billboard ? sim.city.colorHex[cid] : 0x67e8f9;
        for (let s = 0; s < 2; s++) {
          this.spawnStreak(
            cx,
            cy,
            cz,
            ev.impulse[0] * 0.8 + (Math.random() - 0.5) * 12,
            4 + Math.random() * 9,
            ev.impulse[2] * 0.8 + (Math.random() - 0.5) * 12,
            22,
            0.9,
            0.34,
            s === 0 ? 0xffffff : glintColor
          );
        }
      } else {
        this.spawnDust(
          cx,
          cy,
          cz,
          ev.impulse[0] * 0.25 + (Math.random() - 0.5) * 4,
          1.5 + Math.random() * 3.5,
          ev.impulse[2] * 0.25 + (Math.random() - 0.5) * 4,
          1.25,
          0.75,
          0xe2e8f0
        );
        this.spawnStreak(
          cx,
          cy,
          cz,
          ev.impulse[0] * 0.7 + (Math.random() - 0.5) * 10,
          4 + Math.random() * 8,
          ev.impulse[2] * 0.7 + (Math.random() - 0.5) * 10,
          24,
          1.0,
          0.3,
          0xfef08a
        );
      }
    }

    // Also scan full destructionEvents for any Hydrant even if stride skipped it
    if (stride > 1) {
      for (let i = 0; i < destructionEvents.length; i++) {
        const cid = destructionEvents[i].cellId;
        if (sim.city.kind[cid] === CellKind.Hydrant) {
          this.spawnHydrantGeyser(sim.city.cx[cid], sim.city.cy[cid] - 0.1, sim.city.cz[cid]);
        }
      }
    }

    // 3. Emit water droplets from active fire-hydrant geysers
    const dropsPerFrame = particleScale > 0.6 ? 2 : 1;
    for (let g = 0; g < MAX_GEYSERS; g++) {
      if (this.geyserTimeLeft[g] <= 0) continue;
      this.geyserTimeLeft[g] = Math.max(0, this.geyserTimeLeft[g] - dt);

      for (let d = 0; d < dropsPerFrame; d++) {
        const ang = Math.random() * Math.PI * 2;
        const spread = 0.8 + Math.random() * 1.9;
        this.spawnStreak(
          this.geyserX[g] + (Math.random() - 0.5) * 0.25,
          this.geyserY[g] + 0.35,
          this.geyserZ[g] + (Math.random() - 0.5) * 0.25,
          Math.cos(ang) * spread,
          13 + Math.random() * 5,
          Math.sin(ang) * spread,
          28,
          0.85,
          0.85,
          d % 2 === 0 ? 0x38bdf8 : 0xe0f2fe
        );
      }
    }

    this.syncRings(dt);
    this.syncFlashes(dt);
    this.syncStreaks(dt);
    this.syncDust(dt);
    this.syncBountiesAndWaves(sim, dt);
  }

  private syncBountiesAndWaves(sim: Simulation, dt: number): void {
    this.beaconClock += dt;
    const pulse = 1 + Math.sin(this.beaconClock * 4.2) * 0.14;
    let beaconCount = 0;

    for (let i = 0; i < 2; i++) {
      const bId = sim.state.bountyBuildings[i];
      if (bId < 0 || sim.city.isBuildingCollapsed(bId)) continue;
      sim.city.getBuildingCenterXZ(bId, this.centerScratch);
      const roofY = sim.city.getBuildingRoofY(bId);
      TMP_VEC3_A.set(this.centerScratch[0], roofY - 1.5, this.centerScratch[1]);
      TMP_QUAT.identity();
      TMP_VEC3_B.set(pulse, 1, pulse);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.bountyBeaconMesh.setMatrixAt(beaconCount, TMP_MAT4);
      TMP_COLOR.setHex(i === 0 ? 0xfacc15 : 0x38f9ff);
      this.bountyBeaconMesh.setColorAt(beaconCount, TMP_COLOR);
      beaconCount += 1;
    }

    this.bountyBeaconMesh.count = beaconCount;
    if (beaconCount > 0) {
      this.bountyBeaconMesh.instanceMatrix.needsUpdate = true;
      if (this.bountyBeaconMesh.instanceColor) {
        this.bountyBeaconMesh.instanceColor.needsUpdate = true;
      }
    }

    // Ranged Overdrive Shockwave Projectiles
    let waveCount = 0;
    for (let i = 0; i < sim.waveCapacity; i++) {
      if (sim.waveActive[i] === 0) continue;
      TMP_VEC3_A.set(sim.waveX[i], sim.waveY[i], sim.waveZ[i]);
      TMP_VEC3_C.set(sim.waveDx[i], 0, sim.waveDz[i]).normalize();
      if (TMP_VEC3_C.z < -0.999) {
        TMP_QUAT.setFromAxisAngle(UNIT_UP, Math.PI);
      } else {
        TMP_QUAT.setFromUnitVectors(UNIT_FWD, TMP_VEC3_C);
      }
      TMP_VEC3_B.set(1.15, 1.15, 1.15);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.waveMesh.setMatrixAt(waveCount, TMP_MAT4);
      waveCount += 1;
    }
    this.waveMesh.count = waveCount;
    if (waveCount > 0) {
      this.waveMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private syncRings(dt: number): void {
    let count = 0;
    for (let i = 0; i < MAX_RINGS; i++) {
      if (this.ringActive[i] === 0) continue;
      this.ringAge[i] += dt;
      if (this.ringAge[i] >= this.ringMaxAge[i]) {
        this.ringActive[i] = 0;
        continue;
      }

      const t = this.ringAge[i] / this.ringMaxAge[i];
      const easeOut = 1 - (1 - t) * (1 - t);
      const radius = this.ringStartR[i] + (this.ringEndR[i] - this.ringStartR[i]) * easeOut;
      const thickness = Math.max(0.05, 1 - t);

      TMP_VEC3_A.set(this.ringX[i], this.ringY[i], this.ringZ[i]);
      const qOff = i * 4;
      TMP_QUAT.set(
        this.ringQuat[qOff],
        this.ringQuat[qOff + 1],
        this.ringQuat[qOff + 2],
        this.ringQuat[qOff + 3]
      );
      TMP_VEC3_B.set(radius, thickness, radius);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.ringMesh.setMatrixAt(count, TMP_MAT4);
      TMP_COLOR.setHex(this.ringColor[i]).multiplyScalar(1 - t * 0.7);
      this.ringMesh.setColorAt(count, TMP_COLOR);
      count += 1;
    }

    this.ringMesh.count = count;
    if (count > 0) {
      this.ringMesh.instanceMatrix.needsUpdate = true;
      if (this.ringMesh.instanceColor) this.ringMesh.instanceColor.needsUpdate = true;
    }
  }

  private syncFlashes(dt: number): void {
    let count = 0;
    TMP_QUAT.identity();
    for (let i = 0; i < MAX_FLASHES; i++) {
      if (this.flashActive[i] === 0) continue;
      this.flashAge[i] += dt;
      if (this.flashAge[i] >= this.flashMaxAge[i]) {
        this.flashActive[i] = 0;
        continue;
      }

      const t = this.flashAge[i] / this.flashMaxAge[i];
      const s = this.flashRadius[i] * (0.4 + Math.sin(t * Math.PI) * 0.85);

      TMP_VEC3_A.set(this.flashX[i], this.flashY[i], this.flashZ[i]);
      TMP_VEC3_B.set(s, s, s);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.flashMesh.setMatrixAt(count, TMP_MAT4);
      TMP_COLOR.setHex(this.flashColor[i]).multiplyScalar(1 - t);
      this.flashMesh.setColorAt(count, TMP_COLOR);
      count += 1;
    }

    this.flashMesh.count = count;
    if (count > 0) {
      this.flashMesh.instanceMatrix.needsUpdate = true;
      if (this.flashMesh.instanceColor) this.flashMesh.instanceColor.needsUpdate = true;
    }
  }

  private syncStreaks(dt: number): void {
    let count = 0;
    for (let i = 0; i < MAX_STREAKS; i++) {
      if (this.streakActive[i] === 0) continue;
      this.streakAge[i] += dt;
      if (this.streakAge[i] >= this.streakMaxAge[i]) {
        this.streakActive[i] = 0;
        continue;
      }

      this.streakVy[i] -= this.streakGravity[i] * dt;
      this.streakX[i] += this.streakVx[i] * dt;
      this.streakY[i] += this.streakVy[i] * dt;
      this.streakZ[i] += this.streakVz[i] * dt;

      if (this.streakY[i] < 0.08) {
        this.streakY[i] = 0.08;
        this.streakVy[i] = -this.streakVy[i] * 0.25;
      }

      const lifeRatio = 1 - this.streakAge[i] / this.streakMaxAge[i];
      const sc = this.streakScale[i] * lifeRatio;

      TMP_VEC3_A.set(this.streakX[i], this.streakY[i], this.streakZ[i]);
      TMP_VEC3_C.set(this.streakVx[i], this.streakVy[i], this.streakVz[i]);
      const vLen = TMP_VEC3_C.length();
      if (vLen > 0.01) {
        TMP_VEC3_C.multiplyScalar(1 / vLen);
        if (TMP_VEC3_C.z < -0.999) {
          TMP_QUAT.setFromAxisAngle(UNIT_UP, Math.PI);
        } else {
          TMP_QUAT.setFromUnitVectors(UNIT_FWD, TMP_VEC3_C);
        }
      } else {
        TMP_QUAT.identity();
      }
      TMP_VEC3_B.set(sc, sc, sc * (1 + Math.min(1.6, vLen * 0.05)));
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.streakMesh.setMatrixAt(count, TMP_MAT4);
      TMP_COLOR.setHex(this.streakColor[i]);
      this.streakMesh.setColorAt(count, TMP_COLOR);
      count += 1;
    }

    this.streakMesh.count = count;
    if (count > 0) {
      this.streakMesh.instanceMatrix.needsUpdate = true;
      if (this.streakMesh.instanceColor) this.streakMesh.instanceColor.needsUpdate = true;
    }
  }

  private syncDust(dt: number): void {
    let count = 0;
    TMP_QUAT.identity();
    for (let i = 0; i < MAX_DUST; i++) {
      if (this.dustActive[i] === 0) continue;
      this.dustAge[i] += dt;
      if (this.dustAge[i] >= this.dustMaxAge[i]) {
        this.dustActive[i] = 0;
        continue;
      }

      this.dustVx[i] *= 0.94;
      this.dustVz[i] *= 0.94;
      this.dustX[i] += this.dustVx[i] * dt;
      this.dustY[i] += this.dustVy[i] * dt;
      this.dustZ[i] += this.dustVz[i] * dt;

      const t = this.dustAge[i] / this.dustMaxAge[i];
      const grow = 0.65 + t * 1.4;
      const shrink = t > 0.65 ? Math.max(0.05, (1 - t) / 0.35) : 1.0;
      const sc = this.dustBaseScale[i] * grow * shrink;

      TMP_VEC3_A.set(this.dustX[i], this.dustY[i], this.dustZ[i]);
      TMP_VEC3_B.set(sc, sc * 0.85, sc);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.dustMesh.setMatrixAt(count, TMP_MAT4);
      TMP_COLOR.setHex(this.dustColor[i]);
      this.dustMesh.setColorAt(count, TMP_COLOR);
      count += 1;
    }

    this.dustMesh.count = count;
    if (count > 0) {
      this.dustMesh.instanceMatrix.needsUpdate = true;
      if (this.dustMesh.instanceColor) this.dustMesh.instanceColor.needsUpdate = true;
    }
  }

  dispose(): void {
    for (let i = 0; i < this.disposableGeoms.length; i++) {
      this.disposableGeoms[i].dispose();
    }
    for (let i = 0; i < this.disposableMats.length; i++) {
      this.disposableMats[i].dispose();
    }
  }
}
