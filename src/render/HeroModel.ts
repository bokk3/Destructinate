import * as THREE from 'three';
import type { PlayerSimState } from '../sim/types';

function makeHeroBox(
  w: number,
  h: number,
  d: number,
  tx: number,
  ty: number,
  tz: number,
  hex: number,
  mat: THREE.Material
): THREE.Mesh {
  const geom = new THREE.BoxGeometry(w, h, d);
  geom.translate(tx, ty, tz);
  const mesh = new THREE.Mesh(geom, mat);
  mesh.name = hex.toString(16);
  return mesh;
}

export class HeroModel {
  readonly root = new THREE.Group();
  readonly visual = new THREE.Group();

  private readonly torsoGroup = new THREE.Group();
  private readonly leftArmPivot = new THREE.Group();
  private readonly rightArmPivot = new THREE.Group();
  private readonly leftLegPivot = new THREE.Group();
  private readonly rightLegPivot = new THREE.Group();
  private readonly capePivot = new THREE.Group();
  private readonly auraMesh: THREE.Mesh;
  private readonly auraMat: THREE.MeshBasicMaterial;

  private stridePhase = 0;
  private auraClock = 0;

  private readonly disposableGeoms: THREE.BufferGeometry[] = [];
  private readonly disposableMats: THREE.Material[] = [];

  constructor() {
    this.root.add(this.visual);
    this.visual.add(
      this.torsoGroup,
      this.leftLegPivot,
      this.rightLegPivot
    );

    const suitMat = new THREE.MeshStandardMaterial({
      color: 0xff4b3e,
      roughness: 0.34,
      metalness: 0.12,
    });
    const darkTrimMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.45,
      metalness: 0.2,
    });
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      roughness: 0.28,
      metalness: 0.35,
    });
    const capeMat = new THREE.MeshStandardMaterial({
      color: 0xffc837,
      roughness: 0.42,
      side: THREE.DoubleSide,
    });
    const glowMat = new THREE.MeshBasicMaterial({
      color: 0x38f9ff,
    });

    this.disposableMats.push(suitMat, darkTrimMat, goldMat, capeMat, glowMat);

    // Torso & Head
    this.torsoGroup.position.set(0, 0.92, 0);
    const pelvis = makeHeroBox(0.58, 0.2, 0.36, 0, 0.08, 0, 0x1e293b, darkTrimMat);
    const belt = makeHeroBox(0.62, 0.09, 0.39, 0, 0.18, 0, 0xfacc15, goldMat);
    const chest = makeHeroBox(0.74, 0.56, 0.44, 0, 0.48, 0, 0xff4b3e, suitMat);
    const chestCore = makeHeroBox(0.24, 0.24, 0.08, 0, 0.52, 0.22, 0x38f9ff, glowMat);

    const head = makeHeroBox(0.42, 0.42, 0.42, 0, 1.0, 0.02, 0xff4b3e, suitMat);
    const visor = makeHeroBox(0.44, 0.14, 0.24, 0, 1.02, 0.14, 0x38f9ff, glowMat);
    const crestL = makeHeroBox(0.08, 0.18, 0.18, -0.22, 1.15, -0.02, 0xfacc15, goldMat);
    const crestR = makeHeroBox(0.08, 0.18, 0.18, 0.22, 1.15, -0.02, 0xfacc15, goldMat);

    this.torsoGroup.add(pelvis, belt, chest, chestCore, head, visor, crestL, crestR);

    // Left & Right Arms (attached to torso shoulders)
    this.leftArmPivot.position.set(-0.48, 0.68, 0);
    this.rightArmPivot.position.set(0.48, 0.68, 0);

    const armLU = makeHeroBox(0.2, 0.34, 0.2, 0, -0.15, 0, 0xff4b3e, suitMat);
    const gauntL = makeHeroBox(0.25, 0.34, 0.25, 0, -0.46, 0.03, 0xfacc15, goldMat);
    this.leftArmPivot.add(armLU, gauntL);

    const armRU = makeHeroBox(0.2, 0.34, 0.2, 0, -0.15, 0, 0xff4b3e, suitMat);
    const gauntR = makeHeroBox(0.25, 0.34, 0.25, 0, -0.46, 0.03, 0xfacc15, goldMat);
    this.rightArmPivot.add(armRU, gauntR);

    this.torsoGroup.add(this.leftArmPivot, this.rightArmPivot);

    // Flowing Cape (attached to upper back)
    this.capePivot.position.set(0, 0.72, -0.24);
    const capeUpper = makeHeroBox(0.68, 0.62, 0.06, 0, -0.3, -0.03, 0xffc837, capeMat);
    const capeLower = makeHeroBox(0.84, 0.64, 0.05, 0, -0.88, -0.06, 0xffc837, capeMat);
    this.capePivot.add(capeUpper, capeLower);
    this.torsoGroup.add(this.capePivot);

    // Left & Right Legs
    this.leftLegPivot.position.set(-0.18, 0.92, 0);
    this.rightLegPivot.position.set(0.18, 0.92, 0);

    const thighL = makeHeroBox(0.24, 0.46, 0.26, 0, -0.23, 0, 0x1e293b, darkTrimMat);
    const bootL = makeHeroBox(0.27, 0.46, 0.32, 0, -0.68, 0.03, 0xff4b3e, suitMat);
    this.leftLegPivot.add(thighL, bootL);

    const thighR = makeHeroBox(0.24, 0.46, 0.26, 0, -0.23, 0, 0x1e293b, darkTrimMat);
    const bootR = makeHeroBox(0.27, 0.46, 0.32, 0, -0.68, 0.03, 0xff4b3e, suitMat);
    this.rightLegPivot.add(thighR, bootR);

    // Overdrive Aura Shell
    const auraGeom = new THREE.SphereGeometry(1.18, 14, 10);
    this.auraMat = new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      transparent: true,
      opacity: 0.26,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      wireframe: true,
    });
    this.auraMesh = new THREE.Mesh(auraGeom, this.auraMat);
    this.auraMesh.position.set(0, 1.12, 0);
    this.auraMesh.visible = false;
    this.visual.add(this.auraMesh);
    this.disposableGeoms.push(auraGeom);
    this.disposableMats.push(this.auraMat);

    // Track all sub-mesh geometries for clean disposal
    this.visual.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry && obj !== this.auraMesh) {
        this.disposableGeoms.push(obj.geometry);
      }
    });
  }

  update(player: PlayerSimState, horizSpeed: number, dt: number): void {
    this.auraClock += dt;

    // Reset default neutral poses
    this.visual.scale.set(1, 1, 1);
    this.visual.rotation.set(0, 0, 0);
    this.torsoGroup.position.set(0, 0.92, 0);
    this.torsoGroup.rotation.set(0, 0, 0);

    let lArmX = 0;
    let lArmZ = 0.14;
    let rArmX = 0;
    let rArmZ = -0.14;
    let lLegX = 0;
    let rLegX = 0;

    if (player.jumpCharge > 0.02 && player.grounded) {
      // Coiled Super-Jump crouch
      const c = player.jumpCharge;
      this.visual.scale.set(1 + c * 0.2, 1 - c * 0.34, 1 + c * 0.2);
      this.torsoGroup.rotation.x = c * 0.42;
      lArmX = 0.75 * c;
      rArmX = 0.75 * c;
      lArmZ = 0.35;
      rArmZ = -0.35;
    } else if (player.isSlamming) {
      // Meteor Comet Dive
      this.visual.scale.set(0.92, 1.12, 0.92);
      this.visual.rotation.x = 1.05;
      lArmX = -2.4;
      rArmX = -2.4;
      lLegX = 0.3;
      rLegX = 0.3;
    } else if (player.onWall && !player.grounded) {
      // Wall-run / wall-slide brace
      this.torsoGroup.rotation.x = -0.18;
      this.torsoGroup.rotation.z = 0.14;
      lArmX = -1.65;
      rArmX = -0.55;
      lLegX = -0.45;
      rLegX = 0.35;
    } else if (player.dashTimer > 0) {
      // Horizontal Supersonic Dash
      this.visual.rotation.x = 0.65;
      lArmX = 0.85;
      rArmX = -2.6;
      lLegX = 0.55;
      rLegX = -0.35;
    } else if (!player.grounded) {
      // Mid-air superhero soar
      const rising = player.vel[1] > 4;
      this.visual.rotation.x = rising ? -0.12 : 0.2;
      lArmX = rising ? -2.45 : -0.8;
      rArmX = rising ? -2.45 : -0.8;
      lArmZ = 0.28;
      rArmZ = -0.28;
      lLegX = rising ? -0.42 : 0.15;
      rLegX = 0.22;
    } else if (horizSpeed > 1.2) {
      // Ground sprint stride
      this.stridePhase += horizSpeed * dt * 0.62;
      const swing = Math.sin(this.stridePhase);
      const lean = Math.min(0.36, horizSpeed * 0.015);
      this.visual.rotation.x = lean;
      this.torsoGroup.position.y = 0.92 + Math.abs(Math.cos(this.stridePhase)) * 0.07;
      lLegX = swing * 0.85;
      rLegX = -swing * 0.85;
      lArmX = -swing * 0.78;
      rArmX = swing * 0.78;
    } else {
      // Idle superhero breathing stance
      const breathe = Math.sin(this.auraClock * 2.6) * 0.03;
      this.torsoGroup.position.y = 0.92 + breathe;
      lArmX = breathe * 1.5;
      rArmX = -breathe * 1.5;
    }

    // 3-Hit Alternating Punch Overlay
    if (player.punchAnimTimer > 0) {
      const t = Math.sin((player.punchAnimTimer / 0.26) * Math.PI);
      if (player.punchComboStep === 0) {
        // Right cross
        this.torsoGroup.rotation.y = -0.45 * t;
        rArmX = -1.65 * t;
        lArmX = 0.4 * t;
      } else if (player.punchComboStep === 1) {
        // Left hook
        this.torsoGroup.rotation.y = 0.45 * t;
        lArmX = -1.65 * t;
        rArmX = 0.4 * t;
      } else {
        // Double power uppercut finisher
        this.torsoGroup.rotation.x = -0.28 * t;
        lArmX = -2.35 * t;
        rArmX = -2.35 * t;
      }
    }

    this.leftArmPivot.rotation.set(lArmX, 0, lArmZ);
    this.rightArmPivot.rotation.set(rArmX, 0, rArmZ);
    this.leftLegPivot.rotation.set(lLegX, 0, 0);
    this.rightLegPivot.rotation.set(rLegX, 0, 0);

    // Dynamic cape flutter
    const capeLift =
      0.18 +
      Math.min(0.95, horizSpeed * 0.036) +
      Math.max(0, -player.vel[1] * 0.025) +
      Math.sin(this.auraClock * 11) * (0.04 + Math.min(0.12, horizSpeed * 0.004));
    this.capePivot.rotation.x = Math.min(1.45, capeLift);

    // Overdrive Aura
    if (player.overdriveTimer > 0) {
      this.auraMesh.visible = true;
      const pulse = 1.0 + Math.sin(this.auraClock * 18) * 0.1;
      this.auraMesh.scale.set(pulse, pulse * 1.15, pulse);
      this.auraMesh.rotation.y += dt * 3.8;
      this.auraMat.color.setHex(Math.floor(this.auraClock * 8) % 2 === 0 ? 0xfacc15 : 0x38f9ff);
      this.auraMat.opacity = 0.34;
    } else if (player.overdrive >= 100) {
      this.auraMesh.visible = true;
      const pulse = 0.88 + Math.sin(this.auraClock * 8) * 0.08;
      this.auraMesh.scale.set(pulse, pulse * 1.1, pulse);
      this.auraMesh.rotation.y += dt * 1.6;
      this.auraMat.color.setHex(0xfacc15);
      this.auraMat.opacity = 0.2;
    } else {
      this.auraMesh.visible = false;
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
