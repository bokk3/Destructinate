import * as THREE from 'three';
import { CellKind } from '../sim/CityTypes';
import type { Simulation } from '../sim/Simulation';
import type { DestructionEvent, HeroActionEvent } from '../sim/protocol';
import { CityRenderer } from './CityRenderer';
import { DestructionVfx } from './DestructionVfx';
import { MovementVfx } from './MovementVfx';
import { TMP_VEC3_A, TMP_VEC3_B, TMP_VEC3_C } from './scratch';

export interface ProjectedScreenPos {
  x: number;
  y: number;
  visible: boolean;
}

const BASE_FOV = 62;

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    float h = clamp(vWorldDir.y * 0.5 + 0.5, 0.0, 1.0);
    vec3 horizon = vec3(1.0, 0.62, 0.42);   // warm sunset coral-gold
    vec3 midSky  = vec3(0.16, 0.78, 0.96);  // vibrant cyan
    vec3 zenith  = vec3(0.08, 0.34, 0.88);  // electric cobalt blue
    vec3 col = mix(horizon, midSky, smoothstep(0.46, 0.64, h));
    col = mix(col, zenith, smoothstep(0.62, 0.96, h));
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
    grad.addColorStop(0, 'rgba(10, 16, 36, 0.58)');
    grad.addColorStop(0.6, 'rgba(10, 16, 36, 0.24)');
    grad.addColorStop(1, 'rgba(10, 16, 36, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export class GameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;

  private readonly cityRenderer: CityRenderer;
  private readonly movementVfx: MovementVfx;
  private readonly destructionVfx: DestructionVfx;
  private readonly heroGroup: THREE.Group;
  private readonly heroVisual: THREE.Group;
  private readonly heroCape: THREE.Mesh;
  private readonly blobShadow: THREE.Mesh;
  private readonly skyDome: THREE.Mesh;
  private readonly cameraTarget = new THREE.Vector3();

  private trauma = 0;
  private shakeClock = 0;
  private currentFov = BASE_FOV;

  constructor(canvas: HTMLCanvasElement, initialDpr: number, sim: Simulation) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.setPixelRatio(initialDpr);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = false;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x6bd4f5, 0.0022);

    this.camera = new THREE.PerspectiveCamera(
      BASE_FOV,
      window.innerWidth / Math.max(1, window.innerHeight),
      0.2,
      650
    );
    this.camera.position.set(0, 11, 18);

    // Vibrant stylized daylight / sunset-pop lighting
    const hemi = new THREE.HemisphereLight(0xa5ecff, 0x3b3556, 1.2);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff1d6, 1.85);
    sun.position.set(55, 95, 40);
    this.scene.add(sun);

    // Procedural sky dome
    this.skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(460, 24, 16),
      new THREE.ShaderMaterial({
        vertexShader: SKY_VERTEX_SHADER,
        fragmentShader: SKY_FRAGMENT_SHADER,
        side: THREE.BackSide,
        depthWrite: false,
      })
    );
    this.scene.add(this.skyDome);

    // Base asphalt road ground plane
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(360, 360),
      new THREE.MeshLambertMaterial({ color: 0x1e293b })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = 0;
    this.scene.add(ground);

    // Procedural instanced city & debris renderer
    this.cityRenderer = new CityRenderer(sim.city);
    this.scene.add(this.cityRenderer.group);

    // Phase 3 movement VFX & Phase 4 destruction VFX
    this.movementVfx = new MovementVfx();
    this.destructionVfx = new DestructionVfx();
    this.scene.add(this.movementVfx.group, this.destructionVfx.group);

    // Superhero character hierarchy (outer pos/yaw, inner procedural pose)
    this.heroGroup = new THREE.Group();
    this.heroVisual = new THREE.Group();
    this.heroGroup.add(this.heroVisual);

    const torso = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.5, 1.0, 6, 12),
      new THREE.MeshStandardMaterial({ color: 0xff4b3e, roughness: 0.35, metalness: 0.1 })
    );
    torso.position.y = 1.02;
    this.heroVisual.add(torso);

    const visor = new THREE.Mesh(
      new THREE.BoxGeometry(0.6, 0.22, 0.34),
      new THREE.MeshBasicMaterial({ color: 0x38f9ff })
    );
    visor.position.set(0, 1.58, 0.36);
    this.heroVisual.add(visor);

    this.heroCape = new THREE.Mesh(
      new THREE.BoxGeometry(0.74, 1.15, 0.08),
      new THREE.MeshStandardMaterial({ color: 0xffc837, roughness: 0.45 })
    );
    this.heroCape.position.set(0, 1.0, -0.45);
    this.heroCape.rotation.x = 0.18;
    this.heroVisual.add(this.heroCape);

    this.scene.add(this.heroGroup);

    // Crisp ground/rooftop-projected blob shadow
    const shadowTex = createBlobShadowTexture();
    this.blobShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(2.1, 2.1),
      new THREE.MeshBasicMaterial({
        map: shadowTex,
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
      if (ev.type === 'building_collapse') {
        this.addTrauma(0.72);
      } else if (ev.type === 'slam' && ev.power >= 0.9) {
        this.addTrauma(0.65);
      } else if (ev.type === 'super_jump') {
        this.addTrauma(0.32);
      } else if (ev.type === 'punch') {
        this.addTrauma(0.24);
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

  setDpr(dpr: number): void {
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
  }

  resize(width: number, height: number): void {
    const safeH = Math.max(1, height);
    this.camera.aspect = width / safeH;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, safeH, false);
  }

  projectWorldToScreen(
    wx: number,
    wy: number,
    wz: number,
    viewportW: number,
    viewportH: number,
    out: ProjectedScreenPos
  ): void {
    TMP_VEC3_C.set(wx, wy, wz).project(this.camera);
    if (TMP_VEC3_C.z > 1 || TMP_VEC3_C.z < -1) {
      out.visible = false;
      return;
    }
    out.x = (TMP_VEC3_C.x * 0.5 + 0.5) * viewportW;
    out.y = (-TMP_VEC3_C.y * 0.5 + 0.5) * viewportH;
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
    particleScale: number
  ): void {
    this.cityRenderer.sync(sim.city, sim.debris);
    this.accumulateTraumaFromEvents(sim, destructionEvents, actionEvents);

    const p = sim.state.player;

    TMP_VEC3_A.set(
      p.prevPos[0] + (p.pos[0] - p.prevPos[0]) * alpha,
      p.prevPos[1] + (p.pos[1] - p.prevPos[1]) * alpha,
      p.prevPos[2] + (p.pos[2] - p.prevPos[2]) * alpha
    );

    this.heroGroup.position.copy(TMP_VEC3_A);
    this.heroGroup.rotation.y = p.yaw;

    // Procedural superhero pose feedback
    const speedSq = p.vel[0] * p.vel[0] + p.vel[2] * p.vel[2];
    const horizSpeed = Math.sqrt(speedSq);
    if (p.jumpCharge > 0.02 && p.grounded) {
      const squash = 1 - p.jumpCharge * 0.34;
      const widen = 1 + p.jumpCharge * 0.22;
      this.heroVisual.scale.set(widen, squash, widen);
      this.heroVisual.rotation.set(p.jumpCharge * 0.25, 0, 0);
    } else if (p.isSlamming) {
      this.heroVisual.scale.set(0.9, 1.15, 0.9);
      this.heroVisual.rotation.set(0.95, 0, 0);
    } else if (p.onWall && !p.grounded) {
      this.heroVisual.scale.set(1, 1, 1);
      this.heroVisual.rotation.set(-0.22, 0, 0);
    } else if (p.dashTimer > 0) {
      this.heroVisual.scale.set(0.92, 1.04, 1.12);
      this.heroVisual.rotation.set(0.55, 0, 0);
    } else {
      this.heroVisual.scale.set(1, 1, 1);
      this.heroVisual.rotation.set(Math.min(0.32, horizSpeed * 0.013), 0, 0);
    }

    this.heroCape.rotation.x = 0.16 + Math.min(0.95, horizSpeed * 0.034);

    const surfaceY = sim.getGroundHeightAt(TMP_VEC3_A.x, TMP_VEC3_A.z, TMP_VEC3_A.y);
    const heightAboveSurface = Math.max(0, TMP_VEC3_A.y - surfaceY);
    const heightScale = Math.max(0.4, 1.0 - heightAboveSurface * 0.035);
    this.blobShadow.position.set(TMP_VEC3_A.x, surfaceY + 0.03, TMP_VEC3_A.z);
    this.blobShadow.scale.set(heightScale, heightScale, 1);

    this.movementVfx.update(sim, actionEvents, TMP_VEC3_A, surfaceY, frameDt, particleScale);
    this.destructionVfx.update(sim, destructionEvents, actionEvents, frameDt, particleScale);

    // Dynamic FOV kick during Dashes, Super Jumps & Meteor Slams
    const targetFov =
      BASE_FOV +
      (p.dashTimer > 0 ? 11 : 0) +
      (p.isSlamming ? 10 : 0) +
      (p.vel[1] > 24 ? 7 : 0) +
      Math.min(7, Math.max(0, horizSpeed - 18) * 0.4);
    this.currentFov += (targetFov - this.currentFov) * Math.min(1, frameDt * 9);
    if (Math.abs(this.currentFov - this.camera.fov) > 0.05) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    // Spherical 3D orbit camera with subtle speed pull-back & ground clamp
    const camDistance = 14.2 + Math.min(3.2, horizSpeed * 0.09);
    const cosPitch = Math.cos(cameraPitch);
    const sinPitch = Math.sin(cameraPitch);
    const camX = TMP_VEC3_A.x + Math.sin(cameraYaw) * cosPitch * camDistance;
    const camZ = TMP_VEC3_A.z + Math.cos(cameraYaw) * cosPitch * camDistance;
    const rawCamY = TMP_VEC3_A.y + 2.2 + sinPitch * camDistance;
    const camFloorY = sim.getGroundHeightAt(camX, camZ, rawCamY) + 1.1;

    TMP_VEC3_B.set(camX, Math.max(rawCamY, camFloorY), camZ);
    this.camera.position.lerp(TMP_VEC3_B, 0.24);

    // Trauma-based screen shake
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
      TMP_VEC3_A.x + shakeX * 0.45,
      TMP_VEC3_A.y + 1.85 + shakeY * 0.45,
      TMP_VEC3_A.z + shakeZ * 0.45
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
    const nextCity = new CityRenderer(sim.city);
    (this as unknown as { cityRenderer: CityRenderer }).cityRenderer = nextCity;
    this.scene.add(nextCity.group);
    this.trauma = 0;
    this.currentFov = BASE_FOV;
    this.camera.fov = BASE_FOV;
    this.camera.updateProjectionMatrix();
  }

  dispose(): void {
    this.destructionVfx.dispose();
    this.movementVfx.dispose();
    this.cityRenderer.dispose();
    this.renderer.dispose();
  }
}
