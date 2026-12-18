import {
  MAX_DPR,
  MAX_FRAMEBUFFER_PIXELS,
  TARGET_MAX_FRAME_MS,
} from '../shared/constants';

const SAMPLE_WINDOW = 60;

export function computeSafeDpr(rawDpr: number, width: number, height: number): number {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const native = Math.max(1, rawDpr || 1);
  const capped = Math.min(native, MAX_DPR);
  const maxByPixels = Math.sqrt(MAX_FRAMEBUFFER_PIXELS / (safeW * safeH));
  if (capped <= maxByPixels) {
    return capped;
  }
  return Number(Math.max(1.0, maxByPixels).toFixed(3));
}

export class PerformanceScaler {
  maxDpr: number;
  currentDpr: number;
  particleBudgetScale = 1.0;
  emaFrameMs = 16.67;
  fps = 60;

  private readonly rawDeviceDpr: number;
  private readonly frameSamples = new Float32Array(SAMPLE_WINDOW);
  private sampleIndex = 0;
  private sampleCount = 0;
  private cooldownFrames = 0;

  constructor(
    devicePixelRatio = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
    viewportW = typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280,
    viewportH = typeof window !== 'undefined' ? window.innerHeight || 720 : 720
  ) {
    this.rawDeviceDpr = devicePixelRatio;
    this.maxDpr = computeSafeDpr(devicePixelRatio, viewportW, viewportH);
    this.currentDpr = this.maxDpr;
  }

  onViewportResize(width: number, height: number): boolean {
    const nextMax = computeSafeDpr(this.rawDeviceDpr, width, height);
    this.maxDpr = nextMax;
    if (this.currentDpr > nextMax) {
      this.currentDpr = nextMax;
      return true;
    }
    return false;
  }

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
      if (this.particleBudgetScale > 0.35) {
        this.particleBudgetScale = Math.max(0.35, this.particleBudgetScale - 0.15);
        this.cooldownFrames = 30;
        return false;
      }
      if (this.currentDpr > 0.9) {
        this.currentDpr = Math.max(0.9, Number((this.currentDpr - 0.15).toFixed(2)));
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
