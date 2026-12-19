import './styles/main.css';
import {
  DEFAULT_WORLD_SEED,
  FIXED_DT,
  MAX_ACCUMULATOR,
} from './shared/constants';
import { SoundEngine } from './audio/SoundEngine';
import { InputController } from './input/InputController';
import { ApiClient, generateSafeId } from './net/ApiClient';
import { PvpNetworkManager } from './net/PvpNetworkManager';
import type { PvpPlayerPosePacket, PvpRosterPlayer } from './net/PvpProtocol';
import { ShardClient, type ShardPeerInfo } from './net/ShardClient';
import { GameRenderer } from './render/GameRenderer';
import { PerformanceScaler } from './render/PerformanceScaler';
import { evaluateProgressUnlocks } from './shared/missionsAndAchievements';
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
  // Crisp comic micro-impacts only on signature moments (never routine brick breaks)
  for (let i = 0; i < actionEvents.length; i++) {
    const ev = actionEvents[i];
    if (ev.type === 'hypernova') return 32;
    if (ev.type === 'bounty_collapse') return 28;
    if (ev.type === 'building_collapse') return 26;
    if (ev.type === 'explosion') return 22;
    if (ev.type === 'slam' && ev.power >= 0.9) return 22;
    if (ev.type === 'jackpot') return 18;
  }

  for (let i = 0; i < destructionEvents.length; i++) {
    if (sim.city.kind[destructionEvents[i].cellId] === CellKind.Car) {
      return 16;
    }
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
    btnFire: getRequiredElement<HTMLButtonElement>('btn-fire'),
    btnFireSub: getRequiredElement<HTMLElement>('btn-fire-sub'),
    aimReticle: getRequiredElement<HTMLElement>('aim-reticle'),
    gripMeter: getRequiredElement<HTMLElement>('grip-meter'),
    gripFill: getRequiredElement<HTMLElement>('grip-fill'),
  });

  const tickCommands: PlayerCommand[] = [];
  const frameDestructionEvents: DestructionEvent[] = [];
  const frameActionEvents: HeroActionEvent[] = [];
  const pendingRemoteDestructionEvents: DestructionEvent[] = [];
  const shatteredIdsScratch: number[] = [];
  const seenFirstPoseIds = new Set<string>();

  let hitStopMs = 0;
  let hitStopCooldownMs = 0;
  let welcomeOpen = true;
  let hudModalOpen = false;
  let selectedWelcomeMode: 'social' | 'sandbox' | 'blitz' | 'pvp' = 'social';
  let lastShardCityRevision = -1;
  let accumulator = 0;
  let poseSendAccum = 0;
  let progressSyncAccum = 0;
  let progressDirty = false;
  let prevTrackedXp = 0;
  let prevTrackedAmmo = sim.state.player.ammo;
  let wasLocalKo = false;
  let latestRoster: PvpRosterPlayer[] = [];

  const syncCareerIntoSim = (forceExact = false): void => {
    if (sim.state.mode !== 'sandbox') return;
    const savedXp = Math.max(
      api.getCachedProfile().total_xp,
      api.getProgress().stats.totalXpEarned
    );
    sim.applyPersistedCareer(savedXp, forceExact);
    prevTrackedXp = sim.state.player.xp;
    prevTrackedAmmo = sim.state.player.ammo;
  };

  // Immediately restore locally cached career level before network finishes
  syncCareerIntoSim(false);

  const checkProgressUnlocks = (forceSync = false): void => {
    const prog = api.getProgress();
    const res = evaluateProgressUnlocks(prog);
    if (res.newlyCompletedMissions.length > 0 || res.newlyUnlockedAchievements.length > 0) {
      if (res.bonusXp > 0) {
        if (sim.state.mode === 'sandbox') {
          sim.grantCombatXp(res.bonusXp, 2);
          prevTrackedXp = sim.state.player.xp;
        }
        prog.stats.totalXpEarned += res.bonusXp;
      }
      if (res.newlyCompletedMissions.length > 0) {
        const m = res.newlyCompletedMissions[0];
        hud.showPublicToast(`MISSION COMPLETE: ${m.title.toUpperCase()} (+${m.rewardXp} XP)`);
      } else {
        const a = res.newlyUnlockedAchievements[0];
        hud.showPublicToast(`${a.icon} ACHIEVEMENT: ${a.title.toUpperCase()}!`);
      }
      api.saveLocalProgress(prog);
      progressDirty = false;
      progressSyncAccum = 0;
      void api.syncProgressToServer().then(() => hud.refreshProgressUi());
      hud.refreshProgressUi();
    } else if (forceSync) {
      api.saveLocalProgress(prog);
      progressDirty = false;
      progressSyncAccum = 0;
      void api.syncProgressToServer().then(() => hud.refreshProgressUi());
      hud.refreshProgressUi();
    }
  };

  const outboundPose: PvpPlayerPosePacket = {
    id: '',
    p: [0, 0, 0],
    v: [0, 0, 0],
    y: 0,
    f: 0,
    jc: 0,
    ju: 0,
    ps: 0,
    pt: 0,
    dt: 0,
    ot: 0,
    hp: 100,
    inv: 0,
    ko: 0,
  };

  const sendImmediatePose = (): void => {
    if (!pvp.inMatch && !shard.inShard) return;
    const p = sim.state.player;
    outboundPose.id = pvp.inMatch ? pvp.localPeerId : shard.localPeerId;
    outboundPose.p[0] = p.pos[0];
    outboundPose.p[1] = p.pos[1];
    outboundPose.p[2] = p.pos[2];
    outboundPose.v[0] = p.vel[0];
    outboundPose.v[1] = p.vel[1];
    outboundPose.v[2] = p.vel[2];
    outboundPose.y = p.yaw;
    outboundPose.f =
      (p.grounded ? 1 : 0) | (p.onWall ? 2 : 0) | (p.isSlamming ? 4 : 0);
    outboundPose.jc = p.jumpCharge;
    outboundPose.ju = p.jumpsUsed;
    outboundPose.ps = p.punchComboStep;
    outboundPose.pt = p.punchAnimTimer;
    outboundPose.dt = p.dashTimer;
    outboundPose.ot = p.overdriveTimer;
    outboundPose.hp = p.hp;
    outboundPose.inv = p.invulnTimer;
    outboundPose.ko = p.koRespawnTimer;
    if (pvp.inMatch) {
      pvp.sendPose(outboundPose);
    } else if (shard.inShard) {
      shard.sendPose(outboundPose);
    }
  };

  const makeFreshSeed = (): number => {
    return ((Date.now() ^ (sim.state.tick * 2654435761)) >>> 0) || DEFAULT_WORLD_SEED;
  };

  const startNewRun = (mode: RunMode, nextSeed: number): void => {
    if (shard.inShard && mode === 'blitz') {
      shard.leaveShard(false);
    }
    currentSeed = nextSeed >>> 0;
    currentRunId = generateSafeId();
    transport.dispose();
    transport = new LocalLoopbackTransport(currentSeed, 'hero-local');
    sim = new Simulation(transport.worldSeed, transport.localActorId, mode);
    if (mode === 'sandbox') {
      syncCareerIntoSim(true);
    } else {
      prevTrackedXp = 0;
      prevTrackedAmmo = sim.state.player.ammo;
    }
    renderer.resetCity(sim);
    hud.resetForNewRun(sim);
    hitStopMs = 0;
    accumulator = 0;
  };

  const syncRemoteRosterToSim = (roster: readonly PvpRosterPlayer[]): void => {
    latestRoster = roster.map((r) => ({ ...r }));
    const localPeerId = pvp.localPeerId;
    sim.state.player.colorSlot = pvp.assignedSlot;

    const aliveIds = new Set<string>();
    for (let i = 0; i < roster.length; i++) {
      const entry = roster[i];
      if (entry.peerId === localPeerId) {
        sim.state.player.kos = entry.kos;
        sim.state.player.deaths = entry.deaths;
        sim.state.player.colorSlot = entry.colorSlot;
        continue;
      }
      aliveIds.add(entry.peerId);
      const rp = sim.upsertRemotePlayer(entry.peerId, entry.handle, entry.colorSlot);
      rp.hp = entry.hp;
      rp.maxHp = entry.maxHp;
      rp.kos = entry.kos;
      rp.deaths = entry.deaths;
    }

    for (let i = sim.remotePlayers.length - 1; i >= 0; i--) {
      if (!aliveIds.has(sim.remotePlayers[i].actorId)) {
        sim.removeRemotePlayer(sim.remotePlayers[i].actorId);
      }
    }

    hud.updatePvpRoster(
      roster,
      pvp.hostedRoomCode,
      pvp.hostedTargetKos,
      pvp.hostedMaxPlayers,
      localPeerId,
      pvp.pingMs
    );
  };

  const pvp: PvpNetworkManager = new PvpNetworkManager(
    api.getHandle(),
    {
      getWorldSeed: () => sim.state.seed,
      getDestroyedCellIds: () => sim.city.getDestroyedCellIds(),
      getNextRematchSeed: () => makeFreshSeed(),
    },
    {
      onPresenceUpdated: (snap) => {
        hud.updatePvpPresence(snap);
      },
      onStatusChange: (status, detail) => {
        hud.updatePvpStatus(status, detail);
        if (status === 'disconnected') {
          latestRoster = [];
          wasLocalKo = false;
          seenFirstPoseIds.clear();
          pendingRemoteDestructionEvents.length = 0;
          sim.clearRemotePlayers();
          sim.state.player.colorSlot = 0;
          sim.state.player.hp = 100;
          sim.state.player.koRespawnTimer = 0;
          sim.state.player.invulnTimer = 0;
          if (detail) {
            hud.showPublicToast(detail.toUpperCase());
          }
        }
      },
      onWelcome: (msg) => {
        currentSeed = msg.worldSeed >>> 0;
        currentRunId = generateSafeId();
        seenFirstPoseIds.clear();
        pendingRemoteDestructionEvents.length = 0;
        transport.dispose();
        transport = new LocalLoopbackTransport(currentSeed, 'hero-local');
        sim = new Simulation(transport.worldSeed, transport.localActorId, 'sandbox', false);
        sim.city.applyDestroyedCellIds(msg.destroyedCellIds);
        sim.spawnLocalAtSlot(msg.assignedSlot, true);
        syncCareerIntoSim(true);
        wasLocalKo = false;
        syncRemoteRosterToSim(msg.roster);
        renderer.resetCity(sim);
        hud.resetForNewRun(sim);
        hud.closePvpModal();
        hud.showPublicToast(`JOINED ROOM ${msg.roomCode}!`);
        hitStopMs = 0;
        accumulator = 0;
        sendImmediatePose();
      },
      onRosterSync: (roster) => {
        const prevRemoteCount = sim.remotePlayers.length;
        syncRemoteRosterToSim(roster);
        // Push our exact live pose immediately whenever a challenger joins (even if our tab is unfocused)
        if (sim.remotePlayers.length >= prevRemoteCount && pvp.inMatch) {
          sendImmediatePose();
        }
      },
      onRemotePose: (pose) => {
        let rp = null;
        for (let i = 0; i < sim.remotePlayers.length; i++) {
          if (sim.remotePlayers[i].actorId === pose.id) {
            rp = sim.remotePlayers[i];
            break;
          }
        }
        if (!rp) return;

        if (pose.pt > 0.16 && rp.punchAnimTimer <= 0.05) {
          renderer.queueRemoteActionEvent({
            type: 'punch',
            tick: sim.state.tick,
            actorId: rp.actorId,
            pos: [pose.p[0], pose.p[1] + 1.0, pose.p[2]],
            power: pose.ps >= 2 ? 1.3 : 1.0,
          });
        }
        const incomingSlam = (pose.f & 4) !== 0;
        const incomingGrounded = (pose.f & 1) !== 0;
        if (!incomingSlam && rp.isSlamming && incomingGrounded) {
          renderer.queueRemoteActionEvent({
            type: 'slam',
            tick: sim.state.tick,
            actorId: rp.actorId,
            pos: [pose.p[0], pose.p[1], pose.p[2]],
            power: 1.0,
          });
        }

        const isFirstPose = !seenFirstPoseIds.has(pose.id);
        if (isFirstPose) {
          seenFirstPoseIds.add(pose.id);
        }

        const jumpDistSq =
          (pose.p[0] - rp.pos[0]) * (pose.p[0] - rp.pos[0]) +
          (pose.p[1] - rp.pos[1]) * (pose.p[1] - rp.pos[1]) +
          (pose.p[2] - rp.pos[2]) * (pose.p[2] - rp.pos[2]);

        rp.targetPos[0] = pose.p[0];
        rp.targetPos[1] = pose.p[1];
        rp.targetPos[2] = pose.p[2];
        if (isFirstPose || jumpDistSq > 40 * 40) {
          rp.pos[0] = pose.p[0];
          rp.pos[1] = pose.p[1];
          rp.pos[2] = pose.p[2];
          rp.prevPos[0] = pose.p[0];
          rp.prevPos[1] = pose.p[1];
          rp.prevPos[2] = pose.p[2];
          rp.yaw = pose.y;
        }
        rp.vel[0] = pose.v[0];
        rp.vel[1] = pose.v[1];
        rp.vel[2] = pose.v[2];
        rp.targetYaw = pose.y;
        rp.grounded = incomingGrounded;
        rp.onWall = (pose.f & 2) !== 0;
        rp.isSlamming = incomingSlam;
        rp.jumpCharge = pose.jc;
        rp.jumpsUsed = pose.ju;
        rp.punchComboStep = pose.ps;
        rp.punchAnimTimer = pose.pt;
        rp.dashTimer = pose.dt;
        rp.overdriveTimer = pose.ot;
        rp.hp = pose.hp;
        rp.invulnTimer = pose.inv;
        rp.koRespawnTimer = pose.ko;
      },
      onRemoteWorldRadial: (msg) => {
        const beforeLen = sim.events.length;
        const hits = sim.applyRemoteWorldRadial(msg.id, msg.pos, msg.r, msg.dmg, msg.imp, msg.dt);
        for (
          let i = beforeLen;
          i < sim.events.length && pendingRemoteDestructionEvents.length < 256;
          i++
        ) {
          pendingRemoteDestructionEvents.push(sim.events[i]);
        }
        if (hits > 0 || msg.dt === 'slam') {
          renderer.queueRemoteActionEvent({
            type: msg.dt === 'wallkick' ? 'wallkick' : msg.dt === 'punch' ? 'punch' : 'slam',
            tick: sim.state.tick,
            actorId: msg.id,
            pos: [msg.pos[0], msg.pos[1], msg.pos[2]],
            power: msg.r >= 7 ? 1.2 : 0.95,
          });
        }
      },
      onPvpDamage: (msg) => {
        hud.spawnCombatPopup(
          `-${msg.damage} HP`,
          msg.impactPos[0],
          msg.impactPos[1] + 0.8,
          msg.impactPos[2],
          'damage'
        );
        renderer.queueRemoteActionEvent({
          type: msg.move === 'slam' || msg.move === 'hypernova' ? 'slam' : 'punch',
          tick: sim.state.tick,
          actorId: msg.attackerId,
          pos: [msg.impactPos[0], msg.impactPos[1], msg.impactPos[2]],
          power: msg.damage >= 28 ? 1.35 : 1.0,
        });

        if (msg.targetId === pvp.localPeerId) {
          sim.applyLocalPvpDamage(msg.newHp, msg.impulse[0], msg.impulse[1], msg.impulse[2]);
          renderer.addTrauma(0.55);
          hud.triggerDamageFlash();
          sound.playPvpHit(true, msg.newHp <= 0);
        } else {
          for (let i = 0; i < sim.remotePlayers.length; i++) {
            const rp = sim.remotePlayers[i];
            if (rp.actorId === msg.targetId) {
              rp.hp = msg.newHp;
              if (msg.newHp <= 0) {
                rp.koRespawnTimer = 2.4;
              }
              break;
            }
          }
          if (msg.attackerId === pvp.localPeerId) {
            sim.grantCombatXp(120, 2);
            sound.playPvpHit(false, msg.newHp <= 0);
            api.getProgress().stats.pvpHits += 1;
            progressDirty = true;
            checkProgressUnlocks();
          }
        }

        if (latestRoster.length > 0) {
          for (let i = 0; i < latestRoster.length; i++) {
            if (latestRoster[i].peerId === msg.targetId) {
              latestRoster[i].hp = msg.newHp;
              break;
            }
          }
          hud.updatePvpRoster(
            latestRoster,
            pvp.hostedRoomCode,
            pvp.hostedTargetKos,
            pvp.hostedMaxPlayers,
            pvp.localPeerId,
            pvp.pingMs
          );
        }
      },
      onPvpKo: (msg) => {
        renderer.queueRemoteActionEvent({
          type: 'explosion',
          tick: sim.state.tick,
          actorId: msg.attackerId,
          pos: [msg.impactPos[0], msg.impactPos[1], msg.impactPos[2]],
          power: 1.2,
        });
        hud.showPublicToast(`${msg.attackerName} KO'd ${msg.targetName}!`);
        if (msg.attackerId === pvp.localPeerId) {
          sim.grantCombatXp(400, 5);
          api.getProgress().stats.pvpKos += 1;
          checkProgressUnlocks(true);
        }
      },
      onPvpRespawn: (msg) => {
        if (msg.actorId !== pvp.localPeerId) {
          for (let i = 0; i < sim.remotePlayers.length; i++) {
            const rp = sim.remotePlayers[i];
            if (rp.actorId === msg.actorId) {
              rp.pos[0] = msg.pos[0];
              rp.pos[1] = msg.pos[1];
              rp.pos[2] = msg.pos[2];
              rp.prevPos[0] = msg.pos[0];
              rp.prevPos[1] = msg.pos[1];
              rp.prevPos[2] = msg.pos[2];
              rp.targetPos[0] = msg.pos[0];
              rp.targetPos[1] = msg.pos[1];
              rp.targetPos[2] = msg.pos[2];
              rp.vel[0] = 0;
              rp.vel[1] = 0;
              rp.vel[2] = 0;
              rp.hp = msg.hp;
              rp.koRespawnTimer = 0;
              rp.invulnTimer = 2.2;
              break;
            }
          }
        }
        renderer.queueRemoteActionEvent({
          type: 'level_up',
          tick: sim.state.tick,
          actorId: msg.actorId,
          pos: [msg.pos[0], msg.pos[1], msg.pos[2]],
          power: 1,
        });
      },
      onMatchOver: (msg) => {
        if (msg.winnerId === pvp.localPeerId) {
          api.getProgress().stats.pvpWins += 1;
          checkProgressUnlocks(true);
        }
        hud.showPvpVictory(msg.winnerName, msg.winnerSlot, msg.roster, pvp.role === 'HOST');
      },
      onRematch: (msg) => {
        currentSeed = msg.worldSeed >>> 0;
        currentRunId = generateSafeId();
        seenFirstPoseIds.clear();
        pendingRemoteDestructionEvents.length = 0;
        transport.dispose();
        transport = new LocalLoopbackTransport(currentSeed, 'hero-local');
        sim = new Simulation(transport.worldSeed, transport.localActorId, 'sandbox', false);
        sim.spawnLocalAtSlot(pvp.assignedSlot, true);
        syncCareerIntoSim(true);
        wasLocalKo = false;
        syncRemoteRosterToSim(msg.roster);
        renderer.resetCity(sim);
        hud.resetForNewRun(sim);
        hud.hidePvpVictory();
        hud.showPublicToast('NEW ARENA REMATCH — FIGHT!');
        hitStopMs = 0;
        accumulator = 0;
        sendImmediatePose();
      },
      onPingUpdated: (pingMs) => {
        hud.updatePvpPing(pingMs);
      },
    }
  );

  const hud = new HudController(
    api,
    {
      onToggleMode: () => {
        if (pvp.inMatch) {
          hud.showPublicToast('LEAVE PVP FOR SOLO 2M BLITZ');
          return;
        }
        if (sim.state.mode === 'blitz') {
          startNewRun('sandbox', makeFreshSeed());
          hud.showPublicToast('MEGACITY FREE ROAM — PRESS M FOR MAP');
        } else {
          startNewRun('blitz', makeFreshSeed());
          hud.showPublicToast('2-MINUTE BLITZ STARTED — GO!');
        }
      },
      onNewCity: () => {
        if (pvp.inMatch) {
          if (pvp.role === 'HOST') {
            pvp.requestRematch();
          } else {
            hud.showPublicToast('ONLY HOST CAN REGENERATE PVP CITY');
          }
          return;
        }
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
        if (pvp.inMatch) {
          if (pvp.role === 'HOST') pvp.requestRematch();
          return;
        }
        startNewRun('blitz', makeFreshSeed());
      },
      onPlaySeed: (seed: number) => {
        if (pvp.inMatch) {
          hud.showPublicToast('LEAVE PVP TO PLAY CUSTOM SEEDS');
          return;
        }
        startNewRun('blitz', seed);
      },
      onSwitchToSandbox: () => {
        sim.setMode('sandbox');
      },
      onModalVisibilityChange: (open: boolean) => {
        hudModalOpen = open;
        input.setModalOpen(open || welcomeOpen);
      },
      getCurrentRunId: () => currentRunId,
      getLatestSim: () => sim,
      onPvpQuickMatch: async (onStatus, isCancelled) => {
        sim.setMode('sandbox');
        sim.state.player.hp = sim.state.player.maxHp;
        sim.state.player.kos = 0;
        sim.state.player.deaths = 0;
        await pvp.quickMatch(onStatus, isCancelled);
        if (pvp.inMatch) {
          sim.state.player.colorSlot = pvp.assignedSlot;
          sendImmediatePose();
        }
      },
      onPvpCreatePublicRoom: async (roomName, maxPlayers, targetKos) => {
        sim.setMode('sandbox');
        const code = await pvp.createLobbyRoom(roomName, maxPlayers, targetKos, false);
        sim.spawnLocalAtSlot(pvp.assignedSlot, true);
        sendImmediatePose();
        return code;
      },
      onPvpCreatePrivateRoom: async () => {
        sim.setMode('sandbox');
        const code = await pvp.createLobbyRoom(`${api.getHandle()}'s Private Room`, 4, 5, false);
        sim.spawnLocalAtSlot(pvp.assignedSlot, true);
        sendImmediatePose();
        return code;
      },
      onPvpJoinCode: async (code) => {
        const ok = await pvp.connectToPeer(code);
        return ok;
      },
      onPvpFetchLobbies: () => pvp.fetchLobbyRooms(),
      onPvpSubscribeLobbies: (onUpdate) => pvp.subscribeToLobbyUpdates(onUpdate),
      onPvpLeave: () => pvp.disconnect(),
      onPvpRematch: () => pvp.requestRematch(),
      onHandleChanged: (newHandle) => {
        pvp.setHandle(newHandle);
      },
      onAccountProfileSynced: (profile, isLogout) => {
        if (isLogout) {
          sim.applyPersistedCareer(0, true);
          prevTrackedXp = 0;
          prevTrackedAmmo = sim.state.player.ammo;
        } else if (sim.state.mode === 'sandbox') {
          const savedXp = Math.max(profile.total_xp, api.getProgress().stats.totalXpEarned);
          sim.applyPersistedCareer(savedXp, true);
          prevTrackedXp = sim.state.player.xp;
        }
      },
      isPvpHost: () => pvp.role === 'HOST',
      isPvpInMatch: () => pvp.inMatch,
    },
    sound.isMuted(),
    sound.isMusicMuted()
  );

  void hud.refreshCareerProfile().then(() => {
    pvp.setHandle(api.getHandle());
  });

  // Phase 2: 24-Player Social Megacity Shard Client & HUD Wiring
  const shardBarEl = document.getElementById('shard-status-bar');
  const shardNameBadgeEl = document.getElementById('shard-name-badge');
  const shardCountBadgeEl = document.getElementById('shard-count-badge');
  const shardPingBadgeEl = document.getElementById('shard-ping-badge');
  const btnSocialShardEl = document.getElementById('btn-social-shard') as HTMLButtonElement | null;
  const btnShardPvpFlagEl = document.getElementById('btn-shard-pvp-flag') as HTMLButtonElement | null;
  const btnShardLeaveEl = document.getElementById('btn-shard-leave') as HTMLButtonElement | null;

  const syncShardRosterToSim = (roster: readonly ShardPeerInfo[]): void => {
    const aliveIds = new Set<string>();
    for (let i = 0; i < roster.length; i++) {
      const entry = roster[i];
      if (entry.peerId === shard.localPeerId) {
        sim.state.player.colorSlot = entry.colorSlot;
        continue;
      }
      aliveIds.add(entry.peerId);
      const rp = sim.upsertRemotePlayer(entry.peerId, entry.handle, entry.colorSlot);
      rp.hp = entry.hp;
      rp.maxHp = entry.maxHp;
    }
    for (let i = sim.remotePlayers.length - 1; i >= 0; i--) {
      if (!aliveIds.has(sim.remotePlayers[i].actorId)) {
        seenFirstPoseIds.delete(sim.remotePlayers[i].actorId);
        sim.removeRemotePlayer(sim.remotePlayers[i].actorId);
      }
    }
    if (shardCountBadgeEl) {
      shardCountBadgeEl.textContent = `${roster.length}/24`;
    }
  };

  const updateShardUi = (): void => {
    const active = shard.inShard;
    shardBarEl?.classList.toggle('visible', active);
    btnSocialShardEl?.classList.toggle('in-shard', active);
    if (btnSocialShardEl) {
      btnSocialShardEl.textContent = active ? `SHARD ${shard.shardId.toUpperCase()}` : 'SOCIAL 24P';
    }
    if (shardNameBadgeEl && active) {
      shardNameBadgeEl.textContent = `SHARD ${shard.shardId.toUpperCase()}`;
    }
    if (btnShardPvpFlagEl) {
      btnShardPvpFlagEl.textContent = shard.pvpFlagged ? 'PVP ON' : 'SAFE';
      btnShardPvpFlagEl.classList.toggle('is-pvp', shard.pvpFlagged);
    }
  };

  const shard = new ShardClient({
    onJoined: (info) => {
      if (pvp.inMatch) {
        void pvp.disconnect();
      }
      currentSeed = info.worldSeed >>> 0;
      currentRunId = generateSafeId();
      seenFirstPoseIds.clear();
      transport.dispose();
      transport = new LocalLoopbackTransport(currentSeed, 'hero-local');
      sim = new Simulation(transport.worldSeed, transport.localActorId, 'sandbox', true);
      syncCareerIntoSim(true);
      sim.state.player.colorSlot = info.assignedSlot;
      lastShardCityRevision = sim.cityRevision;
      syncShardRosterToSim(info.roster);
      renderer.resetCity(sim);
      hud.resetForNewRun(sim);
      updateShardUi();
      shard.sendSectorSubscription(
        sim.city.minGx,
        sim.city.maxGx,
        sim.city.minGz,
        sim.city.maxGz
      );
      sendImmediatePose();
      hud.showPublicToast(
        `SOCIAL SHARD ${info.shardId.toUpperCase()} (${info.roster.length}/${info.maxPlayers} HEROES) · PRESS M FOR MAP`
      );
    },
    onRosterUpdated: (roster) => {
      syncShardRosterToSim(roster);
    },
    onRemotePose: (pose) => {
      if (!shard.inShard || pose.id === shard.localPeerId) return;
      let rp = sim.remotePlayers.find((r) => r.actorId === pose.id);
      if (!rp) {
        const info = shard.roster.find((r) => r.peerId === pose.id);
        rp = sim.upsertRemotePlayer(pose.id, info?.handle || 'Hero', info?.colorSlot ?? 1);
      }
      const isFirst = !seenFirstPoseIds.has(pose.id);
      seenFirstPoseIds.add(pose.id);
      rp.targetPos[0] = pose.p[0];
      rp.targetPos[1] = pose.p[1];
      rp.targetPos[2] = pose.p[2];
      if (isFirst) {
        rp.pos[0] = pose.p[0];
        rp.pos[1] = pose.p[1];
        rp.pos[2] = pose.p[2];
        rp.prevPos[0] = pose.p[0];
        rp.prevPos[1] = pose.p[1];
        rp.prevPos[2] = pose.p[2];
        rp.yaw = pose.y;
      }
      rp.vel[0] = pose.v[0];
      rp.vel[1] = pose.v[1];
      rp.vel[2] = pose.v[2];
      rp.targetYaw = pose.y;
      rp.grounded = (pose.f & 1) !== 0;
      rp.onWall = (pose.f & 2) !== 0;
      rp.isSlamming = (pose.f & 4) !== 0;
      rp.jumpCharge = pose.jc;
      rp.jumpsUsed = pose.ju;
      rp.punchComboStep = pose.ps;
      rp.punchAnimTimer = pose.pt;
      rp.dashTimer = pose.dt;
      rp.overdriveTimer = pose.ot;
      rp.hp = pose.hp;
      rp.invulnTimer = pose.inv;
      rp.koRespawnTimer = pose.ko;
    },
    onBlockBreaks: (blocks) => {
      if (!shard.inShard) return;
      sim.applyRemoteBlockBreaks(blocks);
    },
    onBlockRebuild: (keys) => {
      if (!shard.inShard) return;
      const rebuiltNearby = sim.applyBlockRebuild(keys);
      if (rebuiltNearby) {
        hud.showPublicToast('NANITE REBUILD WAVE — DISTRICT RESTORED!');
      }
    },
    onPvpDamage: (msg) => {
      if (!shard.inShard) return;
      if (msg.targetId === shard.localPeerId) {
        sim.applyLocalPvpDamage(msg.newHp, msg.impulse[0], msg.impulse[1], msg.impulse[2]);
        hud.triggerDamageFlash();
        renderer.addTrauma(0.45);
      }
    },
    onPingUpdated: (pingMs) => {
      if (shardPingBadgeEl) {
        shardPingBadgeEl.textContent = `${pingMs}ms`;
      }
    },
    onDisconnected: (reason) => {
      sim.clearRemotePlayers();
      seenFirstPoseIds.clear();
      updateShardUi();
      hud.showPublicToast(reason.toUpperCase());
    },
  });

  const joinSocialWorld = async (): Promise<void> => {
    if (shard.inShard) {
      hud.showPublicToast(`ALREADY IN SHARD ${shard.shardId.toUpperCase()} (${shard.roster.length}/24)`);
      return;
    }
    hud.showPublicToast('CONNECTING TO 24P SOCIAL SHARD...');
    const ok = await shard.joinAutoShard(api.getHandle());
    if (!ok) {
      hud.showPublicToast('COULD NOT REACH SOCIAL SHARD — PLAYING SOLO ROAM');
    }
  };

  btnSocialShardEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    btnSocialShardEl.blur();
    void joinSocialWorld();
  });
  btnShardPvpFlagEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    btnShardPvpFlagEl.blur();
    shard.setPvpFlag(!shard.pvpFlagged);
    updateShardUi();
    hud.showPublicToast(
      shard.pvpFlagged
        ? 'OPT-IN PVP ENABLED (OUTSIDE CENTRAL PLAZA)'
        : 'SAFE CO-OP MODE ENABLED'
    );
  });
  btnShardLeaveEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    btnShardLeaveEl.blur();
    shard.leaveShard(true);
  });

  // Greeting / Title Menu Screen wiring
  const welcomeScreenEl = document.getElementById('welcome-screen');
  const welcomePlayBtn = document.getElementById('btn-welcome-play');
  const welcomeAccBtn = document.getElementById('btn-welcome-account');
  const welcomeScoresBtn = document.getElementById('btn-welcome-scores');
  const welcomeModeBtns = Array.from(
    document.querySelectorAll<HTMLButtonElement>('.welcome-mode-btn')
  );

  const dismissWelcome = (modeOverride?: 'social' | 'sandbox' | 'blitz' | 'pvp'): void => {
    if (!welcomeOpen) return;
    welcomeOpen = false;
    welcomeScreenEl?.classList.remove('visible');
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    sound.unlock();
    const targetMode = modeOverride ?? selectedWelcomeMode;
    if (targetMode === 'social') {
      input.setModalOpen(hudModalOpen);
      void joinSocialWorld();
    } else if (targetMode === 'blitz') {
      startNewRun('blitz', makeFreshSeed());
      hud.showPublicToast('2-MINUTE BLITZ STARTED — GO!');
      input.setModalOpen(hudModalOpen);
    } else if (targetMode === 'pvp') {
      input.setModalOpen(true);
      document.getElementById('btn-pvp')?.click();
    } else {
      input.setModalOpen(hudModalOpen);
    }
  };

  if (welcomeScreenEl) {
    input.setModalOpen(true);
    for (let i = 0; i < welcomeModeBtns.length; i++) {
      const btn = welcomeModeBtns[i];
      btn.addEventListener('click', () => {
        const m = btn.dataset.mode;
        if (m === 'social' || m === 'sandbox' || m === 'blitz' || m === 'pvp') {
          selectedWelcomeMode = m;
          for (let j = 0; j < welcomeModeBtns.length; j++) {
            welcomeModeBtns[j].classList.toggle('active', welcomeModeBtns[j] === btn);
          }
        }
      });
    }
    welcomePlayBtn?.addEventListener('click', () => dismissWelcome());
    welcomeAccBtn?.addEventListener('click', () => {
      document.getElementById('btn-account')?.click();
    });
    welcomeScoresBtn?.addEventListener('click', () => {
      document.getElementById('btn-leaderboard')?.click();
    });
    window.addEventListener('keydown', (ev) => {
      if (!welcomeOpen || hudModalOpen) return;
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        dismissWelcome();
      }
    });
  } else {
    welcomeOpen = false;
  }

  // Auto-join ?room=CODE invite URL if present
  const inviteCode = new URLSearchParams(window.location.search).get('room');
  if (inviteCode && inviteCode.trim().length >= 3) {
    dismissWelcome('sandbox');
    window.history.replaceState({}, '', window.location.pathname);
    hud.showPublicToast(`JOINING INVITE ${inviteCode.toUpperCase()}...`);
    void pvp.connectToPeer(inviteCode).then((ok) => {
      if (!ok) {
        hud.showPublicToast('ROOM UNREACHABLE OR FULL');
      }
    });
  }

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
  window.addEventListener('pagehide', () => {
    if (progressDirty) {
      progressDirty = false;
      api.flushProgressBeacon();
    }
  });
  if (typeof ResizeObserver !== 'undefined' && appEl) {
    const ro = new ResizeObserver(() => syncViewport());
    ro.observe(appEl);
  }

  let lastTimeMs = performance.now();
  let frameCounter = 0;

  // Background-tab keepalive so hidden tabs keep stepping timers/respawns & relaying poses at 10Hz
  window.setInterval(() => {
    if (!document.hidden || !pvp.inMatch) return;
    lastTimeMs = performance.now();
    for (let t = 0; t < 6; t++) {
      sim.step([]);
      const isLocalKo = sim.state.player.koRespawnTimer > 0;
      if (wasLocalKo && !isLocalKo) {
        const spawnPos = sim.spawnLocalAtSlot(pvp.assignedSlot, false);
        pvp.sendRespawn(spawnPos);
      }
      wasLocalKo = sim.state.player.koRespawnTimer > 0;
    }
    sim.interpolateRemotePlayers(0.1);
    sendImmediatePose();
  }, 100);

  const gpUiHooks = {
    onConfirm: () => {
      if (welcomeOpen && !hudModalOpen) {
        dismissWelcome();
      }
    },
    onToggleMap: () => {
      if (!welcomeOpen) {
        document.getElementById('btn-world-map')?.click();
      }
    },
  };

  const frame = (nowMs: number): void => {
    const rawDtSec = Math.min((nowMs - lastTimeMs) / 1000, MAX_ACCUMULATOR);
    const frameMs = nowMs - lastTimeMs;
    lastTimeMs = nowMs;

    if (perf.recordFrame(frameMs)) {
      const [w, h] = getViewportSize();
      renderer.setDpr(perf.currentDpr, w, h);
    }

    const gpNotice = input.pollGamepad(rawDtSec, gpUiHooks);
    if (gpNotice) {
      hud.showPublicToast(gpNotice);
    }

    if (welcomeOpen) {
      // Gentle cinematic skyline orbit behind the greeting menu
      input.cameraYaw += rawDtSec * 0.14;
    } else {
      input.updateCameraAutoAlign(rawDtSec, sim.state.player);
    }

    frameDestructionEvents.length = 0;
    frameActionEvents.length = 0;
    if (pendingRemoteDestructionEvents.length > 0) {
      for (let i = 0; i < pendingRemoteDestructionEvents.length; i++) {
        frameDestructionEvents.push(pendingRemoteDestructionEvents[i]);
      }
      pendingRemoteDestructionEvents.length = 0;
    }

    if (hitStopCooldownMs > 0) {
      hitStopCooldownMs = Math.max(0, hitStopCooldownMs - frameMs);
    }

    if (hitStopMs > 0) {
      hitStopMs = Math.max(0, hitStopMs - frameMs);
    } else {
      accumulator += rawDtSec;

      while (accumulator >= FIXED_DT) {
        input.emitTickCommands(sim, transport);

        tickCommands.length = 0;
        transport.drainCommands(tickCommands);
        sim.step(tickCommands, welcomeOpen || hudModalOpen);
        transport.publishEvents(sim.events);

        if (pvp.inMatch) {
          for (let i = 0; i < sim.pvpHits.length; i++) {
            const hit = sim.pvpHits[i];
            pvp.sendHitClaim(hit.targetId, hit.damage, hit.impulse, hit.impactPos, hit.move);
          }
          if (sim.worldRadials.length > 0) {
            shatteredIdsScratch.length = 0;
            for (let i = 0; i < sim.events.length && shatteredIdsScratch.length < 450; i++) {
              shatteredIdsScratch.push(sim.events[i].cellId);
            }
            for (let i = 0; i < sim.worldRadials.length; i++) {
              const rad = sim.worldRadials[i];
              pvp.sendWorldRadial(
                rad.pos,
                rad.radius,
                rad.maxDamage,
                rad.baseImpulse,
                rad.damageType,
                i === 0 ? shatteredIdsScratch : undefined
              );
            }
          }
          const isLocalKo = sim.state.player.koRespawnTimer > 0;
          if (wasLocalKo && !isLocalKo) {
            const spawnPos = sim.spawnLocalAtSlot(pvp.assignedSlot, false);
            pvp.sendRespawn(spawnPos);
          }
          wasLocalKo = sim.state.player.koRespawnTimer > 0;
        } else if (shard.inShard) {
          if (sim.events.length > 0) {
            const breaks = sim.collectBlockBreaksFromEvents(sim.events);
            if (breaks) {
              shard.sendBlockBreaks(breaks);
            }
          }
          if (sim.cityRevision !== lastShardCityRevision) {
            lastShardCityRevision = sim.cityRevision;
            shard.sendSectorSubscription(
              sim.city.minGx,
              sim.city.maxGx,
              sim.city.minGz,
              sim.city.maxGz
            );
          }
          if (shard.pvpFlagged && sim.pvpHits.length > 0) {
            for (let i = 0; i < sim.pvpHits.length; i++) {
              const hit = sim.pvpHits[i];
              shard.sendHitClaim(hit.targetId, hit.damage, hit.impulse, hit.impactPos, hit.move);
            }
          }
        }

        for (let i = 0; i < sim.events.length; i++) {
          frameDestructionEvents.push(sim.events[i]);
        }
        for (let i = 0; i < sim.actionEvents.length; i++) {
          frameActionEvents.push(sim.actionEvents[i]);
        }

        accumulator -= FIXED_DT;
      }

      if (hitStopCooldownMs <= 0) {
        const freezeDuration = computeHitStopMs(sim, frameDestructionEvents, frameActionEvents);
        if (freezeDuration > 0) {
          hitStopMs = freezeDuration;
          hitStopCooldownMs = 420;
        }
      }
    }

    const p = sim.state.player;
    if (pvp.inMatch || shard.inShard) {
      sim.interpolateRemotePlayers(rawDtSec);
      poseSendAccum += rawDtSec;
      if (poseSendAccum >= 0.05) {
        poseSendAccum = 0;
        sendImmediatePose();
      }
    }

    const speed3d = Math.hypot(p.vel[0], p.vel[1], p.vel[2]);
    sound.updateFrame(speed3d, p.jumpCharge, p.grounded, p.combo, p.overdriveTimer > 0);
    sound.processEvents(sim, frameDestructionEvents, frameActionEvents);

    // XInput haptic rumble synced to superhero impacts
    for (let i = 0; i < frameActionEvents.length; i++) {
      const ev = frameActionEvents[i];
      if (ev.actorId !== p.actorId) continue;
      if (ev.type === 'hypernova') {
        input.triggerRumble(0.95, 0.85, 220);
      } else if (ev.type === 'building_collapse' || ev.type === 'bounty_collapse') {
        input.triggerRumble(0.85, 0.65, 190);
      } else if (ev.type === 'explosion' || (ev.type === 'slam' && ev.power >= 0.85)) {
        input.triggerRumble(0.72, 0.55, 140);
      } else if (ev.type === 'punch') {
        input.triggerRumble(0.38, 0.28, 70);
      } else if (ev.type === 'wallkick' || ev.type === 'dash') {
        input.triggerRumble(0.22, 0.34, 55);
      }
    }

    // Track real-time career stats for 10 Missions & 20 Achievements (zero allocations)
    const stats = api.getProgress().stats;
    let frameStatChanged = false;
    const localId = p.actorId;
    for (let i = 0; i < frameDestructionEvents.length; i++) {
      const ev = frameDestructionEvents[i];
      if (ev.actorId !== localId) continue;
      stats.cellsDestroyed += 1;
      frameStatChanged = true;
      const kind = sim.city.kind[ev.cellId];
      if (kind === CellKind.Glass) stats.windowsShattered += 1;
      else if (kind === CellKind.Car) stats.carsLaunched += 1;
      else if (kind === CellKind.Hydrant) stats.hydrantsBurst += 1;
      else if (kind === CellKind.Generator) stats.generatorsDetonated += 1;
    }
    for (let i = 0; i < frameActionEvents.length; i++) {
      const ev = frameActionEvents[i];
      if (ev.actorId !== localId) continue;
      frameStatChanged = true;
      if (ev.type === 'punch') stats.punchesLanded += 1;
      else if (ev.type === 'slam' && ev.power >= 0.85) stats.slamsLanded += 1;
      else if (ev.type === 'wallkick') stats.wallKicks += 1;
      else if (ev.type === 'dash') stats.dashesUsed += 1;
      else if (ev.type === 'hypernova') stats.hypernovasUsed += 1;
      else if (ev.type === 'building_collapse') {
        stats.buildingsCollapsed += Math.max(1, Math.round(ev.power || 1));
      } else if (ev.type === 'bounty_collapse') {
        stats.bountiesCollapsed += 1;
      } else if (ev.type === 'jackpot') {
        stats.vaultTrucksHit += Math.max(1, Math.round(ev.power || 1));
      }
    }
    if (p.ammo < prevTrackedAmmo) {
      stats.shotsFired += prevTrackedAmmo - p.ammo;
      frameStatChanged = true;
    }
    prevTrackedAmmo = p.ammo;
    if (p.combo > stats.bestCombo) {
      stats.bestCombo = p.combo;
      frameStatChanged = true;
    }
    if (p.score > stats.bestRunScore) {
      stats.bestRunScore = p.score;
      frameStatChanged = true;
    }
    if (p.level > stats.bestRunLevel) {
      stats.bestRunLevel = p.level;
      frameStatChanged = true;
      checkProgressUnlocks(true);
    }
    const alt = Math.floor(p.pos[1]);
    if (alt > stats.maxAltitude) {
      stats.maxAltitude = alt;
      frameStatChanged = true;
    }
    if (p.xp > prevTrackedXp) {
      stats.totalXpEarned += p.xp - prevTrackedXp;
      prevTrackedXp = p.xp;
      frameStatChanged = true;
    } else if (p.xp < prevTrackedXp) {
      prevTrackedXp = p.xp;
    }
    if (frameStatChanged) {
      progressDirty = true;
      checkProgressUnlocks();
    }
    if (progressDirty) {
      progressSyncAccum += rawDtSec;
      if (progressSyncAccum >= 5.0) {
        progressSyncAccum = 0;
        progressDirty = false;
        void api.syncProgressToServer().then(() => hud.refreshProgressUi());
      }
    }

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
