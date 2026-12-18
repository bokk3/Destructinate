import * as THREE from 'three';
import { CELL_KIND_COUNT, CellKind, type CellKindValue } from '../sim/CityTypes';

interface ColoredPart {
  geom: THREE.BufferGeometry;
  r: number;
  g: number;
  b: number;
  pinUv?: [number, number];
}

function makePart(
  geom: THREE.BufferGeometry,
  tx: number,
  ty: number,
  tz: number,
  hex: number,
  pinUv?: [number, number]
): ColoredPart {
  if (tx !== 0 || ty !== 0 || tz !== 0) {
    geom.translate(tx, ty, tz);
  }
  const c = new THREE.Color(hex);
  return { geom, r: c.r, g: c.g, b: c.b, pinUv };
}

function makeBox(
  w: number,
  h: number,
  d: number,
  tx: number,
  ty: number,
  tz: number,
  hex: number,
  pinUv?: [number, number]
): ColoredPart {
  return makePart(new THREE.BoxGeometry(w, h, d), tx, ty, tz, hex, pinUv);
}

function makeCylinder(
  rTop: number,
  rBot: number,
  h: number,
  radialSegs: number,
  tx: number,
  ty: number,
  tz: number,
  hex: number,
  pinUv?: [number, number]
): ColoredPart {
  return makePart(new THREE.CylinderGeometry(rTop, rBot, h, radialSegs), tx, ty, tz, hex, pinUv);
}

function makeWheel(
  radius: number,
  width: number,
  tx: number,
  ty: number,
  tz: number,
  hex: number
): ColoredPart {
  const geom = new THREE.CylinderGeometry(radius, radius, width, 12);
  geom.rotateZ(Math.PI * 0.5);
  return makePart(geom, tx, ty, tz, hex);
}

function makeIcosahedron(
  radius: number,
  detail: number,
  tx: number,
  ty: number,
  tz: number,
  hex: number,
  sx = 1,
  sy = 1,
  sz = 1
): ColoredPart {
  const geom = new THREE.IcosahedronGeometry(radius, detail);
  if (sx !== 1 || sy !== 1 || sz !== 1) {
    geom.scale(sx, sy, sz);
  }
  return makePart(geom, tx, ty, tz, hex);
}

function mergeColoredParts(parts: ColoredPart[]): THREE.BufferGeometry {
  const nonIndexed: THREE.BufferGeometry[] = [];
  let totalVerts = 0;

  for (let i = 0; i < parts.length; i++) {
    const raw = parts[i].geom;
    const g = raw.index ? raw.toNonIndexed() : raw;
    if (g !== raw) raw.dispose();
    if (!g.getAttribute('normal')) {
      g.computeVertexNormals();
    }
    const pos = g.getAttribute('position');
    totalVerts += pos.count;
    nonIndexed.push(g);
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);

  let offset = 0;
  for (let i = 0; i < nonIndexed.length; i++) {
    const g = nonIndexed[i];
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const norm = g.getAttribute('normal') as THREE.BufferAttribute;
    const uvAttr = g.getAttribute('uv') as THREE.BufferAttribute | undefined;
    const count = pos.count;
    const { r, g: cg, b, pinUv } = parts[i];

    for (let v = 0; v < count; v++) {
      const idx3 = (offset + v) * 3;
      positions[idx3] = pos.getX(v);
      positions[idx3 + 1] = pos.getY(v);
      positions[idx3 + 2] = pos.getZ(v);

      normals[idx3] = norm.getX(v);
      normals[idx3 + 1] = norm.getY(v);
      normals[idx3 + 2] = norm.getZ(v);

      colors[idx3] = r;
      colors[idx3 + 1] = cg;
      colors[idx3 + 2] = b;

      const idx2 = (offset + v) * 2;
      if (pinUv) {
        uvs[idx2] = pinUv[0];
        uvs[idx2 + 1] = pinUv[1];
      } else if (uvAttr) {
        uvs[idx2] = uvAttr.getX(v);
        uvs[idx2 + 1] = uvAttr.getY(v);
      } else {
        uvs[idx2] = 0.5;
        uvs[idx2 + 1] = 0.5;
      }
    }

    offset += count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  merged.computeBoundingSphere();
  return merged;
}

function buildSculptedCarParts(includeLights: boolean): ColoredPart[] {
  // Sleek comic-arcade sports sedan / coupe (2.1W x 1.38H x 4.08L)
  const cabinGeom = new THREE.BoxGeometry(1.72, 0.48, 2.05);
  const cabinPos = cabinGeom.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < cabinPos.count; i++) {
    if (cabinPos.getY(i) > 0) {
      // Taper roof & slope windshield/rear glass
      cabinPos.setX(i, cabinPos.getX(i) * 0.86);
      const pz = cabinPos.getZ(i);
      cabinPos.setZ(i, pz > 0 ? pz * 0.72 - 0.1 : pz * 0.82 - 0.05);
    }
  }
  cabinGeom.computeVertexNormals();

  const glassGeom = new THREE.BoxGeometry(1.75, 0.34, 1.76);
  const glassPos = glassGeom.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < glassPos.count; i++) {
    if (glassPos.getY(i) > 0) {
      glassPos.setX(i, glassPos.getX(i) * 0.87);
      const pz = glassPos.getZ(i);
      glassPos.setZ(i, pz > 0 ? pz * 0.72 - 0.08 : pz * 0.82 - 0.04);
    }
  }
  glassGeom.computeVertexNormals();

  const parts: ColoredPart[] = [
    // Main sculpted lower body (tinted by instanceColor)
    makeBox(2.04, 0.54, 4.02, 0, -0.1, 0, 0xffffff),
    // Front & rear dark bumper splitters
    makeBox(2.08, 0.18, 0.36, 0, -0.28, 1.92, 0x1e293b),
    makeBox(2.08, 0.2, 0.34, 0, -0.27, -1.92, 0x1e293b),
    // Sloped cabin roof & dark tinted wraparound windows
    makePart(cabinGeom, 0, 0.4, -0.12, 0xffffff),
    makePart(glassGeom, 0, 0.39, -0.12, 0x17253b),
    // Sport rear wing spoiler
    makeBox(1.86, 0.07, 0.3, 0, 0.28, -1.84, 0x1e293b),
    makeBox(0.1, 0.16, 0.22, -0.68, 0.18, -1.82, 0x1e293b),
    makeBox(0.1, 0.16, 0.22, 0.68, 0.18, -1.82, 0x1e293b),
    // 4 Round Tires + Bright Alloy Wheel Hubs
    makeWheel(0.33, 0.26, -0.98, -0.35, 1.24, 0x141821),
    makeWheel(0.33, 0.26, 0.98, -0.35, 1.24, 0x141821),
    makeWheel(0.33, 0.26, -0.98, -0.35, -1.24, 0x141821),
    makeWheel(0.33, 0.26, 0.98, -0.35, -1.24, 0x141821),
    makeWheel(0.19, 0.28, -0.98, -0.35, 1.24, 0xe2e8f0),
    makeWheel(0.19, 0.28, 0.98, -0.35, 1.24, 0xe2e8f0),
    makeWheel(0.19, 0.28, -0.98, -0.35, -1.24, 0xe2e8f0),
    makeWheel(0.19, 0.28, 0.98, -0.35, -1.24, 0xe2e8f0),
  ];

  if (includeLights) {
    // Front grille + crisp glowing LED headlights + full-width crimson taillight bar
    parts.push(
      makeBox(0.88, 0.2, 0.08, 0, -0.14, 2.01, 0x0f172a),
      makeBox(0.46, 0.15, 0.09, -0.68, -0.02, 2.0, 0xfef08a),
      makeBox(0.46, 0.15, 0.09, 0.68, -0.02, 2.0, 0xfef08a),
      makeBox(1.84, 0.14, 0.09, 0, 0.0, -2.0, 0xff2a55)
    );
  }

  return parts;
}

export function createCellGeometries(): THREE.BufferGeometry[] {
  const geoms = new Array<THREE.BufferGeometry>(CELL_KIND_COUNT);

  // Pillar: fluted architectural column (textured via pillarMap) + 3D capital/plinth moldings
  geoms[CellKind.Pillar] = mergeColoredParts([
    makeBox(3.04, 2.74, 3.04, 0, 0, 0, 0xffffff),
    makeBox(3.14, 0.16, 3.14, 0, 1.42, 0, 0xe2e8f0, [0.03, 0.75]),
    makeBox(3.14, 0.16, 3.14, 0, -1.42, 0, 0xe2e8f0, [0.03, 0.75]),
  ]);

  // Wall: textured architectural facade (wallMap renders coursing + twin recessed lit windows)
  // plus real 3D overhanging cornice, base molding & 3D stone window-sill ledges
  geoms[CellKind.Wall] = mergeColoredParts([
    makeBox(3.0, 2.74, 3.0, 0, 0, 0, 0xffffff),
    makeBox(3.08, 0.16, 3.08, 0, 1.42, 0, 0xdbe3ee, [0.5, 0.88]),
    makeBox(3.08, 0.16, 3.08, 0, -1.42, 0, 0xdbe3ee, [0.5, 0.88]),
    makeBox(2.58, 0.09, 3.08, 0, -0.63, 0, 0xf8fafc, [0.5, 0.88]),
    makeBox(3.08, 0.09, 2.58, 0, -0.63, 0, 0xf8fafc, [0.5, 0.88]),
  ]);

  // Glass: 3x2 reflective curtain-wall window grid (glassMap) + crisp 3D dark spandrel mullions
  geoms[CellKind.Glass] = mergeColoredParts([
    makeBox(2.94, 2.78, 2.94, 0, 0, 0, 0xffffff),
    makeBox(3.04, 0.15, 3.04, 0, 1.42, 0, 0xcbd5e1, [0.5, 0.985]),
    makeBox(3.04, 0.15, 3.04, 0, -1.42, 0, 0xcbd5e1, [0.5, 0.985]),
  ]);

  // Roof: architectural roof deck slab with raised coping parapet lip
  geoms[CellKind.Roof] = mergeColoredParts([
    makeBox(3.08, 0.42, 3.08, 0, -0.05, 0, 0xffffff),
    makeBox(3.12, 0.14, 3.12, 0, 0.2, 0, 0xdbe3ee),
    makeBox(2.68, 0.16, 2.68, 0, 0.22, 0, 0x94a3b8),
  ]);

  // AcUnit: industrial rooftop HVAC unit with louvered side vents & raised fan shroud
  geoms[CellKind.AcUnit] = mergeColoredParts([
    makeBox(1.6, 0.94, 1.6, 0, -0.06, 0, 0xe2e8f0),
    makeBox(1.66, 0.12, 1.66, 0, -0.49, 0, 0x475569),
    makeBox(1.25, 0.48, 1.64, 0, -0.04, 0, 0x64748b),
    makeCylinder(0.52, 0.56, 0.18, 12, 0, 0.49, 0, 0x334155),
    makeCylinder(0.42, 0.42, 0.2, 12, 0, 0.51, 0, 0x0f172a),
  ]);

  // WaterTower: steel trestle legs + cross-tie + banded cedar tank + conical metal roof + finial
  geoms[CellKind.WaterTower] = mergeColoredParts([
    makeBox(0.18, 1.15, 0.18, -0.58, -0.8, -0.58, 0x334155),
    makeBox(0.18, 1.15, 0.18, 0.58, -0.8, -0.58, 0x334155),
    makeBox(0.18, 1.15, 0.18, -0.58, -0.8, 0.58, 0x334155),
    makeBox(0.18, 1.15, 0.18, 0.58, -0.8, 0.58, 0x334155),
    makeBox(1.36, 0.1, 1.36, 0, -0.35, 0, 0x475569),
    makeCylinder(0.88, 0.88, 1.24, 14, 0, 0.3, 0, 0xd97706),
    makeCylinder(0.91, 0.91, 0.08, 14, 0, 0.02, 0, 0x1e293b),
    makeCylinder(0.91, 0.91, 0.08, 14, 0, 0.56, 0, 0x1e293b),
    makeCylinder(0.05, 0.98, 0.58, 14, 0, 1.2, 0, 0x475569),
    makeCylinder(0.03, 0.05, 0.36, 8, 0, 1.62, 0, 0x94a3b8),
  ]);

  // Billboard: steel truss frame + dual illuminated cyber-neon display faces (billboardMap)
  geoms[CellKind.Billboard] = mergeColoredParts([
    makeBox(2.96, 2.14, 0.2, 0, 0.04, 0, 0x1e293b, [0.5, 0.5]),
    makeBox(0.16, 0.55, 0.22, -1.05, -1.18, 0, 0x334155, [0.5, 0.5]),
    makeBox(0.16, 0.55, 0.22, 1.05, -1.18, 0, 0x334155, [0.5, 0.5]),
    makeBox(2.74, 1.88, 0.28, 0, 0.04, 0, 0xffffff),
  ]);

  // Car: sculpted arcade sports sedan
  geoms[CellKind.Car] = mergeColoredParts(buildSculptedCarParts(true));

  // Lamppost: octagonal cast base + tapered pole + cantilevered arm + warm glowing street lantern
  geoms[CellKind.Lamppost] = mergeColoredParts([
    makeCylinder(0.19, 0.25, 0.65, 8, 0, -1.96, 0, 0x1e293b),
    makeCylinder(0.085, 0.145, 4.1, 8, 0, 0.1, 0, 0x334155),
    makeBox(0.13, 0.12, 1.22, 0, 2.1, 0.52, 0x334155),
    makeBox(0.46, 0.12, 0.62, 0, 2.04, 0.96, 0x1e293b),
    makeBox(0.38, 0.16, 0.52, 0, 1.92, 0.96, 0xfef08a),
  ]);

  // Hydrant: classic crimson city fire hydrant with silver hose caps & top nut
  geoms[CellKind.Hydrant] = mergeColoredParts([
    makeCylinder(0.28, 0.32, 0.14, 10, 0, -0.41, 0, 0xb91c1c),
    makeCylinder(0.23, 0.26, 0.66, 10, 0, -0.04, 0, 0xef4444),
    makeCylinder(0.25, 0.25, 0.1, 10, 0, 0.24, 0, 0xdc2626),
    makeIcosahedron(0.23, 1, 0, 0.32, 0, 0xef4444, 1, 0.75, 1),
    makeCylinder(0.07, 0.09, 0.14, 6, 0, 0.48, 0, 0xf8fafc),
    makeBox(0.68, 0.16, 0.16, 0, 0.08, 0, 0xe2e8f0),
    makeCylinder(0.11, 0.11, 0.16, 8, 0, 0.06, 0.24, 0xe2e8f0),
  ]);

  // Bench: individual warm cedar slats + dark cast-iron side frames
  geoms[CellKind.Bench] = mergeColoredParts([
    makeBox(2.04, 0.08, 0.2, 0, -0.06, 0.22, 0xf59e0b),
    makeBox(2.04, 0.08, 0.2, 0, -0.06, 0.0, 0xd97706),
    makeBox(2.04, 0.08, 0.2, 0, -0.06, -0.22, 0xf59e0b),
    makeBox(2.04, 0.18, 0.08, 0, 0.14, -0.32, 0xd97706),
    makeBox(2.04, 0.18, 0.08, 0, 0.35, -0.34, 0xf59e0b),
    makeBox(0.12, 0.42, 0.68, -0.82, -0.24, -0.02, 0x1e293b),
    makeBox(0.12, 0.42, 0.68, 0.82, -0.24, -0.02, 0x1e293b),
    makeBox(0.12, 0.52, 0.1, -0.82, 0.16, -0.32, 0x1e293b),
    makeBox(0.12, 0.52, 0.1, 0.82, 0.16, -0.32, 0x1e293b),
  ]);

  // Tree: tapered organic bark trunk + 3 lush multi-tone low-poly foliage spheres
  geoms[CellKind.Tree] = mergeColoredParts([
    makeCylinder(0.18, 0.33, 2.05, 8, 0, -1.08, 0, 0x7c4a27),
    makeIcosahedron(1.08, 1, 0, 0.32, 0, 0x16a34a, 1.08, 0.92, 1.08),
    makeIcosahedron(0.82, 1, -0.44, 0.85, 0.32, 0x22c55e, 1, 0.95, 1),
    makeIcosahedron(0.84, 1, 0.38, 1.18, -0.22, 0x4ade80, 0.98, 1.02, 0.98),
  ]);

  // Generator: high-voltage hazard transformer with cooling ribs & twin glowing cyan plasma coils
  geoms[CellKind.Generator] = mergeColoredParts([
    makeBox(1.52, 0.2, 1.52, 0, -0.62, 0, 0x1e293b),
    makeBox(1.4, 1.16, 1.4, 0, -0.04, 0, 0xff3b30),
    makeBox(1.48, 0.75, 1.05, 0, -0.06, 0, 0x334155),
    makeBox(1.46, 0.18, 1.46, 0, 0.48, 0, 0xfacc15),
    makeCylinder(0.2, 0.24, 0.36, 10, -0.34, 0.72, 0, 0x38f9ff),
    makeCylinder(0.2, 0.24, 0.36, 10, 0.34, 0.72, 0, 0x38f9ff),
  ]);

  void (0 as CellKindValue);
  return geoms;
}

function createAngularRubbleGeometry(): THREE.BufferGeometry {
  // Irregular fractured concrete/stone polyhedron with crisp flat-shaded facets
  const base = new THREE.IcosahedronGeometry(0.5, 0);
  const pos = base.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    // Deterministic asymmetric fracture perturbation based on vertex normal direction
    const hash = Math.sin(x * 19.3 + y * 31.7 + z * 47.1);
    const scale = 0.82 + hash * 0.26;
    pos.setXYZ(i, x * scale * 1.12, y * scale * 0.84, z * scale * 1.05);
  }
  const nonIdx = base.index ? base.toNonIndexed() : base;
  if (nonIdx !== base) base.dispose();
  nonIdx.computeVertexNormals();
  nonIdx.computeBoundingSphere();
  return nonIdx;
}

function createCrystalGlassShardGeometry(): THREE.BufferGeometry {
  // Sharp jagged triangular glass splinter
  const cone = new THREE.ConeGeometry(0.42, 0.92, 3);
  cone.scale(1.0, 1.0, 0.18);
  cone.rotateX(0.35);
  const nonIdx = cone.index ? cone.toNonIndexed() : cone;
  if (nonIdx !== cone) cone.dispose();
  nonIdx.computeVertexNormals();
  nonIdx.computeBoundingSphere();
  return nonIdx;
}

export function createDebrisGeometries(): {
  solidChunk: THREE.BufferGeometry;
  glassShard: THREE.BufferGeometry;
  carBody: THREE.BufferGeometry;
} {
  const solidChunk = createAngularRubbleGeometry();
  const glassShard = createCrystalGlassShardGeometry();
  const carBody = mergeColoredParts(buildSculptedCarParts(true));

  return { solidChunk, glassShard, carBody };
}
