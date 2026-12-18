import { CellKind, type CellKindValue } from '../sim/CityTypes';
import type { Simulation } from '../sim/Simulation';
import type { DestructionEvent, HeroActionEvent } from '../sim/protocol';

const MUTE_STORAGE_KEY = 'destructinate_muted';
const MUSIC_MUTE_KEY = 'destructinate_music_muted';
const PENTATONIC_RATIOS = [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3];

// 128 BPM 16th-note step duration
const STEP_SECONDS = 60 / 128 / 4;
// Driving synthwave minor progression (A1, A1, C2, D2, E2, G2)
const BASS_PATTERN = [
  55.0, 55.0, 110.0, 55.0,
  55.0, 55.0, 65.41, 55.0,
  65.41, 65.41, 130.81, 65.41,
  73.42, 73.42, 98.0, 82.41,
];
const LEAD_ARPEGGIO = [
  220.0, 261.63, 329.63, 440.0,
  392.0, 329.63, 261.63, 329.63,
  261.63, 329.63, 392.0, 523.25,
  440.0, 392.0, 329.63, 293.66,
];

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  // Continuous dynamic loops
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private chargeOsc: OscillatorNode | null = null;
  private chargeGain: GainNode | null = null;

  private muted = false;
  private musicMuted = false;
  private lastImpactMs = 0;
  private lastChimeMs = 0;
  private lastHydrantMs = 0;

  // Synthwave lookahead sequencer state
  private nextStepTime = 0;
  private seqStep = 0;

  constructor() {
    try {
      this.muted = localStorage.getItem(MUTE_STORAGE_KEY) === '1';
      this.musicMuted = localStorage.getItem(MUSIC_MUTE_KEY) === '1';
    } catch {
      this.muted = false;
      this.musicMuted = false;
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

  isMusicMuted(): boolean {
    return this.musicMuted;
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

  toggleMusic(): boolean {
    this.musicMuted = !this.musicMuted;
    try {
      localStorage.setItem(MUSIC_MUTE_KEY, this.musicMuted ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
    if (this.ctx && this.musicGain) {
      this.musicGain.gain.setTargetAtTime(
        this.musicMuted ? 0 : 0.24,
        this.ctx.currentTime,
        0.03
      );
    }
    return this.musicMuted;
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

      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = this.musicMuted ? 0 : 0.24;
      this.musicGain.connect(this.masterGain);

      this.buildNoiseBuffer(this.ctx);
      this.startAmbientNodes(this.ctx, this.masterGain);
      this.nextStepTime = this.ctx.currentTime + 0.05;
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

  updateFrame(
    playerSpeed: number,
    jumpCharge: number,
    grounded: boolean,
    combo = 0,
    overdriveActive = false
  ): void {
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

    // Adaptive Procedural 128 BPM Synthwave Lookahead
    if (!this.muted && !this.musicMuted && this.musicGain) {
      if (this.nextStepTime < now - 0.25) {
        this.nextStepTime = now + 0.02;
      }
      while (this.nextStepTime < now + 0.12) {
        this.scheduleMusicStep(this.seqStep, this.nextStepTime, combo, overdriveActive);
        this.nextStepTime += STEP_SECONDS;
        this.seqStep = (this.seqStep + 1) % 16;
      }
    } else {
      this.nextStepTime = now + 0.05;
    }
  }

  private scheduleMusicStep(
    step: number,
    time: number,
    combo: number,
    overdriveActive: boolean
  ): void {
    const ctx = this.ctx;
    const dest = this.musicGain;
    if (!ctx || !dest) return;

    // 1. Driving Synthwave Bass
    const bassOsc = ctx.createOscillator();
    const bassFilter = ctx.createBiquadFilter();
    const bassGain = ctx.createGain();
    bassOsc.type = 'sawtooth';
    bassOsc.frequency.setValueAtTime(
      BASS_PATTERN[step] * (overdriveActive ? 1.122 : 1.0),
      time
    );
    const cutoff = overdriveActive ? 950 : combo >= 8 ? 720 : 480;
    bassFilter.type = 'lowpass';
    bassFilter.frequency.setValueAtTime(cutoff, time);
    bassFilter.frequency.exponentialRampToValueAtTime(150, time + STEP_SECONDS * 0.85);
    bassGain.gain.setValueAtTime(0.24, time);
    bassGain.gain.exponentialRampToValueAtTime(0.001, time + STEP_SECONDS * 0.9);
    bassOsc.connect(bassFilter);
    bassFilter.connect(bassGain);
    bassGain.connect(dest);
    bassOsc.start(time);
    bassOsc.stop(time + STEP_SECONDS * 0.95);

    // 2. Kick on quarter notes (0, 4, 8, 12)
    if (step % 4 === 0) {
      const kOsc = ctx.createOscillator();
      const kGain = ctx.createGain();
      kOsc.type = 'sine';
      kOsc.frequency.setValueAtTime(118, time);
      kOsc.frequency.exponentialRampToValueAtTime(38, time + 0.09);
      kGain.gain.setValueAtTime(0.45, time);
      kGain.gain.exponentialRampToValueAtTime(0.001, time + 0.11);
      kOsc.connect(kGain);
      kGain.connect(dest);
      kOsc.start(time);
      kOsc.stop(time + 0.12);
    }

    // 3. Snare / Hats scaling with combo
    if (this.noiseBuffer && (step % 4 === 2 || combo >= 10 || overdriveActive)) {
      const nSrc = ctx.createBufferSource();
      nSrc.buffer = this.noiseBuffer;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(step === 4 || step === 12 ? 1400 : 4800, time);
      const nGain = ctx.createGain();
      const amp = step % 4 === 2 ? 0.11 : 0.05;
      nGain.gain.setValueAtTime(amp, time);
      nGain.gain.exponentialRampToValueAtTime(0.001, time + 0.06);
      nSrc.connect(hp);
      hp.connect(nGain);
      nGain.connect(dest);
      nSrc.start(time, (step * 0.07) % 1.0, 0.07);
    }

    // 4. Heroic Synth Lead Arp during combos or Overdrive
    if (overdriveActive || (combo >= 6 && step % 2 === 0)) {
      const lOsc = ctx.createOscillator();
      const lGain = ctx.createGain();
      lOsc.type = overdriveActive ? 'square' : 'triangle';
      const mult = overdriveActive ? 2.0 : 1.0;
      lOsc.frequency.setValueAtTime(LEAD_ARPEGGIO[step] * mult, time);
      lGain.gain.setValueAtTime(overdriveActive ? 0.11 : 0.07, time);
      lGain.gain.exponentialRampToValueAtTime(0.001, time + STEP_SECONDS * 0.85);
      lOsc.connect(lGain);
      lGain.connect(dest);
      lOsc.start(time);
      lOsc.stop(time + STEP_SECONDS * 0.9);
    }
  }

  processEvents(
    sim: Simulation,
    destructionEvents: readonly DestructionEvent[],
    actionEvents: readonly HeroActionEvent[]
  ): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const nowMs = performance.now();

    for (let i = 0; i < actionEvents.length; i++) {
      const ev = actionEvents[i];
      switch (ev.type) {
        case 'jump':
          this.playJump(false, Math.max(1, Math.round(ev.power || 1)));
          break;
        case 'super_jump':
          this.playJump(true, 2);
          break;
        case 'wallkick':
          this.playWallKick();
          break;
        case 'dash':
          this.playDash();
          break;
        case 'punch':
          this.playPunch(ev.power > 1.1);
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
        case 'bounty_collapse':
          this.playBountyCollapse();
          break;
        case 'explosion':
          this.playExplosion();
          break;
        case 'hypernova':
          this.playHypernova();
          break;
        case 'jackpot':
          this.playJackpot();
          break;
        case 'level_up':
          this.playLevelUp();
          break;
      }
    }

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

  private playJump(isSuper: boolean, stage = 1): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest) return;
    const now = ctx.currentTime;

    const s = Math.max(1, Math.min(4, stage));
    const startFreq = isSuper ? 120 : 165 + (s - 1) * 65;
    const endFreq = isSuper ? 440 : 340 + (s - 1) * 160;
    const dur = isSuper ? 0.22 : 0.13 + (s - 1) * 0.02;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(endFreq, now + dur);
    gain.gain.setValueAtTime(isSuper ? 0.2 : 0.12 + (s - 1) * 0.02, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur + 0.03);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + dur + 0.04);

    if (s >= 2) {
      // Rising fifth harmonic chime per Double / Triple / Quadruple Jump stage
      const chimeOsc = ctx.createOscillator();
      const chimeGain = ctx.createGain();
      chimeOsc.type = s >= 4 ? 'sawtooth' : 'sine';
      chimeOsc.frequency.setValueAtTime(endFreq * 1.25, now);
      chimeOsc.frequency.exponentialRampToValueAtTime(endFreq * 1.5, now + 0.16);
      chimeGain.gain.setValueAtTime(0.09, now);
      chimeGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      chimeOsc.connect(chimeGain);
      chimeGain.connect(dest);
      chimeOsc.start(now);
      chimeOsc.stop(now + 0.19);
    }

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

  private playPunch(finisher: boolean): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(finisher ? 180 : 145, now);
    osc.frequency.exponentialRampToValueAtTime(finisher ? 34 : 42, now + (finisher ? 0.16 : 0.11));
    gain.gain.setValueAtTime(finisher ? 0.32 : 0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (finisher ? 0.18 : 0.12));
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.19);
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

  private playExplosion(): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest || !this.noiseBuffer) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(95, now);
    osc.frequency.exponentialRampToValueAtTime(18, now + 0.45);
    gain.gain.setValueAtTime(0.36, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.5);

    const nSrc = ctx.createBufferSource();
    nSrc.buffer = this.noiseBuffer;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2200, now);
    lp.frequency.exponentialRampToValueAtTime(180, now + 0.42);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.38, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.44);
    nSrc.connect(lp);
    lp.connect(nGain);
    nGain.connect(dest);
    nSrc.start(now, 0.1, 0.46);
  }

  private playHypernova(): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest) return;
    const now = ctx.currentTime;

    this.playExplosion();
    const notes = [440, 554.37, 659.25, 880, 1108.73];
    for (let i = 0; i < notes.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(notes[i], now + i * 0.04);
      gain.gain.setValueAtTime(0.14, now + i * 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(now + i * 0.04);
      osc.stop(now + 0.58);
    }
  }

  private playBuildingCollapse(): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest) return;
    const now = ctx.currentTime;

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

  private playBountyCollapse(): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest) return;
    const now = ctx.currentTime;

    const notes = [523.25, 659.25, 783.99, 1046.5];
    for (let i = 0; i < notes.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = now + i * 0.07;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(notes[i], t);
      gain.gain.setValueAtTime(0.18, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(t);
      osc.stop(t + 0.35);
    }
  }

  private playJackpot(): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest) return;
    const now = ctx.currentTime;

    const notes = [659.25, 880, 1174.66, 1567.98];
    for (let i = 0; i < notes.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = now + i * 0.045;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(notes[i], t);
      gain.gain.setValueAtTime(0.16, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(t);
      osc.stop(t + 0.24);
    }
  }

  private playLevelUp(): void {
    const ctx = this.ctx;
    const dest = this.masterGain;
    if (!ctx || !dest) return;
    const now = ctx.currentTime;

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

  playPvpHit(isVictim: boolean, isKo: boolean): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running' || !this.masterGain) return;
    const ctx = this.ctx;
    const dest = this.masterGain;
    const now = ctx.currentTime;

    if (isKo) {
      this.playExplosion();
      const notes = isVictim ? [311.13, 233.08, 155.56] : [523.25, 659.25, 987.77];
      const waveType: OscillatorType = isVictim ? 'sawtooth' : 'triangle';
      for (let i = 0; i < notes.length; i++) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const t = now + i * 0.055;
        osc.type = waveType;
        osc.frequency.setValueAtTime(notes[i], t);
        gain.gain.setValueAtTime(isVictim ? 0.14 : 0.16, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
        osc.connect(gain);
        gain.connect(dest);
        osc.start(t);
        osc.stop(t + 0.3);
      }
      return;
    }

    if (isVictim) {
      const saw = ctx.createOscillator();
      const sine = ctx.createOscillator();
      const gain = ctx.createGain();
      saw.type = 'sawtooth';
      sine.type = 'sine';
      saw.frequency.setValueAtTime(135, now);
      saw.frequency.exponentialRampToValueAtTime(36, now + 0.22);
      sine.frequency.setValueAtTime(135, now);
      sine.frequency.exponentialRampToValueAtTime(36, now + 0.22);
      gain.gain.setValueAtTime(0.24, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.23);
      saw.connect(gain);
      sine.connect(gain);
      gain.connect(dest);
      saw.start(now);
      sine.start(now);
      saw.stop(now + 0.24);
      sine.stop(now + 0.24);
    } else {
      const oscA = ctx.createOscillator();
      const oscB = ctx.createOscillator();
      const gain = ctx.createGain();
      oscA.type = 'triangle';
      oscB.type = 'triangle';
      oscA.frequency.setValueAtTime(740, now);
      oscA.frequency.exponentialRampToValueAtTime(1108.73, now + 0.11);
      oscB.frequency.setValueAtTime(740 * 1.5, now);
      oscB.frequency.exponentialRampToValueAtTime(1108.73 * 1.25, now + 0.11);
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      oscA.connect(gain);
      oscB.connect(gain);
      gain.connect(dest);
      oscA.start(now);
      oscB.start(now);
      oscA.stop(now + 0.13);
      oscB.stop(now + 0.13);
    }
  }
}
