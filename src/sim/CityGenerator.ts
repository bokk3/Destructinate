import {
  BLOCK_PITCH,
  CELL_SIZE,
  CITY_GRID_RADIUS,
  MACRO_CELL_SIZE,
  SIDEWALK_HEIGHT,
  SIDEWALK_SIZE,
} from '../shared/constants';
import {
  CellKind,
  type BlockCellRange,
  type BuildingArchetype,
  type BuildingBlueprint,
  type CellBlueprint,
  type CellKindValue,
  type GeneratedCityData,
  type RoadMarking,
  type SidewalkSlab,
} from './CityTypes';
import { getDistrictForBlock, type DistrictInfo } from './DistrictBiomes';
import { Mulberry32, hashGridSeed } from './prng';

const GLASS_PALETTE = [0x38bdf8, 0x22d3ee, 0x0ea5e9, 0x67e8f9];
const TOWER_FRAME_PALETTE = [0xf8fafc, 0xe2e8f0, 0xcbd5e1, 0x94a3b8];
const APT_WALL_PALETTE = [0xff6b4a, 0xffb830, 0x16c2b3, 0xf4ede2, 0xe056fd, 0xfb7185];
const NEON_BILLBOARD_PALETTE = [0xff2e93, 0x00f5d4, 0xfee440, 0x38bdf8, 0xff6b35];
const CAR_PALETTE = [0xffbe0b, 0xff4d4d, 0x00bbf9, 0x06d6a0, 0xf8fafc, 0x9b5de5];

function makeCell(
  kind: CellKindValue,
  buildingId: number,
  floor: number,
  localX: number,
  localZ: number,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  rotY: number,
  colorHex: number,
  maxHp: number,
  xpValue: number
): CellBlueprint {
  return {
    kind,
    buildingId,
    floor,
    localX,
    localZ,
    cx,
    cy,
    cz,
    hx,
    hy,
    hz,
    rotY,
    colorHex,
    maxHp,
    xpValue,
  };
}

function addCrosswalkAndRoadMarkings(
  markings: RoadMarking[],
  minGx: number,
  maxGx: number,
  minGz: number,
  maxGz: number
): void {
  const roadColor = 0xf8fafc;
  const centerDashColor = 0xfacc15;
  const maxRoadX = maxGx - 1;
  const maxRoadZ = maxGz - 1;

  // Crosswalks at avenue intersections between blocks
  for (let gx = minGx; gx <= maxRoadX; gx++) {
    const roadX = gx * BLOCK_PITCH + BLOCK_PITCH * 0.5;
    for (let gz = minGz; gz <= maxGz; gz++) {
      const blockZ = gz * BLOCK_PITCH;
      const edgeNorth = blockZ - SIDEWALK_SIZE * 0.5 - 1.4;
      const edgeSouth = blockZ + SIDEWALK_SIZE * 0.5 + 1.4;

      for (let s = -2; s <= 2; s++) {
        markings.push({
          x: roadX + s * 1.5,
          z: edgeNorth,
          width: 0.75,
          depth: 2.3,
          colorHex: roadColor,
        });
        markings.push({
          x: roadX + s * 1.5,
          z: edgeSouth,
          width: 0.75,
          depth: 2.3,
          colorHex: roadColor,
        });
      }
    }
  }

  for (let gz = minGz; gz <= maxRoadZ; gz++) {
    const roadZ = gz * BLOCK_PITCH + BLOCK_PITCH * 0.5;
    for (let gx = minGx; gx <= maxGx; gx++) {
      const blockX = gx * BLOCK_PITCH;
      const edgeWest = blockX - SIDEWALK_SIZE * 0.5 - 1.4;
      const edgeEast = blockX + SIDEWALK_SIZE * 0.5 + 1.4;

      for (let s = -2; s <= 2; s++) {
        markings.push({
          x: edgeWest,
          z: roadZ + s * 1.5,
          width: 2.3,
          depth: 0.75,
          colorHex: roadColor,
        });
        markings.push({
          x: edgeEast,
          z: roadZ + s * 1.5,
          width: 2.3,
          depth: 0.75,
          colorHex: roadColor,
        });
      }
    }
  }

  // Yellow dashed lane dividers along avenues
  for (let gx = minGx; gx <= maxRoadX; gx++) {
    const roadX = gx * BLOCK_PITCH + BLOCK_PITCH * 0.5;
    for (let gz = minGz; gz <= maxGz; gz++) {
      const baseZ = gz * BLOCK_PITCH;
      for (let d = -2; d <= 2; d++) {
        markings.push({
          x: roadX,
          z: baseZ + d * 4.8,
          width: 0.34,
          depth: 2.4,
          colorHex: centerDashColor,
        });
      }
    }
  }

  for (let gz = minGz; gz <= maxRoadZ; gz++) {
    const roadZ = gz * BLOCK_PITCH + BLOCK_PITCH * 0.5;
    for (let gx = minGx; gx <= maxGx; gx++) {
      const baseX = gx * BLOCK_PITCH;
      for (let d = -2; d <= 2; d++) {
        markings.push({
          x: baseX + d * 4.8,
          z: roadZ,
          width: 2.4,
          depth: 0.34,
          colorHex: centerDashColor,
        });
      }
    }
  }
}

function buildHeroPlaza(
  sidewalks: SidewalkSlab[],
  cells: CellBlueprint[],
  rng: Mulberry32
): void {
  // Base raised plaza + colorful sunset/teal inlay rings
  sidewalks.push({
    x: 0,
    z: 0,
    width: SIDEWALK_SIZE,
    depth: SIDEWALK_SIZE,
    height: SIDEWALK_HEIGHT,
    colorHex: 0x334155,
  });
  sidewalks.push({
    x: 0,
    z: 0,
    width: 17,
    depth: 17,
    height: SIDEWALK_HEIGHT + 0.03,
    colorHex: 0x16a39a,
  });
  sidewalks.push({
    x: 0,
    z: 0,
    width: 9,
    depth: 9,
    height: SIDEWALK_HEIGHT + 0.05,
    colorHex: 0xffb703,
  });

  const cornerOffset = 10.6;
  const corners: [number, number][] = [
    [-cornerOffset, -cornerOffset],
    [cornerOffset, -cornerOffset],
    [-cornerOffset, cornerOffset],
    [cornerOffset, cornerOffset],
  ];

  for (let i = 0; i < corners.length; i++) {
    const [cx, cz] = corners[i];
    cells.push(
      makeCell(
        CellKind.Lamppost,
        -1,
        0,
        0,
        0,
        cx,
        SIDEWALK_HEIGHT + 2.3,
        cz,
        0.45,
        2.3,
        0.45,
        i * (Math.PI * 0.5),
        0xfde047,
        1,
        40
      )
    );
    cells.push(
      makeCell(
        CellKind.Billboard,
        -1,
        0,
        0,
        0,
        cx * 0.68,
        SIDEWALK_HEIGHT + 1.5,
        cz * 0.68,
        1.4,
        1.1,
        0.35,
        Math.atan2(-cx, -cz),
        NEON_BILLBOARD_PALETTE[i % NEON_BILLBOARD_PALETTE.length],
        1,
        75
      )
    );
  }

  // Plaza benches & trees along cardinal edges (clear spawn at 0,0)
  const benchOffsets: [number, number, number][] = [
    [0, -9.8, 0],
    [0, 9.8, Math.PI],
    [-9.8, 0, Math.PI * 0.5],
    [9.8, 0, -Math.PI * 0.5],
  ];
  for (let i = 0; i < benchOffsets.length; i++) {
    const [bx, bz, ry] = benchOffsets[i];
    cells.push(
      makeCell(
        CellKind.Bench,
        -1,
        0,
        0,
        0,
        bx,
        SIDEWALK_HEIGHT + 0.45,
        bz,
        1.05,
        0.45,
        0.45,
        ry,
        0xf59e0b,
        1,
        30
      )
    );
  }

  const treeSpots: [number, number][] = [
    [-5.5, -10.8],
    [5.5, -10.8],
    [-5.5, 10.8],
    [5.5, 10.8],
    [-10.8, -5.5],
    [-10.8, 5.5],
    [10.8, -5.5],
    [10.8, 5.5],
  ];
  for (let i = 0; i < treeSpots.length; i++) {
    const [tx, tz] = treeSpots[i];
    cells.push(
      makeCell(
        CellKind.Tree,
        -1,
        0,
        0,
        0,
        tx,
        SIDEWALK_HEIGHT + 2.1,
        tz,
        0.85,
        2.1,
        0.85,
        rng.nextRange(0, 6.28),
        0x22c55e,
        1,
        35
      )
    );
  }

  // Two starter hydrants & four colorful parked cars around the plaza curb for instant carnage
  cells.push(
    makeCell(
      CellKind.Hydrant,
      -1,
      0,
      0,
      0,
      -11.8,
      SIDEWALK_HEIGHT + 0.48,
      0,
      0.32,
      0.48,
      0.32,
      0,
      0xef4444,
      1,
      50
    )
  );
  cells.push(
    makeCell(
      CellKind.Hydrant,
      -1,
      0,
      0,
      0,
      11.8,
      SIDEWALK_HEIGHT + 0.48,
      0,
      0.32,
      0.48,
      0.32,
      0,
      0xef4444,
      1,
      50
    )
  );
  cells.push(
    makeCell(
      CellKind.Car,
      -1,
      0,
      0,
      0,
      -14.9,
      0.68,
      -4.5,
      1.05,
      0.68,
      2.0,
      0,
      0xff4d4d,
      1,
      120
    )
  );
  cells.push(
    makeCell(
      CellKind.Car,
      -1,
      0,
      0,
      0,
      14.9,
      0.68,
      4.5,
      1.05,
      0.68,
      2.0,
      Math.PI,
      0xffbe0b,
      1,
      120
    )
  );
  cells.push(
    makeCell(
      CellKind.Car,
      -1,
      0,
      0,
      0,
      4.5,
      0.68,
      -14.9,
      2.0,
      0.68,
      1.05,
      Math.PI * 0.5,
      0x00bbf9,
      1,
      120
    )
  );
  cells.push(
    makeCell(
      CellKind.Car,
      -1,
      0,
      0,
      0,
      -4.5,
      0.68,
      14.9,
      2.0,
      0.68,
      1.05,
      -Math.PI * 0.5,
      0x06d6a0,
      1,
      120
    )
  );
}

function buildModularBuilding(
  buildingId: number,
  archetype: BuildingArchetype,
  centerX: number,
  centerZ: number,
  gridW: number,
  gridD: number,
  floors: number,
  rng: Mulberry32,
  buildings: BuildingBlueprint[],
  cells: CellBlueprint[]
): void {
  const subW = gridW * 2;
  const subD = gridD * 2;
  const subFloors = floors * 2;
  const halfSub = CELL_SIZE * 0.5;
  const subOriginX = centerX - (subW * CELL_SIZE) * 0.5 + halfSub;
  const subOriginZ = centerZ - (subD * CELL_SIZE) * 0.5 + halfSub;
  void MACRO_CELL_SIZE;

  buildings.push({
    id: buildingId,
    archetype,
    maxFloors: subFloors,
    originX: subOriginX,
    originZ: subOriginZ,
    gridW: subW,
    gridD: subD,
  });

  const frameColor = TOWER_FRAME_PALETTE[rng.nextInt(0, TOWER_FRAME_PALETTE.length - 1)];
  const glassColor = GLASS_PALETTE[rng.nextInt(0, GLASS_PALETTE.length - 1)];
  const wallColor = APT_WALL_PALETTE[rng.nextInt(0, APT_WALL_PALETTE.length - 1)];
  const accentColor = APT_WALL_PALETTE[rng.nextInt(0, APT_WALL_PALETTE.length - 1)];
  const neonColor = NEON_BILLBOARD_PALETTE[rng.nextInt(0, NEON_BILLBOARD_PALETTE.length - 1)];

  // Track footprint bounds per macro 3m floor (terraced apartments step inward)
  let minX = 0;
  let maxX = gridW - 1;
  let minZ = 0;
  let maxZ = gridD - 1;

  for (let f = 0; f < floors; f++) {
    const prevMinX = minX;
    const prevMaxX = maxX;
    const prevMinZ = minZ;
    const prevMaxZ = maxZ;

    if (archetype === 'terraced_apt' && f > 1 && f % 3 === 0) {
      if (maxX - minX >= 3) {
        if (rng.next() < 0.5) minX += 1;
        else maxX -= 1;
      }
      if (maxZ - minZ >= 3 && rng.next() < 0.65) {
        if (rng.next() < 0.5) minZ += 1;
        else maxZ -= 1;
      }
    }

    // If this macro floor stepped inward, cap exposed lower terrace blocks with 2x2 Roof sub-slabs
    if (f > 0 && (minX !== prevMinX || maxX !== prevMaxX || minZ !== prevMinZ || maxZ !== prevMaxZ)) {
      const subF = f * 2;
      const terraceSlabY = SIDEWALK_HEIGHT + subF * CELL_SIZE + 0.22;
      for (let lx = prevMinX; lx <= prevMaxX; lx++) {
        for (let lz = prevMinZ; lz <= prevMaxZ; lz++) {
          const insideCurrent = lx >= minX && lx <= maxX && lz >= minZ && lz <= maxZ;
          const onPrevPerimeter =
            lx === prevMinX || lx === prevMaxX || lz === prevMinZ || lz === prevMaxZ;
          if (!insideCurrent && onPrevPerimeter) {
            for (let dx = 0; dx < 2; dx++) {
              for (let dz = 0; dz < 2; dz++) {
                const subLx = lx * 2 + dx;
                const subLz = lz * 2 + dz;
                cells.push(
                  makeCell(
                    CellKind.Roof,
                    buildingId,
                    subF,
                    subLx,
                    subLz,
                    subOriginX + subLx * CELL_SIZE,
                    terraceSlabY,
                    subOriginZ + subLz * CELL_SIZE,
                    halfSub,
                    0.22,
                    halfSub,
                    0,
                    frameColor,
                    2,
                    12
                  )
                );
              }
            }
          }
        }
      }
    }

    for (let lx = minX; lx <= maxX; lx++) {
      for (let lz = minZ; lz <= maxZ; lz++) {
        const isWest = lx === minX;
        const isEast = lx === maxX;
        const isNorth = lz === minZ;
        const isSouth = lz === maxZ;
        const isCorner = (isWest || isEast) && (isNorth || isSouth);
        const isPerimeter = isWest || isEast || isNorth || isSouth;

        // Interior structural core pillar on large towers
        const isInteriorCore =
          !isPerimeter &&
          gridW >= 5 &&
          gridD >= 5 &&
          lx === Math.floor(gridW * 0.5) &&
          lz === Math.floor(gridD * 0.5);

        if (!isPerimeter && !isInteriorCore) {
          continue;
        }

        let kind: CellKindValue;
        let colorHex: number;
        let hp: number;
        let xp: number;

        if (isCorner || isInteriorCore) {
          kind = CellKind.Pillar;
          colorHex = archetype === 'glass_tower' ? frameColor : wallColor;
          hp = 3;
          xp = 12;
        } else if (archetype === 'glass_tower') {
          const isSpandrelBand = f > 0 && f % 4 === 0;
          if (isSpandrelBand) {
            kind = CellKind.Wall;
            colorHex = frameColor;
            hp = 2;
            xp = 8;
          } else {
            kind = CellKind.Glass;
            colorHex = glassColor;
            hp = 1;
            xp = 6;
          }
        } else if (archetype === 'terraced_apt') {
          const isWindow = (lx + lz) % 2 === 0 || f === 0;
          if (isWindow) {
            kind = CellKind.Glass;
            colorHex = 0x38bdf8;
            hp = 1;
            xp = 6;
          } else {
            kind = CellKind.Wall;
            colorHex = f % 2 === 0 ? wallColor : accentColor;
            hp = 2;
            xp = 8;
          }
        } else {
          // neon_midrise
          if (f === 0 || (lx + lz) % 2 === 1) {
            kind = CellKind.Glass;
            colorHex = glassColor;
            hp = 1;
            xp = 6;
          } else {
            kind = CellKind.Wall;
            colorHex = wallColor;
            hp = 2;
            xp = 8;
          }
        }

        // Subdivide every 3m block into a 2x2x2 stack of 8 1.5m sub-cubes
        for (let dy = 0; dy < 2; dy++) {
          const subF = f * 2 + dy;
          const subCenterY = SIDEWALK_HEIGHT + subF * CELL_SIZE + halfSub;
          for (let dx = 0; dx < 2; dx++) {
            const subLx = lx * 2 + dx;
            const wx = subOriginX + subLx * CELL_SIZE;
            for (let dz = 0; dz < 2; dz++) {
              const subLz = lz * 2 + dz;
              const wz = subOriginZ + subLz * CELL_SIZE;
              cells.push(
                makeCell(
                  kind,
                  buildingId,
                  subF,
                  subLx,
                  subLz,
                  wx,
                  subCenterY,
                  wz,
                  halfSub,
                  halfSub,
                  halfSub,
                  0,
                  colorHex,
                  hp,
                  xp
                )
              );
            }
          }
        }
      }
    }
  }

  // Roof cap (2x2 sub-slabs per macro tile) & rooftop props (WaterTower, AcUnit, neon Billboard)
  const roofBaseY = SIDEWALK_HEIGHT + subFloors * CELL_SIZE;
  const roofSlabY = roofBaseY + 0.22;

  for (let lx = minX; lx <= maxX; lx++) {
    for (let lz = minZ; lz <= maxZ; lz++) {
      for (let dx = 0; dx < 2; dx++) {
        for (let dz = 0; dz < 2; dz++) {
          const subLx = lx * 2 + dx;
          const subLz = lz * 2 + dz;
          cells.push(
            makeCell(
              CellKind.Roof,
              buildingId,
              subFloors,
              subLx,
              subLz,
              subOriginX + subLx * CELL_SIZE,
              roofSlabY,
              subOriginZ + subLz * CELL_SIZE,
              halfSub,
              0.22,
              halfSub,
              0,
              frameColor,
              2,
              12
            )
          );
        }
      }
    }
  }

  const midSubX = Math.min(subW - 1, Math.floor((minX + maxX) * 0.5) * 2);
  const midSubZ = Math.min(subD - 1, Math.floor((minZ + maxZ) * 0.5) * 2);
  const roofTopY = roofBaseY + 0.44;
  const centerCrownX = subOriginX + (midSubX + 0.5) * CELL_SIZE;
  const centerCrownZ = subOriginZ + (midSubZ + 0.5) * CELL_SIZE;

  // Water tower on apartments/midrises, or sleek 2x2x2 skyscraper penthouse spire crown on tall towers
  if (archetype === 'glass_tower' && floors >= 7) {
    for (let dy = 0; dy < 2; dy++) {
      const subF = subFloors + 1 + dy;
      const py = roofTopY + halfSub + dy * CELL_SIZE;
      for (let dx = 0; dx < 2; dx++) {
        for (let dz = 0; dz < 2; dz++) {
          const sx = midSubX + dx;
          const sz = midSubZ + dz;
          cells.push(
            makeCell(
              CellKind.Pillar,
              buildingId,
              subF,
              sx,
              sz,
              subOriginX + sx * CELL_SIZE,
              py,
              subOriginZ + sz * CELL_SIZE,
              halfSub,
              halfSub,
              halfSub,
              0,
              frameColor,
              2,
              18
            )
          );
        }
      }
    }
    cells.push(
      makeCell(
        CellKind.Lamppost,
        buildingId,
        subFloors + 3,
        midSubX,
        midSubZ,
        centerCrownX,
        roofTopY + CELL_SIZE * 2 + 2.2,
        centerCrownZ,
        0.35,
        2.2,
        0.35,
        0,
        0x38f9ff,
        1,
        90
      )
    );
  } else if (archetype !== 'glass_tower' || rng.next() < 0.45) {
    cells.push(
      makeCell(
        CellKind.WaterTower,
        buildingId,
        subFloors + 1,
        midSubX,
        midSubZ,
        centerCrownX,
        roofTopY + 1.35,
        centerCrownZ,
        1.05,
        1.35,
        1.05,
        0,
        0xd97706,
        2,
        140
      )
    );
  }

  // Add 1 rooftop AC unit away from center
  if (maxX - minX >= 2) {
    const acSubX = (minX + 1) * 2;
    const acSubZ = (minZ + 1 <= maxZ ? minZ + 1 : minZ) * 2;
    if (acSubX !== midSubX || acSubZ !== midSubZ) {
      cells.push(
        makeCell(
          CellKind.AcUnit,
          buildingId,
          subFloors + 1,
          acSubX,
          acSubZ,
          subOriginX + acSubX * CELL_SIZE,
          roofTopY + 0.55,
          subOriginZ + acSubZ * CELL_SIZE,
          0.8,
          0.55,
          0.8,
          0,
          0xcbd5e1,
          1,
          55
        )
      );
    }
  }

  // Neon rooftop billboards on midrises and some towers
  if (archetype === 'neon_midrise' || (archetype === 'glass_tower' && rng.next() < 0.5)) {
    const maxSubZ = maxZ * 2 + 1;
    const bz = subOriginZ + maxSubZ * CELL_SIZE + 0.1;
    cells.push(
      makeCell(
        CellKind.Billboard,
        buildingId,
        subFloors + 1,
        midSubX,
        maxSubZ,
        centerCrownX,
        roofTopY + 1.15,
        bz,
        1.45,
        1.05,
        0.25,
        0,
        neonColor,
        1,
        90
      )
    );
  }

  // Volatile High-Voltage Power Generators adjacent to corner pillars (chain-explosion weak points)
  cells.push(
    makeCell(
      CellKind.Generator,
      buildingId,
      0,
      0,
      0,
      subOriginX,
      SIDEWALK_HEIGHT + 0.72,
      subOriginZ - halfSub - 0.78,
      0.72,
      0.72,
      0.72,
      0,
      0xff3b30,
      1,
      160
    )
  );

  if (gridW >= 5 || rng.next() < 0.45) {
    cells.push(
      makeCell(
        CellKind.Generator,
        buildingId,
        0,
        subW - 1,
        subD - 1,
        subOriginX + (subW - 1) * CELL_SIZE,
        SIDEWALK_HEIGHT + 0.72,
        subOriginZ + (subD - 1) * CELL_SIZE + halfSub + 0.78,
        0.72,
        0.72,
        0.72,
        Math.PI,
        0xff3b30,
        1,
        160
      )
    );
  }
}

function addBlockStreetProps(
  blockCenterX: number,
  blockCenterZ: number,
  rng: Mulberry32,
  cells: CellBlueprint[]
): void {
  const halfSidewalk = SIDEWALK_SIZE * 0.5;
  const curbInset = halfSidewalk - 0.9;

  // 4 corner lampposts
  const lampSpots: [number, number, number][] = [
    [-curbInset, -curbInset, 0],
    [curbInset, -curbInset, Math.PI * 0.5],
    [-curbInset, curbInset, -Math.PI * 0.5],
    [curbInset, curbInset, Math.PI],
  ];
  for (let i = 0; i < lampSpots.length; i++) {
    const [ox, oz, ry] = lampSpots[i];
    cells.push(
      makeCell(
        CellKind.Lamppost,
        -1,
        0,
        0,
        0,
        blockCenterX + ox,
        SIDEWALK_HEIGHT + 2.3,
        blockCenterZ + oz,
        0.4,
        2.3,
        0.4,
        ry,
        0xfef08a,
        1,
        40
      )
    );
  }

  // 2 fire hydrants on diagonal corners
  cells.push(
    makeCell(
      CellKind.Hydrant,
      -1,
      0,
      0,
      0,
      blockCenterX - curbInset + 1.6,
      SIDEWALK_HEIGHT + 0.48,
      blockCenterZ + curbInset,
      0.32,
      0.48,
      0.32,
      0,
      0xef4444,
      1,
      50
    )
  );
  cells.push(
    makeCell(
      CellKind.Hydrant,
      -1,
      0,
      0,
      0,
      blockCenterX + curbInset - 1.6,
      SIDEWALK_HEIGHT + 0.48,
      blockCenterZ - curbInset,
      0.32,
      0.48,
      0.32,
      0,
      0xef4444,
      1,
      50
    )
  );

  // Sidewalk benches & trees on opposite sides
  if (rng.next() < 0.85) {
    cells.push(
      makeCell(
        CellKind.Tree,
        -1,
        0,
        0,
        0,
        blockCenterX,
        SIDEWALK_HEIGHT + 2.1,
        blockCenterZ - curbInset + 0.3,
        0.85,
        2.1,
        0.85,
        rng.nextRange(0, 6.28),
        0x22c55e,
        1,
        35
      )
    );
  }
  if (rng.next() < 0.75) {
    cells.push(
      makeCell(
        CellKind.Bench,
        -1,
        0,
        0,
        0,
        blockCenterX,
        SIDEWALK_HEIGHT + 0.45,
        blockCenterZ + curbInset - 0.3,
        1.05,
        0.45,
        0.45,
        0,
        0xf59e0b,
        1,
        30
      )
    );
  }

  // 2-3 parked cars along the gutter lane outside the sidewalk curb
  const gutterDist = halfSidewalk + 1.85;
  const carSlots: [number, number, number][] = [
    [blockCenterX - gutterDist, blockCenterZ + rng.nextRange(-5, 5), 0],
    [blockCenterX + gutterDist, blockCenterZ + rng.nextRange(-5, 5), Math.PI],
    [blockCenterX + rng.nextRange(-5, 5), blockCenterZ - gutterDist, Math.PI * 0.5],
    [blockCenterX + rng.nextRange(-5, 5), blockCenterZ + gutterDist, -Math.PI * 0.5],
  ];

  const numCars = rng.nextInt(2, 3);
  const startIdx = rng.nextInt(0, carSlots.length - 1);
  for (let i = 0; i < numCars; i++) {
    const [carX, carZ, rotY] = carSlots[(startIdx + i) % carSlots.length];
    const isEastWest = Math.abs(Math.sin(rotY)) > 0.5;
    const carColor = CAR_PALETTE[rng.nextInt(0, CAR_PALETTE.length - 1)];
    cells.push(
      makeCell(
        CellKind.Car,
        -1,
        0,
        0,
        0,
        carX,
        0.68,
        carZ,
        isEastWest ? 2.0 : 1.05,
        0.68,
        isEastWest ? 1.05 : 2.0,
        rotY,
        carColor,
        1,
        120
      )
    );
  }
}

function pickDistrictArchetype(district: DistrictInfo, rng: Mulberry32): BuildingArchetype {
  const r = rng.next();
  if (district.id === 'neon_core') {
    return r < 0.7 ? 'glass_tower' : 'neon_midrise';
  }
  if (district.id === 'cyber_docks') {
    return r < 0.55 ? 'neon_midrise' : 'terraced_apt';
  }
  if (district.id === 'sunset_terrace') {
    return r < 0.65 ? 'terraced_apt' : 'neon_midrise';
  }
  if (district.id === 'sky_gardens') {
    return r < 0.5 ? 'terraced_apt' : 'glass_tower';
  }
  const archetypes: BuildingArchetype[] = ['glass_tower', 'terraced_apt', 'neon_midrise'];
  return archetypes[rng.nextInt(0, archetypes.length - 1)];
}

function addDistrictExtraProps(
  blockCenterX: number,
  blockCenterZ: number,
  district: DistrictInfo,
  cells: CellBlueprint[]
): void {
  const curbInset = SIDEWALK_SIZE * 0.5 - 1.25;
  for (let g = 0; g < district.extraGenerators; g++) {
    const side = g % 2 === 0 ? -1 : 1;
    cells.push(
      makeCell(
        CellKind.Generator,
        -1,
        0,
        0,
        0,
        blockCenterX + side * (curbInset - 0.5),
        SIDEWALK_HEIGHT + 0.85,
        blockCenterZ + (g - 0.5) * 4.2,
        0.75,
        0.85,
        0.75,
        0,
        0xf59e0b,
        1,
        180
      )
    );
  }
  for (let t = 0; t < district.extraTrees; t++) {
    const ang = (t / Math.max(1, district.extraTrees)) * Math.PI * 2 + 0.4;
    cells.push(
      makeCell(
        CellKind.Tree,
        -1,
        0,
        0,
        0,
        blockCenterX + Math.cos(ang) * (curbInset - 0.4),
        SIDEWALK_HEIGHT + 2.1,
        blockCenterZ + Math.sin(ang) * (curbInset - 0.4),
        1.1,
        2.1,
        1.1,
        0,
        0x22c55e,
        1,
        45
      )
    );
  }
}

export function generateCity(
  worldSeed: number,
  centerGx = 0,
  centerGz = 0,
  windowRadius = CITY_GRID_RADIUS,
  maxWorldRadius = CITY_GRID_RADIUS
): GeneratedCityData {
  const sidewalks: SidewalkSlab[] = [];
  const roadMarkings: RoadMarking[] = [];
  const buildings: BuildingBlueprint[] = [];
  const cells: CellBlueprint[] = [];
  const blockRanges: BlockCellRange[] = [];

  const minGx = Math.max(-maxWorldRadius, centerGx - windowRadius);
  const maxGx = Math.min(maxWorldRadius, centerGx + windowRadius);
  const minGz = Math.max(-maxWorldRadius, centerGz - windowRadius);
  const maxGz = Math.min(maxWorldRadius, centerGz + windowRadius);

  addCrosswalkAndRoadMarkings(roadMarkings, minGx, maxGx, minGz, maxGz);

  let nextBuildingId = 0;

  for (let gx = minGx; gx <= maxGx; gx++) {
    for (let gz = minGz; gz <= maxGz; gz++) {
      const startCell = cells.length;
      const blockRng = new Mulberry32(hashGridSeed(worldSeed, gx, gz));
      const bx = gx * BLOCK_PITCH;
      const bz = gz * BLOCK_PITCH;
      const district = getDistrictForBlock(gx, gz);

      if (gx === 0 && gz === 0) {
        buildHeroPlaza(sidewalks, cells, blockRng);
        blockRanges.push({ key: '0,0', gx, gz, startCell, endCell: cells.length });
        continue;
      }

      sidewalks.push({
        x: bx,
        z: bz,
        width: SIDEWALK_SIZE,
        depth: SIDEWALK_SIZE,
        height: SIDEWALK_HEIGHT,
        colorHex:
          (gx + gz) % 2 === 0 ? district.sidewalkEvenHex : district.sidewalkOddHex,
      });

      const distFromCenter = Math.max(Math.abs(gx), Math.abs(gz));
      const singleLargeTower = blockRng.next() < 0.55;

      if (singleLargeTower) {
        const arch = pickDistrictArchetype(district, blockRng);
        const gw = blockRng.nextInt(5, 6);
        const gd = blockRng.nextInt(5, 6);
        const baseFloors =
          arch === 'glass_tower'
            ? blockRng.nextInt(7, 11)
            : arch === 'terraced_apt'
              ? blockRng.nextInt(5, 8)
              : blockRng.nextInt(4, 6);
        const floors = Math.min(
          14,
          baseFloors + (distFromCenter === 2 ? 1 : 0) + district.floorBonus
        );

        buildModularBuilding(
          nextBuildingId++,
          arch,
          bx,
          bz,
          gw,
          gd,
          floors,
          blockRng,
          buildings,
          cells
        );
      } else {
        // Split block into 2 distinct buildings separated by a 3m alley
        const splitHorizontal = blockRng.next() < 0.5;
        const archA = pickDistrictArchetype(district, blockRng);
        const archB = pickDistrictArchetype(district, blockRng);

        if (splitHorizontal) {
          buildModularBuilding(
            nextBuildingId++,
            archA,
            bx - 6.0,
            bz,
            3,
            5,
            Math.min(12, blockRng.nextInt(4, 7) + district.floorBonus),
            blockRng,
            buildings,
            cells
          );
          buildModularBuilding(
            nextBuildingId++,
            archB,
            bx + 6.0,
            bz,
            3,
            5,
            Math.min(13, blockRng.nextInt(5, 9) + district.floorBonus),
            blockRng,
            buildings,
            cells
          );
        } else {
          buildModularBuilding(
            nextBuildingId++,
            archA,
            bx,
            bz - 6.0,
            5,
            3,
            Math.min(12, blockRng.nextInt(4, 7) + district.floorBonus),
            blockRng,
            buildings,
            cells
          );
          buildModularBuilding(
            nextBuildingId++,
            archB,
            bx,
            bz + 6.0,
            5,
            3,
            Math.min(13, blockRng.nextInt(5, 9) + district.floorBonus),
            blockRng,
            buildings,
            cells
          );
        }
      }

      addBlockStreetProps(bx, bz, blockRng, cells);
      addDistrictExtraProps(bx, bz, district, cells);
      blockRanges.push({ key: `${gx},${gz}`, gx, gz, startCell, endCell: cells.length });
    }
  }

  return { sidewalks, roadMarkings, buildings, cells, blockRanges, minGx, maxGx, minGz, maxGz };
}
