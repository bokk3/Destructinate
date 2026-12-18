import * as THREE from 'three';
import { getHeroPalette } from '../shared/heroPalettes';
import type { Vec3Tuple } from '../sim/types';
import { TMP_COLOR, TMP_MAT4, TMP_QUAT, TMP_VEC3_B, TMP_VEC3_C } from './scratch';

export interface HeroPoseInput {
  yaw: number;
  grounded: boolean;
  onWall: boolean;
  vel: Vec3Tuple;
  jumpCharge: number;
  jumpsUsed: number;
  isSlamming: boolean;
  dashTimer: number;
  overdriveTimer: number;
  overdrive?: number;
  punchComboStep: number;
  punchAnimTimer: number;
  invulnTimer: number;
}

const ROLE_SUIT = 0;
const ROLE_DARK = 1;
const ROLE_TRIM = 2;
const ROLE_NEUTRAL = 3;

interface ColoredHeroPart {
  geom: THREE.BufferGeometry;
  r: number;
  g: number;
  b: number;
  role: number;
}

function heroPart(
  geom: THREE.BufferGeometry,
  hex: number,
  tx = 0,
  ty = 0,
  tz = 0,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1,
  role = ROLE_NEUTRAL
): ColoredHeroPart {
  if (sx !== 1 || sy !== 1 || sz !== 1) {
    geom.scale(sx, sy, sz);
  }
  if (rx !== 0 || ry !== 0 || rz !== 0) {
    geom.rotateX(rx);
    geom.rotateY(ry);
    geom.rotateZ(rz);
  }
  if (tx !== 0 || ty !== 0 || tz !== 0) {
    geom.translate(tx, ty, tz);
  }
  const c = new THREE.Color(hex);
  return { geom, r: c.r, g: c.g, b: c.b, role };
}

function mergeHeroParts(parts: ColoredHeroPart[]): {
  geom: THREE.BufferGeometry;
  roles: Uint8Array;
} {
  const nonIndexed: THREE.BufferGeometry[] = [];
  let totalVerts = 0;

  for (let i = 0; i < parts.length; i++) {
    const raw = parts[i].geom;
    const g = raw.index ? raw.toNonIndexed() : raw;
    if (g !== raw) raw.dispose();
    if (!g.getAttribute('normal')) {
      g.computeVertexNormals();
    }
    totalVerts += g.getAttribute('position').count;
    nonIndexed.push(g);
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  const roles = new Uint8Array(totalVerts);

  let offset = 0;
  for (let i = 0; i < nonIndexed.length; i++) {
    const g = nonIndexed[i];
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const norm = g.getAttribute('normal') as THREE.BufferAttribute;
    const count = pos.count;
    const { r, g: cg, b, role } = parts[i];

    for (let v = 0; v < count; v++) {
      const idx = (offset + v) * 3;
      positions[idx] = pos.getX(v);
      positions[idx + 1] = pos.getY(v);
      positions[idx + 2] = pos.getZ(v);

      normals[idx] = norm.getX(v);
      normals[idx + 1] = norm.getY(v);
      normals[idx + 2] = norm.getZ(v);

      colors[idx] = r;
      colors[idx + 1] = cg;
      colors[idx + 2] = b;
      roles[offset + v] = role;
    }

    offset += count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.computeBoundingSphere();
  return { geom: merged, roles };
}

const CAPE_SEG_X = 6;
const CAPE_SEG_Y = 10;
const CAPE_LENGTH = 1.52;

const SUIT_HEX = 0xff3b30;
const DARK_HEX = 0x172133;
const GOLD_HEX = 0xffc82c;

export class HeroModel {
  readonly root = new THREE.Group();
  readonly visual = new THREE.Group();

  private readonly torsoGroup = new THREE.Group();
  private readonly leftArmPivot = new THREE.Group();
  private readonly rightArmPivot = new THREE.Group();
  private readonly leftLegPivot = new THREE.Group();
  private readonly rightLegPivot = new THREE.Group();
  private readonly capePivot = new THREE.Group();

  // Anchor markers for zero-allocation world/local glow positioning
  private readonly leftFistAnchor = new THREE.Object3D();
  private readonly rightFistAnchor = new THREE.Object3D();
  private readonly leftBootAnchor = new THREE.Object3D();
  private readonly rightBootAnchor = new THREE.Object3D();

  // Continuous wave-deformed cloth cape
  private readonly capeGeom: THREE.BufferGeometry;
  private readonly capeBaseX: Float32Array;
  private readonly capeBaseY: Float32Array;

  // Emissive visor + chest core (1 draw call) & pooled limb plasma glows (1 draw call)
  private readonly capeMat: THREE.MeshStandardMaterial;
  private readonly coreGlowMat: THREE.MeshBasicMaterial;
  private readonly limbGlowMesh: THREE.InstancedMesh;
  private readonly limbGlowMat: THREE.MeshBasicMaterial;

  // Overdrive / spawn shield shell (1 draw call only when active)
  private readonly auraMesh: THREE.Mesh;
  private readonly auraMat: THREE.MeshBasicMaterial;

  private readonly recolorTargets: { geom: THREE.BufferGeometry; roles: Uint8Array }[] = [];
  private currentColorSlot = 0;
  private baseCoreHex = 0x38f9ff;

  private stridePhase = 0;
  private auraClock = 0;
  private prevYaw = 0;
  private capeTurnSway = 0;
  private lastJumpsUsed = 0;
  private flipTimer = 0;

  private readonly disposableGeoms: THREE.BufferGeometry[] = [];
  private readonly disposableMats: THREE.Material[] = [];

  constructor(initialColorSlot = 0) {
    this.root.add(this.visual);
    this.visual.add(this.torsoGroup, this.leftLegPivot, this.rightLegPivot);

    // Single shared vertex-colored PBR material for all sculpted armor & limbs
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.28,
      metalness: 0.24,
    });
    this.capeMat = new THREE.MeshStandardMaterial({
      color: 0xffb703,
      emissive: 0x451a03,
      emissiveIntensity: 0.22,
      roughness: 0.36,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });
    this.coreGlowMat = new THREE.MeshBasicMaterial({
      color: 0x38f9ff,
    });
    this.limbGlowMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.disposableMats.push(bodyMat, this.capeMat, this.coreGlowMat, this.limbGlowMat);

    // =========================================================================
    // 1. MERGED TORSO + SCULPTED HELMET (1 Mesh + 1 Glowing Visor/Core Mesh)
    // =========================================================================
    this.torsoGroup.position.set(0, 0.94, 0);

    const torsoMerged = mergeHeroParts([
      // Pelvis & Metallic Gold Belt + Diamond Buckle
      heroPart(new THREE.CylinderGeometry(0.3, 0.22, 0.24, 14), DARK_HEX, 0, 0.06, 0, 0, 0, 0, 1.05, 1, 0.74, ROLE_DARK),
      heroPart(new THREE.CylinderGeometry(0.315, 0.31, 0.09, 16), GOLD_HEX, 0, 0.19, 0, 0, 0, 0, 1.06, 1, 0.76, ROLE_TRIM),
      heroPart(new THREE.OctahedronGeometry(0.085, 0), GOLD_HEX, 0, 0.19, 0.24, 0, 0, 0, 1.1, 0.85, 0.45, ROLE_TRIM),
      // Tapered Abs & Heroic V-Tapered Chest + Neck Collar
      heroPart(new THREE.CylinderGeometry(0.35, 0.3, 0.26, 14), DARK_HEX, 0, 0.32, 0, 0, 0, 0, 1.04, 1, 0.74, ROLE_DARK),
      heroPart(new THREE.CylinderGeometry(0.45, 0.34, 0.42, 16), SUIT_HEX, 0, 0.58, 0.01, 0, 0, 0, 1.1, 1, 0.76, ROLE_SUIT),
      heroPart(new THREE.CylinderGeometry(0.16, 0.23, 0.14, 14), DARK_HEX, 0, 0.82, 0, 0, 0, 0, 1, 1, 1, ROLE_DARK),
      // Sculpted Shoulder Pauldrons, Golden Cape Clasps & Arc-Core Bezel
      heroPart(new THREE.SphereGeometry(0.185, 14, 10), SUIT_HEX, -0.46, 0.72, 0, 0, 0, 0.22, 1.12, 0.82, 0.95, ROLE_SUIT),
      heroPart(new THREE.SphereGeometry(0.185, 14, 10), SUIT_HEX, 0.46, 0.72, 0, 0, 0, -0.22, 1.12, 0.82, 0.95, ROLE_SUIT),
      heroPart(new THREE.OctahedronGeometry(0.075, 0), GOLD_HEX, -0.24, 0.75, 0.18, 0, 0, 0, 1, 1, 0.5, ROLE_TRIM),
      heroPart(new THREE.OctahedronGeometry(0.075, 0), GOLD_HEX, 0.24, 0.75, 0.18, 0, 0, 0, 1, 1, 0.5, ROLE_TRIM),
      heroPart(new THREE.TorusGeometry(0.135, 0.028, 8, 16), GOLD_HEX, 0, 0.58, 0.27, 0, 0, 0, 1, 1, 1, ROLE_TRIM),
      // Sleek Curved Helmet, Chin Guard, Dorsal Crest & Swept Gold Wing-Fins
      heroPart(new THREE.SphereGeometry(0.23, 18, 14), SUIT_HEX, 0, 1.03, 0.02, 0, 0, 0, 0.96, 1.08, 1.04, ROLE_SUIT),
      heroPart(new THREE.CylinderGeometry(0.19, 0.14, 0.16, 14), DARK_HEX, 0, 0.93, 0.04, 0, 0, 0, 0.94, 1, 1.02, ROLE_DARK),
      heroPart(new THREE.BoxGeometry(0.05, 0.14, 0.34), GOLD_HEX, 0, 1.23, -0.01, -0.18, 0, 0, 1, 1, 1, ROLE_TRIM),
      heroPart(new THREE.ConeGeometry(0.065, 0.28, 4), GOLD_HEX, -0.23, 1.12, -0.04, -1.05, 0, 0.28, 0.55, 1, 1, ROLE_TRIM),
      heroPart(new THREE.ConeGeometry(0.065, 0.28, 4), GOLD_HEX, 0.23, 1.12, -0.04, -1.05, 0, -0.28, 0.55, 1, 1, ROLE_TRIM),
    ]);
    const torsoMesh = new THREE.Mesh(torsoMerged.geom, bodyMat);

    // Merged Glowing Diamond Chest Core + Wraparound Curved Helmet Visor (1 Mesh)
    const coreVisorMerged = mergeHeroParts([
      heroPart(new THREE.OctahedronGeometry(0.125, 0), 0xffffff, 0, 0.58, 0.28, 0, 0, 0, 1, 1.15, 0.45),
      heroPart(
        new THREE.CylinderGeometry(0.233, 0.226, 0.1, 16, 1, false, -1.05, 2.1),
        0xffffff,
        0,
        1.05,
        0.04,
        0.08,
        0,
        0
      ),
    ]);
    const coreVisorMesh = new THREE.Mesh(coreVisorMerged.geom, this.coreGlowMat);

    this.torsoGroup.add(torsoMesh, coreVisorMesh);
    this.disposableGeoms.push(torsoMerged.geom, coreVisorMerged.geom);
    this.recolorTargets.push(torsoMerged);

    // =========================================================================
    // 2. SCULPTED ARMS WITH ATHLETIC ELBOW BEND & GOLDEN GAUNTLETS (2 Meshes)
    // =========================================================================
    this.leftArmPivot.position.set(-0.49, 0.69, 0);
    this.rightArmPivot.position.set(0.49, 0.69, 0);

    const buildArmGeom = (sideSign: number) =>
      mergeHeroParts([
        heroPart(new THREE.CapsuleGeometry(0.105, 0.2, 6, 12), SUIT_HEX, 0, -0.15, 0, 0, 0, 0, 1, 1, 1, ROLE_SUIT),
        heroPart(new THREE.CylinderGeometry(0.105, 0.128, 0.28, 12), GOLD_HEX, 0, -0.42, 0.05, -0.28, 0, 0, 1, 1, 1, ROLE_TRIM),
        heroPart(
          new THREE.ConeGeometry(0.045, 0.22, 4),
          GOLD_HEX,
          sideSign * 0.115,
          -0.4,
          0.02,
          0.05,
          0,
          -sideSign * 0.18,
          1,
          1,
          1,
          ROLE_TRIM
        ),
        heroPart(new THREE.SphereGeometry(0.128, 12, 10), DARK_HEX, 0, -0.58, 0.1, 0, 0, 0, 1, 1, 1, ROLE_DARK),
      ]);

    const leftArmMerged = buildArmGeom(-1);
    const rightArmMerged = buildArmGeom(1);
    this.leftArmPivot.add(new THREE.Mesh(leftArmMerged.geom, bodyMat));
    this.rightArmPivot.add(new THREE.Mesh(rightArmMerged.geom, bodyMat));
    this.disposableGeoms.push(leftArmMerged.geom, rightArmMerged.geom);
    this.recolorTargets.push(leftArmMerged, rightArmMerged);

    this.leftFistAnchor.position.set(0, -0.58, 0.1);
    this.rightFistAnchor.position.set(0, -0.58, 0.1);
    this.leftArmPivot.add(this.leftFistAnchor);
    this.rightArmPivot.add(this.rightFistAnchor);
    this.torsoGroup.add(this.leftArmPivot, this.rightArmPivot);

    // =========================================================================
    // 3. CONTINUOUS SUBDIVIDED FLOWING CLOTH CAPE (1 Mesh, Zero Seams!)
    // =========================================================================
    this.capePivot.position.set(0, 0.76, -0.22);
    this.torsoGroup.add(this.capePivot);

    this.capeGeom = new THREE.PlaneGeometry(1, CAPE_LENGTH, CAPE_SEG_X, CAPE_SEG_Y);
    this.capeGeom.translate(0, -CAPE_LENGTH * 0.5, 0);
    const capePos = this.capeGeom.getAttribute('position') as THREE.BufferAttribute;
    this.capeBaseX = new Float32Array(capePos.count);
    this.capeBaseY = new Float32Array(capePos.count);

    for (let i = 0; i < capePos.count; i++) {
      const ny = Math.min(1, Math.max(0, -capePos.getY(i) / CAPE_LENGTH));
      const widthHere = 0.66 + ny * 0.44;
      const bx = capePos.getX(i) * widthHere;
      const by = capePos.getY(i);
      this.capeBaseX[i] = bx;
      this.capeBaseY[i] = by;
      capePos.setX(i, bx);
    }
    this.capeGeom.computeVertexNormals();

    const capeMesh = new THREE.Mesh(this.capeGeom, this.capeMat);
    this.capePivot.add(capeMesh);
    this.disposableGeoms.push(this.capeGeom);

    // =========================================================================
    // 4. SCULPTED LEGS, KNEE GUARDS & GOLDEN WINGED BOOTS (2 Meshes)
    // =========================================================================
    this.leftLegPivot.position.set(-0.19, 0.94, 0);
    this.rightLegPivot.position.set(0.19, 0.94, 0);

    const buildLegGeom = (sideSign: number) =>
      mergeHeroParts([
        heroPart(new THREE.CapsuleGeometry(0.13, 0.24, 6, 12), DARK_HEX, 0, -0.22, 0, 0, 0, 0, 1, 1, 1, ROLE_DARK),
        heroPart(new THREE.OctahedronGeometry(0.105, 0), GOLD_HEX, 0, -0.43, 0.1, 0, 0, 0, 0.95, 1.1, 0.55, ROLE_TRIM),
        heroPart(new THREE.CylinderGeometry(0.132, 0.1, 0.36, 12), SUIT_HEX, 0, -0.64, -0.01, 0, 0, 0, 1, 1, 1, ROLE_SUIT),
        heroPart(new THREE.CylinderGeometry(0.144, 0.136, 0.08, 12), GOLD_HEX, 0, -0.48, 0, 0, 0, 0, 1, 1, 1, ROLE_TRIM),
        heroPart(new THREE.SphereGeometry(0.13, 12, 10), SUIT_HEX, 0, -0.85, 0.05, 0, 0, 0, 0.92, 0.65, 1.48, ROLE_SUIT),
        heroPart(new THREE.BoxGeometry(0.23, 0.05, 0.36), GOLD_HEX, 0, -0.9, 0.04, 0, 0, 0, 1, 1, 1, ROLE_TRIM),
        heroPart(
          new THREE.ConeGeometry(0.045, 0.2, 4),
          GOLD_HEX,
          sideSign * 0.13,
          -0.7,
          -0.06,
          -0.85,
          0,
          -sideSign * 0.25,
          1,
          1,
          1,
          ROLE_TRIM
        ),
      ]);

    const leftLegMerged = buildLegGeom(-1);
    const rightLegMerged = buildLegGeom(1);
    this.leftLegPivot.add(new THREE.Mesh(leftLegMerged.geom, bodyMat));
    this.rightLegPivot.add(new THREE.Mesh(rightLegMerged.geom, bodyMat));
    this.disposableGeoms.push(leftLegMerged.geom, rightLegMerged.geom);
    this.recolorTargets.push(leftLegMerged, rightLegMerged);

    this.leftBootAnchor.position.set(0, -0.94, 0.03);
    this.rightBootAnchor.position.set(0, -0.94, 0.03);
    this.leftLegPivot.add(this.leftBootAnchor);
    this.rightLegPivot.add(this.rightBootAnchor);

    // =========================================================================
    // 5. POOLED PLASMA FIST & BOOT THRUSTER GLOWS (1 InstancedMesh of 4 slots)
    // =========================================================================
    const glowSphereGeom = new THREE.SphereGeometry(0.24, 12, 10);
    this.limbGlowMesh = new THREE.InstancedMesh(glowSphereGeom, this.limbGlowMat, 4);
    this.limbGlowMesh.frustumCulled = false;
    this.limbGlowMesh.count = 0;
    TMP_COLOR.setHex(0xffffff);
    this.limbGlowMesh.setColorAt(0, TMP_COLOR);
    this.root.add(this.limbGlowMesh);
    this.disposableGeoms.push(glowSphereGeom);

    // =========================================================================
    // 6. OVERDRIVE ENERGY AURA SHELL (1 Mesh, visible only during Overdrive)
    // =========================================================================
    const auraGeom = new THREE.IcosahedronGeometry(1.24, 1);
    this.auraMat = new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      transparent: true,
      opacity: 0.28,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      wireframe: true,
    });
    this.auraMesh = new THREE.Mesh(auraGeom, this.auraMat);
    this.auraMesh.position.set(0, 1.1, 0);
    this.auraMesh.visible = false;
    this.visual.add(this.auraMesh);
    this.disposableGeoms.push(auraGeom);
    this.disposableMats.push(this.auraMat);

    this.setColorSlot(initialColorSlot);
  }

  setColorSlot(slot: number): void {
    const safeSlot = ((slot % 4) + 4) % 4;
    if (safeSlot === this.currentColorSlot && this.baseCoreHex !== 0) {
      // Allow initial call or actual slot change
      if (this.currentColorSlot === safeSlot) {
        const pal = getHeroPalette(safeSlot);
        if (this.baseCoreHex === pal.coreHex && this.capeMat.color.getHex() === pal.capeHex) {
          return;
        }
      }
    }
    this.currentColorSlot = safeSlot;
    const pal = getHeroPalette(safeSlot);
    const cSuit = new THREE.Color(pal.suitHex);
    const cDark = new THREE.Color(pal.darkHex);
    const cTrim = new THREE.Color(pal.trimHex);

    for (let t = 0; t < this.recolorTargets.length; t++) {
      const target = this.recolorTargets[t];
      const attr = target.geom.getAttribute('color') as THREE.BufferAttribute;
      const roles = target.roles;
      for (let v = 0; v < roles.length; v++) {
        const r = roles[v];
        if (r === ROLE_SUIT) {
          attr.setXYZ(v, cSuit.r, cSuit.g, cSuit.b);
        } else if (r === ROLE_DARK) {
          attr.setXYZ(v, cDark.r, cDark.g, cDark.b);
        } else if (r === ROLE_TRIM) {
          attr.setXYZ(v, cTrim.r, cTrim.g, cTrim.b);
        }
      }
      attr.needsUpdate = true;
    }

    this.capeMat.color.setHex(pal.capeHex);
    this.baseCoreHex = pal.coreHex;
    this.coreGlowMat.color.setHex(pal.coreHex);
  }

  update(player: HeroPoseInput, horizSpeed: number, dt: number): void {
    this.auraClock += dt;

    // Smooth yaw-turn angular velocity for dynamic cape lateral whip
    const safeYaw = Number.isFinite(player.yaw) ? player.yaw : 0;
    let yawDiff = safeYaw - this.prevYaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    this.prevYaw = safeYaw;
    const targetSway = Math.max(-0.6, Math.min(0.6, -yawDiff * 5.8));
    this.capeTurnSway += (targetSway - this.capeTurnSway) * Math.min(1, dt * 10);

    // Detect mid-air Double / Triple / Quadruple Jump flip trigger
    if (!player.grounded && player.jumpsUsed > this.lastJumpsUsed && player.jumpsUsed >= 2) {
      this.flipTimer = 0.34;
    }
    this.lastJumpsUsed = player.grounded ? 0 : player.jumpsUsed;
    if (this.flipTimer > 0) {
      this.flipTimer = Math.max(0, this.flipTimer - dt);
    }

    // Reset neutral base pose
    this.visual.scale.set(1, 1, 1);
    this.visual.rotation.set(0, 0, 0);
    this.torsoGroup.position.set(0, 0.94, 0);
    this.torsoGroup.rotation.set(0, 0, 0);

    let lArmX = 0;
    let lArmZ = 0.16;
    let rArmX = 0;
    let rArmZ = -0.16;
    let lLegX = 0;
    let rLegX = 0;

    let fistGlowScale = 0;
    let fistGlowHex = 0x38f9ff;
    let bootGlowScale = 0;
    let bootGlowHex = 0x38f9ff;

    if (player.jumpCharge > 0.02 && player.grounded) {
      // Coiled Super-Jump crouch
      const c = player.jumpCharge;
      this.visual.scale.set(1 + c * 0.18, 1 - c * 0.32, 1 + c * 0.18);
      this.torsoGroup.rotation.x = c * 0.46;
      lArmX = 0.78 * c;
      rArmX = 0.78 * c;
      lArmZ = 0.36;
      rArmZ = -0.36;
      fistGlowScale = 0.6 + c * 0.75;
      fistGlowHex = c > 0.78 ? 0xff6b35 : 0xfacc15;
      bootGlowScale = 0.5 + c * 0.65;
      bootGlowHex = 0x38f9ff;
    } else if (player.isSlamming) {
      // Meteor Comet Dive
      this.visual.scale.set(0.92, 1.14, 0.92);
      this.visual.rotation.x = 1.12;
      lArmX = -2.45;
      rArmX = -2.45;
      lLegX = 0.35;
      rLegX = 0.35;
      fistGlowScale = 1.35;
      fistGlowHex = 0xff5e3a;
      bootGlowScale = 1.15;
      bootGlowHex = 0xfacc15;
    } else if (player.onWall && !player.grounded) {
      // Wall-run / wall-slide brace
      this.torsoGroup.rotation.x = -0.18;
      this.torsoGroup.rotation.z = 0.16;
      lArmX = -1.65;
      rArmX = -0.55;
      lLegX = -0.5;
      rLegX = 0.35;
      bootGlowScale = 0.85;
      bootGlowHex = 0xfef08a;
    } else if (player.dashTimer > 0) {
      // 3D Camera-Aimed Supersonic Dash — tilts skyward when dashing up!
      const dashTilt = 0.95 - Math.atan2(player.vel[1], Math.max(1, horizSpeed));
      this.visual.rotation.x = Math.max(-0.55, Math.min(1.35, dashTilt));
      lArmX = 0.85;
      rArmX = -2.65;
      lLegX = 0.52;
      rLegX = -0.32;
      fistGlowScale = 1.25;
      fistGlowHex = 0x38f9ff;
      bootGlowScale = 1.15;
      bootGlowHex = 0x38f9ff;
    } else if (!player.grounded) {
      // Mid-air superhero soar + 360° corkscrew flip on Double/Triple/Quad jumps
      const rising = player.vel[1] > 3.5;
      let pitchRot = rising ? -0.1 : 0.22;
      if (this.flipTimer > 0) {
        const prog = 1 - this.flipTimer / 0.34;
        pitchRot += prog * Math.PI * 2;
      }
      this.visual.rotation.x = pitchRot;
      lArmX = rising ? -2.45 : -0.78;
      rArmX = rising ? -2.45 : -0.78;
      lArmZ = 0.28;
      rArmZ = -0.28;
      lLegX = rising ? -0.46 : 0.15;
      rLegX = 0.24;
      bootGlowScale = this.flipTimer > 0 ? 1.35 : rising ? 1.05 : 0.65;
      bootGlowHex =
        player.jumpsUsed >= 4 ? 0xff5e3a : player.jumpsUsed >= 3 ? 0xfacc15 : 0x38f9ff;
      if (this.flipTimer > 0) {
        fistGlowScale = 0.95;
        fistGlowHex = bootGlowHex;
      }
    } else if (horizSpeed > 1.2) {
      // Powerful athletic sprint
      this.stridePhase += horizSpeed * dt * 0.62;
      const swing = Math.sin(this.stridePhase);
      const lean = Math.min(0.38, horizSpeed * 0.016);
      this.visual.rotation.x = lean;
      this.torsoGroup.position.y = 0.94 + Math.abs(Math.cos(this.stridePhase)) * 0.075;
      this.torsoGroup.rotation.y = -swing * 0.14;
      lLegX = swing * 0.88;
      rLegX = -swing * 0.88;
      lArmX = -swing * 0.84;
      rArmX = swing * 0.84;
      if (horizSpeed > 18) {
        bootGlowScale = Math.min(0.95, 0.45 + (horizSpeed - 18) * 0.05);
        bootGlowHex = 0x38f9ff;
      }
    } else {
      // Heroic idle breathing stance
      const breathe = Math.sin(this.auraClock * 2.6) * 0.028;
      this.torsoGroup.position.y = 0.94 + breathe;
      lArmX = breathe * 1.4;
      rArmX = -breathe * 1.4;
      lArmZ = 0.2;
      rArmZ = -0.2;
    }

    // 3-Hit Alternating Combo Punch Overlay
    if (player.punchAnimTimer > 0) {
      const t = Math.sin((player.punchAnimTimer / 0.26) * Math.PI);
      fistGlowScale = 1.35;
      if (player.punchComboStep === 0) {
        this.torsoGroup.rotation.y = -0.52 * t;
        rArmX = -1.68 * t;
        lArmX = 0.45 * t;
        fistGlowHex = 0x38f9ff;
      } else if (player.punchComboStep === 1) {
        this.torsoGroup.rotation.y = 0.52 * t;
        lArmX = -1.68 * t;
        rArmX = 0.45 * t;
        fistGlowHex = 0xfacc15;
      } else {
        this.torsoGroup.rotation.x = -0.32 * t;
        lArmX = -2.38 * t;
        rArmX = -2.38 * t;
        fistGlowHex = 0xff5e3a;
      }
    }

    if (player.overdriveTimer > 0) {
      fistGlowScale = Math.max(fistGlowScale, 1.2);
      bootGlowScale = Math.max(bootGlowScale, 1.05);
      fistGlowHex = Math.floor(this.auraClock * 10) % 2 === 0 ? 0xfacc15 : 0x38f9ff;
      bootGlowHex = fistGlowHex;
    }

    this.leftArmPivot.rotation.set(lArmX, 0, lArmZ);
    this.rightArmPivot.rotation.set(rArmX, 0, rArmZ);
    this.leftLegPivot.rotation.set(lLegX, 0, -0.04);
    this.rightLegPivot.rotation.set(rLegX, 0, 0.04);

    this.coreGlowMat.color.setHex(
      player.overdriveTimer > 0 && Math.floor(this.auraClock * 12) % 2 === 0
        ? 0xfef08a
        : this.baseCoreHex
    );

    // =========================================================================
    // SEAMLESS CONTINUOUS CLOTH WAVE DEFORMATION (63 vertices in-place)
    // =========================================================================
    const airFactor = player.grounded ? 0 : 0.25;
    const baseLift =
      0.16 +
      airFactor +
      Math.min(0.94, horizSpeed * 0.036) +
      Math.max(0, -player.vel[1] * 0.025);
    this.capePivot.rotation.x = Math.min(1.44, baseLift);
    this.capePivot.rotation.y = this.capeTurnSway * 0.35;

    const waveFreq = 8.0 + Math.min(12, horizSpeed * 0.4);
    const waveAmp = 0.06 + Math.min(0.18, horizSpeed * 0.006) + airFactor * 0.14;
    const capePos = this.capeGeom.getAttribute('position') as THREE.BufferAttribute;

    for (let i = 0; i < capePos.count; i++) {
      const bx = this.capeBaseX[i];
      const by = this.capeBaseY[i];
      const dist = Math.min(1, Math.max(0, -by / CAPE_LENGTH)); // 0 at clasp, 1 at hem
      const distCurve = dist * dist;

      // Travelling longitudinal wave + cross-wind edge flutter + turn whip
      const phase = this.auraClock * waveFreq - dist * 4.2 + Math.abs(bx) * 1.4;
      const zWave =
        Math.sin(phase) * waveAmp * distCurve * 1.35 -
        Math.cos(bx * 2.4) * 0.055 * dist;
      const xSway = bx + this.capeTurnSway * distCurve * 0.65;

      capePos.setXYZ(i, xSway, by, zWave);
    }
    capePos.needsUpdate = true;
    this.capeGeom.computeVertexNormals();

    // =========================================================================
    // SYNC POOLED PLASMA FIST & BOOT THRUSTER GLOWS (Zero Allocations)
    // =========================================================================
    let glowCount = 0;
    if (fistGlowScale > 0.05 || bootGlowScale > 0.05) {
      this.visual.updateMatrixWorld(true);
      const invRoot = TMP_MAT4.copy(this.root.matrixWorld).invert();
      const pulse = 0.9 + Math.sin(this.auraClock * 24) * 0.14;
      TMP_QUAT.identity();

      if (fistGlowScale > 0.05) {
        const s = fistGlowScale * pulse;
        TMP_VEC3_B.set(s, s, s);
        TMP_COLOR.setHex(fistGlowHex);

        TMP_VEC3_C.setFromMatrixPosition(this.leftFistAnchor.matrixWorld).applyMatrix4(invRoot);
        this.limbGlowMesh.setMatrixAt(glowCount, TMP_MAT4.compose(TMP_VEC3_C, TMP_QUAT, TMP_VEC3_B));
        this.limbGlowMesh.setColorAt(glowCount, TMP_COLOR);
        glowCount += 1;

        TMP_MAT4.copy(this.root.matrixWorld).invert();
        TMP_VEC3_C.setFromMatrixPosition(this.rightFistAnchor.matrixWorld).applyMatrix4(TMP_MAT4);
        this.limbGlowMesh.setMatrixAt(glowCount, TMP_MAT4.compose(TMP_VEC3_C, TMP_QUAT, TMP_VEC3_B));
        this.limbGlowMesh.setColorAt(glowCount, TMP_COLOR);
        glowCount += 1;
      }

      if (bootGlowScale > 0.05) {
        const s = bootGlowScale * pulse;
        TMP_VEC3_B.set(s * 0.85, s * 0.65, s * 1.15);
        TMP_COLOR.setHex(bootGlowHex);

        TMP_MAT4.copy(this.root.matrixWorld).invert();
        TMP_VEC3_C.setFromMatrixPosition(this.leftBootAnchor.matrixWorld).applyMatrix4(TMP_MAT4);
        this.limbGlowMesh.setMatrixAt(glowCount, TMP_MAT4.compose(TMP_VEC3_C, TMP_QUAT, TMP_VEC3_B));
        this.limbGlowMesh.setColorAt(glowCount, TMP_COLOR);
        glowCount += 1;

        TMP_MAT4.copy(this.root.matrixWorld).invert();
        TMP_VEC3_C.setFromMatrixPosition(this.rightBootAnchor.matrixWorld).applyMatrix4(TMP_MAT4);
        this.limbGlowMesh.setMatrixAt(glowCount, TMP_MAT4.compose(TMP_VEC3_C, TMP_QUAT, TMP_VEC3_B));
        this.limbGlowMesh.setColorAt(glowCount, TMP_COLOR);
        glowCount += 1;
      }
    }

    this.limbGlowMesh.count = glowCount;
    if (glowCount > 0) {
      this.limbGlowMesh.instanceMatrix.needsUpdate = true;
      if (this.limbGlowMesh.instanceColor) {
        this.limbGlowMesh.instanceColor.needsUpdate = true;
      }
    }

    // Overdrive / Spawn Invuln Shield Shell
    if (player.overdriveTimer > 0) {
      this.auraMesh.visible = true;
      const pulse = 1.0 + Math.sin(this.auraClock * 18) * 0.1;
      this.auraMesh.scale.set(pulse, pulse * 1.15, pulse);
      this.auraMesh.rotation.y += dt * 4.2;
      this.auraMesh.rotation.x += dt * 1.4;
      this.auraMat.color.setHex(Math.floor(this.auraClock * 9) % 2 === 0 ? 0xfacc15 : 0x38f9ff);
      this.auraMat.opacity = 0.36;
    } else if (player.invulnTimer > 0) {
      this.auraMesh.visible = true;
      const pulse = 0.98 + Math.sin(this.auraClock * 14) * 0.08;
      this.auraMesh.scale.set(pulse, pulse * 1.12, pulse);
      this.auraMesh.rotation.y += dt * 2.8;
      this.auraMat.color.setHex(this.baseCoreHex);
      this.auraMat.opacity = 0.28 + Math.sin(this.auraClock * 16) * 0.1;
    } else if ((player.overdrive ?? 0) >= 100) {
      this.auraMesh.visible = true;
      const pulse = 0.88 + Math.sin(this.auraClock * 8) * 0.07;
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
