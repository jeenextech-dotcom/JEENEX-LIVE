import * as THREE from 'three';

export interface SplashTextureSet {
  backdrop: THREE.CanvasTexture;
  floorGlow: THREE.CanvasTexture;
  pedestalFloorGlow: THREE.CanvasTexture;
  contactShadow: THREE.CanvasTexture;
  jeenexWordmark: THREE.CanvasTexture;
  liveBadgeLabel: THREE.CanvasTexture;
  instagramGradient: THREE.CanvasTexture;
  ledGrid: THREE.CanvasTexture;
  micMeshBump: THREE.CanvasTexture;
  cameraLiveScreen: THREE.CanvasTexture;
  glowSprite: THREE.CanvasTexture;
  dispose: () => void;
}

function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

function configureColorTexture(
  canvas: HTMLCanvasElement,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createBackdropTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(1024, 1536);

  // Deep velvety midnight navy-to-royal-blue gradient
  const base = ctx.createLinearGradient(0, 0, 0, c.height);
  base.addColorStop(0, '#01081c');
  base.addColorStop(0.28, '#021542');
  base.addColorStop(0.56, '#020e2e');
  base.addColorStop(0.78, '#03081c');
  base.addColorStop(1, '#01040e');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, c.width, c.height);

  // Vivid electric cyan top-left light bloom
  const cyanTop = ctx.createRadialGradient(200, 170, 20, 210, 210, 520);
  cyanTop.addColorStop(0, 'rgba(0, 148, 255, 0.58)');
  cyanTop.addColorStop(0.45, 'rgba(0, 72, 220, 0.28)');
  cyanTop.addColorStop(1, 'rgba(0, 16, 64, 0)');
  ctx.fillStyle = cyanTop;
  ctx.fillRect(0, 0, c.width, c.height);

  // Saturated magenta-purple aura behind Instagram
  const magRight = ctx.createRadialGradient(840, 420, 10, 840, 420, 390);
  magRight.addColorStop(0, 'rgba(220, 0, 170, 0.34)');
  magRight.addColorStop(0.55, 'rgba(98, 0, 180, 0.16)');
  magRight.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = magRight;
  ctx.fillRect(0, 0, c.width, c.height);

  // Rich warm amber-orange bloom behind top-right LED light
  const warmLed = ctx.createRadialGradient(930, 180, 10, 910, 190, 310);
  warmLed.addColorStop(0, 'rgba(255, 168, 20, 0.56)');
  warmLed.addColorStop(0.5, 'rgba(255, 82, 0, 0.24)');
  warmLed.addColorStop(1, 'rgba(255, 60, 0, 0)');
  ctx.fillStyle = warmLed;
  ctx.fillRect(0, 0, c.width, c.height);

  // Punchy volumetric vertical electric-blue spotlight cones behind pedestal
  const cones = [
    {x: 165, topW: 14, botW: 160, alpha: 0.34, color: '0, 140, 255'},
    {x: 340, topW: 18, botW: 155, alpha: 0.30, color: '0, 180, 255'},
    {x: 512, topW: 34, botW: 250, alpha: 0.40, color: '0, 155, 255'},
    {x: 685, topW: 16, botW: 155, alpha: 0.30, color: '40, 140, 255'},
    {x: 860, topW: 16, botW: 155, alpha: 0.32, color: '0, 130, 255'},
  ];
  for (const cone of cones) {
    const g = ctx.createLinearGradient(cone.x, 420, cone.x, 1180);
    g.addColorStop(0, `rgba(${cone.color}, 0)`);
    g.addColorStop(0.42, `rgba(${cone.color}, ${cone.alpha * 0.58})`);
    g.addColorStop(0.85, `rgba(${cone.color}, ${cone.alpha})`);
    g.addColorStop(1, `rgba(${cone.color}, 0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(cone.x - cone.topW / 2, 420);
    ctx.lineTo(cone.x + cone.topW / 2, 420);
    ctx.lineTo(cone.x + cone.botW / 2, 1180);
    ctx.lineTo(cone.x - cone.botW / 2, 1180);
    ctx.closePath();
    ctx.fill();
  }

  // Sweeping vivid electric-blue curved arcs across top-left studio wall
  ctx.save();
  ctx.lineCap = 'round';
  const arcs = [
    {y1: 240, cx: 140, cy: 110, x2: 520, y2: -30, w: 6, a: 0.95},
    {y1: 310, cx: 200, cy: 170, x2: 660, y2: -10, w: 3.5, a: 0.68},
    {y1: 390, cx: 240, cy: 250, x2: 760, y2: 10, w: 2.5, a: 0.44},
  ];
  for (const arc of arcs) {
    ctx.strokeStyle = `rgba(0, 175, 255, ${arc.a * 0.58})`;
    ctx.lineWidth = arc.w * 4.5;
    ctx.beginPath();
    ctx.moveTo(-40, arc.y1);
    ctx.quadraticCurveTo(arc.cx, arc.cy, arc.x2, arc.y2);
    ctx.stroke();

    ctx.strokeStyle = `rgba(110, 232, 255, ${arc.a})`;
    ctx.lineWidth = arc.w;
    ctx.beginPath();
    ctx.moveTo(-40, arc.y1);
    ctx.quadraticCurveTo(arc.cx, arc.cy, arc.x2, arc.y2);
    ctx.stroke();
  }
  ctx.restore();

  // Fiery orange-gold horizon glow right behind pedestal
  const horizonGlow = ctx.createRadialGradient(512, 980, 18, 512, 980, 480);
  horizonGlow.addColorStop(0, 'rgba(255, 110, 0, 0.72)');
  horizonGlow.addColorStop(0.38, 'rgba(235, 62, 0, 0.28)');
  horizonGlow.addColorStop(1, 'rgba(2, 6, 20, 0)');
  ctx.fillStyle = horizonGlow;
  ctx.fillRect(0, 0, c.width, c.height);

  return configureColorTexture(c, maxAnisotropy);
}

function createFloorGlowTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(1024, 1024);
  ctx.fillStyle = '#020614';
  ctx.fillRect(0, 0, c.width, c.height);

  // Rich fiery orange, electric blue & magenta studio floor reflections
  const baseGrad = ctx.createRadialGradient(512, 512, 36, 512, 512, 512);
  baseGrad.addColorStop(0, 'rgba(255, 96, 0, 0.78)');
  baseGrad.addColorStop(0.28, 'rgba(0, 140, 255, 0.42)');
  baseGrad.addColorStop(0.55, 'rgba(130, 0, 165, 0.22)');
  baseGrad.addColorStop(1, 'rgba(1, 4, 14, 0)');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, c.width, c.height);

  // Side reflections (left blue/orange, right orange/magenta)
  const leftPool = ctx.createRadialGradient(180, 560, 10, 180, 560, 250);
  leftPool.addColorStop(0, 'rgba(255, 95, 0, 0.46)');
  leftPool.addColorStop(0.5, 'rgba(0, 125, 255, 0.28)');
  leftPool.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = leftPool;
  ctx.fillRect(0, 0, c.width, c.height);

  const rightPool = ctx.createRadialGradient(840, 560, 10, 840, 560, 250);
  rightPool.addColorStop(0, 'rgba(255, 90, 0, 0.48)');
  rightPool.addColorStop(0.5, 'rgba(210, 0, 200, 0.28)');
  rightPool.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = rightPool;
  ctx.fillRect(0, 0, c.width, c.height);

  return configureColorTexture(c, maxAnisotropy);
}

function createPedestalFloorGlowTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 512);
  ctx.clearRect(0, 0, 512, 512);

  // Soft fiery amber-orange halo radiating outward from the pedestal base (no hard ring edges)
  const g = ctx.createRadialGradient(256, 256, 124, 256, 256, 252);
  g.addColorStop(0.0, 'rgba(255, 175, 45, 0.0)');
  g.addColorStop(0.18, 'rgba(255, 145, 25, 0.85)');
  g.addColorStop(0.36, 'rgba(255, 86, 0, 0.72)');
  g.addColorStop(0.64, 'rgba(220, 48, 0, 0.26)');
  g.addColorStop(0.88, 'rgba(0, 90, 220, 0.08)');
  g.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 512, 512);

  return configureColorTexture(c, maxAnisotropy);
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 256);
  const g = ctx.createRadialGradient(128, 128, 18, 128, 128, 124);
  g.addColorStop(0, 'rgba(0, 0, 0, 0.85)');
  g.addColorStop(0.55, 'rgba(0, 0, 0, 0.42)');
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function createJeenexWordmarkTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(1024, 256);
  ctx.clearRect(0, 0, c.width, c.height);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'italic 900 184px "Outfit", "Arial Black", "Helvetica Neue", sans-serif';

  // Extruded dark metallic 3D depth shadow layers
  for (let d = 14; d >= 1; d--) {
    ctx.fillStyle = d > 9 ? '#0b1630' : '#314266';
    ctx.fillText('JEENEX', c.width / 2 - d * 0.45, c.height / 2 + d * 0.95);
  }

  // Metallic silver-white chrome gradient face
  const grad = ctx.createLinearGradient(0, 42, 0, 210);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(0.32, '#f2f7ff');
  grad.addColorStop(0.52, '#c8d6ee');
  grad.addColorStop(0.68, '#ffffff');
  grad.addColorStop(1, '#b8c6de');

  ctx.lineWidth = 6;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.strokeText('JEENEX', c.width / 2, c.height / 2);

  ctx.fillStyle = grad;
  ctx.fillText('JEENEX', c.width / 2, c.height / 2);

  return configureColorTexture(c, maxAnisotropy);
}

function createLiveBadgeLabelTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(768, 224);
  ctx.clearRect(0, 0, c.width, c.height);

  // Subtle dark shadow under text
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'italic 900 158px "Outfit", "Arial Black", sans-serif';

  ctx.fillStyle = 'rgba(80, 0, 0, 0.55)';
  ctx.fillText('LIVE', 286, 120);

  ctx.fillStyle = '#ffffff';
  ctx.fillText('LIVE', 280, 114);

  // Crisp play triangle matching the reference right next to LIVE
  ctx.fillStyle = 'rgba(80, 0, 0, 0.5)';
  ctx.beginPath();
  ctx.moveTo(548, 56);
  ctx.lineTo(662, 118);
  ctx.lineTo(548, 180);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(542, 50);
  ctx.lineTo(656, 112);
  ctx.lineTo(542, 174);
  ctx.closePath();
  ctx.fill();

  return configureColorTexture(c, maxAnisotropy);
}

function createInstagramGradientTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 512);

  const diag = ctx.createLinearGradient(0, 512, 512, 0);
  diag.addColorStop(0, '#ffbe0b');
  diag.addColorStop(0.22, '#ff5400');
  diag.addColorStop(0.50, '#e60067');
  diag.addColorStop(0.78, '#9b00e8');
  diag.addColorStop(1, '#2d3be8');
  ctx.fillStyle = diag;
  ctx.fillRect(0, 0, 512, 512);

  // Tight vibrant warm golden-orange bottom-left hotspot
  const warm = ctx.createRadialGradient(96, 448, 12, 96, 448, 250);
  warm.addColorStop(0, 'rgba(255, 224, 56, 0.92)');
  warm.addColorStop(0.45, 'rgba(255, 88, 0, 0.56)');
  warm.addColorStop(1, 'rgba(255, 0, 80, 0)');
  ctx.fillStyle = warm;
  ctx.fillRect(0, 0, 512, 512);

  // Subtle crisp top gloss highlight (no chalky wash)
  const sheen = ctx.createLinearGradient(0, 0, 0, 175);
  sheen.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
  sheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, 512, 175);

  return configureColorTexture(c, maxAnisotropy);
}

function createLedGridTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 384);
  ctx.fillStyle = '#331600';
  ctx.fillRect(0, 0, c.width, c.height);

  const cols = 8;
  const rows = 6;
  const padX = 24;
  const padY = 20;
  const cellW = (c.width - padX * 2) / cols;
  const cellH = (c.height - padY * 2) / rows;

  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      const cx = padX + col * cellW + cellW / 2;
      const cy = padY + r * cellH + cellH / 2;
      const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, cellW * 0.44);
      g.addColorStop(0, '#fffce0');
      g.addColorStop(0.55, '#ffd055');
      g.addColorStop(0.88, '#ff8814');
      g.addColorStop(1, '#662400');
      ctx.fillStyle = g;
      ctx.fillRect(padX + col * cellW + 4, padY + r * cellH + 4, cellW - 8, cellH - 8);
    }
  }
  return configureColorTexture(c, maxAnisotropy);
}

function createMicMeshBumpTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = '#303030';
  ctx.fillRect(0, 0, 256, 256);

  ctx.strokeStyle = '#ececec';
  ctx.lineWidth = 3;
  const step = 16;
  for (let i = -256; i < 512; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 256, 256);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(i + 256, 0);
    ctx.lineTo(i, 256);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.needsUpdate = true;
  return tex;
}

function createCameraLiveScreenTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 320);

  // Dark glassy viewfinder screen
  const bg = ctx.createLinearGradient(0, 0, 0, 320);
  bg.addColorStop(0, '#141e38');
  bg.addColorStop(1, '#080e1f');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 320);

  // Glowing red LIVE pill
  const glow = ctx.createRadialGradient(256, 160, 20, 256, 160, 220);
  glow.addColorStop(0, 'rgba(255, 38, 38, 0.55)');
  glow.addColorStop(1, 'rgba(255, 0, 0, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 512, 320);

  ctx.fillStyle = '#eb1c1c';
  ctx.beginPath();
  ctx.roundRect(68, 78, 376, 164, 34);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '800 112px "Outfit", "Arial Black", sans-serif';
  ctx.fillText('LIVE', 256, 164);

  return configureColorTexture(c, maxAnisotropy);
}

function createGlowSpriteTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(128, 128);
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  g.addColorStop(0, 'rgba(255, 255, 255, 1)');
  g.addColorStop(0.22, 'rgba(255, 225, 180, 0.85)');
  g.addColorStop(0.55, 'rgba(255, 130, 30, 0.28)');
  g.addColorStop(1, 'rgba(255, 80, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createSplashTextures(maxAnisotropy: number): SplashTextureSet {
  const backdrop = createBackdropTexture(maxAnisotropy);
  const floorGlow = createFloorGlowTexture(maxAnisotropy);
  const pedestalFloorGlow = createPedestalFloorGlowTexture(maxAnisotropy);
  const contactShadow = createContactShadowTexture();
  const jeenexWordmark = createJeenexWordmarkTexture(maxAnisotropy);
  const liveBadgeLabel = createLiveBadgeLabelTexture(maxAnisotropy);
  const instagramGradient = createInstagramGradientTexture(maxAnisotropy);
  const ledGrid = createLedGridTexture(maxAnisotropy);
  const micMeshBump = createMicMeshBumpTexture();
  const cameraLiveScreen = createCameraLiveScreenTexture(maxAnisotropy);
  const glowSprite = createGlowSpriteTexture();

  const all = [
    backdrop,
    floorGlow,
    pedestalFloorGlow,
    contactShadow,
    jeenexWordmark,
    liveBadgeLabel,
    instagramGradient,
    ledGrid,
    micMeshBump,
    cameraLiveScreen,
    glowSprite,
  ];

  return {
    backdrop,
    floorGlow,
    pedestalFloorGlow,
    contactShadow,
    jeenexWordmark,
    liveBadgeLabel,
    instagramGradient,
    ledGrid,
    micMeshBump,
    cameraLiveScreen,
    glowSprite,
    dispose: () => {
      for (const tex of all) tex.dispose();
    },
  };
}
