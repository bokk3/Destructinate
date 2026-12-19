import {
  ARENA_HALF_EXTENT,
  BLITZ_DURATION_SECONDS,
  BLOCK_PITCH,
  CITY_GRID_RADIUS,
  FIXED_DT,
  GRAVITY,
  SIDEWALK_HEIGHT,
  MAX_AMMO,
  STARTING_AMMO,
  FIRE_COOLDOWN_SECONDS,
  FIRE_RANGE,
  AUTO_AIM_CONE_COS,
  SHOT_DAMAGE,
  SHOT_BUILDING_RADIUS,
  SHOT_BUILDING_RANGE_FRACTION,
  AMMO_DROPS_PER_BUILDING,
  AMMO_PER_DROP,
  MAX_AMMO_DROPS,
  AMMO_DROP_TTL_SECONDS,
  AMMO_PICKUP_RADIUS,
  PLATFORM_HALF_EXTENT,
  VOID_Y,
  EDGE_WALK_MARGIN,
  MAX_GRIP,
  GRIP_REGEN_PER_SEC,
  GRIP_BASE_CLIMB_DRAIN,
  GRIP_HANG_DRAIN,
  GRIP_TRAVERSE_DRAIN,
  GRIP_WALLKICK_REFUND,
  GRIP_EXHAUST_LOCK_SECONDS,
} from '../shared/constants';
import type { AmmoDrop } from './types';
import { PVP_SPAWN_POINTS } from '../shared/heroPalettes';
import { CellKind, DebrisVisualKind, type CellKindValue } from './CityTypes';
import { CityWorld } from './CityWorld';
import { DebrisPool } from './DebrisPool';
import {
  ACTIVE_WINDOW_RADIUS,
  DISTRICTS,
  MEGACITY_BLOCK_RADIUS,
  worldToBlockCoord,
  type DistrictId,
} from './DistrictBiomes';
import { TrafficSystem, type TrafficHitResult } from './TrafficSystem';
import { Mulberry32 } from './prng';
import {
  getComboMultiplier,
  getHeroLevelStats,
  isUnlocked,
  jumpPowerMult,
  levelFromXp,
  maxAirDashesForLevel,
  maxJumpsForLevel,
} from './progression';
import type { DamageType, DestructionEvent, HeroActionEvent, PlayerCommand } from './protocol';
import {
  CellDamageState,
  type PlayerSimState,
  type PvpHitEvent,
  type PvpMoveKind,
  type RemoteHeroState,
  type RunMode,
  type SimWorldState,
  type Vec3Tuple,
  type WorldRadialEvent,
} from './types';

const HERO_BASE_SPEED = 20.5;
const HERO_SPRINT_SPEED = 25.0;
const HERO_GROUND_ACCEL = 82;
const HERO_AIR_ACCEL = 68;
const HERO_FRICTION = 12;
const HERO_JUMP_IMPULSE = 20.5;
const HERO_HALF_WIDTH = 0.52;
const HERO_HEIGHT = 2.05;
const MAX_WAVES = 6;

function isPropSmashable(
  kind: CellKindValue,
  includeCars: boolean,
  includeGlass: boolean
): boolean {
  if (kind === CellKind.Car) return includeCars;
  // Windows and explosive generators only break from deliberate attacks, never from running or landing
  if (kind === CellKind.Glass || kind === CellKind.Generator) return includeGlass;
  return (
    kind === CellKind.Billboard ||
    kind === CellKind.AcUnit ||
    kind === CellKind.Lamppost ||
    kind === CellKind.Hydrant ||
    kind === CellKind.Bench ||
    kind === CellKind.Tree
  );
}

export class Simulation {
  readonly state: SimWorldState;
  readonly rng: Mulberry32;
  readonly largeWorld: boolean;
  readonly worldBlockRadius: number;
  readonly worldHalfExtent: number;
  readonly platformHalfExtent: number;
  city: CityWorld;
  cityRevision = 0;
  readonly persistedDestroyed = new Map<string, Set<number>>();
  readonly debris: DebrisPool;
  readonly traffic: TrafficSystem;
  readonly events: DestructionEvent[] = [];
  readonly actionEvents: HeroActionEvent[] = [];
  readonly remotePlayers: RemoteHeroState[] = [];
  readonly pvpHits: PvpHitEvent[] = [];
  /** Local ammo pickups dropped by destroyed buildings (rendered, collected on proximity) */
  readonly ammoDrops: AmmoDrop[] = [];
  readonly worldRadials: WorldRadialEvent[] = [];

  private readonly dashHitActors = new Set<string>();
  private readonly waveHitCooldownTick = new Map<string, number>();

  // Ranged Hypernova Overdrive piercing shockwave pool (SoA, zero allocations)
  readonly waveCapacity = MAX_WAVES;
  readonly waveActive = new Uint8Array(MAX_WAVES);
  readonly waveX = new Float32Array(MAX_WAVES);
  readonly waveY = new Float32Array(MAX_WAVES);
  readonly waveZ = new Float32Array(MAX_WAVES);
  readonly waveDx = new Float32Array(MAX_WAVES);
  readonly waveDz = new Float32Array(MAX_WAVES);
  readonly waveDistLeft = new Float32Array(MAX_WAVES);
  private waveCursor = 0;

  private readonly queryScratch = new Int32Array(2048);
  private readonly impactScratch: Vec3Tuple = [0, 0, 0];
  private readonly centerScratch: [number, number] = [0, 0];
  private readonly trafficHitScratch: TrafficHitResult = {
    xpEarned: 0,
    vehiclesHit: 0,
    goldTrucksHit: 0,
    hitX: 0,
    hitY: 0,
    hitZ: 0,
  };

  private moveInputX = 0;
  private moveInputZ = 0;
  private moveSprint = false;
  private moveJumpCharging = false;
  private punchCooldown = 0;
  private lastPunchTick = -100;
  private lastBowlingTick = -100;
  private coyoteTimer = 0;

  // Wall-run / sequential wall-kick state
  private wallCoyoteTimer = 0;
  private wallReattachLockTimer = 0;
  private wallRunBoostTimer = 0;
  private wallChainCount = 0;
  private readonly wallContactNormal: Vec3Tuple = [0, 0, 0];
  private gripExhaustTimer = 0;
  private readonly lastKickNormal: Vec3Tuple = [0, 0, 0];

  constructor(
    worldSeed: number,
    actorId = 'hero-local',
    mode: RunMode = 'blitz',
    largeWorld = mode === 'sandbox'
  ) {
    const seed = worldSeed >>> 0;
    this.rng = new Mulberry32(seed);
    this.largeWorld = largeWorld;
    this.worldBlockRadius = largeWorld ? MEGACITY_BLOCK_RADIUS : CITY_GRID_RADIUS;
    this.worldHalfExtent = largeWorld
      ? this.worldBlockRadius * BLOCK_PITCH + 24
      : ARENA_HALF_EXTENT;
    this.platformHalfExtent = largeWorld
      ? this.worldHalfExtent + 14
      : PLATFORM_HALF_EXTENT;
    this.city = new CityWorld(
      seed,
      0,
      0,
      ACTIVE_WINDOW_RADIUS,
      this.worldBlockRadius,
      this.persistedDestroyed
    );
    this.debris = new DebrisPool();
    this.traffic = new TrafficSystem(this.rng.fork(0x74726166));

    const player: PlayerSimState = {
      actorId,
      colorSlot: 0,
      hp: 100,
      maxHp: 100,
      invulnTimer: 0,
      koRespawnTimer: 0,
      kos: 0,
      deaths: 0,
      pos: [0, SIDEWALK_HEIGHT, 0],
      prevPos: [0, SIDEWALK_HEIGHT, 0],
      vel: [0, 0, 0],
      yaw: 0,
      grounded: true,
      onWall: false,
      canWallKick: false,
      wallNormal: [0, 0, 0],
      jumpCharge: 0,
      jumpsUsed: 0,
      maxJumps: 4,
      jumpBoostTimer: 0,
      airDashesLeft: 2,
      maxAirDashes: 2,
      isSlamming: false,
      dashTimer: 0,
      dashCooldown: 0,
      overdrive: 0,
      overdriveTimer: 0,
      punchComboStep: 0,
      punchAnimTimer: 0,
      xp: 0,
      level: 1,
      score: 0,
      combo: 0,
      comboTimer: 0,
      maxCombo: 0,
      buildingsCollapsed: 0,
      ammo: STARTING_AMMO,
      maxAmmo: MAX_AMMO,
      fireCooldown: 0,
      grip: MAX_GRIP,
      maxGrip: MAX_GRIP,
    };

    const bountyA = this.pickNewBountyBuilding(-1);
    const bountyB = this.pickNewBountyBuilding(bountyA);

    this.state = {
      seed,
      tick: 0,
      timeRemaining: BLITZ_DURATION_SECONDS,
      mode,
      runFinished: false,
      bountyBuildings: [bountyA, bountyB],
      nearestBuildingId: -1,
      nearestBuildingIntegrity: 1,
      player,
    };
  }

  private pickNewBountyBuilding(excludeId: number): number {
    const total = this.city.buildings.length;
    if (total === 0) return -1;
    const startIdx = this.rng.nextInt(0, total - 1);
    for (let offset = 0; offset < total; offset++) {
      const idx = (startIdx + offset) % total;
      if (idx === excludeId) continue;
      if (!this.city.isBuildingCollapsed(idx)) {
        return idx;
      }
    }
    return -1;
  }

  setMode(mode: RunMode): void {
    this.state.mode = mode;
    if (mode === 'sandbox') {
      this.state.runFinished = false;
    } else if (this.state.timeRemaining <= 0) {
      this.state.timeRemaining = BLITZ_DURATION_SECONDS;
      this.state.runFinished = false;
    }
  }

  /**
   * Restores persisted account/career XP & unlocked ability tier for Free Roam / PvP.
   */
  applyPersistedCareer(totalXp: number, forceExact = false): void {
    const safeXp = Math.max(0, Math.floor(Number.isFinite(totalXp) ? totalXp : 0));
    const p = this.state.player;
    p.xp = forceExact ? safeXp : Math.max(p.xp, safeXp);
    p.level = levelFromXp(p.xp);
    p.maxJumps = maxJumpsForLevel(p.level);
    p.maxAirDashes = maxAirDashesForLevel(p.level);
    p.airDashesLeft = p.maxAirDashes;
  }

  /**
   * Advances deterministic simulation by one fixed 60Hz tick.
   * Zero heap allocations in the steady-state loop.
   */
  step(commands: readonly PlayerCommand[], pauseBlitzTimer = false): void {
    this.events.length = 0;
    this.actionEvents.length = 0;
    this.pvpHits.length = 0;
    this.worldRadials.length = 0;

    const p = this.state.player;
    p.prevPos[0] = p.pos[0];
    p.prevPos[1] = p.pos[1];
    p.prevPos[2] = p.pos[2];

    if (p.invulnTimer > 0) p.invulnTimer = Math.max(0, p.invulnTimer - FIXED_DT);
    if (p.koRespawnTimer > 0) p.koRespawnTimer = Math.max(0, p.koRespawnTimer - FIXED_DT);
    if (this.punchCooldown > 0) this.punchCooldown = Math.max(0, this.punchCooldown - FIXED_DT);
    if (p.dashCooldown > 0) p.dashCooldown = Math.max(0, p.dashCooldown - FIXED_DT);
    if (p.punchAnimTimer > 0) p.punchAnimTimer = Math.max(0, p.punchAnimTimer - FIXED_DT);
    if (p.fireCooldown > 0) p.fireCooldown = Math.max(0, p.fireCooldown - FIXED_DT);
    if (this.gripExhaustTimer > 0) this.gripExhaustTimer = Math.max(0, this.gripExhaustTimer - FIXED_DT);
    if (p.grounded) p.grip = Math.min(p.maxGrip, p.grip + GRIP_REGEN_PER_SEC * FIXED_DT);
    p.maxJumps = maxJumpsForLevel(p.level);
    p.maxAirDashes = maxAirDashesForLevel(p.level);
    if (p.overdriveTimer > 0) p.overdriveTimer = Math.max(0, p.overdriveTimer - FIXED_DT);
    if (p.jumpBoostTimer > 0) p.jumpBoostTimer = Math.max(0, p.jumpBoostTimer - FIXED_DT);
    if (this.coyoteTimer > 0) this.coyoteTimer = Math.max(0, this.coyoteTimer - FIXED_DT);
    if (this.wallCoyoteTimer > 0) this.wallCoyoteTimer = Math.max(0, this.wallCoyoteTimer - FIXED_DT);
    if (this.wallReattachLockTimer > 0) {
      this.wallReattachLockTimer = Math.max(0, this.wallReattachLockTimer - FIXED_DT);
    }
    if (this.wallRunBoostTimer > 0) {
      this.wallRunBoostTimer = Math.max(0, this.wallRunBoostTimer - FIXED_DT);
    }

    this.moveInputX = 0;
    this.moveInputZ = 0;
    this.moveSprint = false;
    this.moveJumpCharging = false;

    if (this.state.mode === 'blitz' && this.state.timeRemaining <= 0) {
      this.state.runFinished = true;
    }

    this.traffic.step(FIXED_DT);
    this.stepAmmoDrops();

    if (!this.state.runFinished && p.koRespawnTimer <= 0) {
      for (let i = 0; i < commands.length; i++) {
        this.applyCommand(commands[i]);
      }

      if (this.moveJumpCharging && p.jumpBoostTimer > 0 && !p.isSlamming) {
        p.vel[1] += 40.0 * FIXED_DT;
        p.jumpCharge = Math.min(1, p.jumpCharge + FIXED_DT * 3.8);
      } else {
        p.jumpCharge = Math.max(0, p.jumpCharge - FIXED_DT * 6.0);
      }

      const wasAirborne = !p.grounded;
      const wasSlamming = p.isSlamming;
      const preVy = p.vel[1];
      this.integratePlayer();
      if (wasAirborne && p.grounded && !wasSlamming && preVy < -9) {
        this.landingStomp(-preVy);
      }
      if (p.pos[1] < VOID_Y) {
        this.fallIntoMist();
      }
    } else {
      p.jumpCharge = 0;
      p.dashTimer = 0;
      p.isSlamming = false;
      p.vel[0] *= 0.85;
      p.vel[2] *= 0.85;
      if (p.koRespawnTimer <= 0) {
        this.integratePlayer();
      }
    }

    this.stepOverdriveWaves();
    this.stepCarBowling();

    const preExpEventCount = this.actionEvents.length;
    const expRes = this.city.flushExplosions(
      p.actorId,
      this.state.tick,
      this.events,
      this.actionEvents,
      this.debris,
      this.rng,
      this.queryScratch
    );
    if (expRes.xpEarned > 0) {
      this.awardXp(
        expRes.xpEarned,
        Math.max(2, Math.min(14, Math.ceil(expRes.hitCount * 0.25)))
      );
    }
    if (expRes.count > 0) {
      for (let i = preExpEventCount; i < this.actionEvents.length; i++) {
        const ev = this.actionEvents[i];
        if (ev.type === 'explosion') {
          this.checkPvpSphereHit(
            ev.pos[0],
            ev.pos[1],
            ev.pos[2],
            8.0,
            30,
            0,
            1,
            0,
            32,
            15,
            'explosion'
          );
        }
      }
    }

    const collapseXp = this.city.stepCollapses(
      this.state.tick,
      p.actorId,
      this.events,
      this.debris,
      this.rng
    );
    if (collapseXp > 0) {
      this.awardXp(collapseXp, 1);
    }

    const prevBuildings = p.buildingsCollapsed;
    p.buildingsCollapsed = this.city.collapsedBuildingsCount;
    if (p.buildingsCollapsed > prevBuildings) {
      const bonusBuildings = p.buildingsCollapsed - prevBuildings;
      this.awardXp(bonusBuildings * 500, bonusBuildings * 4);

      let cx = p.pos[0];
      let cy = p.pos[1] + 5;
      let cz = p.pos[2];
      for (let i = this.events.length - 1; i >= 0; i--) {
        if (this.events[i].damageType === 'collapse') {
          cx = this.events[i].impactPos[0];
          cy = this.events[i].impactPos[1];
          cz = this.events[i].impactPos[2];
          break;
        }
      }
      this.actionEvents.push({
        type: 'building_collapse',
        tick: this.state.tick,
        actorId: p.actorId,
        pos: [cx, cy, cz],
        power: bonusBuildings,
      });

      this.spawnAmmoDrops(cx, cz, bonusBuildings);
      this.checkBountyCollapses();
    }

    if (this.state.tick % 6 === 0) {
      this.updateNearestBuildingStatus();
    }

    this.debris.step(FIXED_DT, this.platformHalfExtent);

    if (this.largeWorld && this.state.tick % 10 === 0) {
      this.checkChunkStreaming();
    }

    if (this.state.mode === 'blitz' && !this.state.runFinished && !pauseBlitzTimer) {
      this.state.timeRemaining = Math.max(0, this.state.timeRemaining - FIXED_DT);
      if (this.state.timeRemaining === 0) {
        this.state.runFinished = true;
      }
    }

    if (p.comboTimer > 0) {
      p.comboTimer = Math.max(0, p.comboTimer - FIXED_DT);
      if (p.comboTimer === 0) {
        p.combo = 0;
      }
    }

    this.state.tick += 1;
  }

  private checkChunkStreaming(): void {
    const p = this.state.player;
    const maxCenter = Math.max(0, this.worldBlockRadius - ACTIVE_WINDOW_RADIUS);
    const curGx = Math.max(-maxCenter, Math.min(maxCenter, worldToBlockCoord(p.pos[0])));
    const curGz = Math.max(-maxCenter, Math.min(maxCenter, worldToBlockCoord(p.pos[2])));
    if (
      Math.abs(curGx - this.city.centerGx) >= 2 ||
      Math.abs(curGz - this.city.centerGz) >= 2
    ) {
      this.streamCityTo(curGx, curGz);
    }
  }

  private streamCityTo(targetGx: number, targetGz: number): void {
    this.city.saveDestroyedToMap(this.persistedDestroyed);
    this.city = new CityWorld(
      this.state.seed,
      targetGx,
      targetGz,
      ACTIVE_WINDOW_RADIUS,
      this.worldBlockRadius,
      this.persistedDestroyed
    );
    this.cityRevision += 1;
    const bountyA = this.pickNewBountyBuilding(-1);
    const bountyB = this.pickNewBountyBuilding(bountyA);
    this.state.bountyBuildings = [bountyA, bountyB];
    this.state.nearestBuildingId = -1;
    this.state.nearestBuildingIntegrity = 1;
  }

  warpToDistrict(districtId: DistrictId): void {
    const dist = DISTRICTS[districtId];
    const [gx, gz] = dist.warpBlock;
    const clampedGx = Math.max(-this.worldBlockRadius, Math.min(this.worldBlockRadius, gx));
    const clampedGz = Math.max(-this.worldBlockRadius, Math.min(this.worldBlockRadius, gz));
    const wx = clampedGx * BLOCK_PITCH;
    const wz = clampedGz * BLOCK_PITCH + (clampedGx === 0 && clampedGz === 0 ? 5.5 : 14.5);

    if (this.largeWorld) {
      const maxCenter = Math.max(0, this.worldBlockRadius - ACTIVE_WINDOW_RADIUS);
      const cx = Math.max(-maxCenter, Math.min(maxCenter, clampedGx));
      const cz = Math.max(-maxCenter, Math.min(maxCenter, clampedGz));
      if (cx !== this.city.centerGx || cz !== this.city.centerGz) {
        this.streamCityTo(cx, cz);
      }
    }

    const p = this.state.player;
    const groundY = this.getGroundHeightAt(wx, wz, 60);
    p.pos[0] = wx;
    p.pos[1] = Math.max(groundY + 1.5, 4.0);
    p.pos[2] = wz;
    p.prevPos[0] = wx;
    p.prevPos[1] = p.pos[1];
    p.prevPos[2] = wz;
    p.vel[0] = 0;
    p.vel[1] = 8;
    p.vel[2] = 0;
    p.isSlamming = false;
    p.dashTimer = 0;
    p.jumpsUsed = 0;
    p.airDashesLeft = p.maxAirDashes;
    this.actionEvents.push({
      type: 'super_jump',
      tick: this.state.tick,
      actorId: p.actorId,
      pos: [wx, p.pos[1], wz],
      power: 1.0,
    });
  }

  /**
   * Maps newly shattered local cell IDs from DestructionEvents into compact
   * per-block local indices (`"gx,gz" -> localIdx[]`) for Social Shard sync.
   */
  collectBlockBreaksFromEvents(
    events: readonly DestructionEvent[]
  ): Record<string, number[]> | null {
    if (events.length === 0) return null;
    const ranges = this.city.blockRanges;
    let out: Record<string, number[]> | null = null;
    for (let i = 0; i < events.length; i++) {
      const cid = events[i].cellId;
      for (let r = 0; r < ranges.length; r++) {
        const range = ranges[r];
        if (cid >= range.startCell && cid < range.endCell) {
          if (!out) out = {};
          let arr = out[range.key];
          if (!arr) {
            arr = [];
            out[range.key] = arr;
          }
          arr.push(cid - range.startCell);
          break;
        }
      }
    }
    return out;
  }

  /**
   * Applies remote destruction deltas received from a Social Shard into both
   * `persistedDestroyed` and the currently loaded 5x5 CityWorld.
   */
  applyRemoteBlockBreaks(blocks: Record<string, number[]>): void {
    const ranges = this.city.blockRanges;
    const shatterIds: number[] = [];

    for (const [key, localIndices] of Object.entries(blocks)) {
      if (!Array.isArray(localIndices) || localIndices.length === 0) continue;
      let saved = this.persistedDestroyed.get(key);
      if (!saved) {
        saved = new Set<number>();
        this.persistedDestroyed.set(key, saved);
      }
      for (let i = 0; i < localIndices.length; i++) {
        saved.add(localIndices[i]);
      }

      for (let r = 0; r < ranges.length; r++) {
        const range = ranges[r];
        if (range.key !== key) continue;
        for (let i = 0; i < localIndices.length; i++) {
          const cid = range.startCell + localIndices[i];
          if (cid >= range.startCell && cid < range.endCell) {
            shatterIds.push(cid);
          }
        }
        break;
      }
    }

    if (shatterIds.length > 0) {
      this.city.applyDestroyedCellIds(shatterIds);
    }
  }

  /**
   * Applies a server-triggered Nanite Reconstruction Wave for rebuilt blocks.
   */
  applyBlockRebuild(keys: readonly string[]): boolean {
    let affectsActive = false;
    const ranges = this.city.blockRanges;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      this.persistedDestroyed.delete(key);
      for (let r = 0; r < ranges.length; r++) {
        if (ranges[r].key === key) {
          affectsActive = true;
          break;
        }
      }
    }
    if (affectsActive) {
      this.streamCityTo(this.city.centerGx, this.city.centerGz);
    }
    return affectsActive;
  }

  private checkBountyCollapses(): void {
    const p = this.state.player;
    const bounties = this.state.bountyBuildings;
    for (let slot = 0; slot < 2; slot++) {
      const bId = bounties[slot];
      if (bId >= 0 && this.city.isBuildingCollapsed(bId)) {
        this.city.getBuildingCenterXZ(bId, this.centerScratch);
        this.awardXp(1500, 6);
        if (p.overdriveTimer <= 0) {
          p.overdrive = Math.min(100, p.overdrive + 30);
        }
        this.actionEvents.push({
          type: 'bounty_collapse',
          tick: this.state.tick,
          actorId: p.actorId,
          pos: [this.centerScratch[0], 10, this.centerScratch[1]],
          power: 1,
        });

        const other = bounties[slot === 0 ? 1 : 0];
        bounties[slot] = this.pickNewBountyBuilding(other);
      }
    }
  }

  private updateNearestBuildingStatus(): void {
    const p = this.state.player;
    let bestId = -1;
    let bestDistSq = 22 * 22;

    for (let b = 0; b < this.city.buildings.length; b++) {
      if (this.city.isBuildingCollapsed(b)) continue;
      this.city.getBuildingCenterXZ(b, this.centerScratch);
      const dx = this.centerScratch[0] - p.pos[0];
      const dz = this.centerScratch[1] - p.pos[2];
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestId = b;
      }
    }

    this.state.nearestBuildingId = bestId;
    this.state.nearestBuildingIntegrity =
      bestId >= 0 ? this.city.getBuildingMinFloorIntegrity(bestId) : 1;
  }

  private comboStepsFromHits(hitCount: number): number {
    return Math.max(1, Math.min(12, Math.ceil(hitCount * 0.25)));
  }

  private recordWorldRadial(
    center: Vec3Tuple,
    radius: number,
    maxDamage: number,
    baseImpulse: number,
    damageType: DamageType
  ): void {
    const dt: 'punch' | 'slam' | 'wallkick' =
      damageType === 'wallkick' ? 'wallkick' : damageType === 'punch' ? 'punch' : 'slam';
    this.worldRadials.push({
      pos: [center[0], center[1], center[2]],
      radius,
      maxDamage,
      baseImpulse,
      damageType: dt,
    });
  }

  applyRemoteWorldRadial(
    actorId: string,
    pos: Vec3Tuple,
    radius: number,
    maxDamage: number,
    baseImpulse: number,
    damageType: 'punch' | 'slam' | 'wallkick'
  ): number {
    const res = this.city.applyRadialDamage(
      pos,
      radius,
      maxDamage,
      baseImpulse,
      actorId,
      damageType,
      this.state.tick,
      this.events,
      this.debris,
      this.rng,
      this.queryScratch
    );
    return res.hitCount;
  }

  private checkPvpSphereHit(
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    baseDamage: number,
    fallbackDirX: number,
    fallbackDirY: number,
    fallbackDirZ: number,
    knockbackSpeed: number,
    upBoost: number,
    move: PvpMoveKind,
    uniqueSet?: Set<string>,
    waveCooldown = false
  ): number {
    const rPlayers = this.remotePlayers;
    if (rPlayers.length === 0) return 0;

    const p = this.state.player;
    const hitRadius = radius + 0.75;
    const hitRadiusSq = hitRadius * hitRadius;
    let hits = 0;

    for (let i = 0; i < rPlayers.length; i++) {
      const rp = rPlayers[i];
      if (rp.hp <= 0 || rp.koRespawnTimer > 0 || rp.invulnTimer > 0) continue;
      if (uniqueSet && uniqueSet.has(rp.actorId)) continue;
      if (waveCooldown) {
        const lastTick = this.waveHitCooldownTick.get(rp.actorId) ?? -999;
        if (this.state.tick - lastTick < 14) continue;
      }

      const rx = rp.pos[0] - cx;
      const ry = rp.pos[1] + 1.0 - cy;
      const rz = rp.pos[2] - cz;
      const distSq = rx * rx + ry * ry + rz * rz;
      if (distSq > hitRadiusSq) continue;

      const dist = Math.sqrt(distSq);
      const radialFalloff =
        move === 'slam' || move === 'explosion' || move === 'hypernova'
          ? Math.max(0.6, 1.0 - (dist / Math.max(0.1, hitRadius)) * 0.4)
          : 1.0;
      const damage = Math.max(1, Math.round(baseDamage * radialFalloff));

      let dirX = rx;
      let dirZ = rz;
      const hLen = Math.hypot(dirX, dirZ);
      if (hLen > 0.2) {
        dirX /= hLen;
        dirZ /= hLen;
      } else {
        const fLen = Math.hypot(fallbackDirX, fallbackDirZ) || 1;
        dirX = fallbackDirX / fLen;
        dirZ = fallbackDirZ / fLen;
      }

      const kbMag = knockbackSpeed * radialFalloff;
      this.pvpHits.push({
        attackerId: p.actorId,
        targetId: rp.actorId,
        damage,
        impulse: [
          dirX * kbMag,
          Math.max(upBoost, fallbackDirY * 8 + upBoost * radialFalloff),
          dirZ * kbMag,
        ],
        impactPos: [rp.pos[0], rp.pos[1] + 1.05, rp.pos[2]],
        move,
      });

      if (uniqueSet) uniqueSet.add(rp.actorId);
      if (waveCooldown) this.waveHitCooldownTick.set(rp.actorId, this.state.tick);
      hits += 1;
    }

    return hits;
  }

  upsertRemotePlayer(
    actorId: string,
    handle: string,
    colorSlot: number,
    spawnPos?: Vec3Tuple
  ): RemoteHeroState {
    for (let i = 0; i < this.remotePlayers.length; i++) {
      const existing = this.remotePlayers[i];
      if (existing.actorId === actorId) {
        existing.handle = handle;
        existing.colorSlot = colorSlot;
        return existing;
      }
    }
    const pad = PVP_SPAWN_POINTS[colorSlot % PVP_SPAWN_POINTS.length];
    const sx = spawnPos ? spawnPos[0] : pad[0];
    const sy = spawnPos ? spawnPos[1] : pad[1];
    const sz = spawnPos ? spawnPos[2] : pad[2];
    const created: RemoteHeroState = {
      actorId,
      handle,
      colorSlot,
      pos: [sx, sy, sz],
      prevPos: [sx, sy, sz],
      targetPos: [sx, sy, sz],
      vel: [0, 0, 0],
      yaw: pad[3],
      targetYaw: pad[3],
      grounded: true,
      onWall: false,
      jumpsUsed: 0,
      jumpCharge: 0,
      isSlamming: false,
      dashTimer: 0,
      overdriveTimer: 0,
      punchComboStep: 0,
      punchAnimTimer: 0,
      hp: 100,
      maxHp: 100,
      invulnTimer: 2.0,
      koRespawnTimer: 0,
      kos: 0,
      deaths: 0,
    };
    this.remotePlayers.push(created);
    return created;
  }

  removeRemotePlayer(actorId: string): void {
    for (let i = 0; i < this.remotePlayers.length; i++) {
      if (this.remotePlayers[i].actorId === actorId) {
        this.remotePlayers.splice(i, 1);
        return;
      }
    }
  }

  clearRemotePlayers(): void {
    this.remotePlayers.length = 0;
    this.dashHitActors.clear();
    this.waveHitCooldownTick.clear();
  }

  pickSafeSpawnIndex(preferredSlot: number): number {
    let bestIdx =
      ((preferredSlot % PVP_SPAWN_POINTS.length) + PVP_SPAWN_POINTS.length) %
      PVP_SPAWN_POINTS.length;
    if (this.remotePlayers.length === 0) return bestIdx;

    let bestMinDistSq = -1;
    for (let idx = 0; idx < PVP_SPAWN_POINTS.length; idx++) {
      const pad = PVP_SPAWN_POINTS[idx];
      let minDistSq = Infinity;
      for (let r = 0; r < this.remotePlayers.length; r++) {
        const rp = this.remotePlayers[r];
        if (rp.koRespawnTimer > 0) continue;
        const dx = pad[0] - rp.pos[0];
        const dz = pad[2] - rp.pos[2];
        const dSq = dx * dx + dz * dz;
        if (dSq < minDistSq) minDistSq = dSq;
      }
      if (minDistSq > bestMinDistSq) {
        bestMinDistSq = minDistSq;
        bestIdx = idx;
      }
    }
    return bestIdx;
  }

  spawnLocalAtSlot(slot: number, resetScore = false): Vec3Tuple {
    const p = this.state.player;
    p.colorSlot = slot;
    const spawnIdx = this.pickSafeSpawnIndex(slot);
    const pad = PVP_SPAWN_POINTS[spawnIdx];
    const groundY = this.getGroundHeightAt(pad[0], pad[2], 12);
    p.pos[0] = pad[0];
    p.pos[1] = Math.max(pad[1], groundY);
    p.pos[2] = pad[2];
    p.prevPos[0] = p.pos[0];
    p.prevPos[1] = p.pos[1];
    p.prevPos[2] = p.pos[2];
    p.vel[0] = 0;
    p.vel[1] = 0;
    p.vel[2] = 0;
    p.yaw = pad[3];
    p.grounded = true;
    p.onWall = false;
    p.canWallKick = false;
    p.jumpsUsed = 0;
    p.jumpBoostTimer = 0;
    p.jumpCharge = 0;
    p.airDashesLeft = p.maxAirDashes;
    p.isSlamming = false;
    p.dashTimer = 0;
    p.dashCooldown = 0;
    p.grip = p.maxGrip;
    this.gripExhaustTimer = 0;
    p.hp = p.maxHp;
    p.invulnTimer = 2.2;
    p.koRespawnTimer = 0;
    if (resetScore) {
      p.kos = 0;
      p.deaths = 0;
    }
    return [p.pos[0], p.pos[1], p.pos[2]];
  }

  applyLocalPvpDamage(newHp: number, ix: number, iy: number, iz: number): void {
    const p = this.state.player;
    p.hp = Math.max(0, Math.min(p.maxHp, newHp));
    p.vel[0] += ix;
    p.vel[1] = Math.max(p.vel[1], iy);
    p.vel[2] += iz;
    p.grounded = false;
    p.onWall = false;
    p.isSlamming = false;
    if (p.hp <= 0) {
      p.koRespawnTimer = 2.4;
      p.dashTimer = 0;
      p.jumpCharge = 0;
    }
  }

  interpolateRemotePlayers(dt: number): void {
    const posBlend = Math.min(1, dt * 16);
    const yawBlend = Math.min(1, dt * 18);
    for (let i = 0; i < this.remotePlayers.length; i++) {
      const rp = this.remotePlayers[i];
      if (rp.invulnTimer > 0) rp.invulnTimer = Math.max(0, rp.invulnTimer - dt);
      if (rp.koRespawnTimer > 0) rp.koRespawnTimer = Math.max(0, rp.koRespawnTimer - dt);
      if (rp.punchAnimTimer > 0) rp.punchAnimTimer = Math.max(0, rp.punchAnimTimer - dt);
      if (rp.dashTimer > 0) rp.dashTimer = Math.max(0, rp.dashTimer - dt);
      if (rp.overdriveTimer > 0) rp.overdriveTimer = Math.max(0, rp.overdriveTimer - dt);

      rp.prevPos[0] = rp.pos[0];
      rp.prevPos[1] = rp.pos[1];
      rp.prevPos[2] = rp.pos[2];

      rp.targetPos[0] += rp.vel[0] * dt * 0.45;
      rp.targetPos[1] += rp.vel[1] * dt * 0.35;
      rp.targetPos[2] += rp.vel[2] * dt * 0.45;

      rp.pos[0] += (rp.targetPos[0] - rp.pos[0]) * posBlend;
      rp.pos[1] += (rp.targetPos[1] - rp.pos[1]) * posBlend;
      rp.pos[2] += (rp.targetPos[2] - rp.pos[2]) * posBlend;

      let yawDiff = rp.targetYaw - rp.yaw;
      while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
      while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
      rp.yaw += yawDiff * yawBlend;
    }
  }

  grantCombatXp(xpGain: number, comboSteps = 1): void {
    this.awardXp(xpGain, comboSteps);
  }

  private awardXp(xpGain: number, comboSteps: number): void {
    if (xpGain <= 0 || this.state.runFinished) return;
    const p = this.state.player;
    p.combo += comboSteps;
    p.comboTimer = 3.2;
    if (p.combo > p.maxCombo) {
      p.maxCombo = p.combo;
    }

    const mult = getComboMultiplier(p.combo);
    p.xp += xpGain;
    p.score += Math.round(xpGain * mult);

    if (p.overdriveTimer <= 0) {
      const rate = this.state.mode === 'sandbox' ? 0.08 : 0.045;
      p.overdrive = Math.min(100, p.overdrive + xpGain * rate);
    }

    const nextLevel = levelFromXp(p.xp);
    if (nextLevel > p.level) {
      p.level = nextLevel;
      this.actionEvents.push({
        type: 'level_up',
        tick: this.state.tick,
        actorId: p.actorId,
        pos: [p.pos[0], p.pos[1], p.pos[2]],
        power: p.level,
      });

      this.impactScratch[0] = p.pos[0];
      this.impactScratch[1] = p.pos[1] + 1.0;
      this.impactScratch[2] = p.pos[2];
      this.city.applyRadialDamage(
        this.impactScratch,
        5.5,
        1,
        20,
        p.actorId,
        'slam',
        this.state.tick,
        this.events,
        this.debris,
        this.rng,
        this.queryScratch
      );
    }
  }

  private applyTrafficHit(
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    impX: number,
    impY: number,
    impZ: number
  ): number {
    const p = this.state.player;
    this.traffic.damageInRadius(
      cx,
      cy,
      cz,
      radius,
      impX,
      impY,
      impZ,
      this.debris,
      this.rng,
      this.trafficHitScratch
    );

    if (this.trafficHitScratch.vehiclesHit > 0) {
      this.awardXp(this.trafficHitScratch.xpEarned, this.trafficHitScratch.vehiclesHit * 2);
      if (this.trafficHitScratch.goldTrucksHit > 0) {
        if (p.overdriveTimer <= 0) {
          p.overdrive = Math.min(100, p.overdrive + 35 * this.trafficHitScratch.goldTrucksHit);
        }
        this.actionEvents.push({
          type: 'jackpot',
          tick: this.state.tick,
          actorId: p.actorId,
          pos: [
            this.trafficHitScratch.hitX,
            this.trafficHitScratch.hitY + 1.0,
            this.trafficHitScratch.hitZ,
          ],
          power: this.trafficHitScratch.goldTrucksHit,
        });
      }
    }
    return this.trafficHitScratch.vehiclesHit;
  }

  private spawnOverdriveWave(x: number, y: number, z: number, dx: number, dz: number): void {
    const slot = this.waveCursor;
    this.waveCursor = (this.waveCursor + 1) % MAX_WAVES;
    this.waveActive[slot] = 1;
    this.waveX[slot] = x;
    this.waveY[slot] = y;
    this.waveZ[slot] = z;
    this.waveDx[slot] = dx;
    this.waveDz[slot] = dz;
    this.waveDistLeft[slot] = 26.0;
  }

  private stepOverdriveWaves(): void {
    const p = this.state.player;
    const speed = 48.0;
    const stepDist = speed * FIXED_DT;

    for (let i = 0; i < MAX_WAVES; i++) {
      if (this.waveActive[i] === 0) continue;

      this.waveX[i] += this.waveDx[i] * stepDist;
      this.waveZ[i] += this.waveDz[i] * stepDist;
      this.waveDistLeft[i] -= stepDist;

      this.impactScratch[0] = this.waveX[i];
      this.impactScratch[1] = this.waveY[i];
      this.impactScratch[2] = this.waveZ[i];

      const res = this.city.applyRadialDamage(
        this.impactScratch,
        3.6,
        3,
        28,
        p.actorId,
        'punch',
        this.state.tick,
        this.events,
        this.debris,
        this.rng,
        this.queryScratch
      );
      if (res.xpEarned > 0) {
        this.awardXp(res.xpEarned, this.comboStepsFromHits(res.hitCount));
      }
      this.recordWorldRadial(this.impactScratch, 3.6, 3, 28, 'punch');
      this.checkPvpSphereHit(
        this.waveX[i],
        this.waveY[i],
        this.waveZ[i],
        3.6,
        22,
        this.waveDx[i],
        0,
        this.waveDz[i],
        26,
        10,
        'wave',
        undefined,
        true
      );

      this.applyTrafficHit(
        this.waveX[i],
        this.waveY[i],
        this.waveZ[i],
        3.2,
        this.waveDx[i] * 26,
        12,
        this.waveDz[i] * 26
      );

      if (this.waveDistLeft[i] <= 0) {
        this.waveActive[i] = 0;
      }
    }
  }

  private stepCarBowling(): void {
    if (this.debris.activeCount === 0) return;
    const p = this.state.player;
    const minSpeedSq = 9.5 * 9.5;
    let bowledHit = false;
    let bowlX = 0;
    let bowlY = 0;
    let bowlZ = 0;

    for (let i = 0; i < this.debris.capacity; i++) {
      if (this.debris.active[i] === 0) continue;
      if (this.debris.visualKind[i] !== DebrisVisualKind.CarBody) continue;
      if (this.debris.age[i] < 0.08) continue;

      const vx = this.debris.velX[i];
      const vy = this.debris.velY[i];
      const vz = this.debris.velZ[i];
      if (vx * vx + vy * vy + vz * vz < minSpeedSq) continue;

      const px = this.debris.posX[i];
      const py = this.debris.posY[i];
      const pz = this.debris.posZ[i];

      const count = this.city.queryAABB(
        px - 1.75,
        pz - 1.75,
        px + 1.75,
        pz + 1.75,
        this.queryScratch
      );

      for (let c = 0; c < count; c++) {
        const cid = this.queryScratch[c];
        if (this.city.cy[cid] + this.city.hy[cid] < py - 1.2) continue;
        if (this.city.cy[cid] - this.city.hy[cid] > py + 1.5) continue;

        this.impactScratch[0] = px;
        this.impactScratch[1] = py;
        this.impactScratch[2] = pz;

        const xp = this.city.damageCell(
          cid,
          2,
          this.impactScratch,
          vx * 0.75,
          8,
          vz * 0.75,
          p.actorId,
          'punch',
          this.state.tick,
          this.events,
          this.debris,
          this.rng
        );
        if (xp > 0) {
          this.awardXp(xp, 1);
          bowledHit = true;
          bowlX = px;
          bowlY = py;
          bowlZ = pz;
        }
      }

      const vHits = this.applyTrafficHit(px, py, pz, 1.85, vx * 0.85, 10, vz * 0.85);
      if (vHits > 0) {
        bowledHit = true;
        bowlX = px;
        bowlY = py;
        bowlZ = pz;
      }
    }

    if (bowledHit && this.state.tick - this.lastBowlingTick >= 18) {
      this.lastBowlingTick = this.state.tick;
      this.actionEvents.push({
        type: 'car_bowling',
        tick: this.state.tick,
        actorId: p.actorId,
        pos: [bowlX, bowlY + 1.2, bowlZ],
        power: 1,
      });
    }
  }

  private steerTowardTarget(dx: number, dz: number): [number, number] {
    const p = this.state.player;
    let bestDot = 0.78;
    let bestDirX = dx;
    let bestDirZ = dz;
    let found = false;

    // 1. Prioritize rival PvP superheroes within 9.5m front cone
    for (let i = 0; i < this.remotePlayers.length; i++) {
      const rp = this.remotePlayers[i];
      if (rp.hp <= 0 || rp.koRespawnTimer > 0 || rp.invulnTimer > 0) continue;
      if (Math.abs(rp.pos[1] - p.pos[1]) > 5.0) continue;
      const tx = rp.pos[0] - p.pos[0];
      const tz = rp.pos[2] - p.pos[2];
      const dist = Math.hypot(tx, tz);
      if (dist < 0.3 || dist > 9.5) continue;
      const ux = tx / dist;
      const uz = tz / dist;
      const dot = ux * dx + uz * dz;
      if (dot > bestDot) {
        bestDot = dot;
        bestDirX = ux;
        bestDirZ = uz;
        found = true;
      }
    }

    // 2. Prioritize moving Gold Trucks & traffic in front cone
    if (!found) {
      bestDot = 0.86;
      for (let i = 0; i < this.traffic.capacity; i++) {
        if (this.traffic.active[i] === 0) continue;
        if (Math.abs(this.traffic.posY[i] - p.pos[1]) > 4.2) continue;
        const tx = this.traffic.posX[i] - p.pos[0];
        const tz = this.traffic.posZ[i] - p.pos[2];
        const dist = Math.hypot(tx, tz);
        if (dist < 0.5 || dist > 8.5) continue;
        const ux = tx / dist;
        const uz = tz / dist;
        const dot = ux * dx + uz * dz;
        if (dot > bestDot) {
          bestDot = dot;
          bestDirX = ux;
          bestDirZ = uz;
          found = true;
        }
      }
    }

    if (!found) {
      const count = this.city.queryAABB(
        p.pos[0] - 7.5,
        p.pos[2] - 7.5,
        p.pos[0] + 7.5,
        p.pos[2] + 7.5,
        this.queryScratch
      );
      for (let i = 0; i < count; i++) {
        const cid = this.queryScratch[i];
        const kind = this.city.kind[cid];
        if (kind !== CellKind.Generator && kind !== CellKind.Car) continue;
        if (Math.abs(this.city.cy[cid] - (p.pos[1] + 1)) > 3.8) continue;

        const tx = this.city.cx[cid] - p.pos[0];
        const tz = this.city.cz[cid] - p.pos[2];
        const dist = Math.hypot(tx, tz);
        if (dist < 0.4 || dist > 7.5) continue;
        const ux = tx / dist;
        const uz = tz / dist;
        const dot = ux * dx + uz * dz;
        if (dot > bestDot) {
          bestDot = dot;
          bestDirX = ux;
          bestDirZ = uz;
        }
      }
    }

    const bx = dx * 0.35 + bestDirX * 0.65;
    const bz = dz * 0.35 + bestDirZ * 0.65;
    const len = Math.hypot(bx, bz) || 1;
    return [bx / len, bz / len];
  }

  private executeWallKick(aimDirX: number, aimDirZ: number, overrideNormal?: Vec3Tuple): void {
    const p = this.state.player;
    const wnX = overrideNormal
      ? overrideNormal[0]
      : p.onWall
        ? p.wallNormal[0]
        : this.wallContactNormal[0];
    const wnZ = overrideNormal
      ? overrideNormal[2]
      : p.onWall
        ? p.wallNormal[2]
        : this.wallContactNormal[2];

    if (wnX === 0 && wnZ === 0) return;

    const stats = getHeroLevelStats(p.level);

    this.impactScratch[0] = p.pos[0] - wnX * 0.95;
    this.impactScratch[1] = p.pos[1] + 0.85;
    this.impactScratch[2] = p.pos[2] - wnZ * 0.95;

    const kickDamage = this.city.applyRadialDamage(
      this.impactScratch,
      2.65,
      2,
      19 * stats.knockbackMult,
      p.actorId,
      'wallkick',
      this.state.tick,
      this.events,
      this.debris,
      this.rng,
      this.queryScratch
    );
    if (kickDamage.xpEarned > 0) {
      this.awardXp(kickDamage.xpEarned, this.comboStepsFromHits(kickDamage.hitCount));
    }
    this.recordWorldRadial(this.impactScratch, 2.65, 2, 19 * stats.knockbackMult, 'wallkick');
    this.checkPvpSphereHit(
      p.pos[0],
      p.pos[1] + 0.9,
      p.pos[2],
      3.5,
      15,
      wnX,
      0.3,
      wnZ,
      20,
      8,
      'wallkick'
    );

    this.wallChainCount = Math.min(8, this.wallChainCount + 1);
    p.vel[1] = 23.5 + this.wallChainCount * 0.9;

    const aimLen = Math.hypot(aimDirX, aimDirZ);
    const ax = aimLen > 0.05 ? aimDirX / aimLen : 0;
    const az = aimLen > 0.05 ? aimDirZ / aimLen : 0;

    p.vel[0] = wnX * 18.5 + ax * 9.5;
    p.vel[2] = wnZ * 18.5 + az * 9.5;
    p.yaw = Math.atan2(p.vel[0], p.vel[2]);

    p.onWall = false;
    p.canWallKick = false;
    p.isSlamming = false;
    p.jumpsUsed = 1;
    p.grip = Math.min(p.maxGrip, p.grip + GRIP_WALLKICK_REFUND);
    p.airDashesLeft = p.maxAirDashes;
    p.jumpBoostTimer = 0.18;
    p.jumpCharge = 0.2;

    this.wallCoyoteTimer = 0;
    this.lastKickNormal[0] = wnX;
    this.lastKickNormal[1] = 0;
    this.lastKickNormal[2] = wnZ;
    this.wallReattachLockTimer = 0.14;

    this.actionEvents.push({
      type: 'wallkick',
      tick: this.state.tick,
      actorId: p.actorId,
      pos: [p.pos[0], p.pos[1], p.pos[2]],
      power: 1,
    });
  }

  private spawnAmmoDrops(cx: number, cz: number, buildings: number): void {
    const count = AMMO_DROPS_PER_BUILDING * Math.max(1, buildings);
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + this.rng.next() * 0.6;
      const r = 1.5 + this.rng.next() * 3.5;
      const x = cx + Math.cos(angle) * r;
      const z = cz + Math.sin(angle) * r;
      if (this.ammoDrops.length >= MAX_AMMO_DROPS) this.ammoDrops.shift();
      this.ammoDrops.push({
        x,
        y: this.getGroundHeightAt(x, z, this.state.player.pos[1] + 30),
        z,
        amount: AMMO_PER_DROP,
        ttl: AMMO_DROP_TTL_SECONDS,
        phase: this.rng.next() * Math.PI * 2,
      });
    }
  }

  private stepAmmoDrops(): void {
    const p = this.state.player;
    const alive = p.koRespawnTimer <= 0;
    for (let i = this.ammoDrops.length - 1; i >= 0; i--) {
      const d = this.ammoDrops[i];
      d.ttl -= FIXED_DT;
      if (d.ttl <= 0) {
        this.ammoDrops.splice(i, 1);
        continue;
      }
      if (!alive) continue;
      const dx = d.x - p.pos[0];
      const dz = d.z - p.pos[2];
      if (dx * dx + dz * dz < AMMO_PICKUP_RADIUS * AMMO_PICKUP_RADIUS && Math.abs(d.y - p.pos[1]) < 3) {
        p.ammo = Math.min(p.maxAmmo, p.ammo + d.amount);
        this.ammoDrops.splice(i, 1);
      }
    }
  }

  /** Hitscan shot along the hero's facing. Auto-aims at a remote hero inside a cone; otherwise chips a building. */
  private fireShot(dirX: number, dirZ: number): void {
    const p = this.state.player;
    if (p.ammo <= 0 || p.fireCooldown > 0) return;
    const len = Math.hypot(dirX, dirZ);
    if (len < 1e-4) return;
    const dx = dirX / len;
    const dz = dirZ / len;

    p.ammo -= 1;
    p.fireCooldown = FIRE_COOLDOWN_SECONDS;
    const ox = p.pos[0];
    const oy = p.pos[1] + 1.2;
    const oz = p.pos[2];

    let best: RemoteHeroState | null = null;
    let bestScore = -Infinity;
    for (let i = 0; i < this.remotePlayers.length; i++) {
      const rp = this.remotePlayers[i];
      if (rp.hp <= 0 || rp.koRespawnTimer > 0 || rp.invulnTimer > 0) continue;
      const vx = rp.pos[0] - ox;
      const vy = rp.pos[1] + 1.0 - oy;
      const vz = rp.pos[2] - oz;
      const dist = Math.hypot(vx, vy, vz);
      if (dist > FIRE_RANGE || dist < 0.01) continue;
      const hLen = Math.hypot(vx, vz);
      if (hLen < 0.01) continue;
      const cos = (vx * dx + vz * dz) / hLen;
      if (cos < AUTO_AIM_CONE_COS) continue;
      const score = cos - dist * 0.002;
      if (score > bestScore) {
        bestScore = score;
        best = rp;
      }
    }

    if (best) {
      this.pvpHits.push({
        attackerId: p.actorId,
        targetId: best.actorId,
        damage: SHOT_DAMAGE,
        impulse: [dx * 3.5, 2.5, dz * 3.5],
        impactPos: [best.pos[0], best.pos[1] + 1.05, best.pos[2]],
        move: 'shot',
      });
      this.actionEvents.push({
        type: 'punch',
        tick: this.state.tick,
        actorId: p.actorId,
        pos: [best.pos[0], best.pos[1] + 1.05, best.pos[2]],
        power: 0.3,
      });
      return;
    }

    const range = FIRE_RANGE * SHOT_BUILDING_RANGE_FRACTION;
    const impact: Vec3Tuple = [ox + dx * range, oy, oz + dz * range];
    this.recordWorldRadial(impact, SHOT_BUILDING_RADIUS, 2, 6, 'punch');
    this.actionEvents.push({
      type: 'punch',
      tick: this.state.tick,
      actorId: p.actorId,
      pos: [ox + dx * 2, oy, oz + dz * 2],
      power: 0.15,
    });
  }

  /** Fell off the floating city: lose the combo, count a death, respawn at a pad. */
  private fallIntoMist(): void {
    const p = this.state.player;
    p.deaths += 1;
    p.combo = 0;
    p.comboTimer = 0;
    this.spawnLocalAtSlot(p.colorSlot, false);
  }

  /** Level-gated abilities: a command for a locked ability is ignored. */
  private isCommandUnlocked(cmd: PlayerCommand, level: number): boolean {
    switch (cmd.type) {
      case 'punch':
        return cmd.airSlam ? isUnlocked('slam', level) : isUnlocked('punch', level);
      case 'dash':
        return isUnlocked('dash', level);
      case 'wallkick':
        return isUnlocked('wallKick', level);
      case 'overdrive':
        return isUnlocked('overdrive', level);
      case 'fire':
        return isUnlocked('gun', level);
      default:
        return true;
    }
  }

  /** Jump-only starting power: landing from a real fall smashes nearby street props, scaled by impact speed. */
  private landingStomp(fallSpeed: number): void {
    const p = this.state.player;
    const power = Math.min(1, (fallSpeed - 9) / 26);
    const radius = 2.6 + power * 2.4;
    // Landing shakes street props loose but never damages buildings
    this.performPropSmash(radius * 0.7, true, false);
    this.checkPvpSphereHit(p.pos[0], p.pos[1] + 0.8, p.pos[2], radius, 6 + Math.round(power * 8), 0, 1, 0, 10, 6, 'stomp');
    this.actionEvents.push({
      type: 'punch',
      tick: this.state.tick,
      actorId: p.actorId,
      pos: [p.pos[0], p.pos[1], p.pos[2]],
      power: 0.25 + power * 0.4,
    });
  }

  private applyCommand(cmd: PlayerCommand): void {
    const p = this.state.player;
    if (cmd.actorId !== p.actorId) return;
    if (!this.isCommandUnlocked(cmd, p.level)) return;
    const jumpMult = jumpPowerMult(p.level);

    const stats = getHeroLevelStats(p.level);
    const odSpeedMult = p.overdriveTimer > 0 ? 1.32 : 1.0;

    switch (cmd.type) {
      case 'move': {
        const lenSq = cmd.moveX * cmd.moveX + cmd.moveZ * cmd.moveZ;
        if (lenSq > 1) {
          const inv = 1 / Math.sqrt(lenSq);
          this.moveInputX = cmd.moveX * inv;
          this.moveInputZ = cmd.moveZ * inv;
        } else {
          this.moveInputX = cmd.moveX;
          this.moveInputZ = cmd.moveZ;
        }
        this.moveSprint = cmd.sprint;
        this.moveJumpCharging = cmd.jumpCharging;
        if (lenSq > 0.001 && !p.onWall) {
          p.yaw = cmd.yaw;
        }
        break;
      }
      case 'overdrive': {
        if (p.overdrive >= 100) {
          p.overdrive = 0;
          p.overdriveTimer = 6.5;

          this.impactScratch[0] = p.pos[0];
          this.impactScratch[1] = p.pos[1] + 1.2;
          this.impactScratch[2] = p.pos[2];

          const res = this.city.applyRadialDamage(
            this.impactScratch,
            13.5,
            3,
            38,
            p.actorId,
            'slam',
            this.state.tick,
            this.events,
            this.debris,
            this.rng,
            this.queryScratch
          );
          if (res.xpEarned > 0) {
            this.awardXp(res.xpEarned, this.comboStepsFromHits(res.hitCount));
          }
          this.recordWorldRadial(this.impactScratch, 13.5, 3, 38, 'slam');
          this.checkPvpSphereHit(
            p.pos[0],
            p.pos[1] + 1.2,
            p.pos[2],
            13.5,
            42,
            0,
            1,
            0,
            40,
            18,
            'hypernova'
          );

          this.applyTrafficHit(p.pos[0], p.pos[1] + 1.0, p.pos[2], 13.5, 0, 18, 0);

          this.actionEvents.push({
            type: 'hypernova',
            tick: this.state.tick,
            actorId: p.actorId,
            pos: [p.pos[0], p.pos[1] + 1.0, p.pos[2]],
            power: 1,
          });
        }
        break;
      }
      case 'wallkick': {
        if (p.canWallKick) {
          this.executeWallKick(cmd.aimDir[0], cmd.aimDir[2], cmd.normal);
        }
        break;
      }
      case 'jump': {
        if (p.canWallKick) {
          this.executeWallKick(this.moveInputX, this.moveInputZ);
          break;
        }
        if (p.grounded || this.coyoteTimer > 0) {
          p.jumpsUsed = 1;
          this.coyoteTimer = 0;
          p.grounded = false;
          p.isSlamming = false;
          p.jumpBoostTimer = 0.25;
          p.jumpCharge = 0.25;

          const charge = Math.max(0, Math.min(1, cmd.chargeRatio));
          const odBoost = p.overdriveTimer > 0 ? 4.5 : 0;
          p.vel[1] =
            (HERO_JUMP_IMPULSE + stats.superJumpBonus * 0.12 + charge * 6.0 + odBoost) * jumpMult;

          this.actionEvents.push({
            type: 'jump',
            tick: this.state.tick,
            actorId: p.actorId,
            pos: [p.pos[0], p.pos[1], p.pos[2]],
            power: 1,
          });
        } else if (p.jumpsUsed < p.maxJumps) {
          p.jumpsUsed += 1;
          const stage = p.jumpsUsed;
          p.isSlamming = false;
          p.dashTimer = 0;
          p.jumpBoostTimer = 0.2;
          p.jumpCharge = stage / p.maxJumps;

          const baseVy = (stage === 2 ? 21.5 : stage === 3 ? 23.8 : 26.8) * jumpMult;
          const odBoost = p.overdriveTimer > 0 ? 4.0 : 0;
          p.vel[1] = Math.max(p.vel[1] * 0.28 + baseVy, baseVy) + odBoost;

          if (Math.hypot(this.moveInputX, this.moveInputZ) > 0.15) {
            const airRedirectSpeed = (18.5 + stage * 1.2) * stats.speedMult * odSpeedMult;
            p.vel[0] = p.vel[0] * 0.25 + this.moveInputX * airRedirectSpeed * 0.85;
            p.vel[2] = p.vel[2] * 0.25 + this.moveInputZ * airRedirectSpeed * 0.85;
            p.yaw = Math.atan2(this.moveInputX, this.moveInputZ);
          }

          this.actionEvents.push({
            type: 'jump',
            tick: this.state.tick,
            actorId: p.actorId,
            pos: [p.pos[0], p.pos[1], p.pos[2]],
            power: stage,
          });
        }
        break;
      }
      case 'dash': {
        if (
          p.dashCooldown <= 0 &&
          p.dashTimer <= 0 &&
          (p.grounded || p.airDashesLeft > 0 || p.overdriveTimer > 0)
        ) {
          const dirLen = Math.hypot(cmd.dir[0], cmd.dir[1], cmd.dir[2]) || 1;
          const dx = cmd.dir[0] / dirLen;
          const dy = cmd.dir[1] / dirLen;
          const dz = cmd.dir[2] / dirLen;

          const wasGrounded = p.grounded;
          if (!wasGrounded && p.overdriveTimer <= 0) {
            p.airDashesLeft = Math.max(0, p.airDashesLeft - 1);
          }

          const dashSpeed = 38 * stats.speedMult * odSpeedMult;
          p.vel[0] = dx * dashSpeed;
          p.vel[1] = wasGrounded
            ? Math.max(dy * dashSpeed, 4.0)
            : Math.max(dy * dashSpeed, 8.5);
          p.vel[2] = dz * dashSpeed;
          if (Math.hypot(dx, dz) > 0.05) {
            p.yaw = Math.atan2(dx, dz);
          }
          p.dashTimer = 0.24;
          p.dashCooldown = p.overdriveTimer > 0 ? 0.22 : wasGrounded ? 0.45 : 0.26;
          p.isSlamming = false;
          p.onWall = false;
          this.dashHitActors.clear();
          this.actionEvents.push({
            type: 'dash',
            tick: this.state.tick,
            actorId: p.actorId,
            pos: [p.pos[0], p.pos[1], p.pos[2]],
            power: wasGrounded ? 1 : 2,
          });
        }
        break;
      }
      case 'fire': {
        this.fireShot(cmd.dir[0], cmd.dir[2]);
        break;
      }
      case 'punch': {
        if (cmd.airSlam) {
          if (!p.grounded) {
            if (!p.isSlamming) {
              p.isSlamming = true;
              p.onWall = false;
              p.vel[0] *= 0.2;
              p.vel[2] *= 0.2;
              p.vel[1] = -48;
              this.actionEvents.push({
                type: 'slam',
                tick: this.state.tick,
                actorId: p.actorId,
                pos: [p.pos[0], p.pos[1], p.pos[2]],
                power: 0.45,
              });
            }
          } else {
            // Grounded Quake Stomp
            p.vel[1] = 11.5;
            p.grounded = false;
            this.impactScratch[0] = p.pos[0];
            this.impactScratch[1] = p.pos[1] + 0.5;
            this.impactScratch[2] = p.pos[2];

            const stompRes = this.city.applyRadialDamage(
              this.impactScratch,
              5.4 + (p.level - 1) * 0.35,
              2,
              24 * stats.knockbackMult,
              p.actorId,
              'slam',
              this.state.tick,
              this.events,
              this.debris,
              this.rng,
              this.queryScratch
            );
            if (stompRes.xpEarned > 0) {
              this.awardXp(stompRes.xpEarned, this.comboStepsFromHits(stompRes.hitCount));
            }
            const stompRadius = 5.4 + (p.level - 1) * 0.35;
            this.recordWorldRadial(
              this.impactScratch,
              stompRadius,
              2,
              24 * stats.knockbackMult,
              'slam'
            );
            this.checkPvpSphereHit(
              p.pos[0],
              p.pos[1] + 0.8,
              p.pos[2],
              6.0,
              22,
              0,
              1,
              0,
              20,
              14,
              'stomp'
            );

            this.applyTrafficHit(p.pos[0], p.pos[1] + 0.6, p.pos[2], 5.4, 0, 14, 0);

            this.actionEvents.push({
              type: 'slam',
              tick: this.state.tick,
              actorId: p.actorId,
              pos: [p.pos[0], p.pos[1], p.pos[2]],
              power: 1,
            });
          }
        } else if (this.punchCooldown <= 0) {
          this.punchCooldown = p.overdriveTimer > 0 ? 0.16 : 0.22;

          if (this.state.tick - this.lastPunchTick <= 54) {
            p.punchComboStep = (p.punchComboStep + 1) % 3;
          } else {
            p.punchComboStep = 0;
          }
          this.lastPunchTick = this.state.tick;
          p.punchAnimTimer = 0.26;

          const dirLen =
            Math.sqrt(cmd.dir[0] * cmd.dir[0] + cmd.dir[2] * cmd.dir[2]) || 1;
          const [dx, dz] = this.steerTowardTarget(cmd.dir[0] / dirLen, cmd.dir[2] / dirLen);
          p.yaw = Math.atan2(dx, dz);

          const isFinisher = p.punchComboStep === 2;
          const finisherScale = isFinisher ? 1.3 : 1.0;

          p.vel[0] = dx * 22 * stats.speedMult * odSpeedMult;
          p.vel[2] = dz * 22 * stats.speedMult * odSpeedMult;
          if (!p.grounded) {
            p.vel[1] = Math.max(p.vel[1], 7.5 + cmd.dir[1] * 14);
          }

          this.impactScratch[0] = p.pos[0] + dx * 2.2;
          this.impactScratch[1] = p.pos[1] + 1.25;
          this.impactScratch[2] = p.pos[2] + dz * 2.2;

          const result = this.city.applyRadialDamage(
            this.impactScratch,
            stats.punchRadius * finisherScale,
            isFinisher ? Math.max(2, stats.punchDamage) : stats.punchDamage,
            23 * stats.knockbackMult * finisherScale,
            p.actorId,
            'punch',
            this.state.tick,
            this.events,
            this.debris,
            this.rng,
            this.queryScratch
          );

          if (result.xpEarned > 0) {
            this.awardXp(result.xpEarned, this.comboStepsFromHits(result.hitCount));
          }
          const punchRadius = stats.punchRadius * finisherScale;
          const punchDmg = isFinisher ? Math.max(2, stats.punchDamage) : stats.punchDamage;
          this.recordWorldRadial(
            this.impactScratch,
            punchRadius,
            punchDmg,
            23 * stats.knockbackMult * finisherScale,
            'punch'
          );
          this.checkPvpSphereHit(
            this.impactScratch[0],
            this.impactScratch[1],
            this.impactScratch[2],
            isFinisher ? 5.8 : 4.6,
            isFinisher ? 28 : 18,
            dx,
            0.35,
            dz,
            isFinisher ? 32 : 24,
            isFinisher ? 15 : 9,
            isFinisher ? 'finisher' : 'punch'
          );

          this.applyTrafficHit(
            this.impactScratch[0],
            this.impactScratch[1],
            this.impactScratch[2],
            stats.punchRadius * finisherScale,
            dx * 26 * stats.knockbackMult,
            12,
            dz * 26 * stats.knockbackMult
          );

          if (p.overdriveTimer > 0) {
            this.spawnOverdriveWave(
              this.impactScratch[0],
              this.impactScratch[1],
              this.impactScratch[2],
              dx,
              dz
            );
          }

          this.actionEvents.push({
            type: 'punch',
            tick: this.state.tick,
            actorId: p.actorId,
            pos: [this.impactScratch[0], this.impactScratch[1], this.impactScratch[2]],
            power: isFinisher ? 1.35 : 1,
          });
        }
        break;
      }
    }
  }

  /**
   * Smash nearby street props. includeGlass is only true for deliberate moves (dash, overdrive);
   * walking, running, wall-running and landing must never break building windows.
   */
  private performPropSmash(radius: number, includeCars: boolean, includeGlass = true): void {
    const p = this.state.player;
    const stats = getHeroLevelStats(p.level);
    const count = this.city.queryAABB(
      p.pos[0] - radius,
      p.pos[2] - radius,
      p.pos[0] + radius,
      p.pos[2] + radius,
      this.queryScratch
    );

    const heroMinY = p.pos[1] - 0.1;
    const heroMaxY = p.pos[1] + HERO_HEIGHT + 0.35;
    let smashedAny = false;

    for (let i = 0; i < count; i++) {
      const cid = this.queryScratch[i];
      const kind = this.city.kind[cid] as CellKindValue;
      if (!isPropSmashable(kind, includeCars, includeGlass)) continue;

      const cMinY = this.city.cy[cid] - this.city.hy[cid];
      const cMaxY = this.city.cy[cid] + this.city.hy[cid];
      if (cMaxY < heroMinY || cMinY > heroMaxY) continue;

      this.impactScratch[0] = p.pos[0];
      this.impactScratch[1] = p.pos[1] + 1.0;
      this.impactScratch[2] = p.pos[2];

      const xp = this.city.damageCell(
        cid,
        2,
        this.impactScratch,
        p.vel[0] * 0.78 * stats.knockbackMult,
        8.5 * stats.knockbackMult,
        p.vel[2] * 0.78 * stats.knockbackMult,
        p.actorId,
        'punch',
        this.state.tick,
        this.events,
        this.debris,
        this.rng
      );
      if (xp > 0) {
        this.awardXp(xp, 1);
        smashedAny = true;
      }
    }

    if (smashedAny && includeGlass) {
      this.impactScratch[0] = p.pos[0];
      this.impactScratch[1] = p.pos[1] + 1.0;
      this.impactScratch[2] = p.pos[2];
      this.recordWorldRadial(this.impactScratch, radius, 2, 16, 'punch');
    }
  }

  private isLockedSameWall(nx: number, nz: number): boolean {
    if (this.wallReattachLockTimer <= 0) return false;
    return nx * this.lastKickNormal[0] + nz * this.lastKickNormal[2] > 0.7;
  }

  private attachWall(nx: number, nz: number): void {
    const p = this.state.player;
    if (this.isLockedSameWall(nx, nz)) return;
    if (this.gripExhaustTimer > 0 || this.state.player.grip <= 0) return;

    const changedNormal =
      !p.onWall ||
      nx * this.wallContactNormal[0] + nz * this.wallContactNormal[2] < 0.7;

    p.onWall = true;
    p.wallNormal[0] = nx;
    p.wallNormal[1] = 0;
    p.wallNormal[2] = nz;
    p.airDashesLeft = p.maxAirDashes;
    p.jumpsUsed = Math.min(p.jumpsUsed, 1);

    this.wallContactNormal[0] = nx;
    this.wallContactNormal[1] = 0;
    this.wallContactNormal[2] = nz;
    this.wallCoyoteTimer = 0.18;

    if (changedNormal) {
      this.wallRunBoostTimer = 0.85;
    }
  }

  private integratePlayer(): void {
    const p = this.state.player;
    const stats = getHeroLevelStats(p.level);
    const odSpeedMult = p.overdriveTimer > 0 ? 1.32 : 1.0;

    if (p.dashTimer > 0) {
      p.dashTimer = Math.max(0, p.dashTimer - FIXED_DT);
      this.performPropSmash(1.65, true);
      this.applyTrafficHit(p.pos[0], p.pos[1] + 0.8, p.pos[2], 1.8, p.vel[0] * 0.8, 10, p.vel[2] * 0.8);
      this.checkPvpSphereHit(
        p.pos[0],
        p.pos[1] + 1.0,
        p.pos[2],
        2.5,
        16,
        p.vel[0],
        0.3,
        p.vel[2],
        26,
        9,
        'dash',
        this.dashHitActors
      );
    } else if (p.overdriveTimer > 0) {
      this.performPropSmash(1.45, true);
      this.applyTrafficHit(p.pos[0], p.pos[1] + 0.8, p.pos[2], 1.6, p.vel[0] * 0.8, 10, p.vel[2] * 0.8);
    } else if (Math.hypot(p.vel[0], p.vel[2]) >= 18.5 && !p.onWall) {
      // Sprint plow-through of lightweight street props only: buildings stay intact until you attack them
      this.performPropSmash(1.25, false, false);
    }

    const maxSpeed =
      (this.moveSprint ? HERO_SPRINT_SPEED : HERO_BASE_SPEED) *
      stats.speedMult *
      odSpeedMult;
    const accel = p.grounded ? HERO_GROUND_ACCEL : HERO_AIR_ACCEL;

    const targetVx = this.moveInputX * maxSpeed;
    const targetVz = this.moveInputZ * maxSpeed;

    if (Math.abs(this.moveInputX) > 0.001 || Math.abs(this.moveInputZ) > 0.001) {
      p.vel[0] += (targetVx - p.vel[0]) * Math.min(1, accel * FIXED_DT * 0.22);
      p.vel[2] += (targetVz - p.vel[2]) * Math.min(1, accel * FIXED_DT * 0.22);
    } else if (p.grounded && p.dashTimer <= 0) {
      const damping = Math.max(0, 1 - HERO_FRICTION * FIXED_DT);
      p.vel[0] *= damping;
      p.vel[2] *= damping;
    }

    const gravScale =
      p.dashTimer > 0
        ? 0.08
        : !p.grounded && !p.isSlamming && Math.abs(p.vel[1]) < 6.0
          ? 0.68
          : 1.0;
    p.vel[1] += GRAVITY * gravScale * FIXED_DT;

    const wasGrounded = p.grounded;

    p.pos[0] += p.vel[0] * FIXED_DT;
    p.pos[1] += p.vel[1] * FIXED_DT;
    p.pos[2] += p.vel[2] * FIXED_DT;

    const overPlatform =
      Math.abs(p.pos[0]) <= this.platformHalfExtent &&
      Math.abs(p.pos[2]) <= this.platformHalfExtent;
    let floorY = overPlatform ? 0 : -1e6;
    const slabs = this.city.sidewalks;
    for (let i = 0; i < slabs.length; i++) {
      const s = slabs[i];
      const halfW = s.width * 0.5;
      const halfD = s.depth * 0.5;
      if (
        p.pos[0] + HERO_HALF_WIDTH > s.x - halfW &&
        p.pos[0] - HERO_HALF_WIDTH < s.x + halfW &&
        p.pos[2] + HERO_HALF_WIDTH > s.z - halfD &&
        p.pos[2] - HERO_HALF_WIDTH < s.z + halfD &&
        s.height <= p.pos[1] + 0.65 &&
        s.height > floorY
      ) {
        floorY = s.height;
      }
    }

    let landedOnSurface = false;
    if (p.pos[1] <= floorY) {
      p.pos[1] = floorY;
      if (p.vel[1] < 0) p.vel[1] = 0;
      landedOnSurface = true;
    }

    const wasOnWall = p.onWall;
    p.onWall = false;
    p.wallNormal[0] = 0;
    p.wallNormal[1] = 0;
    p.wallNormal[2] = 0;

    for (let pass = 0; pass < 2; pass++) {
      const count = this.city.queryAABB(
        p.pos[0] - HERO_HALF_WIDTH - 0.15,
        p.pos[2] - HERO_HALF_WIDTH - 0.15,
        p.pos[0] + HERO_HALF_WIDTH + 0.15,
        p.pos[2] + HERO_HALF_WIDTH + 0.15,
        this.queryScratch
      );

      for (let i = 0; i < count; i++) {
        const cid = this.queryScratch[i];
        if (this.city.damageState[cid] === CellDamageState.Shattered) continue;

        const cx = this.city.cx[cid];
        const cy = this.city.cy[cid];
        const cz = this.city.cz[cid];
        const hx = this.city.hx[cid];
        const hy = this.city.hy[cid];
        const hz = this.city.hz[cid];

        const hMinX = p.pos[0] - HERO_HALF_WIDTH;
        const hMaxX = p.pos[0] + HERO_HALF_WIDTH;
        const hMinY = p.pos[1];
        const hMaxY = p.pos[1] + HERO_HEIGHT;
        const hMinZ = p.pos[2] - HERO_HALF_WIDTH;
        const hMaxZ = p.pos[2] + HERO_HALF_WIDTH;

        const cMinX = cx - hx;
        const cMaxX = cx + hx;
        const cMinY = cy - hy;
        const cMaxY = cy + hy;
        const cMinZ = cz - hz;
        const cMaxZ = cz + hz;

        if (
          hMaxX <= cMinX ||
          hMinX >= cMaxX ||
          hMaxY <= cMinY ||
          hMinY >= cMaxY ||
          hMaxZ <= cMinZ ||
          hMinZ >= cMaxZ
        ) {
          continue;
        }

        const penPosX = cMaxX - hMinX;
        const penNegX = hMaxX - cMinX;
        const penPosY = cMaxY - hMinY;
        const penNegY = hMaxY - cMinY;
        const penPosZ = cMaxZ - hMinZ;
        const penNegZ = hMaxZ - cMinZ;

        const minPenX = penPosX < penNegX ? penPosX : -penNegX;
        const minPenZ = penPosZ < penNegZ ? penPosZ : -penNegZ;
        const absX = Math.abs(minPenX);
        const absZ = Math.abs(minPenZ);

        if (penPosY <= 0.65 && p.vel[1] <= 0.5) {
          p.pos[1] = cMaxY;
          p.vel[1] = 0;
          landedOnSurface = true;
          continue;
        }

        if (penPosY < absX && penPosY < absZ && penPosY < penNegY && p.vel[1] <= 0) {
          p.pos[1] = cMaxY;
          p.vel[1] = 0;
          landedOnSurface = true;
        } else if (penNegY < absX && penNegY < absZ && p.vel[1] > 0) {
          p.pos[1] = cMinY - HERO_HEIGHT;
          p.vel[1] = 0;
        } else if (absX < absZ) {
          p.pos[0] += minPenX;
          if ((minPenX > 0 && p.vel[0] < 0) || (minPenX < 0 && p.vel[0] > 0)) {
            p.vel[0] = 0;
          }
          if (!landedOnSurface && this.city.buildingId[cid] >= 0 && hy >= 0.55) {
            this.attachWall(minPenX > 0 ? 1 : -1, 0);
          }
        } else {
          p.pos[2] += minPenZ;
          if ((minPenZ > 0 && p.vel[2] < 0) || (minPenZ < 0 && p.vel[2] > 0)) {
            p.vel[2] = 0;
          }
          if (!landedOnSurface && this.city.buildingId[cid] >= 0 && hy >= 0.55) {
            this.attachWall(0, minPenZ > 0 ? 1 : -1);
          }
        }
      }
    }

    if (!landedOnSurface && !p.onWall && !p.isSlamming) {
      const probeMargin = 0.28;
      const probeCount = this.city.queryAABB(
        p.pos[0] - HERO_HALF_WIDTH - probeMargin,
        p.pos[2] - HERO_HALF_WIDTH - probeMargin,
        p.pos[0] + HERO_HALF_WIDTH + probeMargin,
        p.pos[2] + HERO_HALF_WIDTH + probeMargin,
        this.queryScratch
      );

      for (let i = 0; i < probeCount; i++) {
        const cid = this.queryScratch[i];
        if (this.city.buildingId[cid] < 0 || this.city.hy[cid] < 0.55) continue;

        const cMinY = this.city.cy[cid] - this.city.hy[cid];
        const cMaxY = this.city.cy[cid] + this.city.hy[cid];
        if (cMaxY < p.pos[1] + 0.15 || cMinY > p.pos[1] + HERO_HEIGHT - 0.15) continue;

        const dx = p.pos[0] - this.city.cx[cid];
        const dz = p.pos[2] - this.city.cz[cid];
        const overlapX = this.city.hx[cid] + HERO_HALF_WIDTH - Math.abs(dx);
        const overlapZ = this.city.hz[cid] + HERO_HALF_WIDTH - Math.abs(dz);

        if (overlapX >= -probeMargin && overlapZ > 0.1) {
          this.attachWall(dx >= 0 ? 1 : -1, 0);
          break;
        }
        if (overlapZ >= -probeMargin && overlapX > 0.1) {
          this.attachWall(0, dz >= 0 ? 1 : -1);
          break;
        }
      }
    }

    p.grounded = landedOnSurface;
    if (p.grounded) {
      this.wallChainCount = 0;
      this.wallCoyoteTimer = 0;
      this.wallRunBoostTimer = 0;
      this.coyoteTimer = 0.14;
      p.jumpsUsed = 0;
      p.airDashesLeft = p.maxAirDashes;
      p.onWall = false;
    } else if (wasGrounded && p.vel[1] <= 0) {
      this.coyoteTimer = 0.14;
    }

    if (p.onWall && !p.grounded && !p.isSlamming) {
      if (!wasOnWall && p.vel[1] < 0) {
        p.vel[1] *= 0.35;
      }

      const wnX = p.wallNormal[0];
      const wnZ = p.wallNormal[2];
      const dot = this.moveInputX * wnX + this.moveInputZ * wnZ;
      const intoWall = -dot;
      const tanX = this.moveInputX - dot * wnX;
      const tanZ = this.moveInputZ - dot * wnZ;
      const tanLen = Math.hypot(tanX, tanZ);

      // Grip stamina: climbing is a resource. Burst, sustained climb, hang and traverse all cost grip.
      const endurance = Math.max(0.15, GRIP_BASE_CLIMB_DRAIN - (p.level - 1) * 0.015);
      const climbing = intoWall > 0.32;
      const traversing = tanLen > 0.25;
      if (p.grip > 0) {
        let drain = GRIP_HANG_DRAIN;
        if (climbing) {
          // Hand over hand: steady climb speed, momentum from a jump is kept but burns grip faster
          const climbV = 7.0 * stats.speedMult * odSpeedMult;
          drain = p.vel[1] > climbV * 1.5 ? endurance * 1.6 : endurance;
          p.vel[1] = Math.max(p.vel[1], climbV);
          p.yaw = Math.atan2(-wnX, -wnZ);
        } else {
          // Clinging: hold position instead of sliding while grip lasts
          if (p.vel[1] < -0.6) p.vel[1] = -0.6;
          if (traversing) drain = GRIP_TRAVERSE_DRAIN;
        }
        p.grip = Math.max(0, p.grip - drain * FIXED_DT);
      } else {
        // Exhausted: hands slip, fall away from the wall and cannot re-grip for a moment
        p.vel[1] = Math.min(p.vel[1], -13);
        p.onWall = false;
        this.wallCoyoteTimer = 0;
        this.gripExhaustTimer = GRIP_EXHAUST_LOCK_SECONDS;
      }

      if (p.onWall && tanLen > 0.25) {
        const tx = tanX / tanLen;
        const tz = tanZ / tanLen;
        const runSpeed = 19.5 * stats.speedMult * odSpeedMult;
        p.vel[0] += (tx * runSpeed - p.vel[0]) * 0.28;
        p.vel[2] += (tz * runSpeed - p.vel[2]) * 0.28;
        p.yaw = Math.atan2(tx, tz);
        if (this.wallRunBoostTimer > 0) {
          p.vel[1] = Math.max(p.vel[1], 1.2);
        }
      }
    } else if (wasOnWall && !p.onWall && !landedOnSurface && !p.isSlamming && p.vel[1] > -2.0) {
      // Smooth rooftop ledge-mantle hop onto roof edge
      p.vel[1] = Math.max(p.vel[1], 8.5);
      p.vel[0] += -this.wallContactNormal[0] * 6.5;
      p.vel[2] += -this.wallContactNormal[2] * 6.5;
    }

    p.canWallKick = !p.grounded && (p.onWall || this.wallCoyoteTimer > 0);

    if (p.grounded && p.isSlamming) {
      p.isSlamming = false;

      this.impactScratch[0] = p.pos[0];
      this.impactScratch[1] = p.pos[1] + 0.6;
      this.impactScratch[2] = p.pos[2];

      const slamRadius = stats.slamRadius * (p.overdriveTimer > 0 ? 1.25 : 1.0);
      const result = this.city.applyRadialDamage(
        this.impactScratch,
        slamRadius,
        3,
        28 * stats.knockbackMult,
        p.actorId,
        'slam',
        this.state.tick,
        this.events,
        this.debris,
        this.rng,
        this.queryScratch
      );
      if (result.xpEarned > 0) {
        this.awardXp(result.xpEarned, this.comboStepsFromHits(result.hitCount));
      }
      this.recordWorldRadial(this.impactScratch, slamRadius, 3, 28 * stats.knockbackMult, 'slam');
      this.checkPvpSphereHit(
        p.pos[0],
        p.pos[1] + 0.8,
        p.pos[2],
        8.4,
        35,
        0,
        1,
        0,
        34,
        16,
        'slam'
      );

      this.applyTrafficHit(p.pos[0], p.pos[1] + 0.6, p.pos[2], slamRadius, 0, 18, 0);

      this.actionEvents.push({
        type: 'slam',
        tick: this.state.tick,
        actorId: p.actorId,
        pos: [p.pos[0], p.pos[1], p.pos[2]],
        power: 1,
      });
    }

    const walkLimit = this.worldHalfExtent + EDGE_WALK_MARGIN;
    if (p.pos[0] > walkLimit) {
      p.pos[0] = walkLimit;
      p.vel[0] = 0;
    } else if (p.pos[0] < -walkLimit) {
      p.pos[0] = -walkLimit;
      p.vel[0] = 0;
    }

    if (p.pos[2] > walkLimit) {
      p.pos[2] = walkLimit;
      p.vel[2] = 0;
    } else if (p.pos[2] < -walkLimit) {
      p.pos[2] = -walkLimit;
      p.vel[2] = 0;
    }
  }

  /**
   * Camera occlusion: fraction (0..1) of the segment from -> to that is free of building cells.
   * Used so the follow camera pulls in instead of clipping through towers (e.g. while wall climbing).
   */
  cameraClearFraction(
    fx: number,
    fy: number,
    fz: number,
    tx: number,
    ty: number,
    tz: number
  ): number {
    const dx = tx - fx;
    const dy = ty - fy;
    const dz = tz - fz;
    const len = Math.hypot(dx, dy, dz);
    if (len < 0.01) return 1;
    const steps = Math.max(2, Math.ceil(len / 0.9));
    const pad = 0.45;
    const c = this.city;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const x = fx + dx * t;
      const y = fy + dy * t;
      const z = fz + dz * t;
      const n = c.queryAABB(x - pad, z - pad, x + pad, z + pad, this.queryScratch);
      for (let j = 0; j < n; j++) {
        const cid = this.queryScratch[j];
        if (c.buildingId[cid] < 0) continue;
        if (
          Math.abs(x - c.cx[cid]) <= c.hx[cid] + pad &&
          Math.abs(y - c.cy[cid]) <= c.hy[cid] + pad &&
          Math.abs(z - c.cz[cid]) <= c.hz[cid] + pad
        ) {
          return (i - 1) / steps;
        }
      }
    }
    return 1;
  }

  getGroundHeightAt(x: number, z: number, maxY: number): number {
    let bestY = 0;
    const slabs = this.city.sidewalks;
    for (let i = 0; i < slabs.length; i++) {
      const s = slabs[i];
      const hw = s.width * 0.5;
      const hd = s.depth * 0.5;
      if (
        x >= s.x - hw &&
        x <= s.x + hw &&
        z >= s.z - hd &&
        z <= s.z + hd &&
        s.height <= maxY + 0.15 &&
        s.height > bestY
      ) {
        bestY = s.height;
      }
    }

    const count = this.city.queryAABB(x - 0.1, z - 0.1, x + 0.1, z + 0.1, this.queryScratch);
    for (let i = 0; i < count; i++) {
      const cid = this.queryScratch[i];
      const topY = this.city.cy[cid] + this.city.hy[cid];
      if (topY <= maxY + 0.15 && topY > bestY) {
        bestY = topY;
      }
    }

    return bestY;
  }
}
