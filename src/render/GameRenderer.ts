import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { PLATFORM_HALF_EXTENT } from '../shared/constants';
import { CellKind } from '../sim/CityTypes';
import type { Simulation } from '../sim/Simulation';
import type { DestructionEvent, HeroActionEvent } from '../sim/protocol';
import { CityRenderer } from './CityRenderer';
import { DestructionVfx } from './DestructionVfx';
import { DistrictLodRenderer } from './DistrictLodRenderer';
import { HeroModel } from './HeroModel';
import { MovementVfx } from './MovementVfx';
import { createCityTextureSet, type CityTextureSet } from './ProceduralTextures';

export interface ProjectedScreenPos {
  x: number;
  y: number;
  visible: boolean;
}

export interface ProjectedLookPos {
  x: number;
  y: number;
  visible: boolean;
  distance: number;
  lookDot: number;
}

const BASE_FOV = 62;

const SKY_VERTEX_SHADER = /* glsl */ `
  precision highp float;
  varying vec3 vWorldDir;
  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldDir = position;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;
  varying vec3 vWorldDir;

  void main() {
    vec3 dir = normalize(vWorldDir);
    float up = clamp(dir.y, -1.0, 1.0);

    // 2120: an infinite luminous mist. Violet-teal above, deep indigo below, bright seam at the horizon.
    vec3 zenith  = vec3(0.10, 0.07, 0.30);
    vec3 upper   = vec3(0.22, 0.16, 0.52);
    vec3 horizon = vec3(0.46, 0.40, 0.86);
    vec3 deep    = vec3(0.10, 0.10, 0.32);

    vec3 col = mix(horizon, upper, smoothstep(0.0, 0.35, up));
    col = mix(col, zenith, smoothstep(0.3, 0.95, up));
    col = mix(col, deep, smoothstep(0.0, -0.55, up));

    float horizLen = max(0.001, length(dir.xz));
    vec2 hDir = dir.xz / horizLen;

    // Slow mist bands drifting through the haze
    float band = sin(hDir.x * 4.0 + up * 22.0) * 0.5 + 0.5;
    float band2 = cos(hDir.y * 6.0 - up * 31.0) * 0.5 + 0.5;
    float haze = (band * 0.55 + band2 * 0.45) * (1.0 - smoothstep(0.0, 0.5, abs(up)));
    col += vec3(0.20, 0.12, 0.34) * haze * 0.35;

    // Distant megastructure glows: neon seams just above and below the horizon
    float seam = 1.0 - smoothstep(0.0, 0.05, abs(up - 0.03));
    col += vec3(0.95, 0.35, 0.90) * seam * 0.22;
    float seam2 = 1.0 - smoothstep(0.0, 0.07, abs(up + 0.16));
    col += vec3(0.20, 0.85, 0.95) * seam2 * 0.14;

    // Cold moon-like beacon
    vec3 sunDir = normalize(vec3(0.50, 0.44, -0.74));
    float sunDot = max(0.0, dot(dir, sunDir));
    float s2 = sunDot * sunDot;
    float s8 = s2 * s2 * s2 * s2;
    col += vec3(0.65, 0.85, 1.0) * s8 * 0.35;
    col += vec3(0.85, 0.95, 1.0) * smoothstep(0.9965, 0.9992, sunDot) * 0.9;

    gl_FragColor = vec4(col, 1.0);
  }
`;

function createBlobShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
    grad.addColorStop(0, 'rgba(10, 16, 36, 0.62)');
    grad.addColorStop(0.58, 'rgba(10, 16, 36, 0.26)');
    grad.addColorStop(1, 'rgba(10, 16, 36, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function getSafeCanvasDimensions(canvas: HTMLCanvasElement): [number, number] {
  const w = Math.max(1, Math.round(canvas.clientWidth || window.innerWidth || 360));
  const h = Math.max(1, Math.round(canvas.clientHeight || window.innerHeight || 640));
  return [w, h];
}

function createSafeWebGLRenderer(canvas: HTMLCanvasElement): THREE.WebGLRenderer {
  try {
    return new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      stencil: false,
      depth: true,
    });
  } catch {
    return new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      stencil: false,
      depth: true,
    });
  }
}

export class GameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;

  private readonly textures: CityTextureSet;
  private cityRenderer: CityRenderer;
  private readonly movementVfx: MovementVfx;
  private readonly destructionVfx: DestructionVfx;
  private districtLodRenderer: DistrictLodRenderer | null = null;
  private syncedCityRevision = -1;
  private readonly heroModel: HeroModel;
  private readonly remoteHeroes: HeroModel[];
  private readonly remoteShadows: THREE.Mesh[];
  private readonly blobShadow: THREE.Mesh;
  private readonly blobShadowTex: THREE.CanvasTexture;
  private readonly shadowGeom: THREE.PlaneGeometry;
  private readonly shadowMat: THREE.MeshBasicMaterial;
  private readonly skyDome: THREE.Mesh;
  private readonly ground: THREE.Mesh;

  // Dedicated private Vector3 instances (never aliased by shared render scratchpads!)
  private readonly heroInterpPos = new THREE.Vector3();
  private readonly camDesiredPos = new THREE.Vector3();
  private camClear = 1;
  private camLeadX = 0;
  private camLeadZ = 0;
  private camClimbLook = 0;
  private readonly cameraTarget = new THREE.Vector3();
  private readonly projectScratch = new THREE.Vector3();
  private readonly camDirScratch = new THREE.Vector3();
  private readonly toTargetScratch = new THREE.Vector3();
  private readonly queuedRemoteEvents: HeroActionEvent[] = [];
  private readonly combinedActionEvents: HeroActionEvent[] = [];

  private trauma = 0;
  private shakeClock = 0;
  private currentFov = BASE_FOV;

  private readonly envGroup = new THREE.Group();
  private readonly mistLayers: THREE.Mesh[] = [];
  private readonly ammoGroup = new THREE.Group();
  private readonly ammoMeshes: THREE.Mesh[] = [];
  private readonly ammoGeometry = new THREE.OctahedronGeometry(0.42, 0);
  private readonly ammoMaterial = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x38bdf8,
    emissiveIntensity: 1.4,
    roughness: 0.3,
    metalness: 0.2,
  });

  constructor(canvas: HTMLCanvasElement, initialDpr: number, sim: Simulation) {
    const [initW, initH] = getSafeCanvasDimensions(canvas);

    this.renderer = createSafeWebGLRenderer(canvas);
    this.renderer.setPixelRatio(initialDpr);
    this.renderer.setSize(initW, initH, false);
    this.renderer.setClearColor(0x2a2468, 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = false;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0x4a3f8a, sim.largeWorld ? 140 : 70, sim.largeWorld ? 640 : 330);

    this.camera = new THREE.PerspectiveCamera(BASE_FOV, initW / initH, 0.2, 1250);
    this.camera.position.set(0, 8.5, 14.5);

    // Crisp 3-Light Golden-Hour + Cool-Cyan Rim Superhero Lighting Rig
    const hemi = new THREE.HemisphereLight(0x9ad8ff, 0x7a2fa8, 1.05);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xdfe9ff, 2.0);
    sun.position.set(52, 92, -74);
    this.scene.add(sun);

    const cyanRim = new THREE.DirectionalLight(0xff4fd8, 0.9);
    cyanRim.position.set(-55, 48, 68);
    this.scene.add(cyanRim);

    this.skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(950, 32, 20),
      new THREE.ShaderMaterial({
        vertexShader: SKY_VERTEX_SHADER,
        fragmentShader: SKY_FRAGMENT_SHADER,
        side: THREE.BackSide,
        depthWrite: false,
        toneMapped: false,
      })
    );
    this.skyDome.frustumCulled = false;
    this.scene.add(this.skyDome);

    this.textures = createCityTextureSet(this.renderer.capabilities.getMaxAnisotropy());

    const groundGeo = new THREE.PlaneGeometry(PLATFORM_HALF_EXTENT * 2, PLATFORM_HALF_EXTENT * 2);
    const groundUv = groundGeo.attributes.uv;
    for (let i = 0; i < groundUv.count; i++) {
      groundUv.setXY(i, groundUv.getX(i) * 0.53, groundUv.getY(i) * 0.53);
    }
    this.ground = new THREE.Mesh(
      groundGeo,
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: this.textures.asphaltMap,
        roughness: 0.86,
        metalness: 0.06,
      })
    );
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.position.y = 0;
    this.scene.add(this.ground);
    this.buildFloatingCityEnvironment();

    this.cityRenderer = new CityRenderer(sim.city, this.textures);
    this.scene.add(this.cityRenderer.group);
    this.syncedCityRevision = sim.cityRevision;
    this.syncWorldScaleAndLod(sim);

    this.movementVfx = new MovementVfx();
    this.destructionVfx = new DestructionVfx();
    this.scene.add(this.movementVfx.group, this.destructionVfx.group);
    this.scene.add(this.ammoGroup);

    this.heroModel = new HeroModel(0);
    this.scene.add(this.heroModel.root);

    this.blobShadowTex = createBlobShadowTexture();
    this.shadowGeom = new THREE.PlaneGeometry(2.2, 2.2);
    this.shadowMat = new THREE.MeshBasicMaterial({
      map: this.blobShadowTex,
      transparent: true,
      depthWrite: false,
    });
    this.blobShadow = new THREE.Mesh(this.shadowGeom, this.shadowMat);
    this.blobShadow.rotation.x = -Math.PI / 2;
    this.blobShadow.position.y = 0.03;
    this.scene.add(this.blobShadow);

    this.remoteHeroes = [];
    this.remoteShadows = [];
    for (let i = 0; i < 20; i++) {
      const rh = new HeroModel(i + 1);
      rh.root.visible = false;
      this.scene.add(rh.root);
      this.remoteHeroes.push(rh);

      const rs = new THREE.Mesh(this.shadowGeom, this.shadowMat);
      rs.rotation.x = -Math.PI / 2;
      rs.position.y = 0.03;
      rs.visible = false;
      this.scene.add(rs);
      this.remoteShadows.push(rs);
    }
  }

  /** 2120 floating city: the slab hull with sewer outfalls and thrusters, mist layers below, distant islands. */
  private buildFloatingCityEnvironment(): void {
    const H = PLATFORM_HALF_EXTENT;
    const group = this.envGroup;
    const hash = (n: number): number => {
      const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
      return x - Math.floor(x);
    };
    const place = (
      list: THREE.BufferGeometry[],
      geo: THREE.BufferGeometry,
      x: number,
      y: number,
      z: number,
      rx = 0,
      ry = 0,
      rz = 0
    ): void => {
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(x, y, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
        new THREE.Vector3(1, 1, 1)
      );
      const g = geo.clone();
      g.applyMatrix4(m);
      list.push(g);
    };
    const toMesh = (list: THREE.BufferGeometry[], mat: THREE.Material): void => {
      if (list.length === 0) return;
      const merged = mergeGeometries(list, false);
      for (let i = 0; i < list.length; i++) list[i].dispose();
      if (!merged) return;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.frustumCulled = false;
      group.add(mesh);
    };

    const metalMat = new THREE.MeshStandardMaterial({
      color: 0x34307a,
      roughness: 0.55,
      metalness: 0.8,
      emissive: 0x1f1460,
      emissiveIntensity: 0.9,
    });
    const cyanMat = new THREE.MeshBasicMaterial({ color: 0x38e8ff });
    const magentaMat = new THREE.MeshBasicMaterial({ color: 0xff3df0 });
    const glowMat = new THREE.MeshBasicMaterial({
      color: 0x38e8ff,
      transparent: true,
      opacity: 0.5,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    // Hull + neon trim
    const hull: THREE.BufferGeometry[] = [];
    place(hull, new THREE.BoxGeometry(H * 2, 22, H * 2), 0, -11.05, 0);
    // Sewer outfall pipes poking out of the underside edges
    const pipeGeo = new THREE.CylinderGeometry(2.2, 2.2, 14, 10);
    const rings: THREE.BufferGeometry[] = [];
    const ringGeo = new THREE.TorusGeometry(2.3, 0.28, 6, 14);
    for (let i = 0; i < 12; i++) {
      const side = i % 4;
      const t = (hash(i + 1) * 2 - 1) * (H - 14);
      const y = -6 - hash(i + 40) * 8;
      if (side === 0) {
        place(hull, pipeGeo, H + 3, y, t, 0, 0, Math.PI / 2);
        place(rings, ringGeo, H + 10, y, t, 0, Math.PI / 2, 0);
      } else if (side === 1) {
        place(hull, pipeGeo, -H - 3, y, t, 0, 0, Math.PI / 2);
        place(rings, ringGeo, -H - 10, y, t, 0, Math.PI / 2, 0);
      } else if (side === 2) {
        place(hull, pipeGeo, t, y, H + 3, Math.PI / 2, 0, 0);
        place(rings, ringGeo, t, y, H + 10, 0, 0, 0);
      } else {
        place(hull, pipeGeo, t, y, -H - 3, Math.PI / 2, 0, 0);
        place(rings, ringGeo, t, y, -H - 10, 0, 0, 0);
      }
    }
    // Anti-grav thruster housings
    const thrusterGeo = new THREE.CylinderGeometry(7, 10, 6, 14);
    const glow: THREE.BufferGeometry[] = [];
    const glowGeo = new THREE.CircleGeometry(9, 20);
    const thrusters: Array<[number, number]> = [
      [0, 0],
      [-55, -55],
      [55, -55],
      [-55, 55],
      [55, 55],
    ];
    for (let i = 0; i < thrusters.length; i++) {
      place(hull, thrusterGeo, thrusters[i][0], -25, thrusters[i][1]);
      place(glow, glowGeo, thrusters[i][0], -28.2, thrusters[i][1], Math.PI / 2, 0, 0);
    }
    toMesh(hull, metalMat);
    toMesh(rings, cyanMat);
    toMesh(glow, glowMat);

    const trimTop: THREE.BufferGeometry[] = [];
    place(trimTop, new THREE.BoxGeometry(H * 2 + 0.8, 0.5, H * 2 + 0.8), 0, -1.2, 0);
    toMesh(trimTop, magentaMat);
    const trimLow: THREE.BufferGeometry[] = [];
    place(trimLow, new THREE.BoxGeometry(H * 2 + 0.8, 0.5, H * 2 + 0.8), 0, -15, 0);
    toMesh(trimLow, cyanMat);

    // Distant floating districts half-swallowed by the mist
    const islandDark: THREE.BufferGeometry[] = [];
    const islandCyan: THREE.BufferGeometry[] = [];
    const islandMagenta: THREE.BufferGeometry[] = [];
    const slabGeo = new THREE.BoxGeometry(1, 1, 1);
    for (let i = 0; i < 14; i++) {
      const ang = (i / 14) * Math.PI * 2 + hash(i + 7) * 0.4;
      const rad = 235 + hash(i + 11) * 100;
      const cx = Math.cos(ang) * rad;
      const cz = Math.sin(ang) * rad;
      const cy = -35 + hash(i + 21) * 150;
      const w = 40 + hash(i + 31) * 50;
      const d = w * (0.7 + hash(i + 51) * 0.4);
      const m = new THREE.Matrix4().makeScale(w, 7, d);
      const slab = slabGeo.clone();
      slab.applyMatrix4(m);
      place(islandDark, slab, cx, cy, cz);
      slab.dispose();
      const strip = slabGeo.clone();
      strip.applyMatrix4(new THREE.Matrix4().makeScale(w + 0.6, 0.6, d + 0.6));
      place(i % 2 === 0 ? islandCyan : islandMagenta, strip, cx, cy + 1.5, cz);
      strip.dispose();
      const towers = 3 + Math.floor(hash(i + 61) * 4);
      for (let t = 0; t < towers; t++) {
        const tw = 5 + hash(i * 9 + t + 71) * 9;
        const th = 18 + hash(i * 9 + t + 91) * 70;
        const tg = slabGeo.clone();
        tg.applyMatrix4(new THREE.Matrix4().makeScale(tw, th, tw));
        place(
          islandDark,
          tg,
          cx + (hash(i * 9 + t + 101) - 0.5) * w * 0.7,
          cy + 3.5 + th * 0.5,
          cz + (hash(i * 9 + t + 111) - 0.5) * d * 0.7
        );
        tg.dispose();
      }
    }
    slabGeo.dispose();
    toMesh(islandDark, metalMat);
    toMesh(islandCyan, cyanMat);
    toMesh(islandMagenta, magentaMat);

    // Infinite mist: translucent layers that follow the camera and stack into depth below the city
    const layers: Array<[number, number, number]> = [
      [-30, 0.2, 0x6a5acd],
      [-65, 0.3, 0x4a3f9a],
      [-115, 0.42, 0x2f2a7a],
    ];
    for (let i = 0; i < layers.length; i++) {
      const [y, opacity, color] = layers[i];
      const plane = new THREE.Mesh(
        new THREE.PlaneGeometry(1600, 1600),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity,
          depthWrite: false,
          fog: false,
        })
      );
      plane.rotation.x = -Math.PI / 2;
      plane.position.y = y;
      plane.frustumCulled = false;
      this.mistLayers.push(plane);
      group.add(plane);
    }
    this.scene.add(group);
  }

  /** Pooled pickup orbs for destruction ammo drops (local hero only). */
  private syncAmmoDrops(sim: Simulation): void {
    const drops = sim.ammoDrops;
    const t = sim.state.tick / 60;
    for (let i = 0; i < drops.length; i++) {
      let mesh = this.ammoMeshes[i];
      if (!mesh) {
        mesh = new THREE.Mesh(this.ammoGeometry, this.ammoMaterial);
        mesh.castShadow = false;
        this.ammoMeshes.push(mesh);
        this.ammoGroup.add(mesh);
      }
      const d = drops[i];
      mesh.visible = true;
      mesh.position.set(d.x, d.y + 0.9 + Math.sin(t * 3 + d.phase) * 0.15, d.z);
      mesh.rotation.y = t * 2 + d.phase;
    }
    for (let i = drops.length; i < this.ammoMeshes.length; i++) {
      this.ammoMeshes[i].visible = false;
    }
  }

  addTrauma(amount: number): void {
    this.trauma = Math.min(1, this.trauma + amount);
  }

  private accumulateTraumaFromEvents(
    sim: Simulation,
    destructionEvents: readonly DestructionEvent[],
    actionEvents: readonly HeroActionEvent[]
  ): void {
    for (let i = 0; i < actionEvents.length; i++) {
      const ev = actionEvents[i];
      if (ev.type === 'hypernova') {
        this.addTrauma(0.88);
      } else if (ev.type === 'explosion') {
        this.addTrauma(0.78);
      } else if (ev.type === 'bounty_collapse') {
        this.addTrauma(0.75);
      } else if (ev.type === 'building_collapse') {
        this.addTrauma(0.72);
      } else if (ev.type === 'slam' && ev.power >= 0.9) {
        this.addTrauma(0.65);
      } else if (ev.type === 'jackpot') {
        this.addTrauma(0.42);
      } else if (ev.type === 'super_jump') {
        this.addTrauma(0.32);
      } else if (ev.type === 'punch') {
        this.addTrauma(0.24 * ev.power);
      } else if (ev.type === 'wallkick') {
        this.addTrauma(0.22);
      } else if (ev.type === 'level_up') {
        this.addTrauma(0.38);
      }
    }

    if (destructionEvents.length > 0) {
      let hasCar = false;
      for (let i = 0; i < destructionEvents.length; i++) {
        if (sim.city.kind[destructionEvents[i].cellId] === CellKind.Car) {
          hasCar = true;
          break;
        }
      }
      if (hasCar) {
        this.addTrauma(0.35);
      } else {
        this.addTrauma(Math.min(0.35, destructionEvents.length * 0.04));
      }
    }
  }

  setDpr(dpr: number, width?: number, height?: number): void {
    const [fallbackW, fallbackH] = getSafeCanvasDimensions(this.renderer.domElement);
    const w = Math.max(1, Math.round(width ?? fallbackW));
    const h = Math.max(1, Math.round(height ?? fallbackH));
    this.renderer.setPixelRatio(dpr);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  resize(width: number, height: number): void {
    const safeW = Math.max(1, Math.round(width));
    const safeH = Math.max(1, Math.round(height));
    this.camera.aspect = safeW / safeH;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(safeW, safeH, false);
  }

  queueRemoteActionEvent(ev: HeroActionEvent): void {
    if (this.queuedRemoteEvents.length < 32) {
      this.queuedRemoteEvents.push(ev);
    }
  }

  projectWorldToScreen(
    wx: number,
    wy: number,
    wz: number,
    viewportW: number,
    viewportH: number,
    out: ProjectedScreenPos
  ): void {
    this.projectScratch.set(wx, wy, wz).project(this.camera);
    if (this.projectScratch.z > 1 || this.projectScratch.z < -1) {
      out.visible = false;
      return;
    }
    out.x = (this.projectScratch.x * 0.5 + 0.5) * viewportW;
    out.y = (-this.projectScratch.y * 0.5 + 0.5) * viewportH;
    out.visible =
      out.x >= -60 &&
      out.x <= viewportW + 60 &&
      out.y >= -40 &&
      out.y <= viewportH + 40;
  }

  projectWorldWithLookFactor(
    wx: number,
    wy: number,
    wz: number,
    viewportW: number,
    viewportH: number,
    out: ProjectedLookPos
  ): void {
    this.toTargetScratch.set(
      wx - this.camera.position.x,
      wy - this.camera.position.y,
      wz - this.camera.position.z
    );
    const dist = this.toTargetScratch.length();
    out.distance = dist;
    if (dist < 0.05) {
      out.visible = false;
      out.lookDot = 0;
      return;
    }
    this.toTargetScratch.multiplyScalar(1 / dist);
    this.camera.getWorldDirection(this.camDirScratch);
    out.lookDot = this.camDirScratch.dot(this.toTargetScratch);

    this.projectScratch.set(wx, wy, wz).project(this.camera);
    if (this.projectScratch.z > 1 || this.projectScratch.z < -1) {
      out.visible = false;
      return;
    }
    out.x = (this.projectScratch.x * 0.5 + 0.5) * viewportW;
    out.y = (-this.projectScratch.y * 0.5 + 0.5) * viewportH;
    out.visible =
      out.x >= -40 &&
      out.x <= viewportW + 40 &&
      out.y >= -20 &&
      out.y <= viewportH + 40;
  }

  render(
    sim: Simulation,
    alpha: number,
    frameDt: number,
    cameraYaw: number,
    cameraPitch: number,
    destructionEvents: readonly DestructionEvent[],
    actionEvents: readonly HeroActionEvent[],
    particleScale: number,
    cameraZoom = 1.0
  ): void {
    this.syncAmmoDrops(sim);
    this.combinedActionEvents.length = 0;
    for (let i = 0; i < actionEvents.length; i++) {
      this.combinedActionEvents.push(actionEvents[i]);
    }
    for (let i = 0; i < this.queuedRemoteEvents.length; i++) {
      this.combinedActionEvents.push(this.queuedRemoteEvents[i]);
    }
    this.queuedRemoteEvents.length = 0;

    // Seamless chunk-window swap when roaming across the large megacity
    if (sim.cityRevision !== this.syncedCityRevision) {
      this.syncedCityRevision = sim.cityRevision;
      this.scene.remove(this.cityRenderer.group);
      this.cityRenderer.dispose();
      this.cityRenderer = new CityRenderer(sim.city, this.textures);
      this.scene.add(this.cityRenderer.group);
      this.districtLodRenderer?.updateActiveWindow(
        sim.city.minGx,
        sim.city.maxGx,
        sim.city.minGz,
        sim.city.maxGz
      );
    }

    this.cityRenderer.sync(sim.city, sim.debris, sim.traffic);
    this.accumulateTraumaFromEvents(sim, destructionEvents, this.combinedActionEvents);

    const p = sim.state.player;

    this.heroInterpPos.set(
      p.prevPos[0] + (p.pos[0] - p.prevPos[0]) * alpha,
      p.prevPos[1] + (p.pos[1] - p.prevPos[1]) * alpha,
      p.prevPos[2] + (p.pos[2] - p.prevPos[2]) * alpha
    );

    const localVisible = p.koRespawnTimer <= 0;
    this.heroModel.root.visible = localVisible;
    this.heroModel.setColorSlot(p.colorSlot);
    this.heroModel.root.position.copy(this.heroInterpPos);
    this.heroModel.root.rotation.y = p.yaw;

    const horizSpeed = Math.hypot(p.vel[0], p.vel[2]);
    if (localVisible) {
      this.heroModel.update(p, horizSpeed, frameDt);
    }

    const surfaceY = sim.getGroundHeightAt(
      this.heroInterpPos.x,
      this.heroInterpPos.z,
      this.heroInterpPos.y
    );
    const heightAboveSurface = Math.max(0, this.heroInterpPos.y - surfaceY);
    const heightScale = Math.max(0.4, 1.0 - heightAboveSurface * 0.035);
    this.blobShadow.visible = localVisible;
    this.blobShadow.position.set(this.heroInterpPos.x, surfaceY + 0.03, this.heroInterpPos.z);
    this.blobShadow.scale.set(heightScale, heightScale, 1);

    // Sync up to 3 remote PvP rivals
    for (let i = 0; i < this.remoteHeroes.length; i++) {
      const rh = this.remoteHeroes[i];
      const rs = this.remoteShadows[i];
      if (i >= sim.remotePlayers.length) {
        rh.root.visible = false;
        rs.visible = false;
        continue;
      }
      const rp = sim.remotePlayers[i];
      const rpVisible = rp.koRespawnTimer <= 0 && rp.hp > 0;
      rh.root.visible = rpVisible;
      rs.visible = rpVisible;
      if (!rpVisible) continue;

      rh.setColorSlot(rp.colorSlot);
      rh.root.position.set(rp.pos[0], rp.pos[1], rp.pos[2]);
      rh.root.rotation.y = rp.yaw;
      const rSpeed = Math.hypot(rp.vel[0], rp.vel[2]);
      rh.update(rp, rSpeed, frameDt);

      const rGroundY = sim.getGroundHeightAt(rp.pos[0], rp.pos[2], rp.pos[1]);
      const rHeight = Math.max(0, rp.pos[1] - rGroundY);
      const rScale = Math.max(0.4, 1.0 - rHeight * 0.035);
      rs.position.set(rp.pos[0], rGroundY + 0.03, rp.pos[2]);
      rs.scale.set(rScale, rScale, 1);
    }

    this.movementVfx.update(
      sim,
      this.combinedActionEvents,
      this.heroInterpPos,
      surfaceY,
      frameDt,
      particleScale
    );

    // Dynamic FOV kick during Dashes, Super Jumps, Slams & Overdrive
    const targetFov =
      BASE_FOV +
      (p.dashTimer > 0 ? 11 : 0) +
      (p.isSlamming ? 10 : 0) +
      (p.overdriveTimer > 0 ? 6 : 0) +
      (p.vel[1] > 24 ? 7 : 0) +
      Math.min(7, Math.max(0, horizSpeed - 18) * 0.4);
    this.currentFov += (targetFov - this.currentFov) * Math.min(1, frameDt * 9);
    if (Math.abs(this.currentFov - this.camera.fov) > 0.05) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    const camDistance =
      (13.8 + Math.min(3.6, horizSpeed * 0.09)) *
      cameraZoom *
      (1 - Math.max(0, -cameraPitch) * 0.25);
    const cosPitch = Math.cos(cameraPitch);
    const sinPitch = Math.sin(cameraPitch);
    const camX = this.heroInterpPos.x + Math.sin(cameraYaw) * cosPitch * camDistance;
    const camZ = this.heroInterpPos.z + Math.cos(cameraYaw) * cosPitch * camDistance;
    const rawCamY = this.heroInterpPos.y + 2.15 + sinPitch * camDistance;
    const camFloorY = sim.getGroundHeightAt(camX, camZ, rawCamY) + 1.1;
    const lookUpLift = Math.max(0, 0.18 - cameraPitch) * 9.5;

    // Occlusion: pull the camera in along the boom instead of clipping through towers
    const headX = this.heroInterpPos.x;
    const headY = this.heroInterpPos.y + 2.15;
    const headZ = this.heroInterpPos.z;
    const desiredY = Math.max(rawCamY, camFloorY);
    const boomLen = Math.hypot(camX - headX, desiredY - headY, camZ - headZ);
    const minClear = Math.min(1, 3.2 / Math.max(0.01, boomLen));
    const clearNow = Math.max(
      minClear,
      sim.cameraClearFraction(headX, headY, headZ, camX, desiredY, camZ)
    );
    const snapping = clearNow < this.camClear;
    if (snapping) {
      this.camClear = clearNow;
    } else {
      this.camClear += (clearNow - this.camClear) * (1 - Math.exp(-frameDt * 2.5));
    }
    const k = this.camClear;
    this.camDesiredPos.set(
      headX + (camX - headX) * k,
      headY + (desiredY - headY) * k,
      headZ + (camZ - headZ) * k
    );
    // Frame-rate independent follow (≈0.23 per frame at 60 FPS); near-instant while being pushed in
    const follow = snapping || k < 0.98 ? 1 - Math.exp(-frameDt * 45) : 1 - Math.exp(-frameDt * 16);
    this.camera.position.lerp(this.camDesiredPos, follow);

    this.shakeClock += frameDt;
    if (this.trauma > 0.001) {
      this.trauma = Math.max(0, this.trauma - frameDt * 2.55);
    }
    const shake = this.trauma * this.trauma;
    const shakeX = shake > 0.0005 ? Math.sin(this.shakeClock * 68.3) * 0.58 * shake : 0;
    const shakeY = shake > 0.0005 ? Math.cos(this.shakeClock * 59.1) * 0.48 * shake : 0;
    const shakeZ = shake > 0.0005 ? Math.sin(this.shakeClock * 74.7) * 0.58 * shake : 0;

    this.camera.position.x += shakeX * 0.6;
    this.camera.position.y += shakeY * 0.6;
    this.camera.position.z += shakeZ * 0.6;

    // Update destruction VFX after camera position is finalized so smoke/flash camera-proximity culling is exact
    this.destructionVfx.update(
      sim,
      destructionEvents,
      this.combinedActionEvents,
      frameDt,
      particleScale,
      this.camera.position
    );

    // Look slightly ahead of motion, up while climbing, down while plunging
    const leadBlend = 1 - Math.exp(-frameDt * 5);
    this.camLeadX += (Math.max(-2.4, Math.min(2.4, p.vel[0] * 0.1)) - this.camLeadX) * leadBlend;
    this.camLeadZ += (Math.max(-2.4, Math.min(2.4, p.vel[2] * 0.1)) - this.camLeadZ) * leadBlend;
    const climbingNow = p.onWall && p.vel[1] > 1 ? 3.6 : 0;
    this.camClimbLook += (climbingNow - this.camClimbLook) * leadBlend;
    const fallLook = p.vel[1] < -15 ? Math.min(3, (-p.vel[1] - 15) * 0.08) : 0;
    this.cameraTarget.set(
      this.heroInterpPos.x + this.camLeadX + shakeX * 0.45,
      this.heroInterpPos.y + 1.75 + lookUpLift + this.camClimbLook - fallLook + shakeY * 0.45,
      this.heroInterpPos.z + this.camLeadZ + shakeZ * 0.45
    );
    this.camera.lookAt(this.cameraTarget);

    this.skyDome.position.copy(this.camera.position);
    for (let i = 0; i < this.mistLayers.length; i++) {
      this.mistLayers[i].position.x = this.camera.position.x;
      this.mistLayers[i].position.z = this.camera.position.z;
    }

    this.renderer.render(this.scene, this.camera);
  }

  getDrawCalls(): number {
    return this.renderer.info.render.calls;
  }

  private syncWorldScaleAndLod(sim: Simulation): void {
    const scale = sim.platformHalfExtent / PLATFORM_HALF_EXTENT;
    this.ground.scale.set(scale, scale, 1);
    this.envGroup.scale.set(scale, 1, scale);
    this.scene.fog = new THREE.Fog(
      0x4a3f8a,
      sim.largeWorld ? 140 : 70,
      sim.largeWorld ? 640 : 330
    );

    if (this.districtLodRenderer) {
      this.scene.remove(this.districtLodRenderer.group);
      this.districtLodRenderer.dispose();
      this.districtLodRenderer = null;
    }
    if (sim.largeWorld) {
      this.districtLodRenderer = new DistrictLodRenderer(
        sim.state.seed,
        sim.worldBlockRadius
      );
      this.districtLodRenderer.updateActiveWindow(
        sim.city.minGx,
        sim.city.maxGx,
        sim.city.minGz,
        sim.city.maxGz
      );
      this.scene.add(this.districtLodRenderer.group);
    }
  }

  resetCity(sim: Simulation): void {
    this.scene.remove(this.cityRenderer.group);
    this.cityRenderer.dispose();
    this.cityRenderer = new CityRenderer(sim.city, this.textures);
    this.scene.add(this.cityRenderer.group);
    this.syncedCityRevision = sim.cityRevision;
    this.syncWorldScaleAndLod(sim);
    this.camera.position.set(0, 8.5, 14.5);
    this.trauma = 0;
    this.currentFov = BASE_FOV;
    this.camera.fov = BASE_FOV;
    this.camera.updateProjectionMatrix();
  }

  dispose(): void {
    if (this.districtLodRenderer) {
      this.districtLodRenderer.dispose();
    }
    this.heroModel.dispose();
    for (let i = 0; i < this.remoteHeroes.length; i++) {
      this.remoteHeroes[i].dispose();
    }
    this.destructionVfx.dispose();
    this.movementVfx.dispose();
    this.cityRenderer.dispose();
    this.textures.dispose();
    this.blobShadowTex.dispose();
    this.shadowGeom.dispose();
    this.shadowMat.dispose();
    this.skyDome.geometry.dispose();
    (this.skyDome.material as THREE.Material).dispose();
    this.ground.geometry.dispose();
    (this.ground.material as THREE.Material).dispose();
    this.envGroup.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      if (m.material) (m.material as THREE.Material).dispose();
    });
    this.renderer.dispose();
  }
}
