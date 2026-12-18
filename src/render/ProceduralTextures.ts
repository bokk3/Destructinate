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
  const [canvas, ctx] = makeCanvas(512, 512);
  if (ctx) {
    // Crisp dark metallic mullion outer frame
    ctx.fillStyle = '#182434';
    ctx.fillRect(0, 0, 512, 512);

    const cols = 2;
    const padX = 22;
    const padY = 26;
    const cellW = (512 - padX * (cols + 1)) / cols;
    const cellH = 512 - padY * 2;

    for (let c = 0; c < cols; c++) {
      const x = padX + c * (cellW + padX);
      const y = padY;

      const grad = ctx.createLinearGradient(x, y, x + cellW, y + cellH);
      const isWarmLit = c === 1;
      if (isWarmLit) {
        grad.addColorStop(0, '#fff9e0');
        grad.addColorStop(0.55, '#dbf4ff');
        grad.addColorStop(1, '#9ad7f5');
      } else {
        grad.addColorStop(0, '#f2fbff');
        grad.addColorStop(0.5, '#bfe9ff');
        grad.addColorStop(1, '#78c0e8');
      }
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, cellW, cellH);

      // Sharp bright aluminum inner frame bevel
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 1, y + 1, cellW - 2, cellH - 2);

      // Sharp diagonal reflection band
      ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
      ctx.beginPath();
      ctx.moveTo(x + cellW * 0.16, y);
      ctx.lineTo(x + cellW * 0.46, y);
      ctx.lineTo(x + cellW * 0.12, y + cellH);
      ctx.lineTo(x, y + cellH);
      ctx.closePath();
      ctx.fill();

      // Crisp interior floor/ceiling band
      ctx.fillStyle = isWarmLit
        ? 'rgba(255, 214, 102, 0.34)'
        : 'rgba(15, 23, 42, 0.22)';
      ctx.fillRect(x + 8, y + cellH * 0.66, cellW - 16, cellH * 0.2);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.35)';
      ctx.fillRect(x + 4, y + cellH * 0.65, cellW - 8, 3);
    }

    // Crisp horizontal spandrel trim top & bottom
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, 512, 18);
    ctx.fillRect(0, 494, 512, 18);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.fillRect(0, 18, 512, 2);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createWallTexture(anisotropy: number): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512, 512);
  if (ctx) {
    // Crisp neutral bright architectural facade base
    ctx.fillStyle = '#f6f8fb';
    ctx.fillRect(0, 0, 512, 512);

    // Sharp horizontal masonry/concrete coursing lines
    ctx.fillStyle = 'rgba(15, 23, 42, 0.11)';
    for (let y = 48; y < 512; y += 64) {
      ctx.fillRect(0, y, 512, 2);
    }

    // Crisp 1.5m sub-cube bevel joint lines (bright top/left, dark bottom/right)
    ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
    ctx.fillRect(0, 0, 512, 4);
    ctx.fillRect(0, 0, 4, 512);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
    ctx.fillRect(0, 506, 512, 6);
    ctx.fillRect(506, 0, 6, 512);

    // Top & bottom architectural cornice bands
    ctx.fillStyle = '#d9e2ee';
    ctx.fillRect(4, 4, 504, 28);
    ctx.fillRect(4, 476, 504, 30);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
    ctx.fillRect(4, 32, 504, 2);
    ctx.fillRect(4, 474, 504, 2);

    // Single centered high-contrast recessed architectural window
    const wx = 92;
    const wy = 88;
    const winW = 328;
    const winH = 296;

    ctx.fillStyle = '#0f172a';
    ctx.fillRect(wx - 14, wy - 14, winW + 28, winH + 30);

    const wGrad = ctx.createLinearGradient(wx, wy, wx + winW, wy + winH);
    wGrad.addColorStop(0, '#78daff');
    wGrad.addColorStop(0.58, '#1e3c60');
    wGrad.addColorStop(1, '#ffd166');
    ctx.fillStyle = wGrad;
    ctx.fillRect(wx, wy, winW, winH);

    // Crisp white window mullion cross with 1px dark outline
    ctx.fillStyle = 'rgba(15, 23, 42, 0.75)';
    ctx.fillRect(wx + winW * 0.5 - 6, wy, 12, winH);
    ctx.fillRect(wx, wy + winH * 0.46 - 6, winW, 12);

    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(wx + winW * 0.5 - 4, wy, 8, winH);
    ctx.fillRect(wx, wy + winH * 0.46 - 4, winW, 8);

    // Stone window sill ledge + crisp drop shadow
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(wx - 18, wy + winH + 6, winW + 36, 22);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.32)';
    ctx.fillRect(wx - 18, wy + winH + 28, winW + 36, 7);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createPillarTexture(anisotropy: number): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 512);
  if (ctx) {
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, 256, 512);

    // Fluted vertical architectural ribs with crisp edge highlights
    for (let x = 28; x < 240; x += 48) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
      ctx.fillRect(x, 20, 16, 472);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.fillRect(x + 16, 20, 3, 472);
    }

    // Sharp structural tie-beam bands & outer edge bevel
    ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
    ctx.fillRect(0, 0, 256, 22);
    ctx.fillRect(0, 248, 256, 12);
    ctx.fillRect(0, 490, 256, 22);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.18)';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 252, 508);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createBillboardTexture(anisotropy: number): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512, 256);
  if (ctx) {
    const bg = ctx.createLinearGradient(0, 0, 512, 256);
    bg.addColorStop(0, '#ffffff');
    bg.addColorStop(0.5, '#d9faff');
    bg.addColorStop(1, '#fff0b3');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 512, 256);

    // Crisp cyber-arcade scanlines
    ctx.fillStyle = 'rgba(15, 23, 42, 0.24)';
    for (let y = 0; y < 256; y += 12) {
      ctx.fillRect(0, y, 512, 3);
    }

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 14;
    ctx.strokeRect(14, 14, 484, 228);

    // Bold high-contrast geometric energy emblem
    ctx.fillStyle = 'rgba(15, 23, 42, 0.68)';
    ctx.fillRect(52, 72, 248, 42);
    ctx.fillRect(52, 136, 172, 30);

    ctx.beginPath();
    ctx.arc(396, 128, 56, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(396, 128, 32, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createAsphaltTexture(anisotropy: number): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512, 512);
  if (ctx) {
    ctx.fillStyle = '#1c2638';
    ctx.fillRect(0, 0, 512, 512);

    // Crisp high-res aggregate micro-grain speckles
    let seed = 1337;
    for (let i = 0; i < 3600; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const x = seed & 511;
      const y = (seed >>> 9) & 511;
      const light = (seed >>> 18) & 1;
      const size = (seed >>> 19) & 1 ? 2 : 1;
      ctx.fillStyle = light ? 'rgba(148, 163, 184, 0.14)' : 'rgba(8, 12, 22, 0.24)';
      ctx.fillRect(x, y, size, size);
    }

    // Crisp tar seam lines
    ctx.strokeStyle = 'rgba(8, 12, 22, 0.34)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, 256);
    ctx.lineTo(512, 256);
    ctx.moveTo(256, 0);
    ctx.lineTo(256, 512);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(36, 36);
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createPaverTexture(anisotropy: number): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512, 512);
  if (ctx) {
    ctx.fillStyle = '#e8eef7';
    ctx.fillRect(0, 0, 512, 512);

    // Crisp 64px sidewalk concrete paver grid with sharp mortar & bevel highlights
    const step = 64;
    for (let y = 0; y < 512; y += step) {
      for (let x = 0; x < 512; x += step) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
        ctx.fillRect(x + 2, y + 2, step - 4, 2);
        ctx.fillRect(x + 2, y + 2, 2, step - 4);
      }
    }

    ctx.strokeStyle = 'rgba(15, 23, 42, 0.22)';
    ctx.lineWidth = 2;
    for (let i = 0; i <= 512; i += step) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 512);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(512, i);
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, 504, 504);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

export function createCityTextureSet(maxAnisotropy = 8): CityTextureSet {
  const anisotropy = Math.max(1, Math.min(16, maxAnisotropy));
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
