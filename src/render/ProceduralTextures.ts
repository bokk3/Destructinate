import * as THREE from 'three';

export interface CityTextureSet {
  glassMap: THREE.CanvasTexture;
  wallMap: THREE.CanvasTexture;
  pillarMap: THREE.CanvasTexture;
  billboardMap: THREE.CanvasTexture;
  asphaltMap: THREE.CanvasTexture;
  paverMap: THREE.CanvasTexture;
  dispose(): void;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D | null] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')];
}

function createGlassTexture(anisotropy: number): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);
  if (ctx) {
    // Crisp metallic outer mullion frame around each 1.5m x 1.5m sub-cube
    ctx.fillStyle = '#243447';
    ctx.fillRect(0, 0, 256, 256);

    const cols = 2;
    const padX = 12;
    const padY = 14;
    const cellW = (256 - padX * (cols + 1)) / cols;
    const cellH = 256 - padY * 2;

    for (let c = 0; c < cols; c++) {
      const x = padX + c * (cellW + padX);
      const y = padY;

      const grad = ctx.createLinearGradient(x, y, x + cellW, y + cellH);
      const isWarmLit = c === 1;
      if (isWarmLit) {
        grad.addColorStop(0, '#fff7d6');
        grad.addColorStop(0.55, '#d8f3ff');
        grad.addColorStop(1, '#9bd8f5');
      } else {
        grad.addColorStop(0, '#eefaff');
        grad.addColorStop(0.5, '#bce8ff');
        grad.addColorStop(1, '#7cc2e8');
      }
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, cellW, cellH);

      // Diagonal specular reflection streak
      ctx.fillStyle = 'rgba(255, 255, 255, 0.36)';
      ctx.beginPath();
      ctx.moveTo(x + cellW * 0.16, y);
      ctx.lineTo(x + cellW * 0.48, y);
      ctx.lineTo(x + cellW * 0.12, y + cellH);
      ctx.lineTo(x, y + cellH);
      ctx.closePath();
      ctx.fill();

      // Subtle interior room band
      ctx.fillStyle = isWarmLit
        ? 'rgba(255, 214, 102, 0.30)'
        : 'rgba(15, 23, 42, 0.18)';
      ctx.fillRect(x + 5, y + cellH * 0.66, cellW - 10, cellH * 0.22);
    }

    // Horizontal spandrel trim top & bottom
    ctx.fillStyle = '#1b2838';
    ctx.fillRect(0, 0, 256, 10);
    ctx.fillRect(0, 246, 256, 10);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createWallTexture(anisotropy: number): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);
  if (ctx) {
    // Neutral bright architectural facade base (multiplied by vibrant instanceColor)
    ctx.fillStyle = '#f4f6f9';
    ctx.fillRect(0, 0, 256, 256);

    // Horizontal masonry/concrete coursing lines
    ctx.fillStyle = 'rgba(15, 23, 42, 0.08)';
    for (let y = 24; y < 256; y += 32) {
      ctx.fillRect(0, y, 256, 2);
    }

    // Subtle outer panel joint border for crisp 1.5m x 1.5m sub-cube definition
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.12)';
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, 250, 250);

    // Top & bottom architectural cornice bands
    ctx.fillStyle = '#dce3ee';
    ctx.fillRect(0, 0, 256, 16);
    ctx.fillRect(0, 240, 256, 16);

    // Single centered recessed architectural window (x=46..210, y=44..192)
    const wx = 46;
    const wy = 44;
    const winW = 164;
    const winH = 148;

    ctx.fillStyle = 'rgba(15, 23, 42, 0.54)';
    ctx.fillRect(wx - 7, wy - 7, winW + 14, winH + 16);

    const wGrad = ctx.createLinearGradient(wx, wy, wx + winW, wy + winH);
    wGrad.addColorStop(0, '#6ed4ff');
    wGrad.addColorStop(0.6, '#234469');
    wGrad.addColorStop(1, '#ffd166');
    ctx.fillStyle = wGrad;
    ctx.fillRect(wx, wy, winW, winH);

    // Crisp white window mullion cross
    ctx.fillStyle = 'rgba(248, 250, 252, 0.85)';
    ctx.fillRect(wx + winW * 0.5 - 3, wy, 6, winH);
    ctx.fillRect(wx, wy + winH * 0.46 - 3, winW, 6);

    // Stone window sill ledge
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(wx - 10, wy + winH + 4, winW + 20, 12);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createPillarTexture(anisotropy: number): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(128, 256);
  if (ctx) {
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, 128, 256);

    // Fluted vertical architectural ribs
    ctx.fillStyle = 'rgba(15, 23, 42, 0.12)';
    for (let x = 14; x < 128; x += 24) {
      ctx.fillRect(x, 12, 8, 232);
    }

    // Structural tie-beam bands
    ctx.fillStyle = 'rgba(15, 23, 42, 0.18)';
    ctx.fillRect(0, 0, 128, 12);
    ctx.fillRect(0, 124, 128, 6);
    ctx.fillRect(0, 244, 128, 12);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createBillboardTexture(anisotropy: number): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 128);
  if (ctx) {
    const bg = ctx.createLinearGradient(0, 0, 256, 128);
    bg.addColorStop(0, '#ffffff');
    bg.addColorStop(0.5, '#d9faff');
    bg.addColorStop(1, '#fff0b3');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 256, 128);

    // Bold cyber-arcade chevrons & graphic bars
    ctx.fillStyle = 'rgba(15, 23, 42, 0.24)';
    for (let y = 0; y < 128; y += 8) {
      ctx.fillRect(0, y, 256, 2);
    }

    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, 240, 112);

    // Bold geometric energy emblem
    ctx.fillStyle = 'rgba(15, 23, 42, 0.55)';
    ctx.fillRect(26, 36, 124, 22);
    ctx.fillRect(26, 68, 86, 16);

    ctx.beginPath();
    ctx.arc(198, 64, 28, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(198, 64, 16, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createAsphaltTexture(anisotropy: number): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);
  if (ctx) {
    ctx.fillStyle = '#1e283a';
    ctx.fillRect(0, 0, 256, 256);

    // Crisp deterministic aggregate speckles
    let seed = 1337;
    for (let i = 0; i < 1400; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const x = seed & 255;
      const y = (seed >>> 8) & 255;
      const light = (seed >>> 16) & 1;
      ctx.fillStyle = light ? 'rgba(148, 163, 184, 0.09)' : 'rgba(10, 15, 28, 0.16)';
      ctx.fillRect(x, y, 2, 2);
    }

    // Subtle tar seam lines
    ctx.strokeStyle = 'rgba(10, 14, 24, 0.28)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, 128);
    ctx.lineTo(256, 128);
    ctx.moveTo(128, 0);
    ctx.lineTo(128, 256);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(32, 32);
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createPaverTexture(anisotropy: number): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);
  if (ctx) {
    ctx.fillStyle = '#e6ecf5';
    ctx.fillRect(0, 0, 256, 256);

    // Sidewalk concrete paver grid
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.16)';
    ctx.lineWidth = 2;
    const step = 32;
    for (let i = 0; i <= 256; i += step) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 256);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(256, i);
      ctx.stroke();
    }

    // Curb border bevel highlight
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, 250, 250);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

export function createCityTextureSet(maxAnisotropy = 4): CityTextureSet {
  const anisotropy = Math.max(1, Math.min(8, maxAnisotropy));
  const glassMap = createGlassTexture(anisotropy);
  const wallMap = createWallTexture(anisotropy);
  const pillarMap = createPillarTexture(anisotropy);
  const billboardMap = createBillboardTexture(anisotropy);
  const asphaltMap = createAsphaltTexture(anisotropy);
  const paverMap = createPaverTexture(anisotropy);

  return {
    glassMap,
    wallMap,
    pillarMap,
    billboardMap,
    asphaltMap,
    paverMap,
    dispose() {
      glassMap.dispose();
      wallMap.dispose();
      pillarMap.dispose();
      billboardMap.dispose();
      asphaltMap.dispose();
      paverMap.dispose();
    },
  };
}
