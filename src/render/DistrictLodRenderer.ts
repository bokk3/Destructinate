import * as THREE from 'three';
import { BLOCK_PITCH, SIDEWALK_HEIGHT, SIDEWALK_SIZE } from '../shared/constants';
import {
  generateDistrictLodManifest,
  getDistrictForBlock,
  type DistantTowerLod,
} from '../sim/DistrictBiomes';
import { TMP_COLOR, TMP_MAT4, TMP_QUAT, TMP_VEC3_A, TMP_VEC3_B } from './scratch';

/**
 * Renders distant megacity districts outside the active 5x5 destructible window
 * using just 3 InstancedMesh draw calls (tower bodies, neon roof trims, sidewalks).
 */
export class DistrictLodRenderer {
  readonly group = new THREE.Group();

  private readonly towers: DistantTowerLod[];
  private readonly bodyMesh: THREE.InstancedMesh;
  private readonly trimMesh: THREE.InstancedMesh;
  private readonly padMesh: THREE.InstancedMesh;
  private readonly padCoords: Array<{ gx: number; gz: number; x: number; z: number; color: number }> = [];

  private readonly disposableGeoms: THREE.BufferGeometry[] = [];
  private readonly disposableMats: THREE.Material[] = [];

  constructor(worldSeed: number, worldBlockRadius: number) {
    this.towers = generateDistrictLodManifest(worldSeed, worldBlockRadius);

    for (let gx = -worldBlockRadius; gx <= worldBlockRadius; gx++) {
      for (let gz = -worldBlockRadius; gz <= worldBlockRadius; gz++) {
        const d = getDistrictForBlock(gx, gz);
        this.padCoords.push({
          gx,
          gz,
          x: gx * BLOCK_PITCH,
          z: gz * BLOCK_PITCH,
          color: (gx + gz) % 2 === 0 ? d.sidewalkEvenHex : d.sidewalkOddHex,
        });
      }
    }

    const bodyGeo = new THREE.BoxGeometry(1, 1, 1);
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.45,
      metalness: 0.25,
    });
    const trimGeo = new THREE.BoxGeometry(1.03, 0.7, 1.03);
    const trimMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
    });
    const padGeo = new THREE.BoxGeometry(SIDEWALK_SIZE, SIDEWALK_HEIGHT, SIDEWALK_SIZE);
    const padMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.78,
      metalness: 0.05,
    });

    const towerCap = Math.max(1, this.towers.length);
    const padCap = Math.max(1, this.padCoords.length);

    this.bodyMesh = new THREE.InstancedMesh(bodyGeo, bodyMat, towerCap);
    this.bodyMesh.frustumCulled = false;
    this.trimMesh = new THREE.InstancedMesh(trimGeo, trimMat, towerCap);
    this.trimMesh.frustumCulled = false;
    this.padMesh = new THREE.InstancedMesh(padGeo, padMat, padCap);
    this.padMesh.frustumCulled = false;

    // Pre-warm instanceColor for tablet WebGL2 safety
    TMP_COLOR.setHex(0xffffff);
    this.bodyMesh.setColorAt(0, TMP_COLOR);
    this.trimMesh.setColorAt(0, TMP_COLOR);
    this.padMesh.setColorAt(0, TMP_COLOR);

    this.group.add(this.padMesh, this.bodyMesh, this.trimMesh);
    this.disposableGeoms.push(bodyGeo, trimGeo, padGeo);
    this.disposableMats.push(bodyMat, trimMat, padMat);
  }

  /**
   * Hides LOD instances inside the active destructible window [minGx..maxGx, minGz..maxGz]
   * and shows every distant block across the megacity.
   */
  updateActiveWindow(minGx: number, maxGx: number, minGz: number, maxGz: number): void {
    TMP_QUAT.identity();

    let tCount = 0;
    for (let i = 0; i < this.towers.length; i++) {
      const t = this.towers[i];
      if (t.gx >= minGx && t.gx <= maxGx && t.gz >= minGz && t.gz <= maxGz) {
        continue;
      }
      TMP_VEC3_A.set(t.x, t.y, t.z);
      TMP_VEC3_B.set(t.w, t.h, t.d);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.bodyMesh.setMatrixAt(tCount, TMP_MAT4);
      TMP_COLOR.setHex(t.bodyHex);
      this.bodyMesh.setColorAt(tCount, TMP_COLOR);

      TMP_VEC3_A.set(t.x, SIDEWALK_HEIGHT + t.h - 0.35, t.z);
      TMP_VEC3_B.set(t.w, 1, t.d);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.trimMesh.setMatrixAt(tCount, TMP_MAT4);
      TMP_COLOR.setHex(t.accentHex);
      this.trimMesh.setColorAt(tCount, TMP_COLOR);
      tCount += 1;
    }
    this.bodyMesh.count = tCount;
    this.trimMesh.count = tCount;
    if (tCount > 0) {
      this.bodyMesh.instanceMatrix.needsUpdate = true;
      this.trimMesh.instanceMatrix.needsUpdate = true;
      if (this.bodyMesh.instanceColor) this.bodyMesh.instanceColor.needsUpdate = true;
      if (this.trimMesh.instanceColor) this.trimMesh.instanceColor.needsUpdate = true;
    }

    let pCount = 0;
    for (let i = 0; i < this.padCoords.length; i++) {
      const p = this.padCoords[i];
      if (p.gx >= minGx && p.gx <= maxGx && p.gz >= minGz && p.gz <= maxGz) {
        continue;
      }
      TMP_VEC3_A.set(p.x, SIDEWALK_HEIGHT * 0.5, p.z);
      TMP_VEC3_B.set(1, 1, 1);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.padMesh.setMatrixAt(pCount, TMP_MAT4);
      TMP_COLOR.setHex(p.color);
      this.padMesh.setColorAt(pCount, TMP_COLOR);
      pCount += 1;
    }
    this.padMesh.count = pCount;
    if (pCount > 0) {
      this.padMesh.instanceMatrix.needsUpdate = true;
      if (this.padMesh.instanceColor) this.padMesh.instanceColor.needsUpdate = true;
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
