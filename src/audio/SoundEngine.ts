import { CellKind, type CellKindValue } from '../sim/CityTypes';
import type { Simulation } from '../sim/Simulation';
import type { DestructionEvent, HeroActionEvent } from '../sim/protocol';

const MUTE_STORAGE_KEY = 'destructinate_muted';
const PENTATONIC_RATIOS = [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3];

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  // Continuous dynamic loops
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private chargeOsc: OscillatorNode | null = null;
  private chargeGain: GainNode | null = null;

  private muted = false;
  private lastImpactMs = 0;
  private lastChimeMs = 0;
  private lastHydrantMs = 0;

  constructor() {
    try {
      this.muted = localStorage.getItem(MUTE_STORAGE_KEY) === '1';
    } catch {
      this.muted = false;
    }

    const unlockHandler = () => {
      this.unlock();
    };
    window.addEventListener('pointerdown', unlockHandler, { passive: true });
    window.addEventListener('touchstart', unlockHandler, { passive: true });
    window.addEventListener('keydown', unlockHandler, { passive: true });
  }

  isMuted(): boolean {
    return this.muted;
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    try {
      localStorage.setItem(MUTE_STORAGE_KEY, this.muted ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.78, this.ctx.currentTime, 0.02);
    }
    return this.muted;
  }

  unlock(): void {
    if (!this.ctx) {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;

      this.ctx = new AudioCtor();
      const compressor = this.ctx.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 18;
      compressor.ratio.value = 6;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.16;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.78;
      this.masterGain.connect(compressor);
      compressor.connect(this.ctx.destination);

      this.buildNoiseBuffer(this.ctx);
      this.startAmbientNodes(this.ctx, this.masterGain);
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  private buildNoiseBuffer(ctx: AudioContext): void {
    const length = ctx.sampleRate * 2;
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buffer;
  }

  private startAmbientNodes(ctx: AudioContext, dest: GainNode): void {
    if (!this.noiseBuffer) return;

    // Continuous wind-rush noise filter
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = this.noiseBuffer;
    windSrc.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 240;
    filter.Q.value = 1.6;

    const windGain = ctx.createGain();
    windGain.gain.value = 0;

    windSrc.connect(filter);
    filter.connect(windGain);
    windGain.connect(dest);
    windSrc.start();

    this.windFilter = filter;
    this.windGain = windGain;

    // Continuous Super-Jump charge riser hum
    const chargeOsc = ctx.createOscillator();
    chargeOsc.type = 'triangle';
    chargeOsc.frequency.value = 140;

    const chargeGain = ctx.createGain();
    chargeGain.gain.value = 0;

    chargeOsc.connect(chargeGain);
    chargeGain.connect(dest);
    chargeOsc.start();

    this.chargeOsc = chargeOsc;
    this.chargeGain = chargeGain;
  }

  updateFrame(playerSpeed: number, jumpCharge: number, grounded: boolean): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    if (this.windFilter && this.windGain) {
      const normalized = Math.max(0, Math.min(1, (playerSpeed - 8) / 36));
      const targetGain = this.muted ? 0 : normalized * normalized * 0.14;
      const targetFreq = 220 + normalized * 960;
      this.windGain.gain.setTargetAtTime(targetGain, now, 0.05);
      this.windFilter.frequency.setTargetAtTime(targetFreq, now, 0.05);
    }

    if (this.chargeOsc && this.chargeGain) {
      if (!this.muted && grounded && jumpCharge > 0.03) {
        this.chargeOsc.frequency.setTargetAtTime(140 + jumpCharge * 310, now, 0.03);
        this.chargeGain.gain.setTargetAtTime(0.06 + jumpCharge * 0.08, now, 0.03);
      } else {
        this.chargeGain.gain.setTargetAtTime(0, now, 0.025);
      }
    }
  }

  processEvents(
    sim: Simulation,
    destructionEvents: readonly DestructionEvent[],
    actionEvents: readonly HeroActionEvent[]
  ): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const nowMs = performance.now();

    // 1. Hero Action Events
    for (let i = 0; i < actionEvents.length; i++) {
      const ev = actionEvents[i];
      switch (ev.type) {
        case 'jump':
          this.playJump(false);
          break;
        case 'super_jump':
          this.playJump(true);
          break;
        case 'wallkick':
          this.playWallKick();
          break;
        case 'dash':
          this.playDash();
          break;
        case 'punch':
          this.playPunch();
          break;
        case 'slam':
          if (ev.power >= 0.9) {
            this.playSlamImpact();
          } else {
            this.playSlamDive();
          }
          break;
        case 'building_collapse':
          this.playBuildingCollapse();
          break;
        case 'level_up':
          this.playLevelUp();
          break;
      }
    }

    // 2. Destruction Events (coalesced & throttled per frame)
    if (destructionEvents.length > 0) {
      let hasGlass = false;
      let hasCar = false;
      let hasHydrant = false;

      for (let i = 0; i < destructionEvents.length; i++) {
        const k = sim.city.kind[destructionEvents[i].cellId] as CellKindValue;
        if (k === CellKind.Glass || k === CellKind.Billboard) hasGlass = true;
        else if (k === CellKind.Car) hasCar = true;
        else if (k === CellKind.Hydrant) hasHydrant = true;
      }

      if (nowMs - this.lastImpactMs >= 38) {
        this.lastImpactMs = nowMs;
        const intensity = Math.min(1, 0.35 + destructionEvents.length * 0.12);
        this.playLayeredImpact(intensity, hasGlass, hasCar);
      }

      if (hasHydrant && nowMs - this.lastHydrantMs >= 180) {
        this.lastHydrantMs = nowMs;
        this.playHydrantBurst();
      }

      if (sim.state.player.combo >= 1 && nowMs - this.lastChimeMs >= 48) {
        this.lastChimeMs = nowMs;
        this.playComboChime(sim.state.player.combo);
      }
    }
  }

  private playLayeredImpact(intensity: number, isGlass: boolean, isCar: boolean): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest || !this.noiseBuffer) return;

    const now = ctx.currentTime;

    // Sub-bass sine drop (60Hz -> 24Hz)
    const subOsc = ctx.createOscillator();
    const subGain = ctx.createGain();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(62 + intensity * 14, now);
    subOsc.frequency.exponentialRampToValueAtTime(24, now + 0.18 + intensity * 0.08);
    subGain.gain.setValueAtTime(0.32 * intensity, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.22 + intensity * 0.08);
    subOsc.connect(subGain);
    subGain.connect(dest);
    subOsc.start(now);
    subOsc.stop(now + 0.32);

    // Filtered noise concrete crunch
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1600 + intensity * 800, now);
    filter.frequency.exponentialRampToValueAtTime(260, now + 0.15);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.24 * intensity, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    noiseSrc.connect(filter);
    filter.connect(nGain);
    nGain.connect(dest);
    noiseSrc.start(now, Math.random() * 0.8, 0.18);

    // High-frequency glass or metallic tinkle
    if (isGlass || isCar) {
      const freqA = isCar ? 920 : 2450 + Math.random() * 350;
      const freqB = isCar ? 1380 : 3680 + Math.random() * 450;
      const tOsc = ctx.createOscillator();
      const tGain = ctx.createGain();
      tOsc.type = isCar ? 'sawtooth' : 'triangle';
      tOsc.frequency.setValueAtTime(freqA, now);
      tOsc.frequency.exponentialRampToValueAtTime(freqB, now + 0.07);
      tGain.gain.setValueAtTime(0.09, now);
      tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
      tOsc.connect(tGain);
      tGain.connect(dest);
      tOsc.start(now);
      tOsc.stop(now + 0.12);
    }
  }

  private playComboChime(combo: number): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest) return;

    const now = ctx.currentTime;
    const step = Math.min(20, Math.floor(combo / 2));
    const octave = Math.floor(step / PENTATONIC_RATIOS.length);
    const degree = step % PENTATONIC_RATIOS.length;
    const freq = 261.63 * PENTATONIC_RATIOS[degree] * Math.pow(2, octave);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.15);
  }

  private playHydrantBurst(): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest || !this.noiseBuffer) return;

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1900, now);
    filter.frequency.exponentialRampToValueAtTime(950, now + 0.35);
    filter.Q.value = 2.4;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.38);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.start(now, Math.random() * 0.5, 0.4);
  }

  private playJump(isSuper: boolean): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isSuper ? 120 : 170, now);
    osc.frequency.exponentialRampToValueAtTime(isSuper ? 440 : 340, now + (isSuper ? 0.22 : 0.12));
    gain.gain.setValueAtTime(isSuper ? 0.2 : 0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (isSuper ? 0.24 : 0.14));
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.25);

    if (isSuper) {
      this.playLayeredImpact(0.8, false, false);
    }
  }

  private playWallKick(): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(210, now);
    osc.frequency.exponentialRampToValueAtTime(520, now + 0.14);
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  private playDash(): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest || !this.noiseBuffer) return;
    const now = ctx.currentTime;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(420, now);
    filter.frequency.exponentialRampToValueAtTime(2100, now + 0.08);
    filter.frequency.exponentialRampToValueAtTime(600, now + 0.22);
    filter.Q.value = 1.4;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.23);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.start(now, Math.random() * 0.5, 0.25);
  }

  private playPunch(): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(145, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.11);
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  private playSlamDive(): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(130, now + 0.24);
    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.26);
  }

  private playSlamImpact(): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(84, now);
    osc.frequency.exponentialRampToValueAtTime(20, now + 0.38);
    gain.gain.setValueAtTime(0.42, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.42);

    this.playLayeredImpact(1.0, false, false);
  }

  private playBuildingCollapse(): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest) return;
    const now = ctx.currentTime;

    // Deep demolition rumble
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(52, now);
    osc.frequency.exponentialRampToValueAtTime(18, now + 0.55);
    gain.gain.setValueAtTime(0.38, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.58);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.6);

    // Bright +8s bonus chime
    const notes = [587.33, 880];
    for (let i = 0; i < notes.length; i++) {
      const cOsc = ctx.createOscillator();
      const cGain = ctx.createGain();
      const start = now + i * 0.09;
      cOsc.type = 'sine';
      cOsc.frequency.setValueAtTime(notes[i], start);
      cGain.gain.setValueAtTime(0.14, start);
      cGain.gain.exponentialRampToValueAtTime(0.001, start + 0.24);
      cOsc.connect(cGain);
      cGain.connect(dest);
      cOsc.start(start);
      cOsc.stop(start + 0.25);
    }
  }

  private playLevelUp(): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest) return;
    const now = ctx.currentTime;

    // Major-9th superhero fanfare: C5 -> E5 -> G5 -> D6
    const notes = [523.25, 659.25, 783.99, 1174.66];
    for (let i = 0; i < notes.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = now + i * 0.065;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(notes[i], t);
      gain.gain.setValueAtTime(0.16, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(t);
      osc.stop(t + 0.36);
    }
  }
}
