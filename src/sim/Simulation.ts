import {
  ARENA_HALF_EXTENT,
  BLITZ_DURATION_SECONDS,
  FIXED_DT,
  GRAVITY,
  SIDEWALK_HEIGHT,
} from '../shared/constants';
import { CellKind, DebrisVisualKind, type CellKindValue } from './CityTypes';
import { CityWorld } from './CityWorld';
import { DebrisPool } from './DebrisPool';
import { Mulberry32 } from './prng';
import { getComboMultiplier, getHeroLevelStats, levelFromXp } from './progression';
import type { DestructionEvent, HeroActionEvent, PlayerCommand } from './protocol';
import {
  CellDamageState,
  type PlayerSimState,
  type RunMode,
  type SimWorldState,
  type Vec3Tuple,
} from './types';

const HERO_BASE_SPEED = 16;
const HERO_SPRINT_SPEED = 24;
const HERO_GROUND_ACCEL = 78;
const HERO_AIR_ACCEL = 38;
const HERO_FRICTION = 12;
const HERO_JUMP_IMPULSE = 19.5;
const HERO_HALF_WIDTH = 0.52;
const HERO_HEIGHT = 2.05;

function isDashSmashable(kind: CellKindValue): boolean {
  return (
    kind === CellKind.Glass ||
    kind === CellKind.Billboard ||
    kind === CellKind.AcUnit ||
    kind === CellKind.Car ||
    kind === CellKind.Lamppost ||
    kind === CellKind.Hydrant ||
    kind === CellKind.Bench ||
    kind === CellKind.Tree
  );
}

export class Simulation {
  readonly state: SimWorldState;
  readonly rng: Mulberry32;
  readonly city: CityWorld;
  readonly debris: DebrisPool;
  readonly events: DestructionEvent[] = [];
  readonly actionEvents: HeroActionEvent[] = [];

  private readonly queryScratch = new Int32Array(256);
  private readonly impactScratch: Vec3Tuple = [0, 0, 0];

  private moveInputX = 0;
  private moveInputZ = 0;
  private moveSprint = false;
  private moveJumpCharging = false;
  private punchCooldown = 0;

  // Wall-run / sequential wall-kick state
  private wallCoyoteTimer = 0;
  private wallReattachLockTimer = 0;
  private wallRunBoostTimer = 0;
  private wallChainCount = 0;
  private readonly wallContactNormal: Vec3Tuple = [0, 0, 0];
  private readonly lastKickNormal: Vec3Tuple = [0, 0, 0];

  constructor(worldSeed: number, actorId = 'hero-local', mode: RunMode = 'blitz') {
    const seed = worldSeed >>> 0;
    this.rng = new Mulberry32(seed);
    this.city = new CityWorld(seed);
    this.debris = new DebrisPool();

    const player: PlayerSimState = {
      actorId,
      pos: [0, SIDEWALK_HEIGHT, 0],
      prevPos: [0, SIDEWALK_HEIGHT, 0],
      vel: [0, 0, 0],
      yaw: 0,
      grounded: true,
      onWall: false,
      canWallKick: false,
      wallNormal: [0, 0, 0],
      jumpCharge: 0,
      isSlamming: false,
      dashTimer: 0,
      dashCooldown: 0,
      xp: 0,
      level: 1,
      score: 0,
      combo: 0,
      comboTimer: 0,
      maxCombo: 0,
      buildingsCollapsed: 0,
    };

    this.state = {
      seed,
      tick: 0,
      timeRemaining: BLITZ_DURATION_SECONDS,
      mode,
      runFinished: false,
      player,
    };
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
   * Advances deterministic simulation by one fixed 60Hz tick.
   * Zero heap allocations in the steady-state loop.
   */
  step(commands: readonly PlayerCommand[]): void {
    this.events.length = 0;
    this.actionEvents.length = 0;

    const p = this.state.player;
    p.prevPos[0] = p.pos[0];
    p.prevPos[1] = p.pos[1];
    p.prevPos[2] = p.pos[2];

    if (this.punchCooldown > 0) {
      this.punchCooldown = Math.max(0, this.punchCooldown - FIXED_DT);
    }
    if (p.dashCooldown > 0) {
      p.dashCooldown = Math.max(0, p.dashCooldown - FIXED_DT);
    }
    if (this.wallCoyoteTimer > 0) {
      this.wallCoyoteTimer = Math.max(0, this.wallCoyoteTimer - FIXED_DT);
    }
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

    if (!this.state.runFinished) {
      for (let i = 0; i < commands.length; i++) {
        this.applyCommand(commands[i]);
      }

      if (this.moveJumpCharging && p.grounded) {
        p.jumpCharge = Math.min(1, p.jumpCharge + FIXED_DT / 0.62);
      } else if (!p.grounded) {
        p.jumpCharge = 0;
      }

      this.integratePlayer();
    } else {
      // Let hero gently settle if run just finished mid-air
      p.jumpCharge = 0;
      p.vel[0] *= 0.85;
      p.vel[2] *= 0.85;
      this.integratePlayer();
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
      if (this.state.mode === 'blitz' && !this.state.runFinished) {
        this.state.timeRemaining += bonusBuildings * 8;
      }

      // Resolve centroid from latest collapse event if available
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
    }

    this.debris.step(FIXED_DT);

    if (this.state.mode === 'blitz' && !this.state.runFinished) {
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

      // Celebratory radial level-up pulse shatters nearby glass & street props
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

    // Fracture & blow out wall tiles right behind hero's boots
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
      this.awardXp(kickDamage.xpEarned, kickDamage.hitCount);
    }

    // Amplified diagonal kick-off across avenues & up skyscrapers
    this.wallChainCount = Math.min(8, this.wallChainCount + 1);
    p.vel[1] = 22.0 + this.wallChainCount * 0.85;

    const aimLen = Math.hypot(aimDirX, aimDirZ);
    const ax = aimLen > 0.05 ? aimDirX / aimLen : 0;
    const az = aimLen > 0.05 ? aimDirZ / aimLen : 0;

    p.vel[0] = wnX * 18.5 + ax * 9.5;
    p.vel[2] = wnZ * 18.5 + az * 9.5;
    p.yaw = Math.atan2(p.vel[0], p.vel[2]);

    p.onWall = false;
    p.canWallKick = false;
    p.isSlamming = false;
    p.jumpCharge = 0;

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

  private applyCommand(cmd: PlayerCommand): void {
    const p = this.state.player;
    if (cmd.actorId !== p.actorId) return;

    const stats = getHeroLevelStats(p.level);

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
        if (p.grounded) {
          const charge = Math.max(0, Math.min(1, Math.max(cmd.chargeRatio, p.jumpCharge)));
          p.vel[1] = HERO_JUMP_IMPULSE + charge * stats.superJumpBonus;
          p.grounded = false;
          p.jumpCharge = 0;
          p.isSlamming = false;

          if (charge >= 0.35) {
            this.impactScratch[0] = p.pos[0];
            this.impactScratch[1] = p.pos[1] + 0.3;
            this.impactScratch[2] = p.pos[2];

            const result = this.city.applyRadialDamage(
              this.impactScratch,
              3.5 + charge * 2.4,
              charge > 0.75 ? 2 : 1,
              (16 + charge * 10) * stats.knockbackMult,
              p.actorId,
              'slam',
              this.state.tick,
              this.events,
              this.debris,
              this.rng,
              this.queryScratch
            );
            if (result.xpEarned > 0) {
              this.awardXp(result.xpEarned, result.hitCount);
            }

            // Spray pavement/asphalt chips upward on Super Jump launch
            const chipCount = 4;
            for (let c = 0; c < chipCount; c++) {
              const ang = (c / chipCount) * Math.PI * 2 + this.rng.nextRange(-0.3, 0.3);
              const spd = this.rng.nextRange(4, 9) * (0.6 + charge);
              this.debris.spawn(
                DebrisVisualKind.SolidChunk,
                p.pos[0] + Math.cos(ang) * 0.65,
                p.pos[1] + 0.25,
                p.pos[2] + Math.sin(ang) * 0.65,
                Math.cos(ang) * spd,
                this.rng.nextRange(6, 13),
                Math.sin(ang) * spd,
                this.rng.nextRange(0, 6.28),
                this.rng.nextRange(0, 6.28),
                this.rng.nextRange(0, 6.28),
                this.rng.nextRange(-10, 10),
                this.rng.nextRange(-10, 10),
                this.rng.nextRange(-10, 10),
                0.45,
                0.24,
                0.45,
                0x64748b,
                1.4
              );
            }

            this.actionEvents.push({
              type: 'super_jump',
              tick: this.state.tick,
              actorId: p.actorId,
              pos: [p.pos[0], p.pos[1], p.pos[2]],
              power: charge,
            });
          } else {
            this.actionEvents.push({
              type: 'jump',
              tick: this.state.tick,
              actorId: p.actorId,
              pos: [p.pos[0], p.pos[1], p.pos[2]],
              power: charge,
            });
          }
        }
        break;
      }
      case 'dash': {
        if (p.dashCooldown <= 0 && p.dashTimer <= 0) {
          const dirLen =
            Math.sqrt(cmd.dir[0] * cmd.dir[0] + cmd.dir[2] * cmd.dir[2]) || 1;
          const dx = cmd.dir[0] / dirLen;
          const dz = cmd.dir[2] / dirLen;
          const dashSpeed = 36 * stats.speedMult;
          p.vel[0] = dx * dashSpeed;
          p.vel[1] = Math.max(p.vel[1], 3.5);
          p.vel[2] = dz * dashSpeed;
          p.yaw = Math.atan2(dx, dz);
          p.dashTimer = 0.24;
          p.dashCooldown = 0.65;
          p.isSlamming = false;
          this.actionEvents.push({
            type: 'dash',
            tick: this.state.tick,
            actorId: p.actorId,
            pos: [p.pos[0], p.pos[1], p.pos[2]],
            power: 1,
          });
        }
        break;
      }
      case 'punch': {
        if (cmd.airSlam && !p.grounded) {
          if (!p.isSlamming) {
            p.isSlamming = true;
            p.onWall = false;
            p.vel[0] *= 0.2;
            p.vel[2] *= 0.2;
            p.vel[1] = -46;
            this.actionEvents.push({
              type: 'slam',
              tick: this.state.tick,
              actorId: p.actorId,
              pos: [p.pos[0], p.pos[1], p.pos[2]],
              power: 0.45,
            });
          }
        } else if (this.punchCooldown <= 0) {
          this.punchCooldown = 0.24;
          const dirLen =
            Math.sqrt(cmd.dir[0] * cmd.dir[0] + cmd.dir[2] * cmd.dir[2]) || 1;
          const dx = cmd.dir[0] / dirLen;
          const dz = cmd.dir[2] / dirLen;
          p.yaw = Math.atan2(dx, dz);
          p.vel[0] = dx * 20 * stats.speedMult;
          p.vel[2] = dz * 20 * stats.speedMult;

          this.impactScratch[0] = p.pos[0] + dx * 2.2;
          this.impactScratch[1] = p.pos[1] + 1.25;
          this.impactScratch[2] = p.pos[2] + dz * 2.2;

          const result = this.city.applyRadialDamage(
            this.impactScratch,
            stats.punchRadius,
            stats.punchDamage,
            22 * stats.knockbackMult,
            p.actorId,
            'punch',
            this.state.tick,
            this.events,
            this.debris,
            this.rng,
            this.queryScratch
          );

          if (result.xpEarned > 0) {
            this.awardXp(result.xpEarned, result.hitCount);
          }

          this.actionEvents.push({
            type: 'punch',
            tick: this.state.tick,
            actorId: p.actorId,
            pos: [this.impactScratch[0], this.impactScratch[1], this.impactScratch[2]],
            power: 1,
          });
        }
        break;
      }
    }
  }

  private performDashSmash(): void {
    const p = this.state.player;
    const stats = getHeroLevelStats(p.level);
    const radius = 1.55 + Math.min(0.8, (p.level - 1) * 0.1);
    const count = this.city.queryAABB(
      p.pos[0] - radius,
      p.pos[2] - radius,
      p.pos[0] + radius,
      p.pos[2] + radius,
      this.queryScratch
    );

    const heroMinY = p.pos[1] - 0.1;
    const heroMaxY = p.pos[1] + HERO_HEIGHT + 0.3;

    for (let i = 0; i < count; i++) {
      const cid = this.queryScratch[i];
      const kind = this.city.kind[cid] as CellKindValue;
      if (!isDashSmashable(kind)) continue;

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
        p.vel[0] * 0.75 * stats.knockbackMult,
        8 * stats.knockbackMult,
        p.vel[2] * 0.75 * stats.knockbackMult,
        p.actorId,
        'punch',
        this.state.tick,
        this.events,
        this.debris,
        this.rng
      );
      if (xp > 0) {
        this.awardXp(xp, 1);
      }
    }
  }

  private isLockedSameWall(nx: number, nz: number): boolean {
    if (this.wallReattachLockTimer <= 0) return false;
    return nx * this.lastKickNormal[0] + nz * this.lastKickNormal[2] > 0.7;
  }

  private attachWall(nx: number, nz: number): void {
    const p = this.state.player;
    if (this.isLockedSameWall(nx, nz)) return;

    const changedNormal =
      !p.onWall ||
      nx * this.wallContactNormal[0] + nz * this.wallContactNormal[2] < 0.7;

    p.onWall = true;
    p.wallNormal[0] = nx;
    p.wallNormal[1] = 0;
    p.wallNormal[2] = nz;

    this.wallContactNormal[0] = nx;
    this.wallContactNormal[1] = 0;
    this.wallContactNormal[2] = nz;
    this.wallCoyoteTimer = 0.18;

    if (changedNormal) {
      this.wallRunBoostTimer = 0.45;
    }
  }

  private integratePlayer(): void {
    const p = this.state.player;
    const stats = getHeroLevelStats(p.level);

    if (p.dashTimer > 0) {
      p.dashTimer = Math.max(0, p.dashTimer - FIXED_DT);
      this.performDashSmash();
    }

    const chargeScale = p.grounded && this.moveJumpCharging ? 0.72 : 1.0;
    const maxSpeed =
      (this.moveSprint ? HERO_SPRINT_SPEED : HERO_BASE_SPEED) *
      stats.speedMult *
      chargeScale;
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

    const gravScale = p.dashTimer > 0 ? 0.25 : 1.0;
    p.vel[1] += GRAVITY * gravScale * FIXED_DT;

    p.pos[0] += p.vel[0] * FIXED_DT;
    p.pos[1] += p.vel[1] * FIXED_DT;
    p.pos[2] += p.vel[2] * FIXED_DT;

    // Resolve floor height from asphalt + raised sidewalks
    let floorY = 0;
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

    // Resolve AABB collisions against city cells (2 passes for crisp corners)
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

        // Smooth step-up / landing onto roofs, cars, benches, etc.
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
          if (!landedOnSurface && this.city.buildingId[cid] >= 0 && hy >= 1.0) {
            this.attachWall(minPenX > 0 ? 1 : -1, 0);
          }
        } else {
          p.pos[2] += minPenZ;
          if ((minPenZ > 0 && p.vel[2] < 0) || (minPenZ < 0 && p.vel[2] > 0)) {
            p.vel[2] = 0;
          }
          if (!landedOnSurface && this.city.buildingId[cid] >= 0 && hy >= 1.0) {
            this.attachWall(0, minPenZ > 0 ? 1 : -1);
          }
        }
      }
    }

    // Wall-keepalive proximity probe so parallel wall-runs don't flicker across cell seams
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
        if (this.city.buildingId[cid] < 0 || this.city.hy[cid] < 1.0) continue;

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
      p.onWall = false;
    }

    // Wall-slide damping & tangential wall-running
    if (p.onWall && !p.grounded && !p.isSlamming) {
      if (!wasOnWall && p.vel[1] < 0) {
        p.vel[1] *= 0.35;
      }
      if (p.vel[1] < -4.2) {
        p.vel[1] = -4.2;
      }

      const wnX = p.wallNormal[0];
      const wnZ = p.wallNormal[2];
      const dot = this.moveInputX * wnX + this.moveInputZ * wnZ;
      const tanX = this.moveInputX - dot * wnX;
      const tanZ = this.moveInputZ - dot * wnZ;
      const tanLen = Math.hypot(tanX, tanZ);

      if (tanLen > 0.25) {
        const tx = tanX / tanLen;
        const tz = tanZ / tanLen;
        const runSpeed = 19.5 * stats.speedMult;
        p.vel[0] += (tx * runSpeed - p.vel[0]) * 0.28;
        p.vel[2] += (tz * runSpeed - p.vel[2]) * 0.28;
        p.yaw = Math.atan2(tx, tz);
        if (this.wallRunBoostTimer > 0) {
          p.vel[1] = Math.max(p.vel[1], 1.2);
        }
      }
    }

    p.canWallKick = !p.grounded && (p.onWall || this.wallCoyoteTimer > 0);

    // Trigger Meteor Slam shockwave on landing
    if (p.grounded && p.isSlamming) {
      p.isSlamming = false;

      this.impactScratch[0] = p.pos[0];
      this.impactScratch[1] = p.pos[1] + 0.6;
      this.impactScratch[2] = p.pos[2];

      const result = this.city.applyRadialDamage(
        this.impactScratch,
        stats.slamRadius,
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
        this.awardXp(result.xpEarned, result.hitCount);
      }

      this.actionEvents.push({
        type: 'slam',
        tick: this.state.tick,
        actorId: p.actorId,
        pos: [p.pos[0], p.pos[1], p.pos[2]],
        power: 1,
      });
    }

    // Clamp to outer avenue perimeter
    if (p.pos[0] > ARENA_HALF_EXTENT) {
      p.pos[0] = ARENA_HALF_EXTENT;
      p.vel[0] = 0;
    } else if (p.pos[0] < -ARENA_HALF_EXTENT) {
      p.pos[0] = -ARENA_HALF_EXTENT;
      p.vel[0] = 0;
    }

    if (p.pos[2] > ARENA_HALF_EXTENT) {
      p.pos[2] = ARENA_HALF_EXTENT;
      p.vel[2] = 0;
    } else if (p.pos[2] < -ARENA_HALF_EXTENT) {
      p.pos[2] = -ARENA_HALF_EXTENT;
      p.vel[2] = 0;
    }
  }

  /**
   * Computes highest solid surface height directly beneath (x, z) at or below maxY.
   * Used by renderer for crisp fake blob shadow and charge-ring projection.
   */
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
