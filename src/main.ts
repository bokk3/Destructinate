import './styles/main.css';
import {
  DEFAULT_WORLD_SEED,
  FIXED_DT,
  MAX_ACCUMULATOR,
} from './shared/constants';
import { SoundEngine } from './audio/SoundEngine';
import { InputController } from './input/InputController';
import { ApiClient, generateSafeId } from './net/ApiClient';
import { GameRenderer } from './render/GameRenderer';
import { PerformanceScaler } from './render/PerformanceScaler';
import { CellKind } from './sim/CityTypes';
import { Simulation } from './sim/Simulation';
import type { DestructionEvent, HeroActionEvent, PlayerCommand } from './sim/protocol';
import { LocalLoopbackTransport } from './sim/transport';
import type { RunMode } from './sim/types';
import { HudController } from './ui/HudController';

function installMobileViewportLocks(): void {
  const prevent = (ev: Event) => {
    const target = ev.target;
    if (target instanceof Element && target.closest('.allow-touch-scroll')) {
      return;
    }
    ev.preventDefault();
  };

  document.addEventListener('touchmove', prevent, { passive: false });
  document.addEventListener('gesturestart', prevent, { passive: false });
  document.addEventListener('gesturechange', prevent, { passive: false });
  document.addEventListener('contextmenu', (ev) => ev.preventDefault());
}

function getRequiredElement<T extends HTMLElement | SVGElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required DOM element #${id}`);
  }
  return el as unknown as T;
}

function computeHitStopMs(
  sim: Simulation,
  destructionEvents: readonly DestructionEvent[],
  actionEvents: readonly HeroActionEvent[]
): number {
  for (let i = 0; i < actionEvents.length; i++) {
    const ev = actionEvents[i];
    if (ev.type === 'hypernova') return 62;
    if (ev.type === 'bounty_collapse') return 60;
    if (ev.type === 'building_collapse') return 58;
    if (ev.type === 'explosion') return 52;
    if (ev.type === 'slam' && ev.power >= 0.9) return 50;
    if (ev.type === 'jackpot') return 42;
  }

  for (let i = 0; i < destructionEvents.length; i++) {
    if (sim.city.kind[destructionEvents[i].cellId] === CellKind.Car) {
      return 38;
    }
  }

  if (destructionEvents.length >= 16) {
    return 34;
  }

  return 0;
}

function main(): void {
  installMobileViewportLocks();

  const canvas = getRequiredElement<HTMLCanvasElement>('game-canvas');
  const appEl = document.getElementById('app');
  const telemetryEl = document.getElementById('telemetry-text');

  canvas.addEventListener('webglcontextlost', (ev) => {
    ev.preventDefault();
  });

  const getViewportSize = (): [number, number] => {
    const w = Math.max(1, Math.round(appEl?.clientWidth || canvas.clientWidth || window.innerWidth || 360));
    const h = Math.max(1, Math.round(appEl?.clientHeight || canvas.clientHeight || window.innerHeight || 640));
    return [w, h];
  };

  let currentSeed = DEFAULT_WORLD_SEED;
  let currentRunId = generateSafeId();
  let transport = new LocalLoopbackTransport(currentSeed, 'hero-local');
  let sim = new Simulation(transport.worldSeed, transport.localActorId, 'sandbox');

  const [initW, initH] = getViewportSize();
  const perf = new PerformanceScaler(window.devicePixelRatio || 1, initW, initH);
  const renderer = new GameRenderer(canvas, perf.currentDpr, sim);
  const sound = new SoundEngine();
  const api = new ApiClient();

  const input = new InputController(transport.localActorId, {
    canvas,
    joystickBase: getRequiredElement<HTMLElement>('joystick-base'),
    joystickKnob: getRequiredElement<HTMLElement>('joystick-knob'),
    btnJump: getRequiredElement<HTMLButtonElement>('btn-jump'),
    btnJumpLabel: getRequiredElement<HTMLElement>('btn-jump-label'),
    btnJumpSub: getRequiredElement<HTMLElement>('btn-jump-sub'),
    jumpChargeCircle: getRequiredElement<SVGCircleElement>('jump-charge-circle'),
    btnPunch: getRequiredElement<HTMLButtonElement>('btn-punch'),
    btnSlam: getRequiredElement<HTMLButtonElement>('btn-slam'),
    btnSlamLabel: getRequiredElement<HTMLElement>('btn-slam-label'),
    btnDash: getRequiredElement<HTMLButtonElement>('btn-dash'),
    btnDashSub: getRequiredElement<HTMLElement>('btn-dash-sub'),
    btnUlt: getRequiredElement<HTMLButtonElement>('btn-ult'),
    btnUltPct: getRequiredElement<HTMLElement>('btn-ult-pct'),
    aimReticle: getRequiredElement<HTMLElement>('aim-reticle'),
  });

  const tickCommands: PlayerCommand[] = [];
  const frameDestructionEvents: DestructionEvent[] = [];
  const frameActionEvents: HeroActionEvent[] = [];

  let hitStopMs = 0;
  let accumulator = 0;

  const startNewRun = (mode: RunMode, nextSeed: number): void => {
    currentSeed = nextSeed >>> 0;
    currentRunId = generateSafeId();
    transport.dispose();
    transport = new LocalLoopbackTransport(currentSeed, 'hero-local');
    sim = new Simulation(transport.worldSeed, transport.localActorId, mode);
    renderer.resetCity(sim);
    hud.resetForNewRun(sim);
    hitStopMs = 0;
    accumulator = 0;
  };

  const makeFreshSeed = (): number => {
    return ((Date.now() ^ (sim.state.tick * 2654435761)) >>> 0) || DEFAULT_WORLD_SEED;
  };

  const hud = new HudController(
    api,
    {
      onToggleMode: () => {
        const nextMode: RunMode = sim.state.mode === 'blitz' ? 'sandbox' : 'blitz';
        sim.setMode(nextMode);
      },
      onNewCity: () => {
        startNewRun(sim.state.mode, makeFreshSeed());
      },
      onToggleMute: () => {
        sound.unlock();
        return sound.toggleMute();
      },
      onToggleMusic: () => {
        sound.unlock();
        return sound.toggleMusic();
      },
      onPlayAgain: () => {
        startNewRun('blitz', makeFreshSeed());
      },
      onPlaySeed: (seed: number) => {
        startNewRun('blitz', seed);
      },
      onSwitchToSandbox: () => {
        sim.setMode('sandbox');
      },
      onModalVisibilityChange: (open: boolean) => {
        input.setModalOpen(open);
      },
      getCurrentRunId: () => currentRunId,
      getLatestSim: () => sim,
    },
    sound.isMuted(),
    sound.isMusicMuted()
  );

  void hud.refreshCareerProfile();

  const syncViewport = (): void => {
    const [w, h] = getViewportSize();
    if (perf.onViewportResize(w, h)) {
      renderer.setDpr(perf.currentDpr, w, h);
    } else {
      renderer.resize(w, h);
    }
  };

  window.addEventListener('resize', syncViewport);
  window.visualViewport?.addEventListener('resize', syncViewport);
  if (typeof ResizeObserver !== 'undefined' && appEl) {
    const ro = new ResizeObserver(() => syncViewport());
    ro.observe(appEl);
  }

  let lastTimeMs = performance.now();
  let frameCounter = 0;

  const frame = (nowMs: number): void => {
    const rawDtSec = Math.min((nowMs - lastTimeMs) / 1000, MAX_ACCUMULATOR);
    const frameMs = nowMs - lastTimeMs;
    lastTimeMs = nowMs;

    if (perf.recordFrame(frameMs)) {
      const [w, h] = getViewportSize();
      renderer.setDpr(perf.currentDpr, w, h);
    }

    input.updateCameraAutoAlign(rawDtSec, sim.state.player);

    frameDestructionEvents.length = 0;
    frameActionEvents.length = 0;

    if (hitStopMs > 0) {
      hitStopMs = Math.max(0, hitStopMs - frameMs);
    } else {
      accumulator += rawDtSec;

      while (accumulator >= FIXED_DT) {
        input.emitTickCommands(sim, transport);

        tickCommands.length = 0;
        transport.drainCommands(tickCommands);
        sim.step(tickCommands);
        transport.publishEvents(sim.events);

        for (let i = 0; i < sim.events.length; i++) {
          frameDestructionEvents.push(sim.events[i]);
        }
        for (let i = 0; i < sim.actionEvents.length; i++) {
          frameActionEvents.push(sim.actionEvents[i]);
        }

        accumulator -= FIXED_DT;
      }

      const freezeDuration = computeHitStopMs(sim, frameDestructionEvents, frameActionEvents);
      if (freezeDuration > 0) {
        hitStopMs = freezeDuration;
      }
    }

    const p = sim.state.player;
    const speed3d = Math.hypot(p.vel[0], p.vel[1], p.vel[2]);
    sound.updateFrame(speed3d, p.jumpCharge, p.grounded, p.combo, p.overdriveTimer > 0);
    sound.processEvents(sim, frameDestructionEvents, frameActionEvents);

    input.syncHud(p);
    hud.update(
      sim,
      renderer,
      input.cameraYaw,
      frameDestructionEvents,
      frameActionEvents,
      rawDtSec
    );

    const alpha = hitStopMs > 0 ? 1.0 : accumulator / FIXED_DT;
    renderer.render(
      sim,
      alpha,
      rawDtSec,
      input.cameraYaw,
      input.cameraPitch,
      frameDestructionEvents,
      frameActionEvents,
      perf.particleBudgetScale,
      input.cameraZoom
    );

    frameCounter += 1;
    if (telemetryEl && frameCounter % 15 === 0) {
      telemetryEl.textContent = `${perf.fps} FPS · ${perf.emaFrameMs.toFixed(1)}ms · DPR ${perf.currentDpr.toFixed(2)} · Draws ${renderer.getDrawCalls()} · Debris ${sim.debris.activeCount}`;
    }

    requestAnimationFrame(frame);
  };

  requestAnimationFrame(frame);
}

main();
