import * as THREE from 'three';
import { MAX_ACTIVE_DEBRIS } from '../shared/constants';
import { CELL_KIND_COUNT, CellKind, DebrisVisualKind, type CellKindValue } from '../sim/CityTypes';
import type { CityWorld } from '../sim/CityWorld';
import type { DebrisPool } from '../sim/DebrisPool';
import { MAX_TRAFFIC, type TrafficSystem } from '../sim/TrafficSystem';
import { CellDamageState } from '../sim/types';
import { createCellGeometries, createDebrisGeometries } from './CityGeometries';
import type { CityTextureSet } from './ProceduralTextures';
import { TMP_COLOR, TMP_EULER, TMP_MAT4, TMP_QUAT, TMP_VEC3_A, TMP_VEC3_B } from './scratch';

function usesFixedVertexPalette(kind: CellKindValue): boolean {
  return (
    kind === CellKind.AcUnit ||
    kind === CellKind.WaterTower ||
    kind === CellKind.Lamppost ||
    kind === CellKind.Hydrant ||
    kind === CellKind.Bench ||
    kind === CellKind.Tree ||
    kind === CellKind.Generator
  );
}

export class CityRenderer {
  readonly group = new THREE.Group();

  private readonly cellMeshes: (THREE.InstancedMesh | null)[] = new Array(CELL_KIND_COUNT).fill(
    null
  );
  private readonly kindDirtyMatrix = new Uint8Array(CELL_KIND_COUNT);
  private readonly kindDirtyColor = new Uint8Array(CELL_KIND_COUNT);

  private readonly solidDebrisMesh: THREE.InstancedMesh;
  private readonly glassDebrisMesh: THREE.InstancedMesh;
  private readonly carDebrisMesh: THREE.InstancedMesh;
  private readonly trafficMesh: THREE.InstancedMesh;

  private readonly disposableGeoms: THREE.BufferGeometry[] = [];
  private readonly disposableMats: THREE.Material[] = [];

  constructor(city: CityWorld, textures: CityTextureSet) {
    this.buildStaticSidewalks(city, textures);
    this.buildStaticRoadMarkings(city);
    this.buildCellMeshes(city, textures);

    const debrisGeoms = createDebrisGeometries();
    this.disposableGeoms.push(
      debrisGeoms.solidChunk,
      debrisGeoms.glassShard,
      debrisGeoms.carBody
    );

    // Separate Material instances per InstancedMesh to avoid WebGL2 attribute/shader collisions
    const solidDebrisMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.62,
      metalness: 0.08,
      flatShading: true,
    });
    const glassDebrisMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.1,
      metalness: 0.55,
      emissive: 0x164e63,
      emissiveIntensity: 0.48,
      flatShading: true,
    });
    const carDebrisMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.28,
      metalness: 0.32,
    });
    const trafficMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.24,
      metalness: 0.36,
    });
    this.disposableMats.push(solidDebrisMat, glassDebrisMat, carDebrisMat, trafficMat);

    this.solidDebrisMesh = new THREE.InstancedMesh(
      debrisGeoms.solidChunk,
      solidDebrisMat,
      MAX_ACTIVE_DEBRIS
    );
    this.solidDebrisMesh.frustumCulled = false;
    this.solidDebrisMesh.count = 0;

    this.glassDebrisMesh = new THREE.InstancedMesh(
      debrisGeoms.glassShard,
      glassDebrisMat,
      MAX_ACTIVE_DEBRIS
    );
    this.glassDebrisMesh.frustumCulled = false;
    this.glassDebrisMesh.count = 0;

    this.carDebrisMesh = new THREE.InstancedMesh(
      debrisGeoms.carBody,
      carDebrisMat,
      MAX_ACTIVE_DEBRIS
    );
    this.carDebrisMesh.frustumCulled = false;
    this.carDebrisMesh.count = 0;

    this.trafficMesh = new THREE.InstancedMesh(
      debrisGeoms.carBody,
      trafficMat,
      MAX_TRAFFIC
    );
    this.trafficMesh.frustumCulled = false;
    this.trafficMesh.count = 0;

    // Pre-warm instanceColor buffers prior to frame-0 shader compilation on mobile/tablet GPUs
    TMP_COLOR.setHex(0xffffff);
    this.solidDebrisMesh.setColorAt(0, TMP_COLOR);
    this.glassDebrisMesh.setColorAt(0, TMP_COLOR);
    this.carDebrisMesh.setColorAt(0, TMP_COLOR);
    this.trafficMesh.setColorAt(0, TMP_COLOR);

    this.group.add(
      this.solidDebrisMesh,
      this.glassDebrisMesh,
      this.carDebrisMesh,
      this.trafficMesh
    );
  }

  private buildStaticSidewalks(city: CityWorld, textures: CityTextureSet): void {
    const slabs = city.sidewalks;
    if (slabs.length === 0) return;

    const geom = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.paverMap,
      roughness: 0.78,
      metalness: 0.05,
    });
    this.disposableGeoms.push(geom);
    this.disposableMats.push(mat);

    const mesh = new THREE.InstancedMesh(geom, mat, slabs.length);
    TMP_QUAT.identity();

    for (let i = 0; i < slabs.length; i++) {
      const s = slabs[i];
      TMP_VEC3_A.set(s.x, s.height * 0.5, s.z);
      TMP_VEC3_B.set(s.width, s.height, s.depth);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      mesh.setMatrixAt(i, TMP_MAT4);
      TMP_COLOR.setHex(s.colorHex);
      mesh.setColorAt(i, TMP_COLOR);
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.group.add(mesh);
  }

  private buildStaticRoadMarkings(city: CityWorld): void {
    const markings = city.roadMarkings;
    if (markings.length === 0) return;

    const geom = new THREE.BoxGeometry(1, 0.03, 1);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.disposableGeoms.push(geom);
    this.disposableMats.push(mat);

    const mesh = new THREE.InstancedMesh(geom, mat, markings.length);
    TMP_QUAT.identity();

    for (let i = 0; i < markings.length; i++) {
      const m = markings[i];
      TMP_VEC3_A.set(m.x, 0.016, m.z);
      TMP_VEC3_B.set(m.width, 1, m.depth);
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      mesh.setMatrixAt(i, TMP_MAT4);
      TMP_COLOR.setHex(m.colorHex);
      mesh.setColorAt(i, TMP_COLOR);
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.group.add(mesh);
  }

  private buildCellMeshes(city: CityWorld, textures: CityTextureSet): void {
    const geoms = createCellGeometries();
    for (let k = 0; k < CELL_KIND_COUNT; k++) {
      this.disposableGeoms.push(geoms[k]);
      const count = city.kindCounts[k];
      if (count === 0) continue;

      let mat: THREE.Material;
      if (k === CellKind.Glass) {
        mat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: textures.glassMap,
          emissive: 0x22d3ee,
          emissiveMap: textures.glassMap,
          emissiveIntensity: 0.85,
          vertexColors: true,
          roughness: 0.12,
          metalness: 0.48,
        });
      } else if (k === CellKind.Wall) {
        mat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: textures.wallMap,
          vertexColors: true,
          roughness: 0.55,
          metalness: 0.06,
        });
      } else if (k === CellKind.Pillar) {
        mat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: textures.pillarMap,
          vertexColors: true,
          roughness: 0.48,
          metalness: 0.12,
        });
      } else if (k === CellKind.Billboard) {
        mat = new THREE.MeshBasicMaterial({
          color: 0xffffff,
          map: textures.billboardMap,
          vertexColors: true,
        });
      } else if (k === CellKind.Car) {
        mat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          vertexColors: true,
          roughness: 0.25,
          metalness: 0.34,
        });
      } else {
        mat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          vertexColors: true,
          roughness: 0.52,
          metalness: 0.1,
        });
      }
      this.disposableMats.push(mat);

      const mesh = new THREE.InstancedMesh(geoms[k], mat, count);
      mesh.frustumCulled = false;
      this.cellMeshes[k] = mesh;
      this.group.add(mesh);
    }

    // Initialize all cell transforms and instance colors
    for (let i = 0; i < city.cellCount; i++) {
      const k = city.kind[i] as CellKindValue;
      const mesh = this.cellMeshes[k];
      if (!mesh) continue;

      const slot = city.renderSlot[i];
      if (city.damageState[i] === CellDamageState.Shattered) {
        TMP_VEC3_A.set(0, -1000, 0);
        TMP_QUAT.identity();
        TMP_VEC3_B.set(0, 0, 0);
      } else {
        TMP_VEC3_A.set(city.cx[i], city.cy[i], city.cz[i]);
        TMP_EULER.set(0, city.rotY[i], 0);
        TMP_QUAT.setFromEuler(TMP_EULER);
        TMP_VEC3_B.set(1, 1, 1);
      }
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      mesh.setMatrixAt(slot, TMP_MAT4);

      const tint = usesFixedVertexPalette(k) ? 0xffffff : city.colorHex[i];
      TMP_COLOR.setHex(tint);
      mesh.setColorAt(slot, TMP_COLOR);
    }

    for (let k = 0; k < CELL_KIND_COUNT; k++) {
      const mesh = this.cellMeshes[k];
      if (!mesh) continue;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  /**
   * Synchronizes only dirty city cells, active debris slots, and live street traffic.
   * Zero per-frame heap allocations.
   */
  sync(city: CityWorld, debris: DebrisPool, traffic: TrafficSystem): void {
    const dirtyCount = city.dirtyCount;
    if (dirtyCount > 0) {
      this.kindDirtyMatrix.fill(0);
      this.kindDirtyColor.fill(0);

      for (let i = 0; i < dirtyCount; i++) {
        const cid = city.dirtyList[i];
        const k = city.kind[cid] as CellKindValue;
        const mesh = this.cellMeshes[k];
        if (!mesh) continue;

        const slot = city.renderSlot[cid];
        const dmgState = city.damageState[cid];

        if (dmgState === CellDamageState.Shattered) {
          TMP_VEC3_A.set(0, -1000, 0);
          TMP_QUAT.identity();
          TMP_VEC3_B.set(0, 0, 0);
          TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
          mesh.setMatrixAt(slot, TMP_MAT4);
          this.kindDirtyMatrix[k] = 1;
        } else if (dmgState === CellDamageState.Cracked) {
          const tiltSign = (cid & 1) === 0 ? 1 : -1;
          TMP_VEC3_A.set(city.cx[cid], city.cy[cid] - 0.05, city.cz[cid]);
          TMP_EULER.set(0.06 * tiltSign, city.rotY[cid], -0.06 * tiltSign);
          TMP_QUAT.setFromEuler(TMP_EULER);
          TMP_VEC3_B.set(0.96, 0.96, 0.96);
          TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
          mesh.setMatrixAt(slot, TMP_MAT4);

          const baseHex = usesFixedVertexPalette(k) ? 0xffffff : city.colorHex[cid];
          TMP_COLOR.setHex(baseHex).multiplyScalar(0.62);
          mesh.setColorAt(slot, TMP_COLOR);

          this.kindDirtyMatrix[k] = 1;
          this.kindDirtyColor[k] = 1;
        }
      }

      for (let k = 0; k < CELL_KIND_COUNT; k++) {
        const mesh = this.cellMeshes[k];
        if (!mesh) continue;
        if (this.kindDirtyMatrix[k] === 1) {
          mesh.instanceMatrix.needsUpdate = true;
        }
        if (this.kindDirtyColor[k] === 1 && mesh.instanceColor) {
          mesh.instanceColor.needsUpdate = true;
        }
      }

      city.clearDirty();
    }

    // Sync active debris pool into the 3 visual InstancedMeshes
    let solidCount = 0;
    let glassCount = 0;
    let carCount = 0;

    if (debris.activeCount > 0) {
      for (let i = 0; i < debris.capacity; i++) {
        if (debris.active[i] === 0) continue;

        const lifeRatio = 1 - debris.age[i] / debris.maxAge[i];
        const fadeScale = lifeRatio < 0.12 ? Math.max(0.05, lifeRatio / 0.12) : 1.0;

        TMP_VEC3_A.set(debris.posX[i], debris.posY[i], debris.posZ[i]);
        TMP_EULER.set(debris.rotX[i], debris.rotY[i], debris.rotZ[i]);
        TMP_QUAT.setFromEuler(TMP_EULER);
        TMP_VEC3_B.set(
          debris.scaleX[i] * fadeScale,
          debris.scaleY[i] * fadeScale,
          debris.scaleZ[i] * fadeScale
        );
        TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
        TMP_COLOR.setHex(debris.colorHex[i]);

        const vKind = debris.visualKind[i];
        if (vKind === DebrisVisualKind.GlassShard) {
          this.glassDebrisMesh.setMatrixAt(glassCount, TMP_MAT4);
          this.glassDebrisMesh.setColorAt(glassCount, TMP_COLOR);
          glassCount += 1;
        } else if (vKind === DebrisVisualKind.CarBody) {
          this.carDebrisMesh.setMatrixAt(carCount, TMP_MAT4);
          this.carDebrisMesh.setColorAt(carCount, TMP_COLOR);
          carCount += 1;
        } else {
          this.solidDebrisMesh.setMatrixAt(solidCount, TMP_MAT4);
          this.solidDebrisMesh.setColorAt(solidCount, TMP_COLOR);
          solidCount += 1;
        }
      }
    }

    this.solidDebrisMesh.count = solidCount;
    if (solidCount > 0) {
      this.solidDebrisMesh.instanceMatrix.needsUpdate = true;
      if (this.solidDebrisMesh.instanceColor) {
        this.solidDebrisMesh.instanceColor.needsUpdate = true;
      }
    }

    this.glassDebrisMesh.count = glassCount;
    if (glassCount > 0) {
      this.glassDebrisMesh.instanceMatrix.needsUpdate = true;
      if (this.glassDebrisMesh.instanceColor) {
        this.glassDebrisMesh.instanceColor.needsUpdate = true;
      }
    }

    this.carDebrisMesh.count = carCount;
    if (carCount > 0) {
      this.carDebrisMesh.instanceMatrix.needsUpdate = true;
      if (this.carDebrisMesh.instanceColor) {
        this.carDebrisMesh.instanceColor.needsUpdate = true;
      }
    }

    // Sync moving avenue traffic & Golden Vault Trucks
    let trafficCount = 0;
    for (let i = 0; i < traffic.capacity; i++) {
      if (traffic.active[i] === 0) continue;

      const isGold = traffic.isGoldTruck[i] === 1;
      TMP_VEC3_A.set(traffic.posX[i], traffic.posY[i], traffic.posZ[i]);
      TMP_EULER.set(0, traffic.rotY[i], 0);
      TMP_QUAT.setFromEuler(TMP_EULER);
      if (isGold) {
        TMP_VEC3_B.set(1.32, 1.42, 1.25);
      } else {
        TMP_VEC3_B.set(1, 1, 1);
      }
      TMP_MAT4.compose(TMP_VEC3_A, TMP_QUAT, TMP_VEC3_B);
      this.trafficMesh.setMatrixAt(trafficCount, TMP_MAT4);
      TMP_COLOR.setHex(traffic.colorHex[i]);
      this.trafficMesh.setColorAt(trafficCount, TMP_COLOR);
      trafficCount += 1;
    }

    this.trafficMesh.count = trafficCount;
    if (trafficCount > 0) {
      this.trafficMesh.instanceMatrix.needsUpdate = true;
      if (this.trafficMesh.instanceColor) {
        this.trafficMesh.instanceColor.needsUpdate = true;
      }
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
