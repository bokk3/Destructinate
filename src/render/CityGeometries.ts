import * as THREE from 'three';
import { CELL_KIND_COUNT, CellKind, type CellKindValue } from '../sim/CityTypes';

interface ColoredPart {
  geom: THREE.BufferGeometry;
  r: number;
  g: number;
  b: number;
}

function makeBox(
  w: number,
  h: number,
  d: number,
  tx: number,
  ty: number,
  tz: number,
  hex: number
): ColoredPart {
  const geom = new THREE.BoxGeometry(w, h, d);
  geom.translate(tx, ty, tz);
  const c = new THREE.Color(hex);
  return { geom, r: c.r, g: c.g, b: c.b };
}

function makeCylinder(
  rTop: number,
  rBot: number,
  h: number,
  radialSegs: number,
  tx: number,
  ty: number,
  tz: number,
  hex: number
): ColoredPart {
  const geom = new THREE.CylinderGeometry(rTop, rBot, h, radialSegs);
  geom.translate(tx, ty, tz);
  const c = new THREE.Color(hex);
  return { geom, r: c.r, g: c.g, b: c.b };
}

function mergeColoredParts(parts: ColoredPart[]): THREE.BufferGeometry {
  const nonIndexed: THREE.BufferGeometry[] = [];
  let totalVerts = 0;

  for (let i = 0; i < parts.length; i++) {
    const raw = parts[i].geom;
    const g = raw.index ? raw.toNonIndexed() : raw;
    if (g !== raw) raw.dispose();
    const pos = g.getAttribute('position');
    totalVerts += pos.count;
    nonIndexed.push(g);
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (let i = 0; i < nonIndexed.length; i++) {
    const g = nonIndexed[i];
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const norm = g.getAttribute('normal') as THREE.BufferAttribute;
    const count = pos.count;
    const { r, g: cg, b } = parts[i];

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
    }

    offset += count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.computeBoundingSphere();
  return merged;
}

export function createCellGeometries(): THREE.BufferGeometry[] {
  const geoms = new Array<THREE.BufferGeometry>(CELL_KIND_COUNT);

  // Pillar: sturdy structural column with base/crown trim
  geoms[CellKind.Pillar] = mergeColoredParts([
    makeBox(3.04, 2.72, 3.04, 0, 0, 0, 0xffffff),
    makeBox(3.1, 0.16, 3.1, 0, 1.42, 0, 0xdbe3ee),
    makeBox(3.1, 0.16, 3.1, 0, -1.42, 0, 0xdbe3ee),
  ]);

  // Wall: modular facade panel with subtle upper/lower bands & recessed window frames
  geoms[CellKind.Wall] = mergeColoredParts([
    makeBox(3.0, 2.52, 3.0, 0, 0, 0, 0xffffff),
    makeBox(3.04, 0.24, 3.04, 0, 1.38, 0, 0xcbd5e1),
    makeBox(3.04, 0.24, 3.04, 0, -1.38, 0, 0xcbd5e1),
    makeBox(1.5, 1.3, 3.06, 0, 0.08, 0, 0x334155),
    makeBox(3.06, 1.3, 1.5, 0, 0.08, 0, 0x334155),
  ]);

  // Glass: inset glossy window pane with crisp dark mullion caps
  geoms[CellKind.Glass] = mergeColoredParts([
    makeBox(2.92, 2.76, 2.92, 0, 0, 0, 0xffffff),
    makeBox(3.0, 0.18, 3.0, 0, 1.41, 0, 0x334155),
    makeBox(3.0, 0.18, 3.0, 0, -1.41, 0, 0x334155),
  ]);

  // Roof: slab with overhanging parapet lip
  geoms[CellKind.Roof] = mergeColoredParts([
    makeBox(3.08, 0.44, 3.08, 0, -0.04, 0, 0xffffff),
    makeBox(2.74, 0.16, 2.74, 0, 0.2, 0, 0xb8c4d4),
  ]);

  // AcUnit: rooftop HVAC box + dark top fan grill
  geoms[CellKind.AcUnit] = mergeColoredParts([
    makeBox(1.55, 0.95, 1.55, 0, -0.06, 0, 0xdce4ef),
    makeCylinder(0.45, 0.45, 0.14, 10, 0, 0.48, 0, 0x334155),
  ]);

  // WaterTower: steel stilts + cylindrical cedar tank + cone roof
  geoms[CellKind.WaterTower] = mergeColoredParts([
    makeBox(0.18, 1.1, 0.18, -0.58, -0.8, -0.58, 0x334155),
    makeBox(0.18, 1.1, 0.18, 0.58, -0.8, -0.58, 0x334155),
    makeBox(0.18, 1.1, 0.18, -0.58, -0.8, 0.58, 0x334155),
    makeBox(0.18, 1.1, 0.18, 0.58, -0.8, 0.58, 0x334155),
    makeCylinder(0.86, 0.86, 1.2, 12, 0, 0.28, 0, 0xd97706),
    makeCylinder(0.08, 0.96, 0.55, 12, 0, 1.15, 0, 0x475569),
  ]);

  // Billboard: dark backing frame + bright neon sign face
  geoms[CellKind.Billboard] = mergeColoredParts([
    makeBox(2.9, 2.1, 0.24, 0, 0, -0.08, 0x1e293b),
    makeBox(2.65, 1.82, 0.14, 0, 0, 0.08, 0xffffff),
  ]);

  // Car: boxy stylized sedan (2.1W x 1.35H x 4.0L centered around y=0)
  geoms[CellKind.Car] = mergeColoredParts([
    // Lower chassis
    makeBox(2.05, 0.62, 3.92, 0, -0.1, 0, 0xffffff),
    // Cabin top
    makeBox(1.72, 0.52, 2.05, 0, 0.44, -0.12, 0xf1f5f9),
    // Dark windshield / side windows band
    makeBox(1.76, 0.36, 1.75, 0, 0.43, -0.12, 0x263447),
    // Headlights
    makeBox(0.42, 0.18, 0.1, -0.62, -0.05, 1.97, 0xfef08a),
    makeBox(0.42, 0.18, 0.1, 0.62, -0.05, 1.97, 0xfef08a),
    // Taillights
    makeBox(0.44, 0.16, 0.1, -0.62, -0.05, -1.97, 0xf43f5e),
    makeBox(0.44, 0.16, 0.1, 0.62, -0.05, -1.97, 0xf43f5e),
    // 4 wheels
    makeBox(0.28, 0.56, 0.68, -0.98, -0.4, 1.18, 0x181c24),
    makeBox(0.28, 0.56, 0.68, 0.98, -0.4, 1.18, 0x181c24),
    makeBox(0.28, 0.56, 0.68, -0.98, -0.4, -1.18, 0x181c24),
    makeBox(0.28, 0.56, 0.68, 0.98, -0.4, -1.18, 0x181c24),
  ]);

  // Lamppost: tall dark pole + arm + glowing warm lantern
  geoms[CellKind.Lamppost] = mergeColoredParts([
    makeCylinder(0.1, 0.14, 4.4, 8, 0, -0.1, 0, 0x1e293b),
    makeBox(0.16, 0.14, 1.1, 0, 2.05, 0.45, 0x1e293b),
    makeBox(0.42, 0.22, 0.52, 0, 1.92, 0.85, 0xfef08a),
  ]);

  // Hydrant: bright red fire hydrant with silver nozzles
  geoms[CellKind.Hydrant] = mergeColoredParts([
    makeCylinder(0.24, 0.28, 0.72, 8, 0, -0.1, 0, 0xef4444),
    makeCylinder(0.14, 0.26, 0.22, 8, 0, 0.35, 0, 0xef4444),
    makeBox(0.66, 0.16, 0.16, 0, 0.06, 0, 0xe2e8f0),
  ]);

  // Bench: wooden slat seat & backrest + dark metal legs
  geoms[CellKind.Bench] = mergeColoredParts([
    makeBox(2.0, 0.12, 0.7, 0, -0.08, 0, 0xf59e0b),
    makeBox(2.0, 0.42, 0.12, 0, 0.18, -0.32, 0xd97706),
    makeBox(0.14, 0.35, 0.65, -0.78, -0.28, 0, 0x1e293b),
    makeBox(0.14, 0.35, 0.65, 0.78, -0.28, 0, 0x1e293b),
  ]);

  // Tree: warm brown trunk + two tiered vibrant green canopies
  geoms[CellKind.Tree] = mergeColoredParts([
    makeCylinder(0.22, 0.32, 1.9, 7, 0, -1.15, 0, 0x7c4a27),
    makeCylinder(0.55, 1.15, 1.45, 7, 0, 0.18, 0, 0x16a34a),
    makeCylinder(0.12, 0.88, 1.35, 7, 0, 1.25, 0, 0x4ade80),
  ]);

  // Generator: hazard-red high-voltage transformer box with yellow/cyan core
  geoms[CellKind.Generator] = mergeColoredParts([
    makeBox(1.42, 1.22, 1.42, 0, -0.1, 0, 0xff3b30),
    makeBox(1.48, 0.22, 1.48, 0, -0.61, 0, 0x1e293b),
    makeBox(1.46, 0.2, 1.46, 0, 0.52, 0, 0xfacc15),
    makeCylinder(0.28, 0.32, 0.36, 8, 0, 0.66, 0, 0x38f9ff),
  ]);

  // Ensure exact property typing
  void (0 as CellKindValue);
  return geoms;
}

export function createDebrisGeometries(): {
  solidChunk: THREE.BufferGeometry;
  glassShard: THREE.BufferGeometry;
  carBody: THREE.BufferGeometry;
} {
  const solidChunk = new THREE.BoxGeometry(0.68, 0.54, 0.74);
  const glassShard = new THREE.BoxGeometry(0.72, 0.09, 0.56);
  const carBody = mergeColoredParts([
    makeBox(2.05, 0.62, 3.92, 0, -0.1, 0, 0xffffff),
    makeBox(1.72, 0.52, 2.05, 0, 0.44, -0.12, 0xf1f5f9),
    makeBox(1.76, 0.36, 1.75, 0, 0.43, -0.12, 0x263447),
    makeBox(0.28, 0.56, 0.68, -0.98, -0.4, 1.18, 0x181c24),
    makeBox(0.28, 0.56, 0.68, 0.98, -0.4, 1.18, 0x181c24),
    makeBox(0.28, 0.56, 0.68, -0.98, -0.4, -1.18, 0x181c24),
    makeBox(0.28, 0.56, 0.68, 0.98, -0.4, -1.18, 0x181c24),
  ]);

  return { solidChunk, glassShard, carBody };
}
