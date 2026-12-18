import type { Simulation } from '../sim/Simulation';
import type {
  DashCmd,
  JumpCmd,
  MoveCmd,
  OverdriveCmd,
  PunchCmd,
  WallKickCmd,
} from '../sim/protocol';
import type { INetworkTransport } from '../sim/transport';
import type { PlayerSimState } from '../sim/types';

export interface InputHudRefs {
  canvas: HTMLCanvasElement;
  joystickBase: HTMLElement;
  joystickKnob: HTMLElement;
  btnJump: HTMLButtonElement;
  btnJumpLabel: HTMLElement;
  jumpChargeCircle: SVGCircleElement;
  btnPunch: HTMLButtonElement;
  btnSlam: HTMLButtonElement;
  btnSlamLabel: HTMLElement;
  btnDash: HTMLButtonElement;
  btnUlt: HTMLButtonElement;
  btnUltPct: HTMLElement;
}

const JOYSTICK_MAX_RADIUS = 52;
const JOYSTICK_DEADZONE = 0.1;
const JUMP_RING_CIRCUMFERENCE = 2 * Math.PI * 36;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function wrapAngleDelta(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export class InputController {
  cameraYaw = 0;
  cameraPitch = 0.42;

  private timeSinceManualLook = 10;

  private joystickPointerId: number | null = null;
  private joyOriginX = 0;
  private joyOriginY = 0;
  private joyNormX = 0;
  private joyNormY = 0;
  private joyMagnitude = 0;

  private cameraPointerId: number | null = null;
  private camLastX = 0;
  private camLastY = 0;

  private rightMouseDown = false;
  private rightDragMoved = false;
  private rightDownX = 0;
  private rightDownY = 0;
  private modalOpen = false;
  private readonly pressedKeys = new Set<string>();

  private jumpButtonPointerId: number | null = null;
  private jumpButtonHeld = false;
  private spaceHeld = false;
  private jumpReleaseQueued = false;
  private wallKickQueued = false;
  private punchQueued = false;
  private slamQueued = false;
  private dashQueued = false;
  private ultQueued = false;

  private lastHudWallReady = false;
  private lastHudAirSlam = false;
  private lastHudDashCooling = false;
  private lastHudChargeRounded = -1;
  private lastHudUltPct = -1;
  private lastHudUltActive = false;

  private readonly moveCmd: MoveCmd;
  private readonly jumpCmd: JumpCmd;
  private readonly wallKickCmd: WallKickCmd;
  private readonly punchCmd: PunchCmd;
  private readonly dashCmd: DashCmd;
  private readonly overdriveCmd: OverdriveCmd;

  private readonly hud: InputHudRefs;
  private readonly latestPlayerRef: { canWallKick: boolean } = { canWallKick: false };

  constructor(actorId: string, hud: InputHudRefs) {
    this.hud = hud;

    this.moveCmd = {
      type: 'move',
      tick: 0,
      actorId,
      moveX: 0,
      moveZ: 0,
      yaw: 0,
      sprint: false,
      jumpCharging: false,
    };
    this.jumpCmd = {
      type: 'jump',
      tick: 0,
      actorId,
      chargeRatio: 0,
    };
    this.wallKickCmd = {
      type: 'wallkick',
      tick: 0,
      actorId,
      normal: [0, 0, 1],
      aimDir: [0, 0, 0],
    };
    this.punchCmd = {
      type: 'punch',
      tick: 0,
      actorId,
      dir: [0, 0, -1],
      airSlam: false,
    };
    this.dashCmd = {
      type: 'dash',
      tick: 0,
      actorId,
      dir: [0, 0, -1],
    };
    this.overdriveCmd = {
      type: 'overdrive',
      tick: 0,
      actorId,
    };

    this.hud.jumpChargeCircle.style.strokeDasharray = `${JUMP_RING_CIRCUMFERENCE}`;
    this.hud.jumpChargeCircle.style.strokeDashoffset = `${JUMP_RING_CIRCUMFERENCE}`;

    this.bindEvents();
  }

  setModalOpen(open: boolean): void {
    this.modalOpen = open;
    if (open) {
      this.pressedKeys.clear();
      this.spaceHeld = false;
      this.jumpButtonHeld = false;
      this.rightMouseDown = false;
      this.jumpReleaseQueued = false;
      this.wallKickQueued = false;
      this.punchQueued = false;
      this.slamQueued = false;
      this.dashQueued = false;
      this.ultQueued = false;
      this.resetJoystick();
      this.cameraPointerId = null;
      if (document.pointerLockElement === this.hud.canvas && document.exitPointerLock) {
        try {
          document.exitPointerLock();
        } catch {
          // Ignore environments without exitPointerLock
        }
      }
    }
  }

  private bindEvents(): void {
    const { canvas, btnJump, btnPunch, btnSlam, btnDash, btnUlt } = this.hud;

    window.addEventListener('keydown', (e) => {
      const activeTag = document.activeElement?.tagName;
      if (this.modalOpen || activeTag === 'INPUT' || activeTag === 'TEXTAREA') {
        return;
      }
      if (e.code === 'Space' && !e.repeat) {
        if (this.latestPlayerRef.canWallKick) {
          this.wallKickQueued = true;
        } else {
          this.spaceHeld = true;
        }
      } else if ((e.code === 'ShiftLeft' || e.code === 'ShiftRight') && !e.repeat) {
        this.dashQueued = true;
      } else if (e.code === 'KeyE' && !e.repeat) {
        this.dashQueued = true;
      } else if (e.code === 'KeyF' && !e.repeat) {
        this.punchQueued = true;
      } else if (e.code === 'KeyC' && !e.repeat) {
        this.slamQueued = true;
      } else if ((e.code === 'KeyQ' || e.code === 'KeyR') && !e.repeat) {
        this.ultQueued = true;
      }
      this.pressedKeys.add(e.code);
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        if (this.spaceHeld) {
          this.spaceHeld = false;
          this.jumpReleaseQueued = true;
        }
      }
      this.pressedKeys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.pressedKeys.clear();
      this.spaceHeld = false;
      this.jumpButtonHeld = false;
      this.rightMouseDown = false;
      this.resetJoystick();
      this.cameraPointerId = null;
    });

    canvas.addEventListener('pointerdown', (e) => {
      if (this.modalOpen) return;
      if (e.pointerType === 'mouse') {
        if (e.button === 0) {
          this.punchQueued = true;
          if (document.pointerLockElement !== canvas && canvas.requestPointerLock) {
            try {
              const maybePromise = canvas.requestPointerLock() as unknown as Promise<void> | undefined;
              if (maybePromise && typeof maybePromise.catch === 'function') {
                maybePromise.catch(() => {});
              }
            } catch {
              // Ignore environments blocking pointer lock
            }
          }
        } else if (e.button === 2) {
          if (document.pointerLockElement === canvas) {
            this.slamQueued = true;
          } else {
            this.rightMouseDown = true;
            this.rightDragMoved = false;
            this.rightDownX = e.clientX;
            this.rightDownY = e.clientY;
          }
        }
        return;
      }

      if (e.clientX < window.innerWidth * 0.5) {
        if (this.joystickPointerId === null) {
          this.joystickPointerId = e.pointerId;
          this.joyOriginX = e.clientX;
          this.joyOriginY = e.clientY;
          this.updateJoystickVisual(e.clientX, e.clientY, true);
        }
      } else if (this.cameraPointerId === null) {
        this.cameraPointerId = e.pointerId;
        this.camLastX = e.clientX;
        this.camLastY = e.clientY;
      }
    });

    window.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse') {
        if (this.rightMouseDown && !this.rightDragMoved) {
          if (
            Math.abs(e.clientX - this.rightDownX) > 6 ||
            Math.abs(e.clientY - this.rightDownY) > 6
          ) {
            this.rightDragMoved = true;
          }
        }
        if (document.pointerLockElement === canvas || this.rightMouseDown) {
          this.cameraYaw -= e.movementX * 0.0042;
          this.cameraPitch = clamp(this.cameraPitch + e.movementY * 0.0035, 0.1, 1.15);
          this.timeSinceManualLook = 0;
        }
        return;
      }

      if (e.pointerId === this.joystickPointerId) {
        this.updateJoystickVisual(e.clientX, e.clientY, true);
      } else if (e.pointerId === this.cameraPointerId) {
        const dx = e.clientX - this.camLastX;
        const dy = e.clientY - this.camLastY;
        this.camLastX = e.clientX;
        this.camLastY = e.clientY;
        this.cameraYaw -= dx * 0.0055;
        this.cameraPitch = clamp(this.cameraPitch + dy * 0.0045, 0.1, 1.15);
        this.timeSinceManualLook = 0;
      }
    });

    const releasePointer = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') {
        if (e.button === 2) {
          if (this.rightMouseDown && !this.rightDragMoved) {
            this.slamQueued = true;
          }
          this.rightMouseDown = false;
        }
        return;
      }
      if (e.pointerId === this.joystickPointerId) {
        this.resetJoystick();
      } else if (e.pointerId === this.cameraPointerId) {
        this.cameraPointerId = null;
      }
    };

    window.addEventListener('pointerup', releasePointer);
    window.addEventListener('pointercancel', releasePointer);

    // JUMP / WALL KICK
    btnJump.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (btnJump.setPointerCapture) {
        try {
          btnJump.setPointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
      }
      if (this.latestPlayerRef.canWallKick) {
        this.wallKickQueued = true;
        this.jumpButtonHeld = false;
        this.jumpButtonPointerId = null;
      } else {
        this.jumpButtonPointerId = e.pointerId;
        this.jumpButtonHeld = true;
      }
      btnJump.classList.add('pressed');
    });

    const releaseJumpBtn = (e: PointerEvent) => {
      e.stopPropagation();
      btnJump.classList.remove('pressed');
      if (this.jumpButtonPointerId === e.pointerId && this.jumpButtonHeld) {
        this.jumpButtonHeld = false;
        this.jumpButtonPointerId = null;
        this.jumpReleaseQueued = true;
      }
    };
    btnJump.addEventListener('pointerup', releaseJumpBtn);
    btnJump.addEventListener('pointercancel', releaseJumpBtn);

    const bindTapBtn = (btn: HTMLButtonElement, onTap: () => void) => {
      btn.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        onTap();
        btn.classList.add('pressed');
      });
      const rel = (e: PointerEvent) => {
        e.stopPropagation();
        btn.classList.remove('pressed');
      };
      btn.addEventListener('pointerup', rel);
      btn.addEventListener('pointercancel', rel);
    };

    bindTapBtn(btnPunch, () => {
      this.punchQueued = true;
    });
    bindTapBtn(btnSlam, () => {
      this.slamQueued = true;
    });
    bindTapBtn(btnDash, () => {
      this.dashQueued = true;
    });
    bindTapBtn(btnUlt, () => {
      this.ultQueued = true;
    });
  }

  private updateJoystickVisual(clientX: number, clientY: number, visible: boolean): void {
    const dx = clientX - this.joyOriginX;
    const dy = clientY - this.joyOriginY;
    const dist = Math.hypot(dx, dy);
    const clampedDist = Math.min(dist, JOYSTICK_MAX_RADIUS);
    const scale = dist > 0.001 ? clampedDist / dist : 0;
    const kx = dx * scale;
    const ky = dy * scale;

    const rawMag = clampedDist / JOYSTICK_MAX_RADIUS;
    if (rawMag <= JOYSTICK_DEADZONE) {
      this.joyNormX = 0;
      this.joyNormY = 0;
      this.joyMagnitude = 0;
    } else {
      const remapped = (rawMag - JOYSTICK_DEADZONE) / (1 - JOYSTICK_DEADZONE);
      const unitX = dist > 0.001 ? dx / dist : 0;
      const unitY = dist > 0.001 ? dy / dist : 0;
      this.joyNormX = unitX * remapped;
      this.joyNormY = unitY * remapped;
      this.joyMagnitude = remapped;
    }

    const base = this.hud.joystickBase;
    const knob = this.hud.joystickKnob;
    if (visible) {
      base.classList.add('active');
      base.style.transform = `translate3d(${this.joyOriginX}px, ${this.joyOriginY}px, 0)`;
      knob.style.transform = `translate3d(${kx}px, ${ky}px, 0)`;
    }
  }

  private resetJoystick(): void {
    this.joystickPointerId = null;
    this.joyNormX = 0;
    this.joyNormY = 0;
    this.joyMagnitude = 0;
    this.hud.joystickBase.classList.remove('active');
    this.hud.joystickKnob.style.transform = 'translate3d(0px, 0px, 0)';
  }

  updateCameraAutoAlign(dt: number, player: PlayerSimState): void {
    this.timeSinceManualLook += dt;
    if (this.cameraPointerId !== null || this.rightMouseDown) return;
    if (this.timeSinceManualLook < 0.85) return;

    const speed = Math.hypot(player.vel[0], player.vel[2]);
    if (speed < 9.5) return;

    const camFwdX = -Math.sin(this.cameraYaw);
    const camFwdZ = -Math.cos(this.cameraYaw);
    const velDot = (player.vel[0] * camFwdX + player.vel[2] * camFwdZ) / speed;

    if (velDot < -0.35) return;

    const desiredYaw = Math.atan2(-player.vel[0], -player.vel[2]);
    const diff = wrapAngleDelta(desiredYaw - this.cameraYaw);
    const alignRate = this.moveCmd.sprint ? 2.4 : 1.1;
    this.cameraYaw += diff * Math.min(1, dt * alignRate);
  }

  emitTickCommands(sim: Simulation, transport: INetworkTransport): void {
    const p = sim.state.player;
    this.latestPlayerRef.canWallKick = p.canWallKick;

    let localRight = this.joyNormX;
    let localBack = this.joyNormY;

    if (this.pressedKeys.has('KeyA') || this.pressedKeys.has('ArrowLeft')) localRight -= 1;
    if (this.pressedKeys.has('KeyD') || this.pressedKeys.has('ArrowRight')) localRight += 1;
    if (this.pressedKeys.has('KeyW') || this.pressedKeys.has('ArrowUp')) localBack -= 1;
    if (this.pressedKeys.has('KeyS') || this.pressedKeys.has('ArrowDown')) localBack += 1;

    const localLen = Math.hypot(localRight, localBack);
    if (localLen > 1) {
      localRight /= localLen;
      localBack /= localLen;
    }

    const cosY = Math.cos(this.cameraYaw);
    const sinY = Math.sin(this.cameraYaw);
    const worldX = localRight * cosY + localBack * sinY;
    const worldZ = -localRight * sinY + localBack * cosY;

    const keySprint =
      this.pressedKeys.has('ShiftLeft') || this.pressedKeys.has('ShiftRight');
    const isSprinting = keySprint || this.joyMagnitude > 0.68;

    this.moveCmd.tick = sim.state.tick;
    this.moveCmd.moveX = worldX;
    this.moveCmd.moveZ = worldZ;
    this.moveCmd.sprint = isSprinting;
    this.moveCmd.jumpCharging = (this.spaceHeld || this.jumpButtonHeld) && p.grounded;
    this.moveCmd.yaw = localLen > 0.05 ? Math.atan2(worldX, worldZ) : p.yaw;

    transport.sendCommand(this.moveCmd);

    const hasMove = localLen > 0.12;
    const aimX = hasMove ? worldX : -sinY;
    const aimZ = hasMove ? worldZ : -cosY;

    if (this.ultQueued) {
      this.ultQueued = false;
      this.overdriveCmd.tick = sim.state.tick;
      transport.sendCommand(this.overdriveCmd);
    }

    if (this.wallKickQueued) {
      this.wallKickQueued = false;
      this.wallKickCmd.tick = sim.state.tick;
      this.wallKickCmd.normal[0] = p.wallNormal[0];
      this.wallKickCmd.normal[1] = 0;
      this.wallKickCmd.normal[2] = p.wallNormal[2];
      this.wallKickCmd.aimDir[0] = aimX;
      this.wallKickCmd.aimDir[1] = 0;
      this.wallKickCmd.aimDir[2] = aimZ;
      transport.sendCommand(this.wallKickCmd);
    }

    if (this.jumpReleaseQueued) {
      this.jumpReleaseQueued = false;
      this.jumpCmd.tick = sim.state.tick;
      this.jumpCmd.chargeRatio = p.jumpCharge;
      transport.sendCommand(this.jumpCmd);
    }

    if (this.slamQueued) {
      this.slamQueued = false;
      this.punchCmd.tick = sim.state.tick;
      this.punchCmd.dir[0] = aimX;
      this.punchCmd.dir[1] = 0;
      this.punchCmd.dir[2] = aimZ;
      this.punchCmd.airSlam = true;
      transport.sendCommand(this.punchCmd);
    } else if (this.punchQueued) {
      this.punchQueued = false;
      this.punchCmd.tick = sim.state.tick;
      this.punchCmd.dir[0] = aimX;
      this.punchCmd.dir[1] = 0;
      this.punchCmd.dir[2] = aimZ;
      this.punchCmd.airSlam = false;
      transport.sendCommand(this.punchCmd);
    }

    if (this.dashQueued) {
      this.dashQueued = false;
      this.dashCmd.tick = sim.state.tick;
      this.dashCmd.dir[0] = aimX;
      this.dashCmd.dir[1] = 0;
      this.dashCmd.dir[2] = aimZ;
      transport.sendCommand(this.dashCmd);
    }
  }

  syncHud(player: PlayerSimState): void {
    const wallReady = player.canWallKick;
    if (wallReady !== this.lastHudWallReady) {
      this.lastHudWallReady = wallReady;
      this.hud.btnJump.classList.toggle('wall-ready', wallReady);
      this.hud.btnJumpLabel.textContent = wallReady ? 'KICK' : 'JUMP';
    }

    const airborne = !player.grounded;
    if (airborne !== this.lastHudAirSlam) {
      this.lastHudAirSlam = airborne;
      this.hud.btnSlam.classList.toggle('air-slam', airborne);
      this.hud.btnSlamLabel.textContent = airborne ? 'SLAM' : 'STOMP';
    }

    const dashCooling = player.dashCooldown > 0.01;
    if (dashCooling !== this.lastHudDashCooling) {
      this.lastHudDashCooling = dashCooling;
      this.hud.btnDash.classList.toggle('cooling', dashCooling);
    }

    const chargeRounded = Math.round(player.jumpCharge * 100);
    if (chargeRounded !== this.lastHudChargeRounded) {
      this.lastHudChargeRounded = chargeRounded;
      const offset = JUMP_RING_CIRCUMFERENCE * (1 - player.jumpCharge);
      this.hud.jumpChargeCircle.style.strokeDashoffset = `${offset.toFixed(1)}`;
      this.hud.btnJump.classList.toggle('charging', player.jumpCharge > 0.02);
    }

    const ultActive = player.overdriveTimer > 0;
    const ultPct = ultActive
      ? Math.ceil((player.overdriveTimer / 6.5) * 100)
      : Math.floor(player.overdrive);
    if (ultPct !== this.lastHudUltPct || ultActive !== this.lastHudUltActive) {
      this.lastHudUltPct = ultPct;
      this.lastHudUltActive = ultActive;
      this.hud.btnUlt.classList.toggle('ready', !ultActive && ultPct >= 100);
      this.hud.btnUlt.classList.toggle('active', ultActive);
      this.hud.btnUltPct.textContent = ultActive
        ? `${player.overdriveTimer.toFixed(1)}s`
        : ultPct >= 100
          ? 'HYPER'
          : `${ultPct}%`;
    }
  }
}
