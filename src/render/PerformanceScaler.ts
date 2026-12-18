import { MAX_DPR, TARGET_MAX_FRAME_MS } from '../shared/constants';

const SAMPLE_WINDOW = 60;

export class PerformanceScaler {
  readonly maxDpr: number;
  currentDpr: number;
  particleBudgetScale = 1.0;
  emaFrameMs = 16.67;
  fps = 60;

  private readonly frameSamples = new Float32Array(SAMPLE_WINDOW);
  private sampleIndex = 0;
  private sampleCount = 0;
  private cooldownFrames = 0;

  constructor(devicePixelRatio = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1) {
    this.maxDpr = Math.min(Math.max(1, devicePixelRatio), MAX_DPR);
    this.currentDpr = this.maxDpr;
  }

  /**
   * Records frame duration (ms) using a pre-allocated ring buffer.
   * Returns true if DPR changed so the renderer can resize cleanly.
   */
  recordFrame(frameMs: number): boolean {
    const clampedMs = Math.min(Math.max(frameMs, 1), 100);
    this.frameSamples[this.sampleIndex] = clampedMs;
    this.sampleIndex = (this.sampleIndex + 1) % SAMPLE_WINDOW;
    if (this.sampleCount < SAMPLE_WINDOW) {
      this.sampleCount += 1;
    }

    this.emaFrameMs = this.emaFrameMs * 0.9 + clampedMs * 0.1;

    let sum = 0;
    for (let i = 0; i < this.sampleCount; i++) {
      sum += this.frameSamples[i];
    }
    const avgMs = sum / this.sampleCount;
    this.fps = Math.round(1000 / Math.max(1, avgMs));

    if (this.cooldownFrames > 0) {
      this.cooldownFrames -= 1;
      return false;
    }

    if (this.emaFrameMs > TARGET_MAX_FRAME_MS) {
      // Gracefully trim particle budget first, then DPR if still above 20ms
      if (this.particleBudgetScale > 0.35) {
        this.particleBudgetScale = Math.max(0.35, this.particleBudgetScale - 0.15);
        this.cooldownFrames = 30;
        return false;
      }
      if (this.currentDpr > 1.0) {
        this.currentDpr = Math.max(1.0, Number((this.currentDpr - 0.25).toFixed(2)));
        this.cooldownFrames = 45;
        return true;
      }
    } else if (this.emaFrameMs < 14.5) {
      if (this.particleBudgetScale < 1.0) {
        this.particleBudgetScale = Math.min(1.0, this.particleBudgetScale + 0.05);
        this.cooldownFrames = 45;
        return false;
      }
      if (this.currentDpr < this.maxDpr) {
        this.currentDpr = Math.min(this.maxDpr, Number((this.currentDpr + 0.15).toFixed(2)));
        this.cooldownFrames = 60;
        return true;
      }
    }

    return false;
  }
}
