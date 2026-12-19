import { FIXED_DT } from '../shared/constants';
import type { Simulation } from '../sim/Simulation';
import type {
  DashCmd,
  FireCmd,
  JumpCmd,
  MoveCmd,
  OverdriveCmd,
  PunchCmd,
  WallKickCmd,
} from '../sim/protocol';
import { isUnlocked } from '../sim/progression';
import type { INetworkTransport } from '../sim/transport';
import type { PlayerSimState } from '../sim/types';

export interface InputHudRefs {
  canvas: HTMLCanvasElement;
  joystickBase: HTMLElement;
  joystickKnob: HTMLElement;
  btnJump: HTMLButtonElement;
  btnJumpLabel: HTMLElement;
  btnJumpSub: HTMLElement;
  jumpChargeCircle: SVGCircleElement;
  btnPunch: HTMLButtonElement;
  btnSlam: HTMLButtonElement;
  btnSlamLabel: HTMLElement;
  btnDash: HTMLButtonElement;
  btnDashSub: HTMLElement;
  btnUlt: HTMLButtonElement;
  btnUltPct: HTMLElement;
  btnFire: HTMLButtonElement;
  btnFireSub: HTMLElement;
  aimReticle: HTMLElement;
  gripMeter: HTMLElement;
  gripFill: HTMLElement;
}

const JOYSTICK_MAX_RADIUS = 52;
const JOYSTICK_DEADZONE = 0.09;
const JUMP_RING_CIRCUMFERENCE = 2 * Math.PI * 36;
const MIN_PITCH = -0.52;
const MAX_PITCH = 1.12;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function wrapAngleDelta(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function formatJumpPips(jumpsUsed: number, maxJumps: number): string {
  const remaining = Math.max(0, maxJumps - jumpsUsed);
  return '•'.repeat(remaining) + '◦'.repeat(maxJumps - remaining);
}

function formatDashPips(airDashesLeft: number, maxAirDashes: number): string {
  const remaining = Math.max(0, Math.min(maxAirDashes, airDashesLeft));
  return '•'.repeat(remaining) + '◦'.repeat(maxAirDashes - remaining);
}

export class InputController {
  cameraYaw = 0;
  cameraPitch = 0.36;
  cameraZoom = 1.0;

  private timeSinceManualLook = 10;

  private joystickPointerId: number | null = null;
  private joyOriginX = 0;
  private joyOriginY = 0;
  private joyNormX = 0;
  private joyNormY = 0;

  private cameraPointerId: number | null = null;
  private camLastX = 0;
  private camLastY = 0;

  // Touch double-tap right half to 3D Dash
  private lastCamTapTime = 0;
  private lastCamTapX = 0;
  private lastCamTapY = 0;
  private camTouchStartX = 0;
  private camTouchStartY = 0;

  // Touch thumb-drag look while holding action buttons (JUMP / DASH / PUNCH)
  private actionLookPointerId: number | null = null;
  private actionLookLastX = 0;
  private actionLookLastY = 0;

  private rightMouseDown = false;
  private rightDragMoved = false;
  private rightDownX = 0;
  private rightDownY = 0;
  private modalOpen = false;
  private readonly pressedKeys = new Set<string>();

  private jumpButtonPointerId: number | null = null;
  private jumpButtonHeld = false;
  private spaceHeld = false;
  private gpJumpHeld = false;
  private gpMoveX = 0;
  private gpMoveY = 0;
  private gpConnected = false;
  private gpIndex = -1;
  private gpFireRepeatTimer = 0;
  private readonly prevGpButtons = new Uint8Array(18);
  private jumpQueued = false;
  private jumpBufferTimer = 0;
  private wallKickQueued = false;
  private punchQueued = false;
  private slamQueued = false;
  private fireQueued = false;
  private lastHudAmmo = -1;
  private lastHudLevel = -1;
  private lastHudGrip = -1;
  private lastHudGripShown = false;
  private dashQueued = false;
  private ultQueued = false;

  private lastHudWallReady = false;
  private lastHudAirSlam = false;
  private lastHudDashCooling = false;
  private lastHudChargeRounded = -1;
  private lastHudUltPct = -1;
  private lastHudUltActive = false;
  private lastHudJumpStage = -1;
  private lastHudDashPips = -1;
  private lastHudReticleVisible = false;

  private readonly moveCmd: MoveCmd;
  private readonly jumpCmd: JumpCmd;
  private readonly wallKickCmd: WallKickCmd;
  private readonly punchCmd: PunchCmd;
  private readonly dashCmd: DashCmd;
  private readonly overdriveCmd: OverdriveCmd;
  private readonly fireCmd: FireCmd;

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
    this.fireCmd = {
      type: 'fire',
      tick: 0,
      actorId,
      dir: [0, 0, -1],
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
      this.jumpQueued = false;
      this.jumpBufferTimer = 0;
      this.wallKickQueued = false;
      this.punchQueued = false;
      this.slamQueued = false;
      this.dashQueued = false;
      this.ultQueued = false;
      this.gpMoveX = 0;
    this.gpMoveY = 0;
    this.gpJumpHeld = false;
    this.resetJoystick();
      this.cameraPointerId = null;
      this.actionLookPointerId = null;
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
      if (e.code === 'Space') {
        e.preventDefault();
        if (activeTag === 'BUTTON' && document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      }
      if (e.code === 'Space' && !e.repeat) {
        this.spaceHeld = true;
        if (this.latestPlayerRef.canWallKick) {
          this.wallKickQueued = true;
        } else {
          this.jumpQueued = true;
          this.jumpBufferTimer = 0.14;
        }
      } else if ((e.code === 'ShiftLeft' || e.code === 'ShiftRight') && !e.repeat) {
        this.dashQueued = true;
      } else if (e.code === 'KeyE' && !e.repeat) {
        this.dashQueued = true;
      } else if (e.code === 'KeyF' && !e.repeat) {
        this.punchQueued = true;
      } else if (
        (e.code === 'KeyC' || e.code === 'ControlLeft' || e.code === 'ControlRight') &&
        !e.repeat
      ) {
        this.slamQueued = true;
      } else if (e.code === 'KeyG' && !e.repeat) {
        this.fireQueued = true;
      } else if ((e.code === 'KeyQ' || e.code === 'KeyR') && !e.repeat) {
        this.ultQueued = true;
      }
      this.pressedKeys.add(e.code);
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spaceHeld = false;
      }
      this.pressedKeys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.pressedKeys.clear();
      this.spaceHeld = false;
      this.jumpButtonHeld = false;
      this.rightMouseDown = false;
      this.gpMoveX = 0;
    this.gpMoveY = 0;
    this.gpJumpHeld = false;
    this.resetJoystick();
      this.cameraPointerId = null;
      this.actionLookPointerId = null;
    });

    window.addEventListener(
      'wheel',
      (e) => {
        if (this.modalOpen) return;
        this.cameraZoom = clamp(this.cameraZoom + e.deltaY * 0.0008, 0.68, 1.45);
      },
      { passive: true }
    );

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
        } else if (e.button === 1) {
          e.preventDefault();
          this.dashQueued = true;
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
        this.camTouchStartX = e.clientX;
        this.camTouchStartY = e.clientY;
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
          this.cameraPitch = clamp(this.cameraPitch + e.movementY * 0.0038, MIN_PITCH, MAX_PITCH);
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
        this.cameraYaw -= dx * 0.0058;
        this.cameraPitch = clamp(this.cameraPitch + dy * 0.0048, MIN_PITCH, MAX_PITCH);
        this.timeSinceManualLook = 0;
      } else if (e.pointerId === this.actionLookPointerId) {
        const dx = e.clientX - this.actionLookLastX;
        const dy = e.clientY - this.actionLookLastY;
        this.actionLookLastX = e.clientX;
        this.actionLookLastY = e.clientY;
        this.cameraYaw -= dx * 0.0048;
        this.cameraPitch = clamp(this.cameraPitch + dy * 0.0042, MIN_PITCH, MAX_PITCH);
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
        this.gpMoveX = 0;
    this.gpMoveY = 0;
    this.gpJumpHeld = false;
    this.resetJoystick();
      } else if (e.pointerId === this.cameraPointerId) {
        const drift = Math.hypot(e.clientX - this.camTouchStartX, e.clientY - this.camTouchStartY);
        if (drift < 24) {
          const now = performance.now();
          if (
            now - this.lastCamTapTime < 260 &&
            Math.hypot(e.clientX - this.lastCamTapX, e.clientY - this.lastCamTapY) < 42
          ) {
            this.dashQueued = true;
            this.lastCamTapTime = 0;
          } else {
            this.lastCamTapTime = now;
            this.lastCamTapX = e.clientX;
            this.lastCamTapY = e.clientY;
          }
        }
        this.cameraPointerId = null;
      }
      if (e.pointerId === this.actionLookPointerId) {
        this.actionLookPointerId = null;
      }
    };

    window.addEventListener('pointerup', releasePointer);
    window.addEventListener('pointercancel', releasePointer);

    // JUMP / MULTI-JUMP / WALL KICK (fires instantly on press + supports hold boost & thumb-drag look)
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
      this.jumpButtonPointerId = e.pointerId;
      this.jumpButtonHeld = true;
      if (this.latestPlayerRef.canWallKick) {
        this.wallKickQueued = true;
      } else {
        this.jumpQueued = true;
        this.jumpBufferTimer = 0.14;
      }
      if (e.pointerType !== 'mouse' && this.actionLookPointerId === null) {
        this.actionLookPointerId = e.pointerId;
        this.actionLookLastX = e.clientX;
        this.actionLookLastY = e.clientY;
      }
      btnJump.classList.add('pressed');
    });

    const releaseJumpBtn = (e: PointerEvent) => {
      e.stopPropagation();
      btnJump.classList.remove('pressed');
      if (this.jumpButtonPointerId === e.pointerId) {
        this.jumpButtonHeld = false;
        this.jumpButtonPointerId = null;
      }
      if (this.actionLookPointerId === e.pointerId) {
        this.actionLookPointerId = null;
      }
    };
    btnJump.addEventListener('pointerup', releaseJumpBtn);
    btnJump.addEventListener('pointercancel', releaseJumpBtn);

    const bindTapBtn = (btn: HTMLButtonElement, allowThumbLook: boolean, onTap: () => void) => {
      btn.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (allowThumbLook && e.pointerType !== 'mouse' && this.actionLookPointerId === null) {
          this.actionLookPointerId = e.pointerId;
          this.actionLookLastX = e.clientX;
          this.actionLookLastY = e.clientY;
        }
        onTap();
        btn.classList.add('pressed');
      });
      const rel = (e: PointerEvent) => {
        e.stopPropagation();
        btn.classList.remove('pressed');
        if (this.actionLookPointerId === e.pointerId) {
          this.actionLookPointerId = null;
        }
      };
      btn.addEventListener('pointerup', rel);
      btn.addEventListener('pointercancel', rel);
    };

    bindTapBtn(btnPunch, true, () => {
      this.punchQueued = true;
    });
    bindTapBtn(btnSlam, false, () => {
      this.slamQueued = true;
    });
    bindTapBtn(btnDash, true, () => {
      this.dashQueued = true;
    });
    bindTapBtn(btnUlt, false, () => {
      this.ultQueued = true;
    });
    bindTapBtn(this.hud.btnFire, true, () => {
      this.fireQueued = true;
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
    } else {
      const remapped = (rawMag - JOYSTICK_DEADZONE) / (1 - JOYSTICK_DEADZONE);
      const unitX = dist > 0.001 ? dx / dist : 0;
      const unitY = dist > 0.001 ? dy / dist : 0;
      this.joyNormX = unitX * remapped;
      this.joyNormY = unitY * remapped;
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
    this.hud.joystickBase.classList.remove('active');
    this.hud.joystickKnob.style.transform = 'translate3d(0px, 0px, 0)';
  }

  updateCameraAutoAlign(dt: number, player: PlayerSimState): void {
    this.timeSinceManualLook += dt;
    if (
      this.cameraPointerId !== null ||
      this.actionLookPointerId !== null ||
      this.rightMouseDown
    ) {
      return;
    }
    // Wall climbing: swing the camera out to the open side so the wall stays in view, not the building interior
    if (player.onWall && !player.grounded && this.timeSinceManualLook > 0.6) {
      const wallYaw = Math.atan2(player.wallNormal[0], player.wallNormal[2]);
      const wallDiff = wrapAngleDelta(wallYaw - this.cameraYaw);
      this.cameraYaw += wallDiff * Math.min(1, dt * 3.2);
      return;
    }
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

  /**
   * Polls connected XInput / Standard Gamepad (zero heap allocations).
   * Returns a connection status message on first connect/disconnect, else null.
   */
  pollGamepad(
    dt: number,
    uiHooks?: { onConfirm?: () => void; onToggleMap?: () => void }
  ): string | null {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      return null;
    }
    const pads = navigator.getGamepads();
    let gp: Gamepad | null = null;
    if (this.gpIndex >= 0 && pads[this.gpIndex]?.connected) {
      gp = pads[this.gpIndex];
    } else {
      for (let i = 0; i < pads.length; i++) {
        const cand = pads[i];
        if (cand && cand.connected) {
          gp = cand;
          this.gpIndex = i;
          break;
        }
      }
    }

    if (!gp) {
      this.gpMoveX = 0;
      this.gpMoveY = 0;
      this.gpJumpHeld = false;
      if (this.gpConnected) {
        this.gpConnected = false;
        this.gpIndex = -1;
        this.prevGpButtons.fill(0);
        return 'GAMEPAD DISCONNECTED';
      }
      return null;
    }

    let statusMsg: string | null = null;
    if (!this.gpConnected) {
      this.gpConnected = true;
      statusMsg = 'XINPUT CONTROLLER CONNECTED';
    }

    const btns = gp.buttons;
    const isDown = (idx: number): boolean => {
      const b = btns[idx];
      return b ? b.pressed || b.value > 0.35 : false;
    };
    const justPressed = (idx: number): boolean => {
      const cur = isDown(idx) ? 1 : 0;
      const prev = this.prevGpButtons[idx];
      return cur === 1 && prev === 0;
    };

    // Modal / Greeting Menu navigation via A (0) or Start (9)
    if (this.modalOpen) {
      this.gpMoveX = 0;
      this.gpMoveY = 0;
      this.gpJumpHeld = false;
      if (justPressed(0) || justPressed(9)) {
        uiHooks?.onConfirm?.();
      } else if (justPressed(8) || justPressed(13)) {
        uiHooks?.onToggleMap?.();
      }
      for (let i = 0; i < 18 && i < btns.length; i++) {
        this.prevGpButtons[i] = isDown(i) ? 1 : 0;
      }
      return statusMsg;
    }

    // Left Stick: 360° analog movement with 0.15 radial deadzone
    const rawLx = gp.axes[0] ?? 0;
    const rawLy = gp.axes[1] ?? 0;
    const lMag = Math.hypot(rawLx, rawLy);
    if (lMag > 0.15) {
      const scaled = Math.min(1, (lMag - 0.15) / 0.85);
      this.gpMoveX = (rawLx / lMag) * scaled;
      this.gpMoveY = (rawLy / lMag) * scaled;
    } else {
      this.gpMoveX = 0;
      this.gpMoveY = 0;
    }

    // Right Stick: smooth 360° camera orbit + pitch
    const rawRx = gp.axes[2] ?? 0;
    const rawRy = gp.axes[3] ?? 0;
    const rMag = Math.hypot(rawRx, rawRy);
    if (rMag > 0.16) {
      const scaled = Math.min(1, (rMag - 0.16) / 0.84);
      const curve = scaled * scaled; // Fine aim at low tilt, fast spin at full tilt
      const nx = (rawRx / rMag) * curve;
      const ny = (rawRy / rMag) * curve;
      this.cameraYaw -= nx * 2.95 * dt;
      this.cameraPitch = clamp(this.cameraPitch + ny * 2.2 * dt, MIN_PITCH, MAX_PITCH);
      this.timeSinceManualLook = 0;
    }

    // D-Pad Left (14) / Right (15): Camera zoom
    if (isDown(14)) {
      this.cameraZoom = clamp(this.cameraZoom - 0.75 * dt, 0.68, 1.45);
    } else if (isDown(15)) {
      this.cameraZoom = clamp(this.cameraZoom + 0.75 * dt, 0.68, 1.45);
    }

    // A (0): Quad Jump / Wall-Kick + Hold to Super-Jump charge
    this.gpJumpHeld = isDown(0);
    if (justPressed(0)) {
      if (this.latestPlayerRef.canWallKick) {
        this.wallKickQueued = true;
      } else {
        this.jumpQueued = true;
        this.jumpBufferTimer = 0.14;
      }
    }

    // X (2) or RT (7): Mega Punch
    if (justPressed(2) || justPressed(7)) {
      this.punchQueued = true;
    }

    // B (1) or LB (4): 3D Air / Ground Dash
    if (justPressed(1) || justPressed(4)) {
      this.dashQueued = true;
    }

    // Y (3) or R3 (11): Meteor Slam / Stomp
    if (justPressed(3) || justPressed(11)) {
      this.slamQueued = true;
    }

    // LT (6) or RB (5): Fire Blaster (supports hold-to-fire)
    if (this.gpFireRepeatTimer > 0) {
      this.gpFireRepeatTimer = Math.max(0, this.gpFireRepeatTimer - dt);
    }
    if (justPressed(6) || justPressed(5)) {
      this.fireQueued = true;
      this.gpFireRepeatTimer = 0.18;
    } else if ((isDown(6) || isDown(5)) && this.gpFireRepeatTimer === 0) {
      this.fireQueued = true;
      this.gpFireRepeatTimer = 0.18;
    }

    // D-Pad Up (12) or L3 (10) or LB+RB: Hypernova Ultimate
    if (justPressed(12) || justPressed(10) || (isDown(4) && justPressed(5))) {
      this.ultQueued = true;
    }

    // View/Back (8) or D-Pad Down (13): Toggle Megacity World Map
    if (justPressed(8) || justPressed(13)) {
      uiHooks?.onToggleMap?.();
    }

    for (let i = 0; i < 18 && i < btns.length; i++) {
      this.prevGpButtons[i] = isDown(i) ? 1 : 0;
    }

    return statusMsg;
  }

  triggerRumble(strongMagnitude: number, weakMagnitude: number, durationMs: number): void {
    if (!this.gpConnected || this.gpIndex < 0) return;
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return;
    const gp = navigator.getGamepads()[this.gpIndex];
    const actuator = gp?.vibrationActuator as
      | { playEffect?: (type: string, params: Record<string, number>) => Promise<unknown> }
      | undefined;
    if (!actuator || typeof actuator.playEffect !== 'function') return;
    try {
      void actuator
        .playEffect('dual-rumble', {
          startDelay: 0,
          duration: durationMs,
          weakMagnitude: clamp(weakMagnitude, 0, 1),
          strongMagnitude: clamp(strongMagnitude, 0, 1),
        })
        .catch(() => {});
    } catch {
      // Ignore browsers without dual-rumble support
    }
  }

  emitTickCommands(sim: Simulation, transport: INetworkTransport): void {
    const p = sim.state.player;
    this.latestPlayerRef.canWallKick = p.canWallKick;

    if (this.jumpBufferTimer > 0) {
      this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - FIXED_DT);
    }

    let localRight = this.joyNormX + this.gpMoveX;
    let localBack = this.joyNormY + this.gpMoveY;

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

    // Auto-sprint at full hero speed when pushing stick/WASD strongly
    const isSprinting =
      localLen > 0.52 ||
      this.pressedKeys.has('ShiftLeft') ||
      this.pressedKeys.has('ShiftRight');

    this.moveCmd.tick = sim.state.tick;
    this.moveCmd.moveX = worldX;
    this.moveCmd.moveZ = worldZ;
    this.moveCmd.sprint = isSprinting;
    this.moveCmd.jumpCharging = this.spaceHeld || this.jumpButtonHeld || this.gpJumpHeld;
    this.moveCmd.yaw = localLen > 0.05 ? Math.atan2(worldX, worldZ) : p.yaw;

    transport.sendCommand(this.moveCmd);

    const hasMove = localLen > 0.12;
    const aimX = hasMove ? worldX : -sinY;
    const aimZ = hasMove ? worldZ : -cosY;
    const lookElev = clamp(0.26 - this.cameraPitch, -0.18, 0.88);
    const elevSin = Math.sin(lookElev);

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

    const wantBufferedJump = this.jumpBufferTimer > 0 && p.grounded;
    if (this.jumpQueued || wantBufferedJump) {
      this.jumpQueued = false;
      if (p.grounded || p.jumpsUsed < p.maxJumps) {
        this.jumpBufferTimer = 0;
        this.jumpCmd.tick = sim.state.tick;
        this.jumpCmd.chargeRatio = 0;
        transport.sendCommand(this.jumpCmd);
      }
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
      this.punchCmd.dir[1] = Math.max(0, elevSin * 0.6);
      this.punchCmd.dir[2] = aimZ;
      this.punchCmd.airSlam = false;
      transport.sendCommand(this.punchCmd);
    }

    if (this.dashQueued) {
      this.dashQueued = false;
      const dashElevY = !p.grounded ? Math.max(0.24, elevSin) : Math.max(0.08, elevSin);
      const horizScale = Math.sqrt(Math.max(0.15, 1 - dashElevY * dashElevY));
      this.dashCmd.tick = sim.state.tick;
      this.dashCmd.dir[0] = aimX * horizScale;
      this.dashCmd.dir[1] = dashElevY;
      this.dashCmd.dir[2] = aimZ * horizScale;
      transport.sendCommand(this.dashCmd);
    }

    if (this.fireQueued) {
      this.fireQueued = false;
      this.fireCmd.tick = sim.state.tick;
      this.fireCmd.dir[0] = aimX;
      this.fireCmd.dir[1] = 0;
      this.fireCmd.dir[2] = aimZ;
      transport.sendCommand(this.fireCmd);
    }
  }

  syncHud(player: PlayerSimState): void {
    const reticleVisible =
      document.pointerLockElement === this.hud.canvas && !this.modalOpen;
    if (reticleVisible !== this.lastHudReticleVisible) {
      this.lastHudReticleVisible = reticleVisible;
      this.hud.aimReticle.classList.toggle('visible', reticleVisible);
    }

    const wallReady = player.canWallKick;
    const jumpStage = wallReady ? -1 : player.jumpsUsed;
    if (wallReady !== this.lastHudWallReady || jumpStage !== this.lastHudJumpStage) {
      this.lastHudWallReady = wallReady;
      this.lastHudJumpStage = jumpStage;
      this.hud.btnJump.classList.toggle('wall-ready', wallReady);
      if (wallReady) {
        this.hud.btnJumpLabel.textContent = 'KICK!';
        this.hud.btnJumpSub.textContent = 'WALL';
      } else {
        this.hud.btnJumpLabel.textContent =
          player.jumpsUsed === 1
            ? '2x JUMP'
            : player.jumpsUsed === 2
              ? '3x JUMP'
              : player.jumpsUsed === 3
                ? '4x QUAD!'
                : 'JUMP';
        this.hud.btnJumpSub.textContent = formatJumpPips(player.jumpsUsed, player.maxJumps);
      }
    }

    const airborne = !player.grounded;
    if (airborne !== this.lastHudAirSlam) {
      this.lastHudAirSlam = airborne;
      this.hud.btnSlam.classList.toggle('air-slam', airborne);
      this.hud.btnSlamLabel.textContent = airborne ? 'SLAM' : 'STOMP';
    }

    const dashCooling =
      player.dashCooldown > 0.01 ||
      (!player.grounded && player.airDashesLeft <= 0 && player.overdriveTimer <= 0);
    if (dashCooling !== this.lastHudDashCooling) {
      this.lastHudDashCooling = dashCooling;
      this.hud.btnDash.classList.toggle('cooling', dashCooling);
    }
    const dashPips = player.grounded ? player.maxAirDashes : player.airDashesLeft;
    if (dashPips !== this.lastHudDashPips) {
      this.lastHudDashPips = dashPips;
      this.hud.btnDashSub.textContent = formatDashPips(dashPips, player.maxAirDashes);
    }

    if (player.level !== this.lastHudLevel) {
      this.lastHudLevel = player.level;
      const lv = player.level;
      this.hud.btnPunch.classList.toggle('locked', !isUnlocked('punch', lv));
      this.hud.btnDash.classList.toggle('locked', !isUnlocked('dash', lv));
      this.hud.btnSlam.classList.toggle('locked', !isUnlocked('slam', lv));
      this.hud.btnFire.classList.toggle('locked', !isUnlocked('gun', lv));
      this.hud.btnUlt.classList.toggle('locked', !isUnlocked('overdrive', lv));
    }

    const gripPct = Math.round((player.grip / player.maxGrip) * 100);
    const gripShown = player.onWall || gripPct < 99;
    if (gripPct !== this.lastHudGrip) {
      this.lastHudGrip = gripPct;
      this.hud.gripFill.style.width = gripPct + '%';
      this.hud.gripMeter.classList.toggle('low', gripPct < 28);
    }
    if (gripShown !== this.lastHudGripShown) {
      this.lastHudGripShown = gripShown;
      this.hud.gripMeter.classList.toggle('visible', gripShown);
    }

    if (player.ammo !== this.lastHudAmmo) {
      this.lastHudAmmo = player.ammo;
      this.hud.btnFireSub.textContent = `${player.ammo}/${player.maxAmmo}`;
      this.hud.btnFire.classList.toggle('empty', player.ammo <= 0);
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
