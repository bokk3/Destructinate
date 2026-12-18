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

const MAX_RINGS = 32;
const MAX_DOMES = 18;
const MAX_FLASHES = 28;
const MAX_STREAKS = 420;
const MAX_DUST = 240;
const MAX_GEYSERS = 10;

const UNIT_UP = new THREE.Vector3(0, 1, 0);
const UNIT_FWD = new THREE.Vector3(0, 0, 1);
const SMOKE_END_COLOR = new THREE.Color(0x283244);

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

  // 2. 3D Expanding Spherical Blast Domes (wireframe energy shockwaves)
  private readonly domeMesh: THREE.InstancedMesh;
  private readonly domeActive = new Uint8Array(MAX_DOMES);
  private readonly domeX = new Float32Array(MAX_DOMES);
  private readonly domeY = new Float32Array(MAX_DOMES);
  private readonly domeZ = new Float32Array(MAX_DOMES);
  private readonly domeStartR = new Float32Array(MAX_DOMES);
  private readonly domeEndR = new Float32Array(MAX_DOMES);
  private readonly domeAge = new Float32Array(MAX_DOMES);
  private readonly domeMaxAge = new Float32Array(MAX_DOMES);
  private readonly domeColor = new Uint32Array(MAX_DOMES);
  private domeCursor = 0;

  // 3. Additive Impact Flash Spheres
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

  // 4. Burst Streaks, Glowing Embers, Glass Glints & Hydrant Water Droplets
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

  // 5. Volumetric Dust Plumes & Multi-Stage Fireball-to-Smoke Clouds
  private readonly dustMesh: THREE.InstancedMesh;
  private readonly dustActive = new Uint8Array(MAX_DUST);
  private readonly dustIsFireball = new Uint8Array(MAX_DUST);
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
    const ringGeom = new THREE.RingGeometry(0.74, 1.0, 32);
    ringGeom.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ringMesh = new THREE.InstancedMesh(ringGeom, ringMat, MAX_RINGS);
    this.ringMesh.frustumCulled = false;
    this.ringMesh.count = 0;

    const domeGeom = new THREE.IcosahedronGeometry(1, 2);
    const domeMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.48,
      wireframe: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.domeMesh = new THREE.InstancedMesh(domeGeom, domeMat, MAX_DOMES);
    this.domeMesh.frustumCulled = false;
    this.domeMesh.count = 0;

    const flashGeom = new THREE.SphereGeometry(1, 12, 10);
    const flashMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.flashMesh = new THREE.InstancedMesh(flashGeom, flashMat, MAX_FLASHES);
    this.flashMesh.frustumCulled = false;
    this.flashMesh.count = 0;

    const streakGeom = new THREE.BoxGeometry(0.14, 0.14, 0.92);
    const streakMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
    });
    this.streakMesh = new THREE.InstancedMesh(streakGeom, streakMat, MAX_STREAKS);
    this.streakMesh.frustumCulled = false;
    this.streakMesh.count = 0;

    const dustGeom = new THREE.IcosahedronGeometry(0.68, 1);
    const dustMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.85,
      metalness: 0.02,
      flatShading: true,
    });
    this.dustMesh = new THREE.InstancedMesh(dustGeom, dustMat, MAX_DUST);
    this.dustMesh.frustumCulled = false;
    this.dustMesh.count = 0;

    const beaconGeom = new THREE.CylinderGeometry(1.7, 2.4, 92, 12, 1, true);
    beaconGeom.translate(0, 46, 0);
    const beaconMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.bountyBeaconMesh = new THREE.InstancedMesh(beaconGeom, beaconMat, 2);
    this.bountyBeaconMesh.frustumCulled = false;
    this.bountyBeaconMesh.count = 0;

    const waveGeom = new THREE.TorusGeometry(2.2, 0.3, 8, 20);
    const waveMat = new THREE.MeshBasicMaterial({
      color: 0x38f9ff,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.waveMesh = new THREE.InstancedMesh(waveGeom, waveMat, 6);
    this.waveMesh.frustumCulled = false;
    this.waveMesh.count = 0;

    // Pre-warm instanceColor attributes on every color-tinted InstancedMesh for tablet WebGL2 safety
    TMP_COLOR.setHex(0xffffff);
    this.ringMesh.setColorAt(0, TMP_COLOR);
    this.domeMesh.setColorAt(0, TMP_COLOR);
    this.flashMesh.setColorAt(0, TMP_COLOR);
    this.streakMesh.setColorAt(0, TMP_COLOR);
    this.dustMesh.setColorAt(0, TMP_COLOR);
    this.bountyBeaconMesh.setColorAt(0, TMP_COLOR);

    this.group.add(
      this.ringMesh,
      this.domeMesh,
      this.flashMesh,
      this.streakMesh,
      this.dustMesh,
      this.bountyBeaconMesh,
      this.waveMesh
    );

    this.disposableGeoms.push(
      ringGeom,
      domeGeom,
      flashGeom,
      streakGeom,
      dustGeom,
      beaconGeom,
      waveGeom
    );
    this.disposableMats.push(
      ringMat,
      domeMat,
      flashMat,
      streakMat,
      dustMat,
      beaconMat,
      waveMat
    );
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

  private spawnDome(
    x: number,
    y: number,
    z: number,
    startR: number,
    endR: number,
    maxAge: number,
    colorHex: number
  ): void {
    const slot = this.domeCursor;
    this.domeCursor = (this.domeCursor + 1) % MAX_DOMES;

    this.domeActive[slot] = 1;
    this.domeX[slot] = x;
    this.domeY[slot] = y;
    this.domeZ[slot] = z;
    this.domeStartR[slot] = startR;
    this.domeEndR[slot] = endR;
    this.domeAge[slot] = 0;
    this.domeMaxAge[slot] = maxAge;
    this.domeColor[slot] = colorHex;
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
    colorHex: number,
    isFireball = 0
  ): void {
    const slot = this.dustCursor;
    this.dustCursor = (this.dustCursor + 1) % MAX_DUST;

    this.dustActive[slot] = 1;
    this.dustIsFireball[slot] = isFireball;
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
    this.geyserTimeLeft[slot] = 4.0;
  }

  update(
    sim: Simulation,
    destructionEvents: readonly DestructionEvent[],
    actionEvents: readonly HeroActionEvent[],
    dt: number,
    particleScale: number
  ): void {
    const p = sim.state.player;

    // 1. Spawn high-impact VFX from HeroActionEvents
    for (let i = 0; i < actionEvents.length; i++) {
      const ev = actionEvents[i];
      if (ev.type === 'punch') {
        const fx = Math.sin(p.yaw);
        const fz = Math.cos(p.yaw);
        const isFinisher = ev.power >= 1.25;
        this.spawnRing(
          ev.pos[0],
          ev.pos[1],
          ev.pos[2],
          fx,
          0.15,
          fz,
          0.7,
          isFinisher ? 6.4 : 4.6,
          0.28,
          isFinisher ? 0xff4500 : 0x38f9ff
        );
        this.spawnFlash(
          ev.pos[0],
          ev.pos[1],
          ev.pos[2],
          isFinisher ? 3.5 : 2.3,
          0.1,
          isFinisher ? 0xfff3b0 : 0xfef08a
        );
        if (isFinisher) {
          this.spawnDome(ev.pos[0], ev.pos[1], ev.pos[2], 0.8, 5.8, 0.3, 0xff6b35);
        }
        const streakCount = Math.max(4, Math.round((isFinisher ? 14 : 8) * particleScale));
        for (let s = 0; s < streakCount; s++) {
          const ang = (s / streakCount) * Math.PI * 2;
          this.spawnStreak(
            ev.pos[0],
            ev.pos[1],
            ev.pos[2],
            fx * 12 + Math.cos(ang) * 11,
            3 + (s % 4) * 2.5,
            fz * 12 + Math.sin(ang) * 11,
            20,
            isFinisher ? 1.25 : 0.95,
            0.28,
            s % 2 === 0 ? 0xfacc15 : 0x38f9ff
          );
        }
      } else if (ev.type === 'slam' && ev.power >= 0.9) {
        this.spawnDome(ev.pos[0], ev.pos[1] + 0.3, ev.pos[2], 1.1, 9.6, 0.38, 0xff5e3a);
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.15, ev.pos[2], 0, 1, 0, 1.2, 10.2, 0.44, 0xff4500);
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.25, ev.pos[2], 0, 1, 0, 0.8, 6.4, 0.32, 0xfacc15);
        this.spawnFlash(ev.pos[0], ev.pos[1] + 0.8, ev.pos[2], 4.8, 0.12, 0xfff3b0);

        const streakCount = Math.max(6, Math.round(18 * particleScale));
        for (let s = 0; s < streakCount; s++) {
          const ang = (s / streakCount) * Math.PI * 2;
          this.spawnStreak(
            ev.pos[0],
            ev.pos[1] + 0.4,
            ev.pos[2],
            Math.cos(ang) * 22,
            6 + (s % 4) * 3,
            Math.sin(ang) * 22,
            24,
            1.3,
            0.4,
            s % 2 === 0 ? 0xff6b35 : 0xfef08a
          );
        }

        const dustCount = Math.max(6, Math.round(16 * particleScale));
        for (let d = 0; d < dustCount; d++) {
          const ang = (d / dustCount) * Math.PI * 2;
          const isFire = d % 3 === 0 ? 1 : 0;
          this.spawnDust(
            ev.pos[0] + Math.cos(ang) * 1.5,
            ev.pos[1] + 0.5,
            ev.pos[2] + Math.sin(ang) * 1.5,
            Math.cos(ang) * 11,
            2.4 + (d % 3) * 1.2,
            Math.sin(ang) * 11,
            1.55,
            0.82,
            isFire ? 0xff7b00 : 0xcbd5e1,
            isFire
          );
        }
      } else if (ev.type === 'jump' && ev.power >= 2) {
        const stage = Math.round(ev.power);
        const ringHex = stage >= 4 ? 0xff5e3a : stage === 3 ? 0xfacc15 : 0x38f9ff;
        this.spawnRing(
          ev.pos[0],
          ev.pos[1] + 0.1,
          ev.pos[2],
          0,
          1,
          0,
          0.5,
          2.4 + stage * 0.9,
          0.32,
          ringHex
        );
        this.spawnFlash(ev.pos[0], ev.pos[1] + 0.15, ev.pos[2], 1.8 + stage * 0.35, 0.09, ringHex);
        if (stage >= 4) {
          this.spawnDome(ev.pos[0], ev.pos[1] + 0.5, ev.pos[2], 0.8, 5.2, 0.32, 0xff5e3a);
        }
      } else if (ev.type === 'dash') {
        const vx = p.vel[0];
        const vy = p.vel[1];
        const vz = p.vel[2];
        const vLen = Math.hypot(vx, vy, vz);
        if (vLen > 0.5) {
          this.spawnRing(
            ev.pos[0],
            ev.pos[1] + 0.9,
            ev.pos[2],
            vx / vLen,
            vy / vLen,
            vz / vLen,
            0.6,
            3.6,
            0.25,
            0x38f9ff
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
          5.0 + ev.power * 2.8,
          0.36,
          0xfacc15
        );
        this.spawnDome(ev.pos[0], ev.pos[1] + 0.2, ev.pos[2], 0.8, 4.4 + ev.power * 2.0, 0.28, 0x38f9ff);
        this.spawnFlash(ev.pos[0], ev.pos[1] + 0.5, ev.pos[2], 2.8, 0.09, 0x38f9ff);
      } else if (ev.type === 'wallkick') {
        this.spawnRing(
          ev.pos[0],
          ev.pos[1] + 0.9,
          ev.pos[2],
          p.vel[0],
          0.2,
          p.vel[2],
          0.6,
          3.8,
          0.26,
          0x38f9ff
        );
        this.spawnFlash(ev.pos[0], ev.pos[1] + 0.9, ev.pos[2], 1.9, 0.08, 0xfef08a);
      } else if (ev.type === 'level_up') {
        this.spawnDome(ev.pos[0], ev.pos[1] + 1.0, ev.pos[2], 1.0, 9.5, 0.48, 0xfacc15);
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.4, ev.pos[2], 0, 1, 0, 1.0, 10.5, 0.54, 0xfacc15);
        this.spawnRing(ev.pos[0], ev.pos[1] + 1.0, ev.pos[2], 0, 1, 0, 0.8, 7.8, 0.44, 0x38f9ff);
        this.spawnFlash(ev.pos[0], ev.pos[1] + 1.1, ev.pos[2], 4.2, 0.14, 0xfef08a);
      } else if (ev.type === 'building_collapse' || ev.type === 'bounty_collapse') {
        const isBounty = ev.type === 'bounty_collapse';
        this.spawnDome(
          ev.pos[0],
          2.0,
          ev.pos[2],
          2.0,
          isBounty ? 18.0 : 14.0,
          0.58,
          isBounty ? 0xffd700 : 0xffb703
        );
        this.spawnRing(
          ev.pos[0],
          0.6,
          ev.pos[2],
          0,
          1,
          0,
          2.5,
          isBounty ? 20.0 : 16.5,
          0.7,
          isBounty ? 0xffd700 : 0xffb703
        );
        const plumeCount = Math.max(10, Math.round(24 * particleScale));
        for (let d = 0; d < plumeCount; d++) {
          const ang = (d / plumeCount) * Math.PI * 2;
          this.spawnDust(
            ev.pos[0] + Math.cos(ang) * (3.5 + (d % 3) * 1.4),
            1.2 + (d % 5) * 2.4,
            ev.pos[2] + Math.sin(ang) * (3.5 + (d % 3) * 1.4),
            Math.cos(ang) * 8.5,
            3.5 + (d % 4) * 1.8,
            Math.sin(ang) * 8.5,
            2.6,
            1.35,
            d % 3 === 0 ? 0xcbd5e1 : 0x94a3b8,
            0
          );
        }
        if (isBounty) {
          const sparkCount = Math.max(10, Math.round(24 * particleScale));
          for (let s = 0; s < sparkCount; s++) {
            const ang = (s / sparkCount) * Math.PI * 2;
            this.spawnStreak(
              ev.pos[0],
              4.0,
              ev.pos[2],
              Math.cos(ang) * 20,
              12 + (s % 5) * 3,
              Math.sin(ang) * 20,
              18,
              1.5,
              0.65,
              s % 2 === 0 ? 0xffd700 : 0x38f9ff
            );
          }
        }
      } else if (ev.type === 'explosion') {
        // Multi-stage Generator / Chain Explosion: 3D blast dome + fireballs cooling to dark smoke + hot embers
        this.spawnDome(ev.pos[0], ev.pos[1] + 0.4, ev.pos[2], 1.1, 11.2, 0.42, 0xff5500);
        this.spawnRing(ev.pos[0], ev.pos[1], ev.pos[2], 0, 1, 0, 1.0, 11.5, 0.46, 0xff3b00);
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.6, ev.pos[2], 0, 1, 0, 0.7, 7.6, 0.34, 0xfacc15);
        this.spawnFlash(ev.pos[0], ev.pos[1] + 0.5, ev.pos[2], 5.6, 0.15, 0xfff7cc);

        const fireballCount = Math.max(6, Math.round(15 * particleScale));
        for (let d = 0; d < fireballCount; d++) {
          const ang = (d / fireballCount) * Math.PI * 2;
          const speed = 5 + (d % 3) * 3.8;
          this.spawnDust(
            ev.pos[0] + Math.cos(ang) * 1.1,
            ev.pos[1] + 0.6 + (d % 3) * 0.5,
            ev.pos[2] + Math.sin(ang) * 1.1,
            Math.cos(ang) * speed,
            5.5 + (d % 4) * 2.4,
            Math.sin(ang) * speed,
            2.15,
            1.15,
            d % 2 === 0 ? 0xff8c00 : 0xff4500,
            1
          );
        }

        const emberCount = Math.max(8, Math.round(22 * particleScale));
        for (let s = 0; s < emberCount; s++) {
          const ang = (s / emberCount) * Math.PI * 2 + s * 0.2;
          this.spawnStreak(
            ev.pos[0],
            ev.pos[1] + 0.6,
            ev.pos[2],
            Math.cos(ang) * (14 + (s % 4) * 4),
            8 + (s % 5) * 3.2,
            Math.sin(ang) * (14 + (s % 4) * 4),
            24,
            1.25,
            0.55,
            s % 3 === 0 ? 0xffffff : s % 2 === 0 ? 0xfacc15 : 0xff5500
          );
        }
      } else if (ev.type === 'hypernova') {
        this.spawnDome(ev.pos[0], ev.pos[1] + 0.8, ev.pos[2], 1.5, 19.5, 0.55, 0x38f9ff);
        this.spawnDome(ev.pos[0], ev.pos[1] + 0.8, ev.pos[2], 1.0, 14.0, 0.42, 0xfacc15);
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.4, ev.pos[2], 0, 1, 0, 1.5, 18.5, 0.56, 0xfacc15);
        this.spawnRing(ev.pos[0], ev.pos[1] + 1.0, ev.pos[2], 0.25, 1, -0.2, 1.0, 14.5, 0.45, 0x38f9ff);
        this.spawnFlash(ev.pos[0], ev.pos[1] + 0.9, ev.pos[2], 7.2, 0.2, 0xffffff);

        const burstCount = Math.max(12, Math.round(30 * particleScale));
        for (let s = 0; s < burstCount; s++) {
          const ang = (s / burstCount) * Math.PI * 2;
          this.spawnStreak(
            ev.pos[0],
            ev.pos[1] + 0.9,
            ev.pos[2],
            Math.cos(ang) * 28,
            5 + (s % 5) * 3.2,
            Math.sin(ang) * 28,
            15,
            1.5,
            0.5,
            s % 3 === 0 ? 0xffffff : s % 2 === 0 ? 0xfacc15 : 0x38f9ff
          );
        }
      } else if (ev.type === 'jackpot') {
        this.spawnDome(ev.pos[0], ev.pos[1] + 0.5, ev.pos[2], 0.9, 8.5, 0.42, 0xffd700);
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.4, ev.pos[2], 0, 1, 0, 1.2, 11.0, 0.5, 0xffd700);
        this.spawnFlash(ev.pos[0], ev.pos[1] + 0.8, ev.pos[2], 4.2, 0.14, 0xfff7cc);

        const coinSparks = Math.max(10, Math.round(22 * particleScale));
        for (let s = 0; s < coinSparks; s++) {
          const ang = (s / coinSparks) * Math.PI * 2;
          this.spawnStreak(
            ev.pos[0],
            ev.pos[1] + 0.8,
            ev.pos[2],
            Math.cos(ang) * 16,
            10 + (s % 4) * 3.5,
            Math.sin(ang) * 16,
            24,
            1.35,
            0.6,
            s % 2 === 0 ? 0xffd700 : 0xfef08a
          );
        }
      }
    }

    // 2. Spawn per-cell impact VFX from DestructionEvents (gracefully scaled for 60 FPS)
    const maxSampledEvents = Math.min(
      destructionEvents.length,
      Math.max(8, Math.round(24 * particleScale))
    );
    const stride =
      destructionEvents.length > maxSampledEvents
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
        this.spawnFlash(cx, cy, cz, 1.8, 0.09, 0x38bdf8);
        this.spawnRing(cx, cy, cz, 0, 1, 0, 0.4, 3.2, 0.28, 0x38bdf8);
      } else if (kind === CellKind.Car) {
        this.spawnFlash(cx, cy + 0.35, cz, 3.2, 0.12, 0xfef08a);
        this.spawnDust(cx, cy + 0.5, cz, 0, 4.2, 0, 1.75, 0.85, 0xff7b00, 1);
        for (let s = 0; s < 8; s++) {
          const ang = (s / 8) * Math.PI * 2 + (cid % 3);
          this.spawnStreak(
            cx,
            cy + 0.4,
            cz,
            Math.cos(ang) * 15 + ev.impulse[0] * 0.45,
            6 + (s % 4) * 2.5,
            Math.sin(ang) * 15 + ev.impulse[2] * 0.45,
            24,
            1.2,
            0.4,
            s % 2 === 0 ? 0xfacc15 : 0xff6b35
          );
        }
      } else if (kind === CellKind.Glass || kind === CellKind.Billboard) {
        const glintColor = kind === CellKind.Billboard ? sim.city.colorHex[cid] : 0x67e8f9;
        for (let s = 0; s < 4; s++) {
          this.spawnStreak(
            cx + (Math.random() - 0.5) * 1.4,
            cy + (Math.random() - 0.5) * 1.4,
            cz + (Math.random() - 0.5) * 1.4,
            ev.impulse[0] * 0.85 + (Math.random() - 0.5) * 14,
            4 + Math.random() * 10,
            ev.impulse[2] * 0.85 + (Math.random() - 0.5) * 14,
            22,
            0.95,
            0.36,
            s % 2 === 0 ? 0xffffff : glintColor
          );
        }
      } else {
        this.spawnDust(
          cx,
          cy,
          cz,
          ev.impulse[0] * 0.28 + (Math.random() - 0.5) * 4.5,
          1.8 + Math.random() * 3.8,
          ev.impulse[2] * 0.28 + (Math.random() - 0.5) * 4.5,
          1.35,
          0.78,
          0xe2e8f0,
          0
        );
        for (let s = 0; s < 2; s++) {
          this.spawnStreak(
            cx,
            cy,
            cz,
            ev.impulse[0] * 0.75 + (Math.random() - 0.5) * 12,
            4 + Math.random() * 9,
            ev.impulse[2] * 0.75 + (Math.random() - 0.5) * 12,
            24,
            1.0,
            0.32,
            s === 0 ? 0xfef08a : 0xff9f1c
          );
        }
      }
    }

    // Ensure every Hydrant break spawns a water geyser even if stride skipped it
    if (stride > 1) {
      for (let i = 0; i < destructionEvents.length; i++) {
        const cid = destructionEvents[i].cellId;
        if (sim.city.kind[cid] === CellKind.Hydrant) {
          this.spawnHydrantGeyser(sim.city.cx[cid], sim.city.cy[cid] - 0.1, sim.city.cz[cid]);
        }
      }
    }

    // 3. Emit high-pressure water jets from active fire-hydrant geysers
    const dropsPerFrame = particleScale > 0.6 ? 3 : 1;
    for (let g = 0; g < MAX_GEYSERS; g++) {
      if (this.geyserTimeLeft[g] <= 0) continue;
      this.geyserTimeLeft[g] = Math.max(0, this.geyserTimeLeft[g] - dt);

      for (let d = 0; d < dropsPerFrame; d++) {
        const ang = Math.random() * Math.PI * 2;
        const spread = 0.8 + Math.random() * 2.2;
        this.spawnStreak(
          this.geyserX[g] + (Math.random() - 0.5) * 0.25,
          this.geyserY[g] + 0.35,
          this.geyserZ[g] + (Math.random() - 0.5) * 0.25,
          Math.cos(ang) * spread,
          14 + Math.random() * 5.5,
          Math.sin(ang) * spread,
          28,
          0.9,
          0.9,
          d === 0 ? 0xffffff : d === 1 ? 0x38bdf8 : 0xbae6fd
        );
      }
    }

    this.syncRings(dt);
    this.syncDomes(dt);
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
      TMP_VEC3_B.set(1.2, 1.2, 1.2);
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
      TMP_COLOR.setHex(this.ringColor[i]).multiplyScalar(1 - t * 0.72);
      this.ringMesh.setColorAt(count, TMP_COLOR);
      count += 1;
    }

    this.ringMesh.count = count;
    if (count > 0) {
      this.ringMesh.instanceMatrix.needsUpdate = true;
      if (this.ringMesh.instanceColor) this.ringMesh.instanceColor.needsUpdate = true;
    }
  }

  private syncDomes(dt: number): void {
    let count = 0;
    for (let i = 0; i < MAX_DOMES; i++) {
      if (this.domeActive[i] === 0) continue;
      this.domeAge[i] += dt;
      if (this.domeAge[i] >= this.domeMaxAge[i]) {
        this.domeActive[i] = 0;
        continue;
      }

      const t = this.domeAge[i] / this.domeMaxAge[i];
      const easeOut = 1 - (1 - t) * (1 - t);
      const radius = this.domeStartR[i] + (this.domeEndR[i] - this.domeStartR[i]) * easeOut;

      TMP_VEC3_A.set(this.domeX[i], this.domeY[i], this.domeZ[i]);
      TMP_QUAT.setFromAxisAngle(UNIT_UP, t * 2.4 + i);
      TMP_VEC3_B.set(radius, radius * 0.86, radius);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.domeMesh.setMatrixAt(count, TMP_MAT4);
      TMP_COLOR.setHex(this.domeColor[i]).multiplyScalar(Math.max(0.05, 1 - t));
      this.domeMesh.setColorAt(count, TMP_COLOR);
      count += 1;
    }

    this.domeMesh.count = count;
    if (count > 0) {
      this.domeMesh.instanceMatrix.needsUpdate = true;
      if (this.domeMesh.instanceColor) this.domeMesh.instanceColor.needsUpdate = true;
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
      const s = this.flashRadius[i] * (0.4 + Math.sin(t * Math.PI) * 0.9);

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
        this.streakVy[i] = -this.streakVy[i] * 0.32;
        this.streakVx[i] *= 0.85;
        this.streakVz[i] *= 0.85;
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
      TMP_VEC3_B.set(sc, sc, sc * (1 + Math.min(1.8, vLen * 0.055)));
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
      const grow = 0.65 + t * 1.55;
      const shrink = t > 0.65 ? Math.max(0.05, (1 - t) / 0.35) : 1.0;
      const sc = this.dustBaseScale[i] * grow * shrink;

      TMP_VEC3_A.set(this.dustX[i], this.dustY[i], this.dustZ[i]);
      TMP_QUAT.setFromAxisAngle(UNIT_UP, t * 1.4 + (i & 7));
      TMP_VEC3_B.set(sc, sc * 0.88, sc);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.dustMesh.setMatrixAt(count, TMP_MAT4);

      TMP_COLOR.setHex(this.dustColor[i]);
      if (this.dustIsFireball[i] === 1) {
        // Transition hot orange/gold fireball smoothly into rising dark charcoal smoke
        TMP_COLOR.lerp(SMOKE_END_COLOR, Math.min(1, t * 1.35));
      }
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
