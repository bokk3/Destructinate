import * as THREE from 'three';
import { CellKind } from '../sim/CityTypes';
import type { Simulation } from '../sim/Simulation';
import type { DestructionEvent, HeroActionEvent } from '../sim/protocol';
import { CityRenderer } from './CityRenderer';
import { DestructionVfx } from './DestructionVfx';
import { HeroModel } from './HeroModel';
import { MovementVfx } from './MovementVfx';
import { createCityTextureSet, type CityTextureSet } from './ProceduralTextures';

export interface ProjectedScreenPos {
  x: number;
  y: number;
  visible: boolean;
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
    float h = clamp(up * 0.5 + 0.5, 0.0, 1.0);

    // Golden-hour superhero sky gradient
    vec3 horizon  = vec3(1.00, 0.58, 0.36);
    vec3 lowerSky = vec3(0.98, 0.78, 0.52);
    vec3 midSky   = vec3(0.14, 0.74, 0.96);
    vec3 zenith   = vec3(0.06, 0.26, 0.78);

    vec3 col = mix(horizon, lowerSky, smoothstep(0.47, 0.53, h));
    col = mix(col, midSky, smoothstep(0.51, 0.66, h));
    col = mix(col, zenith, smoothstep(0.64, 0.96, h));

    // Sun disc & warm Mie halo using NaN-free polynomial powers (no pow(0.0, x))
    vec3 sunDir = normalize(vec3(0.50, 0.44, -0.74));
    float sunDot = max(0.0, dot(dir, sunDir));
    float s2 = sunDot * sunDot;
    float s4 = s2 * s2;
    float s8 = s4 * s4;
    float s16 = s8 * s8;
    col += vec3(1.0, 0.68, 0.34) * s4 * 0.26;
    col += vec3(1.0, 0.85, 0.52) * s16 * 0.42;
    col += vec3(1.0, 0.97, 0.86) * smoothstep(0.9962, 0.9990, sunDot) * 0.95;

    // NaN-free horizontal direction vector (safe at zenith/nadir poles, zero atan/43758 overflow)
    float horizLen = max(0.001, length(dir.xz));
    vec2 hDir = dir.xz / horizLen;

    // Stylized sunlit high-altitude clouds
    float cloudBand = smoothstep(0.05, 0.22, up) * (1.0 - smoothstep(0.24, 0.48, up));
    float c1 = sin(hDir.x * 5.0 + hDir.y * 3.0);
    float c2 = cos(hDir.y * 9.0 - hDir.x * 7.0 + up * 8.0);
    float c3 = sin((hDir.x - hDir.y) * 13.0);
    float cloudMask = smoothstep(0.14, 0.78, c1 * 0.45 + c2 * 0.35 + c3 * 0.2);
    vec3 cloudCol = mix(vec3(1.0, 0.90, 0.82), vec3(1.0, 0.98, 0.94), smoothstep(0.1, 0.35, up));
    col = mix(col, cloudCol, cloudMask * cloudBand * 0.36);

    // Distant megacity skyline silhouette with warm sunlit rim
    float t1 = step(0.15, sin(hDir.x * 19.0 + hDir.y * 17.0));
    float t2 = step(-0.10, cos(hDir.y * 31.0 - hDir.x * 23.0));
    float t3 = step(0.25, sin(hDir.x * 43.0 + hDir.y * 37.0));
    float towerH = 0.014 + t1 * 0.024 + t2 * 0.022 + t1 * t3 * 0.028;
    if (up > -0.04 && up < towerH) {
      float edge = 1.0 - smoothstep(towerH - 0.005, towerH, up);
      vec3 silCol = mix(vec3(0.18, 0.24, 0.44), vec3(0.48, 0.36, 0.52), sunDot * 0.65);
      col = mix(col, silCol, edge * 0.72);
    }

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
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
  private readonly heroModel: HeroModel;
  private readonly blobShadow: THREE.Mesh;
  private readonly blobShadowTex: THREE.CanvasTexture;
  private readonly skyDome: THREE.Mesh;
  private readonly ground: THREE.Mesh;

  // Dedicated private Vector3 instances (never aliased by shared render scratchpads!)
  private readonly heroInterpPos = new THREE.Vector3();
  private readonly camDesiredPos = new THREE.Vector3();
  private readonly cameraTarget = new THREE.Vector3();
  private readonly projectScratch = new THREE.Vector3();

  private trauma = 0;
  private shakeClock = 0;
  private currentFov = BASE_FOV;

  constructor(canvas: HTMLCanvasElement, initialDpr: number, sim: Simulation) {
    const [initW, initH] = getSafeCanvasDimensions(canvas);

    this.renderer = createSafeWebGLRenderer(canvas);
    this.renderer.setPixelRatio(initialDpr);
    this.renderer.setSize(initW, initH, false);
    this.renderer.setClearColor(0x1b6ca8, 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = false;

    this.scene = new THREE.Scene();
    // Distant-only linear fog keeps foreground 0..115m razor-sharp with zero contrast washout
    this.scene.fog = new THREE.Fog(0x7ac7f0, 115, 370);

    this.camera = new THREE.PerspectiveCamera(BASE_FOV, initW / initH, 0.2, 750);
    this.camera.position.set(0, 8.5, 14.5);

    // Crisp 3-Light Golden-Hour + Cool-Cyan Rim Superhero Lighting Rig
    const hemi = new THREE.HemisphereLight(0xaeeeff, 0x241c38, 0.98);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff2da, 2.32);
    sun.position.set(52, 92, -74);
    this.scene.add(sun);

    const cyanRim = new THREE.DirectionalLight(0x38bdf8, 0.85);
    cyanRim.position.set(-55, 48, 68);
    this.scene.add(cyanRim);

    this.skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(480, 32, 20),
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

    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(380, 380),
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

    this.cityRenderer = new CityRenderer(sim.city, this.textures);
    this.scene.add(this.cityRenderer.group);

    this.movementVfx = new MovementVfx();
    this.destructionVfx = new DestructionVfx();
    this.scene.add(this.movementVfx.group, this.destructionVfx.group);

    this.heroModel = new HeroModel();
    this.scene.add(this.heroModel.root);

    this.blobShadowTex = createBlobShadowTexture();
    this.blobShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(2.2, 2.2),
      new THREE.MeshBasicMaterial({
        map: this.blobShadowTex,
        transparent: true,
        depthWrite: false,
      })
    );
    this.blobShadow.rotation.x = -Math.PI / 2;
    this.blobShadow.position.y = 0.03;
    this.scene.add(this.blobShadow);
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
    this.cityRenderer.sync(sim.city, sim.debris, sim.traffic);
    this.accumulateTraumaFromEvents(sim, destructionEvents, actionEvents);

    const p = sim.state.player;

    this.heroInterpPos.set(
      p.prevPos[0] + (p.pos[0] - p.prevPos[0]) * alpha,
      p.prevPos[1] + (p.pos[1] - p.prevPos[1]) * alpha,
      p.prevPos[2] + (p.pos[2] - p.prevPos[2]) * alpha
    );

    this.heroModel.root.position.copy(this.heroInterpPos);
    this.heroModel.root.rotation.y = p.yaw;

    const horizSpeed = Math.hypot(p.vel[0], p.vel[2]);
    this.heroModel.update(p, horizSpeed, frameDt);

    const surfaceY = sim.getGroundHeightAt(
      this.heroInterpPos.x,
      this.heroInterpPos.z,
      this.heroInterpPos.y
    );
    const heightAboveSurface = Math.max(0, this.heroInterpPos.y - surfaceY);
    const heightScale = Math.max(0.4, 1.0 - heightAboveSurface * 0.035);
    this.blobShadow.position.set(this.heroInterpPos.x, surfaceY + 0.03, this.heroInterpPos.z);
    this.blobShadow.scale.set(heightScale, heightScale, 1);

    this.movementVfx.update(sim, actionEvents, this.heroInterpPos, surfaceY, frameDt, particleScale);
    this.destructionVfx.update(sim, destructionEvents, actionEvents, frameDt, particleScale);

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

    this.camDesiredPos.set(camX, Math.max(rawCamY, camFloorY), camZ);
    this.camera.position.lerp(this.camDesiredPos, 0.25);

    this.shakeClock += frameDt;
    if (this.trauma > 0.001) {
      this.trauma = Math.max(0, this.trauma - frameDt * 1.9);
    }
    const shake = this.trauma * this.trauma;
    const shakeX = shake > 0.0005 ? Math.sin(this.shakeClock * 53.7) * 0.65 * shake : 0;
    const shakeY = shake > 0.0005 ? Math.cos(this.shakeClock * 47.1) * 0.55 * shake : 0;
    const shakeZ = shake > 0.0005 ? Math.sin(this.shakeClock * 61.3) * 0.65 * shake : 0;

    this.camera.position.x += shakeX * 0.6;
    this.camera.position.y += shakeY * 0.6;
    this.camera.position.z += shakeZ * 0.6;

    this.cameraTarget.set(
      this.heroInterpPos.x + shakeX * 0.45,
      this.heroInterpPos.y + 1.75 + lookUpLift + shakeY * 0.45,
      this.heroInterpPos.z + shakeZ * 0.45
    );
    this.camera.lookAt(this.cameraTarget);

    this.skyDome.position.copy(this.camera.position);

    this.renderer.render(this.scene, this.camera);
  }

  getDrawCalls(): number {
    return this.renderer.info.render.calls;
  }

  resetCity(sim: Simulation): void {
    this.scene.remove(this.cityRenderer.group);
    this.cityRenderer.dispose();
    this.cityRenderer = new CityRenderer(sim.city, this.textures);
    this.scene.add(this.cityRenderer.group);
    this.camera.position.set(0, 8.5, 14.5);
    this.trauma = 0;
    this.currentFov = BASE_FOV;
    this.camera.fov = BASE_FOV;
    this.camera.updateProjectionMatrix();
  }

  dispose(): void {
    this.heroModel.dispose();
    this.destructionVfx.dispose();
    this.movementVfx.dispose();
    this.cityRenderer.dispose();
    this.textures.dispose();
    this.blobShadowTex.dispose();
    this.blobShadow.geometry.dispose();
    (this.blobShadow.material as THREE.Material).dispose();
    this.skyDome.geometry.dispose();
    (this.skyDome.material as THREE.Material).dispose();
    this.ground.geometry.dispose();
    (this.ground.material as THREE.Material).dispose();
    this.renderer.dispose();
  }
}
