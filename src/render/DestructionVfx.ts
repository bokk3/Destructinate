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

const MAX_RINGS = 40;
const MAX_DOMES = 18;
const MAX_FLASHES = 28;
const MAX_STREAKS = 460;
const MAX_DUST = 160;
const MAX_FIRE = 120;
const MAX_GEYSERS = 10;

const UNIT_UP = new THREE.Vector3(0, 1, 0);
const UNIT_FWD = new THREE.Vector3(0, 0, 1);
const SMOKE_END_COLOR = new THREE.Color(0x6e7899);
const FIRE_COOL_COLOR = new THREE.Color(0xff3b00);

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

  // 5. Stylized Translucent Comic Vapor & Dust Wisps (camera-aware so FOV is never blocked)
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

  // 6. Hot Additive Plasma Fireball Cores (rapid burst & crisp shrink, never murky grey)
  private readonly fireMesh: THREE.InstancedMesh;
  private readonly fireActive = new Uint8Array(MAX_FIRE);
  private readonly fireX = new Float32Array(MAX_FIRE);
  private readonly fireY = new Float32Array(MAX_FIRE);
  private readonly fireZ = new Float32Array(MAX_FIRE);
  private readonly fireVx = new Float32Array(MAX_FIRE);
  private readonly fireVy = new Float32Array(MAX_FIRE);
  private readonly fireVz = new Float32Array(MAX_FIRE);
  private readonly fireBaseScale = new Float32Array(MAX_FIRE);
  private readonly fireAge = new Float32Array(MAX_FIRE);
  private readonly fireMaxAge = new Float32Array(MAX_FIRE);
  private readonly fireColor = new Uint32Array(MAX_FIRE);
  private fireCursor = 0;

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
    const ringGeom = new THREE.RingGeometry(0.82, 1.0, 36);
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

    // Sleek translucent additive shock-shell (replaces raw debug wireframe dome)
    const domeGeom = new THREE.SphereGeometry(1, 18, 12);
    const domeMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.22,
      side: THREE.BackSide,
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
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.flashMesh = new THREE.InstancedMesh(flashGeom, flashMat, MAX_FLASHES);
    this.flashMesh.frustumCulled = false;
    this.flashMesh.count = 0;

    // Tapered double-pointed diamond kinetic needle (glowing additive sparks, glass glints, slash lines)
    const streakGeom = new THREE.OctahedronGeometry(0.11, 0);
    streakGeom.scale(1.0, 1.0, 5.4);
    const streakMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.streakMesh = new THREE.InstancedMesh(streakGeom, streakMat, MAX_STREAKS);
    this.streakMesh.frustumCulled = false;
    this.streakMesh.count = 0;

    // Translucent faceted comic-style vapor/dust wisps (NEVER opaque screen-blocking grey balls)
    const dustGeom = new THREE.DodecahedronGeometry(0.42, 0);
    const dustMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.92,
      metalness: 0.0,
      flatShading: true,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });
    this.dustMesh = new THREE.InstancedMesh(dustGeom, dustMat, MAX_DUST);
    this.dustMesh.frustumCulled = false;
    this.dustMesh.count = 0;

    // Stylized additive plasma fireball core puffs
    const fireGeom = new THREE.IcosahedronGeometry(0.46, 0);
    const fireMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.fireMesh = new THREE.InstancedMesh(fireGeom, fireMat, MAX_FIRE);
    this.fireMesh.frustumCulled = false;
    this.fireMesh.count = 0;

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
    this.fireMesh.setColorAt(0, TMP_COLOR);
    this.bountyBeaconMesh.setColorAt(0, TMP_COLOR);

    this.group.add(
      this.ringMesh,
      this.domeMesh,
      this.flashMesh,
      this.streakMesh,
      this.dustMesh,
      this.fireMesh,
      this.bountyBeaconMesh,
      this.waveMesh
    );

    this.disposableGeoms.push(
      ringGeom,
      domeGeom,
      flashGeom,
      streakGeom,
      dustGeom,
      fireGeom,
      beaconGeom,
      waveGeom
    );
    this.disposableMats.push(
      ringMat,
      domeMat,
      flashMat,
      streakMat,
      dustMat,
      fireMat,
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

  private spawnFire(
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
    const slot = this.fireCursor;
    this.fireCursor = (this.fireCursor + 1) % MAX_FIRE;

    this.fireActive[slot] = 1;
    this.fireX[slot] = x;
    this.fireY[slot] = y;
    this.fireZ[slot] = z;
    this.fireVx[slot] = vx;
    this.fireVy[slot] = vy;
    this.fireVz[slot] = vz;
    this.fireBaseScale[slot] = baseScale;
    this.fireAge[slot] = 0;
    this.fireMaxAge[slot] = maxAge;
    this.fireColor[slot] = colorHex;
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
    particleScale: number,
    cameraPos: THREE.Vector3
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
          0.6,
          isFinisher ? 6.2 : 4.2,
          0.22,
          isFinisher ? 0xff5e3a : 0x38f9ff
        );
        this.spawnFlash(
          ev.pos[0],
          ev.pos[1],
          ev.pos[2],
          isFinisher ? 2.1 : 1.4,
          0.075,
          isFinisher ? 0xfff3b0 : 0xa5f3fc
        );
        if (isFinisher) {
          this.spawnDome(ev.pos[0], ev.pos[1], ev.pos[2], 0.7, 5.2, 0.24, 0xff6b35);
          this.spawnFire(ev.pos[0], ev.pos[1], ev.pos[2], fx * 8, 2.5, fz * 8, 1.05, 0.24, 0xffb703);
        }
        const streakCount = Math.max(5, Math.round((isFinisher ? 16 : 10) * particleScale));
        for (let s = 0; s < streakCount; s++) {
          const ang = (s / streakCount) * Math.PI * 2;
          this.spawnStreak(
            ev.pos[0],
            ev.pos[1],
            ev.pos[2],
            fx * 16 + Math.cos(ang) * 14,
            3 + (s % 4) * 2.8,
            fz * 16 + Math.sin(ang) * 14,
            18,
            isFinisher ? 1.15 : 0.85,
            0.22,
            s % 3 === 0 ? 0xffffff : s % 2 === 0 ? 0xfacc15 : 0x38f9ff
          );
        }
      } else if (ev.type === 'slam' && ev.power >= 0.9) {
        this.spawnDome(ev.pos[0], ev.pos[1] + 0.3, ev.pos[2], 1.0, 9.2, 0.32, 0xff5e3a);
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.15, ev.pos[2], 0, 1, 0, 1.0, 10.6, 0.36, 0xff4500);
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.3, ev.pos[2], 0.18, 1, -0.14, 0.7, 6.8, 0.26, 0xfacc15);
        this.spawnFlash(ev.pos[0], ev.pos[1] + 0.6, ev.pos[2], 2.8, 0.085, 0xfff7cc);

        const streakCount = Math.max(8, Math.round(22 * particleScale));
        for (let s = 0; s < streakCount; s++) {
          const ang = (s / streakCount) * Math.PI * 2;
          this.spawnStreak(
            ev.pos[0],
            ev.pos[1] + 0.35,
            ev.pos[2],
            Math.cos(ang) * 26,
            7 + (s % 4) * 3.5,
            Math.sin(ang) * 26,
            24,
            1.2,
            0.32,
            s % 3 === 0 ? 0xffffff : s % 2 === 0 ? 0xff6b35 : 0xfef08a
          );
        }

        const fireCount = Math.max(4, Math.round(8 * particleScale));
        for (let f = 0; f < fireCount; f++) {
          const ang = (f / fireCount) * Math.PI * 2;
          this.spawnFire(
            ev.pos[0] + Math.cos(ang) * 1.4,
            ev.pos[1] + 0.45,
            ev.pos[2] + Math.sin(ang) * 1.4,
            Math.cos(ang) * 12,
            3.2 + (f % 3) * 1.6,
            Math.sin(ang) * 12,
            0.95,
            0.28,
            f % 2 === 0 ? 0xffd166 : 0xff6b35
          );
        }

        const dustCount = Math.max(4, Math.round(10 * particleScale));
        for (let d = 0; d < dustCount; d++) {
          const ang = (d / dustCount) * Math.PI * 2 + 0.2;
          this.spawnDust(
            ev.pos[0] + Math.cos(ang) * 2.2,
            ev.pos[1] + 0.35,
            ev.pos[2] + Math.sin(ang) * 2.2,
            Math.cos(ang) * 14,
            1.4 + (d % 3) * 0.9,
            Math.sin(ang) * 14,
            0.85,
            0.48,
            0xcbd5e1,
            0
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
          isBounty ? 17.5 : 13.5,
          0.46,
          isBounty ? 0xffd700 : 0xffb703
        );
        this.spawnRing(
          ev.pos[0],
          0.6,
          ev.pos[2],
          0,
          1,
          0,
          2.2,
          isBounty ? 19.5 : 16.0,
          0.54,
          isBounty ? 0xffd700 : 0xffb703
        );
        this.spawnRing(
          ev.pos[0],
          1.4,
          ev.pos[2],
          0.22,
          1,
          0.18,
          1.5,
          isBounty ? 14.0 : 11.0,
          0.42,
          0x38f9ff
        );
        const plumeCount = Math.max(6, Math.round(14 * particleScale));
        for (let d = 0; d < plumeCount; d++) {
          const ang = (d / plumeCount) * Math.PI * 2;
          this.spawnDust(
            ev.pos[0] + Math.cos(ang) * (3.8 + (d % 3) * 1.4),
            1.2 + (d % 4) * 2.2,
            ev.pos[2] + Math.sin(ang) * (3.8 + (d % 3) * 1.4),
            Math.cos(ang) * 11.0,
            3.2 + (d % 3) * 1.6,
            Math.sin(ang) * 11.0,
            1.25,
            0.72,
            d % 2 === 0 ? 0xdbeafe : 0xa5b4fc,
            0
          );
        }
        const sparkCount = Math.max(10, Math.round((isBounty ? 26 : 16) * particleScale));
        for (let s = 0; s < sparkCount; s++) {
          const ang = (s / sparkCount) * Math.PI * 2;
          this.spawnStreak(
            ev.pos[0],
            3.2,
            ev.pos[2],
            Math.cos(ang) * 22,
            10 + (s % 5) * 3.2,
            Math.sin(ang) * 22,
            18,
            1.35,
            0.52,
            isBounty ? (s % 2 === 0 ? 0xffd700 : 0x38f9ff) : (s % 2 === 0 ? 0xfef08a : 0xff9f1c)
          );
        }
      } else if (ev.type === 'explosion') {
        // Stylized Superhero Explosion: translucent shock-shell + twin tilted rings + glowing plasma core + crisp embers + airy perimeter vapor
        this.spawnDome(ev.pos[0], ev.pos[1] + 0.4, ev.pos[2], 0.9, 10.8, 0.34, 0xff5500);
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.1, ev.pos[2], 0, 1, 0, 0.9, 11.4, 0.36, 0xff3b00);
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.65, ev.pos[2], 0.34, 0.9, -0.25, 0.6, 8.2, 0.28, 0xfacc15);
        this.spawnFlash(ev.pos[0], ev.pos[1] + 0.5, ev.pos[2], 3.1, 0.09, 0xfff7cc);

        const fireCount = Math.max(6, Math.round(12 * particleScale));
        for (let f = 0; f < fireCount; f++) {
          const ang = (f / fireCount) * Math.PI * 2;
          const speed = 7 + (f % 3) * 4.5;
          this.spawnFire(
            ev.pos[0] + Math.cos(ang) * 0.9,
            ev.pos[1] + 0.5 + (f % 3) * 0.4,
            ev.pos[2] + Math.sin(ang) * 0.9,
            Math.cos(ang) * speed,
            5.0 + (f % 4) * 2.4,
            Math.sin(ang) * speed,
            1.15,
            0.36,
            f % 3 === 0 ? 0xfff3b0 : f % 2 === 0 ? 0xff9f1c : 0xff4500
          );
        }

        const vaporCount = Math.max(4, Math.round(8 * particleScale));
        for (let d = 0; d < vaporCount; d++) {
          const ang = (d / vaporCount) * Math.PI * 2 + 0.3;
          this.spawnDust(
            ev.pos[0] + Math.cos(ang) * 1.8,
            ev.pos[1] + 0.6 + (d % 2) * 0.6,
            ev.pos[2] + Math.sin(ang) * 1.8,
            Math.cos(ang) * 10.5,
            3.8 + (d % 3) * 1.5,
            Math.sin(ang) * 10.5,
            0.92,
            0.55,
            0xffa94d,
            1
          );
        }

        const emberCount = Math.max(10, Math.round(28 * particleScale));
        for (let s = 0; s < emberCount; s++) {
          const ang = (s / emberCount) * Math.PI * 2 + s * 0.2;
          this.spawnStreak(
            ev.pos[0],
            ev.pos[1] + 0.6,
            ev.pos[2],
            Math.cos(ang) * (18 + (s % 4) * 5),
            9 + (s % 5) * 3.6,
            Math.sin(ang) * (18 + (s % 4) * 5),
            24,
            1.2,
            0.42,
            s % 3 === 0 ? 0xffffff : s % 2 === 0 ? 0xfacc15 : 0xff5500
          );
        }
      } else if (ev.type === 'hypernova') {
        this.spawnDome(ev.pos[0], ev.pos[1] + 0.8, ev.pos[2], 1.2, 18.5, 0.44, 0x38f9ff);
        this.spawnDome(ev.pos[0], ev.pos[1] + 0.8, ev.pos[2], 0.9, 13.0, 0.34, 0xfacc15);
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.4, ev.pos[2], 0, 1, 0, 1.4, 18.5, 0.46, 0xfacc15);
        this.spawnRing(ev.pos[0], ev.pos[1] + 1.0, ev.pos[2], 0.35, 0.9, -0.25, 1.0, 14.5, 0.38, 0x38f9ff);
        this.spawnRing(ev.pos[0], ev.pos[1] + 1.0, ev.pos[2], -0.3, 0.9, 0.32, 0.9, 12.5, 0.34, 0xff5e3a);
        this.spawnFlash(ev.pos[0], ev.pos[1] + 0.9, ev.pos[2], 3.4, 0.11, 0xffffff);

        const burstCount = Math.max(14, Math.round(34 * particleScale));
        for (let s = 0; s < burstCount; s++) {
          const ang = (s / burstCount) * Math.PI * 2;
          this.spawnStreak(
            ev.pos[0],
            ev.pos[1] + 0.9,
            ev.pos[2],
            Math.cos(ang) * 32,
            6 + (s % 5) * 3.5,
            Math.sin(ang) * 32,
            15,
            1.4,
            0.42,
            s % 3 === 0 ? 0xffffff : s % 2 === 0 ? 0xfacc15 : 0x38f9ff
          );
        }
      } else if (ev.type === 'jackpot') {
        this.spawnDome(ev.pos[0], ev.pos[1] + 0.5, ev.pos[2], 0.9, 8.2, 0.34, 0xffd700);
        this.spawnRing(ev.pos[0], ev.pos[1] + 0.4, ev.pos[2], 0, 1, 0, 1.0, 10.5, 0.4, 0xffd700);
        this.spawnFlash(ev.pos[0], ev.pos[1] + 0.8, ev.pos[2], 2.5, 0.09, 0xfff7cc);

        const coinSparks = Math.max(10, Math.round(24 * particleScale));
        for (let s = 0; s < coinSparks; s++) {
          const ang = (s / coinSparks) * Math.PI * 2;
          this.spawnStreak(
            ev.pos[0],
            ev.pos[1] + 0.8,
            ev.pos[2],
            Math.cos(ang) * 19,
            11 + (s % 4) * 3.5,
            Math.sin(ang) * 19,
            24,
            1.25,
            0.48,
            s % 2 === 0 ? 0xffd700 : 0xffffff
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
        this.spawnFlash(cx, cy + 0.35, cz, 2.2, 0.085, 0xfef08a);
        this.spawnFire(cx, cy + 0.45, cz, ev.impulse[0] * 0.25, 4.5, ev.impulse[2] * 0.25, 1.05, 0.32, 0xff8c00);
        this.spawnRing(cx, cy + 0.2, cz, 0, 1, 0, 0.5, 4.2, 0.26, 0xff6b35);
        for (let s = 0; s < 10; s++) {
          const ang = (s / 10) * Math.PI * 2 + (cid % 3);
          this.spawnStreak(
            cx,
            cy + 0.4,
            cz,
            Math.cos(ang) * 17 + ev.impulse[0] * 0.45,
            6.5 + (s % 4) * 2.5,
            Math.sin(ang) * 17 + ev.impulse[2] * 0.45,
            24,
            1.15,
            0.34,
            s % 3 === 0 ? 0xffffff : s % 2 === 0 ? 0xfacc15 : 0xff6b35
          );
        }
      } else if (kind === CellKind.Glass || kind === CellKind.Billboard) {
        const glintColor = kind === CellKind.Billboard ? sim.city.colorHex[cid] : 0x67e8f9;
        for (let s = 0; s < 4; s++) {
          this.spawnStreak(
            cx + (Math.random() - 0.5) * 1.1,
            cy + (Math.random() - 0.5) * 1.1,
            cz + (Math.random() - 0.5) * 1.1,
            ev.impulse[0] * 0.9 + (Math.random() - 0.5) * 16,
            4.5 + Math.random() * 10,
            ev.impulse[2] * 0.9 + (Math.random() - 0.5) * 16,
            22,
            0.95,
            0.3,
            s % 2 === 0 ? 0xffffff : glintColor
          );
        }
      } else {
        // Light, airy comic dust wisp only on every 2nd brick break — keeps the skyline crisp & readable
        if ((cid & 1) === 0) {
          this.spawnDust(
            cx,
            cy,
            cz,
            ev.impulse[0] * 0.32 + (Math.random() - 0.5) * 5.0,
            1.6 + Math.random() * 2.8,
            ev.impulse[2] * 0.32 + (Math.random() - 0.5) * 5.0,
            0.55,
            0.38,
            0xdbeafe,
            0
          );
        }
        for (let s = 0; s < 3; s++) {
          this.spawnStreak(
            cx,
            cy,
            cz,
            ev.impulse[0] * 0.85 + (Math.random() - 0.5) * 14,
            4.5 + Math.random() * 9.5,
            ev.impulse[2] * 0.85 + (Math.random() - 0.5) * 14,
            24,
            0.92,
            0.26,
            s === 0 ? 0xffffff : s === 1 ? 0xfef08a : 0xff9f1c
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
    this.syncFlashes(dt, cameraPos);
    this.syncStreaks(dt);
    this.syncDust(dt, cameraPos);
    this.syncFire(dt, cameraPos);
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
      const inv = 1 - t;
      // Ultra-snappy easeOutQuart so shockwaves snap outward with superhero impact
      const easeOut = 1 - inv * inv * inv * inv;
      const radius = this.ringStartR[i] + (this.ringEndR[i] - this.ringStartR[i]) * easeOut;
      const thickness = Math.max(0.04, inv * inv);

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
      TMP_COLOR.setHex(this.ringColor[i]).multiplyScalar(inv * inv);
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
      const inv = 1 - t;
      const easeOut = 1 - inv * inv * inv;
      const radius = this.domeStartR[i] + (this.domeEndR[i] - this.domeStartR[i]) * easeOut;

      TMP_VEC3_A.set(this.domeX[i], this.domeY[i], this.domeZ[i]);
      TMP_QUAT.setFromAxisAngle(UNIT_UP, t * 2.8 + i);
      TMP_VEC3_B.set(radius, radius * 0.88, radius);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.domeMesh.setMatrixAt(count, TMP_MAT4);
      TMP_COLOR.setHex(this.domeColor[i]).multiplyScalar(Math.max(0.02, inv * inv));
      this.domeMesh.setColorAt(count, TMP_COLOR);
      count += 1;
    }

    this.domeMesh.count = count;
    if (count > 0) {
      this.domeMesh.instanceMatrix.needsUpdate = true;
      if (this.domeMesh.instanceColor) this.domeMesh.instanceColor.needsUpdate = true;
    }
  }

  private syncFlashes(dt: number, cameraPos: THREE.Vector3): void {
    let count = 0;
    TMP_QUAT.identity();
    for (let i = 0; i < MAX_FLASHES; i++) {
      if (this.flashActive[i] === 0) continue;
      this.flashAge[i] += dt;
      if (this.flashAge[i] >= this.flashMaxAge[i]) {
        this.flashActive[i] = 0;
        continue;
      }

      const fx = this.flashX[i];
      const fy = this.flashY[i];
      const fz = this.flashZ[i];
      const camDist = Math.hypot(fx - cameraPos.x, fy - cameraPos.y, fz - cameraPos.z);
      const camFade = Math.min(1, Math.max(0, (camDist - 2.2) / 3.0));
      if (camFade <= 0.02) continue;

      const t = this.flashAge[i] / this.flashMaxAge[i];
      const inv = 1 - t;
      const s = this.flashRadius[i] * (0.45 + Math.sin(t * Math.PI) * 0.7) * camFade;

      TMP_VEC3_A.set(fx, fy, fz);
      TMP_VEC3_B.set(s, s, s);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.flashMesh.setMatrixAt(count, TMP_MAT4);
      TMP_COLOR.setHex(this.flashColor[i]).multiplyScalar(inv * inv * camFade);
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
      TMP_VEC3_B.set(sc * 0.85, sc * 0.85, sc * (0.9 + Math.min(2.6, vLen * 0.075)));
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.streakMesh.setMatrixAt(count, TMP_MAT4);
      TMP_COLOR.setHex(this.streakColor[i]).multiplyScalar(0.35 + lifeRatio * 0.65);
      this.streakMesh.setColorAt(count, TMP_COLOR);
      count += 1;
    }

    this.streakMesh.count = count;
    if (count > 0) {
      this.streakMesh.instanceMatrix.needsUpdate = true;
      if (this.streakMesh.instanceColor) this.streakMesh.instanceColor.needsUpdate = true;
    }
  }

  private syncDust(dt: number, cameraPos: THREE.Vector3): void {
    let count = 0;
    const damp = Math.exp(-dt * 4.5);
    for (let i = 0; i < MAX_DUST; i++) {
      if (this.dustActive[i] === 0) continue;
      this.dustAge[i] += dt;
      if (this.dustAge[i] >= this.dustMaxAge[i]) {
        this.dustActive[i] = 0;
        continue;
      }

      this.dustVx[i] *= damp;
      this.dustVz[i] *= damp;
      this.dustX[i] += this.dustVx[i] * dt;
      this.dustY[i] += this.dustVy[i] * dt;
      this.dustZ[i] += this.dustVz[i] * dt;

      const dx = this.dustX[i];
      const dy = this.dustY[i];
      const dz = this.dustZ[i];

      // Camera-proximity culling: smoothly shrink any puff near the camera lens so FOV is NEVER blocked
      const camDist = Math.hypot(dx - cameraPos.x, dy - cameraPos.y, dz - cameraPos.z);
      const camFade = Math.min(1, Math.max(0, (camDist - 2.8) / 3.8));
      if (camFade <= 0.03) continue;

      const t = this.dustAge[i] / this.dustMaxAge[i];
      const inv = 1 - t;
      // Snappy pop-in & smooth comic shrink-out (never balloons into a giant wall)
      const grow = 0.55 + (1 - inv * inv) * 0.85;
      const shrink = t > 0.45 ? Math.max(0.02, (1 - t) / 0.55) : 1.0;
      const sc = this.dustBaseScale[i] * grow * shrink * camFade;

      TMP_VEC3_A.set(dx, dy, dz);
      TMP_QUAT.setFromAxisAngle(UNIT_UP, t * 2.2 + (i & 7));
      TMP_VEC3_B.set(sc, sc * 0.78, sc);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.dustMesh.setMatrixAt(count, TMP_MAT4);

      TMP_COLOR.setHex(this.dustColor[i]);
      if (this.dustIsFireball[i] === 1) {
        TMP_COLOR.lerp(SMOKE_END_COLOR, Math.min(1, t * 1.4));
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

  private syncFire(dt: number, cameraPos: THREE.Vector3): void {
    let count = 0;
    const damp = Math.exp(-dt * 5.2);
    for (let i = 0; i < MAX_FIRE; i++) {
      if (this.fireActive[i] === 0) continue;
      this.fireAge[i] += dt;
      if (this.fireAge[i] >= this.fireMaxAge[i]) {
        this.fireActive[i] = 0;
        continue;
      }

      this.fireVx[i] *= damp;
      this.fireVz[i] *= damp;
      this.fireX[i] += this.fireVx[i] * dt;
      this.fireY[i] += this.fireVy[i] * dt;
      this.fireZ[i] += this.fireVz[i] * dt;

      const fx = this.fireX[i];
      const fy = this.fireY[i];
      const fz = this.fireZ[i];
      const camDist = Math.hypot(fx - cameraPos.x, fy - cameraPos.y, fz - cameraPos.z);
      const camFade = Math.min(1, Math.max(0, (camDist - 2.4) / 3.2));
      if (camFade <= 0.03) continue;

      const t = this.fireAge[i] / this.fireMaxAge[i];
      const inv = 1 - t;
      const pop = 0.6 + (1 - inv * inv * inv) * 0.9;
      const shrink = Math.max(0.02, inv * inv);
      const sc = this.fireBaseScale[i] * pop * (0.35 + shrink * 0.65) * camFade;

      TMP_VEC3_A.set(fx, fy, fz);
      TMP_QUAT.setFromAxisAngle(UNIT_UP, t * 4.5 + i);
      TMP_VEC3_B.set(sc, sc * 1.08, sc);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.fireMesh.setMatrixAt(count, TMP_MAT4);

      TMP_COLOR.setHex(this.fireColor[i]).lerp(FIRE_COOL_COLOR, Math.min(1, t * 1.2)).multiplyScalar(inv * camFade);
      this.fireMesh.setColorAt(count, TMP_COLOR);
      count += 1;
    }

    this.fireMesh.count = count;
    if (count > 0) {
      this.fireMesh.instanceMatrix.needsUpdate = true;
      if (this.fireMesh.instanceColor) this.fireMesh.instanceColor.needsUpdate = true;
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
