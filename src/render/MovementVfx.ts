import * as THREE from 'three';
import type { Simulation } from '../sim/Simulation';
import type { HeroActionEvent } from '../sim/protocol';
import {
  TMP_COLOR,
  TMP_EULER,
  TMP_MAT4,
  TMP_QUAT,
  TMP_VEC3_A,
  TMP_VEC3_B,
  TMP_VEC3_C,
} from './scratch';

const MAX_CRACK_DECALS = 32;
const MAX_SPARK_PARTICLES = 240;
const UNIT_UP = new THREE.Vector3(0, 1, 0);
const UNIT_FWD = new THREE.Vector3(0, 0, 1);

function createCrackDecalTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    ctx.clearRect(0, 0, 128, 128);
    const cx = 64;
    const cy = 64;

    // Dark impact crater core
    const grad = ctx.createRadialGradient(cx, cy, 3, cx, cy, 60);
    grad.addColorStop(0, 'rgba(10, 15, 30, 0.82)');
    grad.addColorStop(0.42, 'rgba(24, 34, 52, 0.44)');
    grad.addColorStop(1, 'rgba(24, 34, 52, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, 60, 0, Math.PI * 2);
    ctx.fill();

    // Jagged spiderweb fracture lines
    ctx.strokeStyle = 'rgba(8, 12, 22, 0.94)';
    ctx.lineCap = 'round';
    const spokes = 11;
    for (let i = 0; i < spokes; i++) {
      const baseAngle = (i / spokes) * Math.PI * 2 + (i % 2) * 0.12;
      ctx.lineWidth = i % 2 === 0 ? 3.2 : 1.9;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      let r = 6;
      let ang = baseAngle;
      while (r < 59) {
        r += 10 + (i % 3) * 3;
        ang += (i % 2 === 0 ? 1 : -1) * 0.15;
        ctx.lineTo(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r);
      }
      ctx.stroke();
    }

    // Concentric fracture rings
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.65)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy, 22, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 40, 0, Math.PI * 2);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export class MovementVfx {
  readonly group = new THREE.Group();

  // 1. 3D Super Jump Charge Ring
  private readonly chargeGroup = new THREE.Group();
  private readonly chargeOuterRing: THREE.Mesh;
  private readonly chargeInnerDisc: THREE.Mesh;
  private readonly chargeRingMat: THREE.MeshBasicMaterial;
  private readonly chargeDiscMat: THREE.MeshBasicMaterial;
  private chargePulseTime = 0;

  // 2. Pooled Pavement Crack Decals
  private readonly crackMesh: THREE.InstancedMesh;
  private readonly crackActive = new Uint8Array(MAX_CRACK_DECALS);
  private readonly crackPosX = new Float32Array(MAX_CRACK_DECALS);
  private readonly crackPosY = new Float32Array(MAX_CRACK_DECALS);
  private readonly crackPosZ = new Float32Array(MAX_CRACK_DECALS);
  private readonly crackRotY = new Float32Array(MAX_CRACK_DECALS);
  private readonly crackScale = new Float32Array(MAX_CRACK_DECALS);
  private readonly crackAge = new Float32Array(MAX_CRACK_DECALS);
  private crackCursor = 0;

  // 3. Pooled Additive Energy Sparks, Punch Arcs & Comet Trails
  private readonly sparkMesh: THREE.InstancedMesh;
  private readonly sparkActive = new Uint8Array(MAX_SPARK_PARTICLES);
  private readonly sparkPosX = new Float32Array(MAX_SPARK_PARTICLES);
  private readonly sparkPosY = new Float32Array(MAX_SPARK_PARTICLES);
  private readonly sparkPosZ = new Float32Array(MAX_SPARK_PARTICLES);
  private readonly sparkVelX = new Float32Array(MAX_SPARK_PARTICLES);
  private readonly sparkVelY = new Float32Array(MAX_SPARK_PARTICLES);
  private readonly sparkVelZ = new Float32Array(MAX_SPARK_PARTICLES);
  private readonly sparkScale = new Float32Array(MAX_SPARK_PARTICLES);
  private readonly sparkAge = new Float32Array(MAX_SPARK_PARTICLES);
  private readonly sparkMaxAge = new Float32Array(MAX_SPARK_PARTICLES);
  private readonly sparkGravity = new Float32Array(MAX_SPARK_PARTICLES);
  private readonly sparkColor = new Uint32Array(MAX_SPARK_PARTICLES);
  private sparkCursor = 0;

  private readonly disposableGeoms: THREE.BufferGeometry[] = [];
  private readonly disposableMats: THREE.Material[] = [];
  private readonly crackTexture: THREE.CanvasTexture;

  constructor() {
    // Super Jump Charge Ring
    const ringGeom = new THREE.RingGeometry(0.92, 1.28, 32);
    ringGeom.rotateX(-Math.PI / 2);
    const discGeom = new THREE.CircleGeometry(0.92, 24);
    discGeom.rotateX(-Math.PI / 2);

    this.chargeRingMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.chargeDiscMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.3,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.chargeOuterRing = new THREE.Mesh(ringGeom, this.chargeRingMat);
    this.chargeInnerDisc = new THREE.Mesh(discGeom, this.chargeDiscMat);
    this.chargeGroup.add(this.chargeOuterRing, this.chargeInnerDisc);
    this.chargeGroup.visible = false;
    this.group.add(this.chargeGroup);

    // Pavement Crack Decals
    this.crackTexture = createCrackDecalTexture();
    const decalGeom = new THREE.PlaneGeometry(1, 1);
    decalGeom.rotateX(-Math.PI / 2);
    const decalMat = new THREE.MeshBasicMaterial({
      map: this.crackTexture,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    this.crackMesh = new THREE.InstancedMesh(decalGeom, decalMat, MAX_CRACK_DECALS);
    this.crackMesh.frustumCulled = false;
    this.crackMesh.count = 0;
    this.group.add(this.crackMesh);

    // Additive Velocity-Stretched Diamond Energy Sparks & Speed Lines
    const sparkGeom = new THREE.OctahedronGeometry(0.11, 0);
    sparkGeom.scale(1.0, 1.0, 4.4);
    const sparkMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.sparkMesh = new THREE.InstancedMesh(sparkGeom, sparkMat, MAX_SPARK_PARTICLES);
    this.sparkMesh.frustumCulled = false;
    this.sparkMesh.count = 0;
    TMP_COLOR.setHex(0xffffff);
    this.sparkMesh.setColorAt(0, TMP_COLOR);
    this.group.add(this.sparkMesh);

    this.disposableGeoms.push(ringGeom, discGeom, decalGeom, sparkGeom);
    this.disposableMats.push(this.chargeRingMat, this.chargeDiscMat, decalMat, sparkMat);
  }

  private spawnCrackDecal(x: number, y: number, z: number, scale: number, seed: number): void {
    const slot = this.crackCursor;
    this.crackCursor = (this.crackCursor + 1) % MAX_CRACK_DECALS;

    this.crackActive[slot] = 1;
    this.crackPosX[slot] = x;
    this.crackPosY[slot] = y;
    this.crackPosZ[slot] = z;
    this.crackRotY[slot] = (seed * 1.618) % (Math.PI * 2);
    this.crackScale[slot] = scale;
    this.crackAge[slot] = 0;
  }

  private spawnSpark(
    px: number,
    py: number,
    pz: number,
    vx: number,
    vy: number,
    vz: number,
    scale: number,
    maxAge: number,
    colorHex: number,
    gravity = 18
  ): void {
    const slot = this.sparkCursor;
    this.sparkCursor = (this.sparkCursor + 1) % MAX_SPARK_PARTICLES;

    this.sparkActive[slot] = 1;
    this.sparkPosX[slot] = px;
    this.sparkPosY[slot] = py;
    this.sparkPosZ[slot] = pz;
    this.sparkVelX[slot] = vx;
    this.sparkVelY[slot] = vy;
    this.sparkVelZ[slot] = vz;
    this.sparkScale[slot] = scale;
    this.sparkAge[slot] = 0;
    this.sparkMaxAge[slot] = maxAge;
    this.sparkGravity[slot] = gravity;
    this.sparkColor[slot] = colorHex;
  }

  update(
    sim: Simulation,
    actionEvents: readonly HeroActionEvent[],
    heroInterpPos: THREE.Vector3,
    surfaceY: number,
    dt: number,
    particleScale: number
  ): void {
    const p = sim.state.player;
    this.chargePulseTime += dt;

    // 1. Update Super Jump Charge Ring + Inward Energy Motes
    if (p.jumpCharge > 0.02 && p.grounded) {
      this.chargeGroup.visible = true;
      this.chargeGroup.position.set(heroInterpPos.x, surfaceY + 0.06, heroInterpPos.z);

      const pulse = 1 + Math.sin(this.chargePulseTime * 24) * 0.07;
      const ringScale = (0.85 + p.jumpCharge * 1.85) * pulse;
      this.chargeOuterRing.scale.set(ringScale, 1, ringScale);
      this.chargeOuterRing.rotation.y += dt * (2.8 + p.jumpCharge * 5.5);

      const innerScale = 0.5 + p.jumpCharge * 1.5;
      this.chargeInnerDisc.scale.set(innerScale, 1, innerScale);

      if (p.jumpCharge > 0.8) {
        this.chargeRingMat.color.setHex(0xff6b35);
        this.chargeDiscMat.color.setHex(0xfacc15);
      } else if (p.jumpCharge > 0.35) {
        this.chargeRingMat.color.setHex(0xfacc15);
        this.chargeDiscMat.color.setHex(0x38f9ff);
      } else {
        this.chargeRingMat.color.setHex(0x38bdf8);
        this.chargeDiscMat.color.setHex(0x38bdf8);
      }
      this.chargeDiscMat.opacity = 0.22 + p.jumpCharge * 0.38;

      if (particleScale > 0.4 && Math.random() < 0.65) {
        const ang = Math.random() * Math.PI * 2;
        const r = 1.2 + p.jumpCharge * 1.4;
        this.spawnSpark(
          heroInterpPos.x + Math.cos(ang) * r,
          surfaceY + 0.15,
          heroInterpPos.z + Math.sin(ang) * r,
          -Math.cos(ang) * 4.5,
          3.5 + p.jumpCharge * 5,
          -Math.sin(ang) * 4.5,
          0.7 + p.jumpCharge * 0.4,
          0.26,
          p.jumpCharge > 0.75 ? 0xff6b35 : 0x38f9ff,
          0
        );
      }
    } else {
      this.chargeGroup.visible = false;
    }

    // 2. React to HeroActionEvents (super jump launch, slam, wallkick, dash)
    for (let i = 0; i < actionEvents.length; i++) {
      const ev = actionEvents[i];
      if (ev.type === 'jump' && ev.power >= 2) {
        // Multi-jump mid-air sonic boot burst (no ground crack decal!)
        const stage = Math.round(ev.power);
        const burstColor = stage >= 4 ? 0xff5e3a : stage === 3 ? 0xfacc15 : 0x38f9ff;
        const burstCount = Math.max(6, Math.round((10 + stage * 3) * particleScale));
        for (let b = 0; b < burstCount; b++) {
          const ang = (b / burstCount) * Math.PI * 2;
          this.spawnSpark(
            ev.pos[0],
            ev.pos[1] + 0.15,
            ev.pos[2],
            Math.cos(ang) * (11 + stage * 2),
            -2 - (b % 3) * 1.5,
            Math.sin(ang) * (11 + stage * 2),
            0.95 + stage * 0.1,
            0.34,
            b % 3 === 0 ? 0xffffff : burstColor,
            8
          );
        }
      } else if (ev.type === 'super_jump') {
        const groundY = sim.getGroundHeightAt(ev.pos[0], ev.pos[2], ev.pos[1]);
        this.spawnCrackDecal(ev.pos[0], groundY + 0.035, ev.pos[2], 3.4 + ev.power * 2.4, ev.tick);
        const burstCount = Math.max(6, Math.round(16 * particleScale));
        for (let b = 0; b < burstCount; b++) {
          const ang = (b / burstCount) * Math.PI * 2;
          this.spawnSpark(
            ev.pos[0],
            ev.pos[1] + 0.3,
            ev.pos[2],
            Math.cos(ang) * 16,
            5 + (b % 3) * 3.5,
            Math.sin(ang) * 16,
            1.05,
            0.38,
            b % 2 === 0 ? 0xfacc15 : 0x38f9ff
          );
        }
      } else if (ev.type === 'slam' && ev.power >= 0.9) {
        const groundY = sim.getGroundHeightAt(ev.pos[0], ev.pos[2], ev.pos[1]);
        this.spawnCrackDecal(ev.pos[0], groundY + 0.04, ev.pos[2], 7.2, ev.tick);
        const burstCount = Math.max(8, Math.round(22 * particleScale));
        for (let b = 0; b < burstCount; b++) {
          const ang = (b / burstCount) * Math.PI * 2;
          this.spawnSpark(
            ev.pos[0],
            ev.pos[1] + 0.35,
            ev.pos[2],
            Math.cos(ang) * 23,
            7 + (b % 4) * 3.5,
            Math.sin(ang) * 23,
            1.3,
            0.44,
            b % 3 === 0 ? 0xffffff : b % 2 === 0 ? 0xff5e3a : 0xfacc15
          );
        }
      } else if (ev.type === 'wallkick') {
        const burstCount = Math.max(6, Math.round(14 * particleScale));
        for (let b = 0; b < burstCount; b++) {
          const ang = (b / burstCount) * Math.PI * 2;
          this.spawnSpark(
            ev.pos[0],
            ev.pos[1] + 0.9,
            ev.pos[2],
            Math.cos(ang) * 14,
            3.5 + (b % 3) * 3,
            Math.sin(ang) * 14,
            0.95,
            0.34,
            b % 2 === 0 ? 0x38f9ff : 0xfef08a
          );
        }
      } else if (ev.type === 'dash') {
        const burstCount = Math.max(5, Math.round(12 * particleScale));
        for (let b = 0; b < burstCount; b++) {
          const ang = (b / burstCount) * Math.PI * 2;
          this.spawnSpark(
            ev.pos[0],
            ev.pos[1] + 1.0,
            ev.pos[2],
            Math.cos(ang) * 9 - p.vel[0] * 0.2,
            Math.sin(ang) * 9,
            Math.sin(ang) * 9 - p.vel[2] * 0.2,
            1.0,
            0.28,
            b % 2 === 0 ? 0x38f9ff : 0xffffff,
            2
          );
        }
      }
    }

    // 3. Continuous trails: Punch arcs, Meteor Slam comet, Supersonic Dash, Wall-Run & Sprint sparks
    const horizSpeed = Math.hypot(p.vel[0], p.vel[2]);

    if (p.punchAnimTimer > 0 && particleScale > 0.35) {
      const fx = Math.sin(p.yaw);
      const fz = Math.cos(p.yaw);
      const rx = fz;
      const rz = -fx;
      const sweep = (0.26 - p.punchAnimTimer) / 0.26;
      const sideSign = p.punchComboStep === 0 ? -1 : p.punchComboStep === 1 ? 1 : 0;
      const arcAng = (sweep - 0.5) * 1.8 * (sideSign || 1);
      const ax = fx * Math.cos(arcAng) + rx * Math.sin(arcAng);
      const az = fz * Math.cos(arcAng) + rz * Math.sin(arcAng);
      const arcColor =
        p.punchComboStep === 2 ? 0xff5e3a : p.punchComboStep === 1 ? 0xfacc15 : 0x38f9ff;

      for (let k = 0; k < 2; k++) {
        this.spawnSpark(
          heroInterpPos.x + ax * (1.1 + k * 0.35),
          heroInterpPos.y + 1.25 + (p.punchComboStep === 2 ? sweep * 0.8 : (k - 0.5) * 0.2),
          heroInterpPos.z + az * (1.1 + k * 0.35),
          ax * 6,
          p.punchComboStep === 2 ? 8 : 1.5,
          az * 6,
          1.15,
          0.18,
          arcColor,
          0
        );
      }
    }

    if (p.onWall && !p.grounded && particleScale > 0.35) {
      const count = particleScale > 0.7 ? 3 : 1;
      for (let s = 0; s < count; s++) {
        this.spawnSpark(
          heroInterpPos.x - p.wallNormal[0] * 0.45,
          heroInterpPos.y + 0.5 + ((sim.state.tick + s) % 3) * 0.38,
          heroInterpPos.z - p.wallNormal[2] * 0.45,
          p.wallNormal[0] * 5 + (Math.random() - 0.5) * 4,
          2.5 + Math.random() * 4.5,
          p.wallNormal[2] * 5 + (Math.random() - 0.5) * 4,
          0.75,
          0.28,
          (sim.state.tick + s) % 2 === 0 ? 0xfef08a : 0x38f9ff
        );
      }
    } else if (p.isSlamming && particleScale > 0.35) {
      const count = particleScale > 0.65 ? 3 : 2;
      for (let s = 0; s < count; s++) {
        this.spawnSpark(
          heroInterpPos.x + (Math.random() - 0.5) * 0.75,
          heroInterpPos.y + 0.7 + Math.random() * 0.9,
          heroInterpPos.z + (Math.random() - 0.5) * 0.75,
          (Math.random() - 0.5) * 5,
          6 + Math.random() * 6,
          (Math.random() - 0.5) * 5,
          1.35,
          0.26,
          s === 0 ? 0xffffff : s === 1 ? 0xfacc15 : 0xff4500,
          0
        );
      }
    } else if (p.dashTimer > 0 && particleScale > 0.35) {
      const count = particleScale > 0.65 ? 3 : 1;
      for (let s = 0; s < count; s++) {
        this.spawnSpark(
          heroInterpPos.x + (Math.random() - 0.5) * 0.65,
          heroInterpPos.y + 0.7 + Math.random() * 0.8,
          heroInterpPos.z + (Math.random() - 0.5) * 0.65,
          -p.vel[0] * 0.18,
          (Math.random() - 0.3) * 3,
          -p.vel[2] * 0.18,
          1.1,
          0.24,
          s % 2 === 0 ? 0x38f9ff : 0xfef08a,
          2
        );
      }
    } else if (!p.grounded && (p.jumpBoostTimer > 0 || p.vel[1] > 18) && particleScale > 0.45) {
      // Super-Jump ascending rocket trail
      this.spawnSpark(
        heroInterpPos.x + (Math.random() - 0.5) * 0.4,
        heroInterpPos.y + 0.15,
        heroInterpPos.z + (Math.random() - 0.5) * 0.4,
        (Math.random() - 0.5) * 2.5,
        -4,
        (Math.random() - 0.5) * 2.5,
        0.95,
        0.25,
        sim.state.tick % 2 === 0 ? 0xfacc15 : 0x38f9ff,
        4
      );
    } else if (p.grounded && horizSpeed > 18 && particleScale > 0.5 && sim.state.tick % 2 === 0) {
      // High-speed sprint boot sparks
      this.spawnSpark(
        heroInterpPos.x + (Math.random() - 0.5) * 0.45,
        heroInterpPos.y + 0.12,
        heroInterpPos.z + (Math.random() - 0.5) * 0.45,
        -p.vel[0] * 0.2 + (Math.random() - 0.5) * 3,
        2.5 + Math.random() * 2.5,
        -p.vel[2] * 0.2 + (Math.random() - 0.5) * 3,
        0.65,
        0.22,
        p.overdriveTimer > 0 ? 0xfacc15 : 0x38f9ff
      );
    }

    // 4. Step & sync Crack Decals InstancedMesh
    let activeCrackCount = 0;
    const crackLifetime = 12.0;
    TMP_QUAT.identity();

    for (let i = 0; i < MAX_CRACK_DECALS; i++) {
      if (this.crackActive[i] === 0) continue;
      this.crackAge[i] += dt;
      if (this.crackAge[i] >= crackLifetime) {
        this.crackActive[i] = 0;
        continue;
      }

      const lifeLeft = crackLifetime - this.crackAge[i];
      const fade = lifeLeft < 2.0 ? Math.max(0.05, lifeLeft * 0.5) : 1.0;
      const sc = this.crackScale[i] * fade;

      TMP_VEC3_A.set(this.crackPosX[i], this.crackPosY[i], this.crackPosZ[i]);
      TMP_EULER.set(0, this.crackRotY[i], 0);
      TMP_QUAT.setFromEuler(TMP_EULER);
      TMP_VEC3_B.set(sc, 1, sc);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.crackMesh.setMatrixAt(activeCrackCount, TMP_MAT4);
      activeCrackCount += 1;
    }

    this.crackMesh.count = activeCrackCount;
    if (activeCrackCount > 0) {
      this.crackMesh.instanceMatrix.needsUpdate = true;
    }

    // 5. Step & sync Velocity-Aligned Kinetic Spark Needles InstancedMesh
    let activeSparkCount = 0;

    for (let i = 0; i < MAX_SPARK_PARTICLES; i++) {
      if (this.sparkActive[i] === 0) continue;
      this.sparkAge[i] += dt;
      if (this.sparkAge[i] >= this.sparkMaxAge[i]) {
        this.sparkActive[i] = 0;
        continue;
      }

      this.sparkVelY[i] -= this.sparkGravity[i] * dt;
      this.sparkPosX[i] += this.sparkVelX[i] * dt;
      this.sparkPosY[i] += this.sparkVelY[i] * dt;
      this.sparkPosZ[i] += this.sparkVelZ[i] * dt;

      const lifeRatio = 1 - this.sparkAge[i] / this.sparkMaxAge[i];
      const sc = this.sparkScale[i] * (0.25 + lifeRatio * 0.75);

      TMP_VEC3_A.set(this.sparkPosX[i], this.sparkPosY[i], this.sparkPosZ[i]);
      TMP_VEC3_C.set(this.sparkVelX[i], this.sparkVelY[i], this.sparkVelZ[i]);
      const vLen = TMP_VEC3_C.length();
      if (vLen > 0.05) {
        TMP_VEC3_C.multiplyScalar(1 / vLen);
        if (TMP_VEC3_C.z < -0.999) {
          TMP_QUAT.setFromAxisAngle(UNIT_UP, Math.PI);
        } else {
          TMP_QUAT.setFromUnitVectors(UNIT_FWD, TMP_VEC3_C);
        }
      } else {
        TMP_QUAT.identity();
      }
      TMP_VEC3_B.set(sc * 0.85, sc * 0.85, sc * (0.85 + Math.min(2.6, vLen * 0.08)));
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.sparkMesh.setMatrixAt(activeSparkCount, TMP_MAT4);
      TMP_COLOR.setHex(this.sparkColor[i]).multiplyScalar(0.35 + lifeRatio * 0.65);
      this.sparkMesh.setColorAt(activeSparkCount, TMP_COLOR);
      activeSparkCount += 1;
    }

    this.sparkMesh.count = activeSparkCount;
    if (activeSparkCount > 0) {
      this.sparkMesh.instanceMatrix.needsUpdate = true;
      if (this.sparkMesh.instanceColor) {
        this.sparkMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  dispose(): void {
    this.crackTexture.dispose();
    for (let i = 0; i < this.disposableGeoms.length; i++) {
      this.disposableGeoms[i].dispose();
    }
    for (let i = 0; i < this.disposableMats.length; i++) {
      this.disposableMats[i].dispose();
    }
  }
}
