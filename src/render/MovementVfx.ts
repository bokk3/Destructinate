import * as THREE from 'three';
import type { Simulation } from '../sim/Simulation';
import type { HeroActionEvent } from '../sim/protocol';
import { TMP_COLOR, TMP_EULER, TMP_MAT4, TMP_QUAT, TMP_VEC3_A, TMP_VEC3_B } from './scratch';

const MAX_CRACK_DECALS = 24;
const MAX_SPARK_PARTICLES = 96;

function createCrackDecalTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    ctx.clearRect(0, 0, 128, 128);
    const cx = 64;
    const cy = 64;

    // Subtle dark impact crater core
    const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, 60);
    grad.addColorStop(0, 'rgba(15, 23, 42, 0.72)');
    grad.addColorStop(0.45, 'rgba(30, 41, 59, 0.35)');
    grad.addColorStop(1, 'rgba(30, 41, 59, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, 60, 0, Math.PI * 2);
    ctx.fill();

    // Jagged spiderweb fracture lines
    ctx.strokeStyle = 'rgba(10, 14, 24, 0.9)';
    ctx.lineCap = 'round';
    const spokes = 9;
    for (let i = 0; i < spokes; i++) {
      const baseAngle = (i / spokes) * Math.PI * 2 + (i % 2) * 0.14;
      ctx.lineWidth = i % 2 === 0 ? 3.2 : 2.0;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      let r = 8;
      let ang = baseAngle;
      while (r < 58) {
        r += 11 + (i % 3) * 3;
        ang += (i % 2 === 0 ? 1 : -1) * 0.14;
        ctx.lineTo(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r);
      }
      ctx.stroke();
    }

    // Concentric fracture ring
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.6)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy, 26, 0, Math.PI * 2);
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

  // 3. Pooled Wall-Scrape / Dash / Kick Sparks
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
  private readonly sparkColor = new Uint32Array(MAX_SPARK_PARTICLES);
  private sparkCursor = 0;

  private readonly disposableGeoms: THREE.BufferGeometry[] = [];
  private readonly disposableMats: THREE.Material[] = [];
  private readonly crackTexture: THREE.CanvasTexture;

  constructor() {
    // Super Jump Charge Ring
    const ringGeom = new THREE.RingGeometry(0.95, 1.25, 28);
    ringGeom.rotateX(-Math.PI / 2);
    const discGeom = new THREE.CircleGeometry(0.95, 24);
    discGeom.rotateX(-Math.PI / 2);

    this.chargeRingMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.chargeDiscMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.28,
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

    // Wall/Dash Sparks
    const sparkGeom = new THREE.BoxGeometry(0.24, 0.24, 0.24);
    const sparkMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.sparkMesh = new THREE.InstancedMesh(sparkGeom, sparkMat, MAX_SPARK_PARTICLES);
    this.sparkMesh.frustumCulled = false;
    this.sparkMesh.count = 0;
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
    colorHex: number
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

    // 1. Update Super Jump Charge Ring
    if (p.jumpCharge > 0.02 && p.grounded) {
      this.chargeGroup.visible = true;
      this.chargeGroup.position.set(heroInterpPos.x, surfaceY + 0.06, heroInterpPos.z);

      const pulse = 1 + Math.sin(this.chargePulseTime * 22) * 0.06;
      const ringScale = (0.85 + p.jumpCharge * 1.75) * pulse;
      this.chargeOuterRing.scale.set(ringScale, 1, ringScale);
      this.chargeOuterRing.rotation.y += dt * (2.5 + p.jumpCharge * 5);

      const innerScale = 0.5 + p.jumpCharge * 1.45;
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
      this.chargeDiscMat.opacity = 0.2 + p.jumpCharge * 0.35;
    } else {
      this.chargeGroup.visible = false;
    }

    // 2. React to HeroActionEvents (super jump launch, slam, wallkick, dash)
    for (let i = 0; i < actionEvents.length; i++) {
      const ev = actionEvents[i];
      if (ev.type === 'super_jump') {
        const groundY = sim.getGroundHeightAt(ev.pos[0], ev.pos[2], ev.pos[1]);
        this.spawnCrackDecal(ev.pos[0], groundY + 0.035, ev.pos[2], 3.0 + ev.power * 2.0, ev.tick);
        const burstCount = Math.max(4, Math.round(10 * particleScale));
        for (let b = 0; b < burstCount; b++) {
          const ang = (b / burstCount) * Math.PI * 2;
          this.spawnSpark(
            ev.pos[0],
            ev.pos[1] + 0.3,
            ev.pos[2],
            Math.cos(ang) * 14,
            4 + (b % 3) * 3,
            Math.sin(ang) * 14,
            0.9,
            0.35,
            b % 2 === 0 ? 0xfacc15 : 0x38f9ff
          );
        }
      } else if (ev.type === 'slam' && ev.power >= 0.9) {
        const groundY = sim.getGroundHeightAt(ev.pos[0], ev.pos[2], ev.pos[1]);
        this.spawnCrackDecal(ev.pos[0], groundY + 0.04, ev.pos[2], 6.4, ev.tick);
        const burstCount = Math.max(6, Math.round(14 * particleScale));
        for (let b = 0; b < burstCount; b++) {
          const ang = (b / burstCount) * Math.PI * 2;
          this.spawnSpark(
            ev.pos[0],
            ev.pos[1] + 0.35,
            ev.pos[2],
            Math.cos(ang) * 20,
            6 + (b % 4) * 3,
            Math.sin(ang) * 20,
            1.15,
            0.4,
            b % 2 === 0 ? 0xff5e3a : 0xfef08a
          );
        }
      } else if (ev.type === 'wallkick') {
        const burstCount = Math.max(4, Math.round(10 * particleScale));
        for (let b = 0; b < burstCount; b++) {
          const ang = (b / burstCount) * Math.PI * 2;
          this.spawnSpark(
            ev.pos[0],
            ev.pos[1] + 0.9,
            ev.pos[2],
            Math.cos(ang) * 12,
            3 + (b % 3) * 3,
            Math.sin(ang) * 12,
            0.85,
            0.32,
            b % 2 === 0 ? 0x38f9ff : 0xfef08a
          );
        }
      }
    }

    // Continuous wall-scrape sparks & dash streaks
    if (p.onWall && !p.grounded && particleScale > 0.35) {
      const count = particleScale > 0.7 ? 2 : 1;
      for (let s = 0; s < count; s++) {
        this.spawnSpark(
          heroInterpPos.x - p.wallNormal[0] * 0.45,
          heroInterpPos.y + 0.6 + ((sim.state.tick + s) % 3) * 0.35,
          heroInterpPos.z - p.wallNormal[2] * 0.45,
          p.wallNormal[0] * 4 + (Math.random() - 0.5) * 3,
          2 + Math.random() * 4,
          p.wallNormal[2] * 4 + (Math.random() - 0.5) * 3,
          0.65,
          0.26,
          (sim.state.tick + s) % 2 === 0 ? 0xfef08a : 0xe2e8f0
        );
      }
    } else if ((p.dashTimer > 0 || p.isSlamming) && particleScale > 0.35) {
      this.spawnSpark(
        heroInterpPos.x + (Math.random() - 0.5) * 0.6,
        heroInterpPos.y + 0.9 + (Math.random() - 0.5) * 0.6,
        heroInterpPos.z + (Math.random() - 0.5) * 0.6,
        -p.vel[0] * 0.15,
        (Math.random() - 0.2) * 3,
        -p.vel[2] * 0.15,
        0.95,
        0.22,
        p.isSlamming ? 0xff5e3a : 0x38f9ff
      );
    }

    // 3. Step & sync Crack Decals InstancedMesh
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

    // 4. Step & sync Spark Particles InstancedMesh
    let activeSparkCount = 0;
    TMP_QUAT.identity();

    for (let i = 0; i < MAX_SPARK_PARTICLES; i++) {
      if (this.sparkActive[i] === 0) continue;
      this.sparkAge[i] += dt;
      if (this.sparkAge[i] >= this.sparkMaxAge[i]) {
        this.sparkActive[i] = 0;
        continue;
      }

      this.sparkVelY[i] -= 18 * dt;
      this.sparkPosX[i] += this.sparkVelX[i] * dt;
      this.sparkPosY[i] += this.sparkVelY[i] * dt;
      this.sparkPosZ[i] += this.sparkVelZ[i] * dt;

      const lifeRatio = 1 - this.sparkAge[i] / this.sparkMaxAge[i];
      const sc = this.sparkScale[i] * lifeRatio;

      TMP_VEC3_A.set(this.sparkPosX[i], this.sparkPosY[i], this.sparkPosZ[i]);
      TMP_VEC3_B.set(sc, sc, sc);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.sparkMesh.setMatrixAt(activeSparkCount, TMP_MAT4);
      TMP_COLOR.setHex(this.sparkColor[i]);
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
