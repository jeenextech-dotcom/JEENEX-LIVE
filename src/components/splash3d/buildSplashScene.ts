import * as THREE from 'three';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {RectAreaLightUniformsLib} from 'three/addons/lights/RectAreaLightUniformsLib.js';
import {createSplashTextures} from './splashTextures';

export interface SplashSceneController {
  dispose: () => void;
}

// Pre-allocated scratch helpers (zero GC inside animation loop)
const _v0 = new THREE.Vector3();
const _dummy = new THREE.Object3D();

function detectSoftwareGl(): boolean {
  const probe = document.createElement('canvas');
  const gl = probe.getContext('webgl2') || probe.getContext('webgl');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param) ?? '');
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
}

function createRoundedRectShape(width: number, height: number, radius: number): THREE.Shape {
  const s = new THREE.Shape();
  const hw = width / 2;
  const hh = height / 2;
  const r = Math.min(radius, hw, hh);
  s.moveTo(-hw + r, -hh);
  s.lineTo(hw - r, -hh);
  s.quadraticCurveTo(hw, -hh, hw, -hh + r);
  s.lineTo(hw, hh - r);
  s.quadraticCurveTo(hw, hh, hw - r, hh);
  s.lineTo(-hw + r, hh);
  s.quadraticCurveTo(-hw, hh, -hw, hh - r);
  s.lineTo(-hw, -hh + r);
  s.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  return s;
}

function createRoundedRectFrameShape(
  outerW: number,
  outerH: number,
  outerR: number,
  thickness: number
): THREE.Shape {
  const outer = createRoundedRectShape(outerW, outerH, outerR);
  const innerW = outerW - thickness * 2;
  const innerH = outerH - thickness * 2;
  const innerR = Math.max(0.04, outerR - thickness);
  const hw = innerW / 2;
  const hh = innerH / 2;

  const hole = new THREE.Path();
  hole.moveTo(-hw + innerR, -hh);
  hole.lineTo(hw - innerR, -hh);
  hole.quadraticCurveTo(hw, -hh, hw, -hh + innerR);
  hole.lineTo(hw, hh - innerR);
  hole.quadraticCurveTo(hw, hh, hw - innerR, hh);
  hole.lineTo(-hw + innerR, hh);
  hole.quadraticCurveTo(-hw, hh, -hw, hh - innerR);
  hole.lineTo(-hw, -hh + innerR);
  hole.quadraticCurveTo(-hw, -hh, -hw + innerR, -hh);
  outer.holes.push(hole);
  return outer;
}

function normalizeFrontUVs(
  geometry: THREE.BufferGeometry,
  w: number,
  h: number,
  uvMin = 0,
  uvMax = 1
): void {
  const pos = geometry.attributes.position;
  const uv = geometry.attributes.uv;
  if (!pos || !uv) return;
  const span = uvMax - uvMin;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    uv.setXY(i, uvMin + (x / w + 0.5) * span, uvMin + (y / h + 0.5) * span);
  }
  uv.needsUpdate = true;
}

function createPlayTriangleShape(size: number): THREE.Shape {
  const s = new THREE.Shape();
  s.moveTo(-size * 0.44, size * 0.58);
  s.lineTo(size * 0.62, 0);
  s.lineTo(-size * 0.44, -size * 0.58);
  s.closePath();
  return s;
}

function createFacebookFShape(): THREE.Shape {
  // Crisp sculpted Facebook 'f' silhouette centered roughly around (0, 0)
  const s = new THREE.Shape();
  s.moveTo(-0.08, -0.44);
  s.lineTo(0.08, -0.44);
  s.lineTo(0.08, 0.0);
  s.lineTo(0.24, 0.0);
  s.lineTo(0.27, 0.14);
  s.lineTo(0.08, 0.14);
  s.lineTo(0.08, 0.25);
  s.quadraticCurveTo(0.08, 0.32, 0.16, 0.32);
  s.lineTo(0.27, 0.32);
  s.lineTo(0.27, 0.45);
  s.lineTo(0.11, 0.45);
  s.quadraticCurveTo(-0.08, 0.45, -0.08, 0.25);
  s.lineTo(-0.08, 0.14);
  s.lineTo(-0.22, 0.14);
  s.lineTo(-0.22, 0.0);
  s.lineTo(-0.08, 0.0);
  s.closePath();
  return s;
}

function buildEnergyStreamMaterial(
  colorA: number,
  colorB: number,
  speed: number,
  opacity: number
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: {value: 0},
      uColorA: {value: new THREE.Color(colorA)},
      uColorB: {value: new THREE.Color(colorB)},
      uSpeed: {value: speed},
      uOpacity: {value: opacity},
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormal = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uColorA;
      uniform vec3 uColorB;
      uniform float uSpeed;
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        float ndv = clamp(abs(dot(vNormal, vViewDir)), 0.0, 1.0);
        float fresnel = pow(max(0.0001, 1.0 - ndv), 1.6);
        float core = pow(max(0.0001, ndv), 1.3);
        float wave1 = 0.55 + 0.45 * sin((vUv.x * 12.0 - uTime * uSpeed) * 6.28318);
        float wave2 = 0.65 + 0.35 * sin((vUv.x * 5.0 - uTime * uSpeed * 1.45) * 6.28318);
        float endFade = smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.90, vUv.x);
        vec3 col = mix(uColorA, uColorB, clamp(vUv.x * 0.7 + core * 0.35, 0.0, 1.0));
        col += vec3(1.0, 0.96, 0.88) * core * wave1 * 0.48;
        float alpha = (core * 0.95 + fresnel * 0.50) * (0.72 + 0.28 * wave2) * endFade * uOpacity;
        gl_FragColor = vec4(col * 1.15, clamp(alpha, 0.0, 1.0));
      }
    `,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
  });
}

function buildRingGlowMaterial(colorHex: number, speed: number, segments: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: {value: 0},
      uColor: {value: new THREE.Color(colorHex)},
      uSpeed: {value: speed},
      uSegments: {value: segments},
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uColor;
      uniform float uSpeed;
      uniform float uSegments;
      varying vec2 vUv;
      void main() {
        float a = fract(vUv.x * uSegments - uTime * uSpeed);
        float pulse = smoothstep(0.0, 0.2, a) * smoothstep(1.0, 0.5, a);
        float brightness = 0.62 + 0.68 * pulse;
        vec3 col = mix(uColor, vec3(1.0), pulse * 0.26);
        gl_FragColor = vec4(col * brightness, 0.88 + 0.12 * pulse);
      }
    `,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    blending: THREE.AdditiveBlending,
  });
}

export function buildSplashScene(
  container: HTMLElement,
  onContextLost?: () => void
): SplashSceneController {
  let disposed = false;
  const isSoftwareGl = detectSoftwareGl();
  const reducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const renderer = new THREE.WebGLRenderer({
    antialias: !isSoftwareGl,
    alpha: false,
    powerPreference: 'high-performance',
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = !isSoftwareGl;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  renderer.domElement.style.touchAction = 'pan-y';
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#010617');
  scene.fog = new THREE.FogExp2('#010617', 0.032);

  // Studio environment reflections built from RoomEnvironment, re-lit into Deep Navy,
  // Electric Blue, and Warm Metallic Gold so metals never wash out to flat white/beige.
  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  const roomEnv = new RoomEnvironment();
  let envLightIdx = 0;
  const envPalette = [
    {hex: 0x00aaff, intensity: 11.0}, // -x right: electric blue rim
    {hex: 0x0077ff, intensity: 10.0}, // -x left: deep electric blue
    {hex: 0xff7b00, intensity: 11.5}, // +x: vivid warm orange-gold
    {hex: 0xffcc70, intensity: 4.2},  // +z: crisp warm front key gleam
    {hex: 0x1c66ff, intensity: 8.0},  // -z: royal blue backlight
    {hex: 0x62ccff, intensity: 8.5},  // +y: overhead cool cyan softbox
  ];
  roomEnv.traverse((obj) => {
    if ((obj as THREE.PointLight).isPointLight) {
      const pl = obj as THREE.PointLight;
      pl.color.setHex(0x286bff);
      pl.intensity = 90;
    } else if ((obj as THREE.InstancedMesh).isInstancedMesh) {
      const mat = (obj as THREE.InstancedMesh).material as THREE.MeshStandardMaterial;
      mat.color.setHex(0x03091f);
      mat.roughness = 0.75;
    } else if ((obj as THREE.Mesh).isMesh) {
      const m = (obj as THREE.Mesh).material as THREE.MeshStandardMaterial | THREE.MeshLambertMaterial;
      if (m && 'emissive' in m && m.emissiveIntensity > 1) {
        const p = envPalette[envLightIdx % envPalette.length];
        m.emissive.setHex(p.hex);
        m.emissiveIntensity = p.intensity;
        envLightIdx += 1;
      } else if (m && 'color' in m) {
        m.color.setHex(0x051236);
      }
    }
  });
  const envTarget = pmremGenerator.fromScene(roomEnv, 0.04);
  roomEnv.dispose();
  scene.environment = envTarget.texture;
  scene.environmentIntensity = 0.92;
  pmremGenerator.dispose();

  const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();
  const textures = createSplashTextures(maxAnisotropy);

  const camera = new THREE.PerspectiveCamera(40, 9 / 16, 0.1, 60);
  camera.position.set(0, 0.45, 9.6);
  camera.lookAt(0, -0.35, 0);

  // Track resources that need explicit disposal
  const streamMaterials: THREE.ShaderMaterial[] = [];
  const ringMaterials: THREE.ShaderMaterial[] = [];

  // =========================================================================
  // 1. LIGHTING RIG (Warm LED Key + Cool Cyan Fill + Pedestal Neon Bounce)
  // =========================================================================
  const hemiLight = new THREE.HemisphereLight(0x1860e0, 0x180802, 0.24);
  hemiLight.position.set(0, 8, 2);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xffe4b5, 1.55);
  keyLight.position.set(4.5, 5.2, 5.5);
  if (!isSoftwareGl) {
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 18;
    keyLight.shadow.camera.left = -4.5;
    keyLight.shadow.camera.right = 4.5;
    keyLight.shadow.camera.top = 4.5;
    keyLight.shadow.camera.bottom = -4.5;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
  }
  scene.add(keyLight);

  const leftCyanRim = new THREE.PointLight(0x0099ff, 4.2, 12, 2.0);
  leftCyanRim.position.set(-3.8, 1.6, 2.4);
  scene.add(leftCyanRim);

  const rightWarmKey = new THREE.PointLight(0xff8000, 4.8, 12, 2.0);
  rightWarmKey.position.set(3.2, 3.4, 2.6);
  scene.add(rightWarmKey);

  const pedestalOrangeBounce = new THREE.PointLight(0xff5500, 5.5, 8, 2.0);
  pedestalOrangeBounce.position.set(0, -1.28, 1.65);
  scene.add(pedestalOrangeBounce);

  const centerBlueGlow = new THREE.PointLight(0x0088ff, 3.8, 8, 2.0);
  centerBlueGlow.position.set(0, 1.0, 1.2);
  scene.add(centerBlueGlow);

  const rightMagentaGlow = new THREE.PointLight(0xd900a8, 3.0, 7, 2.0);
  rightMagentaGlow.position.set(1.9, 1.4, 1.4);
  scene.add(rightMagentaGlow);

  if (!isSoftwareGl) {
    RectAreaLightUniformsLib.init();
    const softboxTop = new THREE.RectAreaLight(0xffd28a, 1.15, 3.6, 1.8);
    softboxTop.position.set(1.6, 3.2, 4.6);
    softboxTop.lookAt(0, 0, 0);
    scene.add(softboxTop);

    const softboxLeft = new THREE.RectAreaLight(0x0099ff, 0.95, 2.2, 4.0);
    softboxLeft.position.set(-4.0, 0.8, 3.0);
    softboxLeft.lookAt(0, 0, 0);
    scene.add(softboxLeft);
  }

  // =========================================================================
  // 2. STUDIO BACKDROP & REFLECTIVE FLOOR
  // =========================================================================
  const backdropMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(15, 22),
    new THREE.MeshBasicMaterial({
      map: textures.backdrop,
      fog: false,
      depthWrite: false,
      toneMapped: false,
    })
  );
  backdropMesh.position.set(0, 0.35, -4.8);
  scene.add(backdropMesh);

  // Subtle curved neon blue ribbons high in top-left studio background
  const bgArcCurve1 = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-4.2, 2.6, -3.5),
    new THREE.Vector3(-2.1, 3.5, -3.6),
    new THREE.Vector3(0.4, 4.0, -3.8),
  ]);
  const bgArcMat1 = buildRingGlowMaterial(0x00b4ff, 0.14, 1.0);
  ringMaterials.push(bgArcMat1);
  const bgArcMesh1 = new THREE.Mesh(
    new THREE.TubeGeometry(bgArcCurve1, 36, 0.035, 8, false),
    bgArcMat1
  );
  scene.add(bgArcMesh1);

  const floorY = -1.78;
  const floorMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(16, 14),
    new THREE.MeshPhysicalMaterial({
      map: textures.floorGlow,
      color: 0x050c24,
      metalness: 0.55,
      roughness: 0.14,
      clearcoat: 1.0,
      clearcoatRoughness: 0.12,
      envMapIntensity: 0.55,
    })
  );
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.position.set(0, floorY, 0);
  floorMesh.receiveShadow = true;
  scene.add(floorMesh);

  // Ground contact shadow beneath pedestal
  const contactShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(4.6, 4.6),
    new THREE.MeshBasicMaterial({
      map: textures.contactShadow,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    })
  );
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.set(0, floorY + 0.008, 0);
  scene.add(contactShadow);

  // Root group for gentle interactive tilt/parallax
  const heroRoot = new THREE.Group();
  scene.add(heroRoot);

  // =========================================================================
  // 3. COMPOSITE 3D ROTATING PLATFORM / PEDESTAL (Multi-tier Metallic + Neon)
  // =========================================================================
  const pedestalGroup = new THREE.Group();
  pedestalGroup.position.set(0, floorY, 0);
  heroRoot.add(pedestalGroup);

  // Lathe stepped metallic dais silhouette (seated flush at local y = 0)
  const lathePts = [
    new THREE.Vector2(0.0, 0.0),
    new THREE.Vector2(1.94, 0.0),
    new THREE.Vector2(1.94, 0.08),
    new THREE.Vector2(1.86, 0.13),
    new THREE.Vector2(1.86, 0.30),
    new THREE.Vector2(1.74, 0.36),
    new THREE.Vector2(1.62, 0.38),
    new THREE.Vector2(1.48, 0.44),
    new THREE.Vector2(0.0, 0.44),
  ];
  const pedestalBodyMat = new THREE.MeshPhysicalMaterial({
    color: 0x1b2748,
    metalness: 0.94,
    roughness: 0.17,
    clearcoat: 0.9,
    clearcoatRoughness: 0.12,
    envMapIntensity: 1.2,
  });
  const pedestalBody = new THREE.Mesh(new THREE.LatheGeometry(lathePts, 64), pedestalBodyMat);
  pedestalBody.castShadow = true;
  pedestalBody.receiveShadow = true;
  pedestalGroup.add(pedestalBody);

  // Brushed chrome upper bevel collar
  const chromeCollar = new THREE.Mesh(
    new THREE.TorusGeometry(1.72, 0.04, 16, 64),
    new THREE.MeshPhysicalMaterial({
      color: 0x9ec0f5,
      metalness: 0.96,
      roughness: 0.13,
      envMapIntensity: 1.4,
    })
  );
  chromeCollar.rotation.x = Math.PI / 2;
  chromeCollar.position.y = 0.36;
  pedestalGroup.add(chromeCollar);

  // Glossy dark sapphire top deck plate
  const topDeck = new THREE.Mesh(
    new THREE.CylinderGeometry(1.46, 1.48, 0.03, 64),
    new THREE.MeshPhysicalMaterial({
      color: 0x02081e,
      metalness: 0.42,
      roughness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      envMapIntensity: 1.0,
    })
  );
  topDeck.position.y = 0.445;
  topDeck.receiveShadow = true;
  pedestalGroup.add(topDeck);

  // Rotating neon rings assembly
  const rotatingRingsGroup = new THREE.Group();
  pedestalGroup.add(rotatingRingsGroup);

  // Concentric Electric Blue Neon Rings (stepped rim + upper deck)
  const blueRingSpecs = [
    {r: 1.79, tube: 0.022, y: 0.342, seg: 3.0, speed: -0.22, hex: 0x0066ff},
    {r: 1.62, tube: 0.030, y: 0.388, seg: 2.0, speed: 0.34, hex: 0x0095ff},
    {r: 1.38, tube: 0.026, y: 0.466, seg: 3.0, speed: -0.28, hex: 0x00bfff},
    {r: 1.12, tube: 0.022, y: 0.468, seg: 2.0, speed: 0.42, hex: 0x33e6ff},
  ];
  for (const spec of blueRingSpecs) {
    const solidRing = new THREE.Mesh(
      new THREE.TorusGeometry(spec.r, spec.tube, 14, 72),
      new THREE.MeshStandardMaterial({
        color: spec.hex,
        emissive: spec.hex,
        emissiveIntensity: 1.75,
        roughness: 0.18,
        metalness: 0.1,
        toneMapped: false,
      })
    );
    solidRing.rotation.x = Math.PI / 2;
    solidRing.position.y = spec.y;
    rotatingRingsGroup.add(solidRing);

    const pulseMat = buildRingGlowMaterial(spec.hex, spec.speed, spec.seg);
    ringMaterials.push(pulseMat);
    const pulseHalo = new THREE.Mesh(
      new THREE.TorusGeometry(spec.r, spec.tube * 2.25, 12, 72),
      pulseMat
    );
    pulseHalo.rotation.x = Math.PI / 2;
    pulseHalo.position.y = spec.y + 0.004;
    rotatingRingsGroup.add(pulseHalo);
  }

  // Vivid Glowing Orange-Gold Lower Rim Ring (floor perimeter)
  const orangeSkirtRing = new THREE.Mesh(
    new THREE.TorusGeometry(1.94, 0.036, 16, 72),
    new THREE.MeshStandardMaterial({
      color: 0xff6a00,
      emissive: 0xff4800,
      emissiveIntensity: 1.85,
      roughness: 0.2,
      toneMapped: false,
    })
  );
  orangeSkirtRing.rotation.x = Math.PI / 2;
  orangeSkirtRing.position.y = 0.055;
  rotatingRingsGroup.add(orangeSkirtRing);

  const orangePulseMat = buildRingGlowMaterial(0xff5e00, 0.24, 3.0);
  ringMaterials.push(orangePulseMat);
  const orangeHalo = new THREE.Mesh(
    new THREE.TorusGeometry(1.96, 0.088, 12, 72),
    orangePulseMat
  );
  orangeHalo.rotation.x = Math.PI / 2;
  orangeHalo.position.y = 0.045;
  rotatingRingsGroup.add(orangeHalo);

  // Subtle metallic/neon rotating notch segments around dais wall (clearly shows 3D spin)
  const notchGeo = new THREE.BoxGeometry(0.16, 0.035, 0.04);
  const notchMat = new THREE.MeshStandardMaterial({
    color: 0xff8000,
    emissive: 0xff4800,
    emissiveIntensity: 1.65,
    roughness: 0.22,
    metalness: 0.5,
    toneMapped: false,
  });
  const notchCount = 24;
  const notchInst = new THREE.InstancedMesh(notchGeo, notchMat, notchCount);
  for (let i = 0; i < notchCount; i++) {
    const angle = (i / notchCount) * Math.PI * 2;
    const rad = 1.875;
    _dummy.position.set(Math.cos(angle) * rad, 0.22, Math.sin(angle) * rad);
    _dummy.rotation.set(0, -angle + Math.PI / 2, 0);
    _dummy.scale.set(i % 2 === 0 ? 1.15 : 0.72, 1, 1);
    _dummy.updateMatrix();
    notchInst.setMatrixAt(i, _dummy.matrix);
  }
  notchInst.instanceMatrix.needsUpdate = true;
  notchInst.computeBoundingSphere();
  rotatingRingsGroup.add(notchInst);

  // Soft radial fiery orange bounce pool on the studio floor right around the base (zero hard ring edges)
  const floorHaloDisc = new THREE.Mesh(
    new THREE.PlaneGeometry(5.6, 5.6),
    new THREE.MeshBasicMaterial({
      map: textures.pedestalFloorGlow,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    })
  );
  floorHaloDisc.rotation.x = -Math.PI / 2;
  floorHaloDisc.position.y = 0.014;
  pedestalGroup.add(floorHaloDisc);

  // =========================================================================
  // 4. CENTRAL 3D METALLIC / GLASS JEENEX LIVE LOGO BADGE
  // =========================================================================
  const logoGroup = new THREE.Group();
  const logoBaseY = floorY + 0.46 + 0.92; // seated snugly right above top deck
  logoGroup.position.set(0, logoBaseY, 0.14);
  heroRoot.add(logoGroup);

  const logoW = 1.84;
  const logoH = 1.84;
  const logoR = 0.42;

  // Outer brushed gold/copper beveled metallic body shell
  const logoShellShape = createRoundedRectShape(logoW, logoH, logoR);
  const logoShellGeo = new THREE.ExtrudeGeometry(logoShellShape, {
    depth: 0.34,
    bevelEnabled: true,
    bevelThickness: 0.12,
    bevelSize: 0.09,
    bevelSegments: 5,
    curveSegments: 24,
  });
  logoShellGeo.center();
  const logoGoldMat = new THREE.MeshPhysicalMaterial({
    color: 0xffb326,
    metalness: 0.96,
    roughness: 0.16,
    clearcoat: 1.0,
    clearcoatRoughness: 0.09,
    emissive: 0x4d1800,
    emissiveIntensity: 0.38,
    envMapIntensity: 1.25,
  });
  const logoShell = new THREE.Mesh(logoShellGeo, logoGoldMat);
  logoShell.castShadow = true;
  logoShell.receiveShadow = true;
  logoGroup.add(logoShell);

  // Glowing neon orange-gold perimeter bezel ring
  const logoEdgeMat = new THREE.MeshStandardMaterial({
    color: 0xff8c14,
    emissive: 0xff5200,
    emissiveIntensity: 1.8,
    roughness: 0.18,
    metalness: 0.3,
    toneMapped: false,
  });
  const logoEdgeGeo = new THREE.ExtrudeGeometry(
    createRoundedRectFrameShape(logoW + 0.11, logoH + 0.11, logoR + 0.05, 0.055),
    {
      depth: 0.06,
      bevelEnabled: true,
      bevelThickness: 0.025,
      bevelSize: 0.02,
      bevelSegments: 3,
      curveSegments: 24,
    }
  );
  logoEdgeGeo.center();
  const logoFrontEdge = new THREE.Mesh(logoEdgeGeo, logoEdgeMat);
  logoFrontEdge.position.z = 0.24;
  logoGroup.add(logoFrontEdge);

  const logoBackEdge = new THREE.Mesh(logoEdgeGeo, logoEdgeMat);
  logoBackEdge.position.z = -0.24;
  logoGroup.add(logoBackEdge);

  // Recessed Dark Navy Glossy Optical Glass Faceplate (front + back)
  const faceGeo = new THREE.ExtrudeGeometry(
    createRoundedRectShape(logoW - 0.14, logoH - 0.14, logoR - 0.06),
    {
      depth: 0.08,
      bevelEnabled: true,
      bevelThickness: 0.03,
      bevelSize: 0.03,
      bevelSegments: 3,
      curveSegments: 24,
    }
  );
  faceGeo.center();
  const glassFaceMat = new THREE.MeshPhysicalMaterial({
    color: 0x020820,
    metalness: 0.18,
    roughness: 0.06,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    reflectivity: 1.0,
    envMapIntensity: 1.1,
  });
  const frontGlass = new THREE.Mesh(faceGeo, glassFaceMat);
  frontGlass.position.z = 0.245;
  logoGroup.add(frontGlass);

  const backGlass = new THREE.Mesh(faceGeo, glassFaceMat);
  backGlass.position.z = -0.245;
  logoGroup.add(backGlass);

  // Front Relief Emblem Assembly (sits proud of the dark navy glass face)
  const reliefZ = 0.325;

  // Exact Original JEENEX "J" Logo Emblem loaded directly from existing project asset (/jeenex-logo.png)
  let jeenexLogoTexture: THREE.Texture | null = null;
  const jEmblemSize = 0.86;
  const jEmblemRadius = 0.21;
  const jEmblemY = 0.34;

  // Beveled metallic gold cradle frame behind the original "J" logo tile
  const jFrameGeo = new THREE.ExtrudeGeometry(
    createRoundedRectShape(jEmblemSize + 0.055, jEmblemSize + 0.055, jEmblemRadius + 0.02),
    {
      depth: 0.04,
      bevelEnabled: true,
      bevelThickness: 0.015,
      bevelSize: 0.012,
      bevelSegments: 3,
      curveSegments: 24,
    }
  );
  jFrameGeo.center();
  const jFrameFront = new THREE.Mesh(jFrameGeo, logoGoldMat);
  jFrameFront.position.set(0, jEmblemY, reliefZ + 0.008);
  logoGroup.add(jFrameFront);

  // Subtle crisp warm-orange glowing halo ring behind the "J" logo tile
  const jRimGeo = new THREE.ExtrudeGeometry(
    createRoundedRectFrameShape(jEmblemSize + 0.09, jEmblemSize + 0.09, jEmblemRadius + 0.035, 0.028),
    {depth: 0.025, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.006, bevelSegments: 2}
  );
  jRimGeo.center();
  const jRimFront = new THREE.Mesh(jRimGeo, logoEdgeMat);
  jRimFront.position.set(0, jEmblemY, reliefZ + 0.01);
  logoGroup.add(jRimFront);

  // Exact original "J" logo rounded-square face (UV-cropped 4% inward to clip canvas corner shadow)
  const jFaceGeo = new THREE.ShapeGeometry(
    createRoundedRectShape(jEmblemSize, jEmblemSize, jEmblemRadius),
    24
  );
  normalizeFrontUVs(jFaceGeo, jEmblemSize, jEmblemSize, 0.036, 0.964);
  const jFaceMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const jFaceFront = new THREE.Mesh(jFaceGeo, jFaceMat);
  jFaceFront.position.set(0, jEmblemY, reliefZ + 0.046);
  jFaceFront.visible = false;
  logoGroup.add(jFaceFront);

  // Mirror emblem on the rear glass face so gentle 3D sway reads finished from all angles
  const jFaceBack = new THREE.Mesh(jFaceGeo, jFaceMat);
  jFaceBack.position.set(0, jEmblemY, -(reliefZ + 0.046));
  jFaceBack.rotation.y = Math.PI;
  jFaceBack.visible = false;
  logoGroup.add(jFaceBack);

  const textureLoader = new THREE.TextureLoader();
  textureLoader.load(
    '/jeenex-logo.png',
    (tex) => {
      if (disposed) {
        tex.dispose();
        return;
      }
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = maxAnisotropy;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      jeenexLogoTexture = tex;
      jFaceMat.map = tex;
      jFaceMat.needsUpdate = true;
      jFaceFront.visible = true;
      jFaceBack.visible = true;
      if (reducedMotion && !disposed) {
        renderer.render(scene, camera);
      }
    },
    undefined,
    () => {
      // Keep badge clean with navy glass + wordmark if logo image fails to load
    }
  );

  // Keep whiteGlossMat for the 3D YouTube, Facebook, and Instagram emblem reliefs
  const whiteGlossMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    metalness: 0.08,
    roughness: 0.14,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    emissive: 0xffffff,
    emissiveIntensity: 0.12,
  });

  // Raised Metallic "JEENEX" Wordmark Plate
  const wordmarkPlate = new THREE.Mesh(
    new THREE.PlaneGeometry(1.48, 0.36),
    new THREE.MeshBasicMaterial({
      map: textures.jeenexWordmark,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    })
  );
  wordmarkPlate.position.set(0, -0.26, reliefZ + 0.032);
  logoGroup.add(wordmarkPlate);

  // Raised 3D Red "LIVE ▸" Rounded Pill Badge
  const livePillGeo = new THREE.ExtrudeGeometry(createRoundedRectShape(1.08, 0.30, 0.085), {
    depth: 0.06,
    bevelEnabled: true,
    bevelThickness: 0.02,
    bevelSize: 0.015,
    bevelSegments: 3,
    curveSegments: 16,
  });
  livePillGeo.center();
  const livePill = new THREE.Mesh(
    livePillGeo,
    new THREE.MeshPhysicalMaterial({
      color: 0xd90000,
      emissive: 0x7a0000,
      emissiveIntensity: 0.62,
      metalness: 0.14,
      roughness: 0.12,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
    })
  );
  livePill.position.set(0, -0.60, reliefZ + 0.01);
  logoGroup.add(livePill);

  const liveLabelPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(0.98, 0.27),
    new THREE.MeshBasicMaterial({
      map: textures.liveBadgeLabel,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    })
  );
  liveLabelPlane.position.set(0, -0.60, reliefZ + 0.066);
  logoGroup.add(liveLabelPlane);

  // Subtle top glossy diagonal sheen sweeping across dark glass front face
  const sheenShaderMat = new THREE.ShaderMaterial({
    uniforms: {uTime: {value: 0}},
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        float diag = vUv.x * 0.78 + vUv.y * 0.62;
        float sweepPos = fract(uTime * 0.18) * 2.2 - 0.6;
        float band = smoothstep(0.16, 0.0, abs(diag - sweepPos));
        gl_FragColor = vec4(vec3(0.75, 0.90, 1.0), band * 0.10);
      }
    `,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    blending: THREE.AdditiveBlending,
  });
  streamMaterials.push(sheenShaderMat);
  const glassSheen = new THREE.Mesh(new THREE.PlaneGeometry(1.68, 1.68), sheenShaderMat);
  glassSheen.position.z = reliefZ + 0.08;
  logoGroup.add(glassSheen);

  // Soft warm glow sprite halo behind central logo
  const logoBackHalo = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: textures.glowSprite,
      color: 0xff6200,
      transparent: true,
      opacity: 0.50,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    })
  );
  logoBackHalo.scale.set(3.9, 3.9, 1);
  logoBackHalo.position.set(0, logoBaseY, -0.35);
  heroRoot.add(logoBackHalo);

  // =========================================================================
  // 5. THREE FLOATING 3D SOCIAL PLATFORM ICONS (YouTube, Facebook, Instagram)
  // =========================================================================
  function buildBeveledTile(
    size: number,
    radius: number,
    depth: number,
    outerFrameMat: THREE.Material,
    innerFaceMat: THREE.Material
  ): THREE.Group {
    const g = new THREE.Group();

    const frameGeo = new THREE.ExtrudeGeometry(
      createRoundedRectShape(size, size, radius),
      {
        depth,
        bevelEnabled: true,
        bevelThickness: 0.10,
        bevelSize: 0.08,
        bevelSegments: 4,
        curveSegments: 22,
      }
    );
    frameGeo.center();
    const frameMesh = new THREE.Mesh(frameGeo, outerFrameMat);
    frameMesh.castShadow = true;
    g.add(frameMesh);

    const innerGeo = new THREE.ExtrudeGeometry(
      createRoundedRectShape(size - 0.10, size - 0.10, radius - 0.04),
      {
        depth: depth * 0.55,
        bevelEnabled: true,
        bevelThickness: 0.04,
        bevelSize: 0.03,
        bevelSegments: 3,
        curveSegments: 22,
      }
    );
    innerGeo.center();
    normalizeFrontUVs(innerGeo, size - 0.04, size - 0.04);
    const innerMesh = new THREE.Mesh(innerGeo, innerFaceMat);
    innerMesh.position.z = depth * 0.34;
    g.add(innerMesh);

    return g;
  }

  // --- Left: 3D YouTube Icon ---
  const ytGroup = buildBeveledTile(
    0.98,
    0.26,
    0.26,
    new THREE.MeshPhysicalMaterial({
      color: 0xff8000,
      emissive: 0x8c1e00,
      emissiveIntensity: 0.68,
      metalness: 0.92,
      roughness: 0.15,
      clearcoat: 1.0,
      envMapIntensity: 1.25,
    }),
    new THREE.MeshPhysicalMaterial({
      color: 0xb80000,
      emissive: 0x4d0000,
      emissiveIntensity: 0.42,
      metalness: 0.14,
      roughness: 0.11,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      envMapIntensity: 0.6,
    })
  );
  // Inner raised red rounded YouTube screen pill
  const ytPillGeo = new THREE.ExtrudeGeometry(createRoundedRectShape(0.76, 0.52, 0.14), {
    depth: 0.06,
    bevelEnabled: true,
    bevelThickness: 0.02,
    bevelSize: 0.015,
    bevelSegments: 3,
    curveSegments: 16,
  });
  ytPillGeo.center();
  const ytPill = new THREE.Mesh(
    ytPillGeo,
    new THREE.MeshPhysicalMaterial({
      color: 0xff0000,
      emissive: 0x8c0000,
      emissiveIntensity: 0.62,
      metalness: 0.08,
      roughness: 0.12,
      clearcoat: 1.0,
      envMapIntensity: 0.5,
    })
  );
  ytPill.position.z = 0.21;
  ytGroup.add(ytPill);

  const ytPlayGeo = new THREE.ExtrudeGeometry(createPlayTriangleShape(0.24), {
    depth: 0.045,
    bevelEnabled: true,
    bevelThickness: 0.01,
    bevelSize: 0.008,
    bevelSegments: 2,
  });
  ytPlayGeo.center();
  const ytPlay = new THREE.Mesh(ytPlayGeo, whiteGlossMat);
  ytPlay.position.set(0.02, 0, 0.268);
  ytGroup.add(ytPlay);

  const ytBasePos = new THREE.Vector3(-1.32, 1.48, 0.12);
  ytGroup.position.copy(ytBasePos);
  ytGroup.rotation.set(0.06, 0.30, 0.14);
  heroRoot.add(ytGroup);

  // --- Center: 3D Facebook Icon ---
  const fbGroup = buildBeveledTile(
    0.96,
    0.26,
    0.26,
    new THREE.MeshPhysicalMaterial({
      color: 0x00a8ff,
      emissive: 0x0058ff,
      emissiveIntensity: 0.95,
      metalness: 0.85,
      roughness: 0.14,
      clearcoat: 1.0,
      envMapIntensity: 1.25,
    }),
    new THREE.MeshPhysicalMaterial({
      color: 0x0d52cc,
      emissive: 0x02288a,
      emissiveIntensity: 0.52,
      metalness: 0.14,
      roughness: 0.10,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      envMapIntensity: 0.58,
    })
  );
  const fbFGeo = new THREE.ExtrudeGeometry(createFacebookFShape(), {
    depth: 0.06,
    bevelEnabled: true,
    bevelThickness: 0.014,
    bevelSize: 0.01,
    bevelSegments: 3,
    curveSegments: 16,
  });
  fbFGeo.center();
  const fbFMesh = new THREE.Mesh(fbFGeo, whiteGlossMat);
  fbFMesh.scale.setScalar(0.86);
  fbFMesh.position.set(0.06, -0.06, 0.22);
  fbGroup.add(fbFMesh);

  const fbBasePos = new THREE.Vector3(0, 1.94, 0.0);
  fbGroup.position.copy(fbBasePos);
  fbGroup.rotation.set(0.08, 0, 0);
  heroRoot.add(fbGroup);

  // --- Right: 3D Instagram Icon ---
  const igGroup = buildBeveledTile(
    0.98,
    0.26,
    0.26,
    new THREE.MeshPhysicalMaterial({
      color: 0xf018c8,
      emissive: 0x9c0082,
      emissiveIntensity: 0.92,
      metalness: 0.84,
      roughness: 0.14,
      clearcoat: 1.0,
      envMapIntensity: 1.25,
    }),
    new THREE.MeshPhysicalMaterial({
      map: textures.instagramGradient,
      metalness: 0.06,
      roughness: 0.09,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      emissiveMap: textures.instagramGradient,
      emissive: 0xffffff,
      emissiveIntensity: 0.42,
      envMapIntensity: 0.45,
    })
  );
  // 3D Raised white rounded camera frame outline
  const igCamFrameGeo = new THREE.ExtrudeGeometry(
    createRoundedRectFrameShape(0.62, 0.62, 0.17, 0.058),
    {
      depth: 0.05,
      bevelEnabled: true,
      bevelThickness: 0.014,
      bevelSize: 0.01,
      bevelSegments: 2,
      curveSegments: 20,
    }
  );
  igCamFrameGeo.center();
  const igCamFrame = new THREE.Mesh(igCamFrameGeo, whiteGlossMat);
  igCamFrame.position.z = 0.22;
  igGroup.add(igCamFrame);

  // 3D Lens Ring
  const igLens = new THREE.Mesh(
    new THREE.TorusGeometry(0.145, 0.032, 14, 36),
    whiteGlossMat
  );
  igLens.position.z = 0.235;
  igGroup.add(igLens);

  // 3D Flash Dot
  const igDot = new THREE.Mesh(new THREE.SphereGeometry(0.044, 16, 16), whiteGlossMat);
  igDot.position.set(0.175, 0.175, 0.235);
  igGroup.add(igDot);

  const igBasePos = new THREE.Vector3(1.32, 1.48, 0.12);
  igGroup.position.copy(igBasePos);
  igGroup.rotation.set(0.06, -0.30, -0.14);
  heroRoot.add(igGroup);

  // Rich colored icon back halos
  const haloSpecs = [
    {pos: ytBasePos, color: 0xff2a00, scale: 2.35},
    {pos: fbBasePos, color: 0x008cff, scale: 2.45},
    {pos: igBasePos, color: 0xe600a8, scale: 2.35},
  ];
  for (const hs of haloSpecs) {
    const sp = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: textures.glowSprite,
        color: hs.color,
        transparent: true,
        opacity: 0.48,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      })
    );
    sp.scale.set(hs.scale, hs.scale, 1);
    sp.position.set(hs.pos.x, hs.pos.y, hs.pos.z - 0.32);
    heroRoot.add(sp);
  }

  // =========================================================================
  // 6. THREE LUMINOUS ANIMATED CONNECTION STREAMS + RISING ENERGY PARTICLES
  // =========================================================================
  const streamTopAnchorY = logoBaseY + logoH / 2 + 0.08;
  const streamCurves = [
    // Left -> YouTube (Orange-Red)
    new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.14, streamTopAnchorY, 0.10),
      new THREE.Vector3(-0.32, streamTopAnchorY + 0.42, 0.06),
      new THREE.Vector3(-0.98, 0.88, 0.08),
      new THREE.Vector3(ytBasePos.x + 0.06, ytBasePos.y - 0.56, 0.12),
    ]),
    // Center -> Facebook (Electric Cyan-Blue)
    new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.0, streamTopAnchorY, 0.08),
      new THREE.Vector3(0.0, streamTopAnchorY + 0.48, 0.04),
      new THREE.Vector3(0.0, fbBasePos.y - 0.54, 0.02),
    ]),
    // Right -> Instagram (Magenta-Purple-Pink)
    new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.14, streamTopAnchorY, 0.10),
      new THREE.Vector3(0.32, streamTopAnchorY + 0.42, 0.06),
      new THREE.Vector3(0.98, 0.88, 0.08),
      new THREE.Vector3(igBasePos.x - 0.06, igBasePos.y - 0.56, 0.12),
    ]),
  ];

  const streamPalette = [
    {coreA: 0xff9200, coreB: 0xff1a00, sheathA: 0xff5200, sheathB: 0xd90000, speed: 0.72},
    {coreA: 0x00d8ff, coreB: 0x0066ff, sheathA: 0x0099ff, sheathB: 0x0033ff, speed: 0.82},
    {coreA: 0xff00b8, coreB: 0x7a00ff, sheathA: 0xd900a0, sheathB: 0x5c00ff, speed: 0.68},
  ];

  streamCurves.forEach((curve, idx) => {
    const pal = streamPalette[idx];

    const coreMat = buildEnergyStreamMaterial(pal.coreA, pal.coreB, pal.speed, 1.0);
    streamMaterials.push(coreMat);
    const coreMesh = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 44, 0.048, 12, false),
      coreMat
    );
    heroRoot.add(coreMesh);

    const sheathMat = buildEnergyStreamMaterial(pal.sheathA, pal.sheathB, pal.speed * 0.78, 0.68);
    streamMaterials.push(sheathMat);
    const sheathMesh = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 44, 0.125, 14, false),
      sheathMat
    );
    heroRoot.add(sheathMesh);
  });

  // Rising energy motes streaming up all 3 curves (InstancedMesh, zero GC)
  const sparkCount = 66;
  const sparkGeo = new THREE.SphereGeometry(0.032, 8, 8);
  const sparkMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.96,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const sparksInst = new THREE.InstancedMesh(sparkGeo, sparkMat, sparkCount);
  sparksInst.frustumCulled = false;
  const sparkMeta: Array<{curveIdx: number; phase: number; speed: number; spreadX: number; spreadZ: number; scale: number}> = [];
  const sparkColors = [
    new THREE.Color(0xff9900),
    new THREE.Color(0x00d8ff),
    new THREE.Color(0xff22cc),
  ];
  for (let i = 0; i < sparkCount; i++) {
    const curveIdx = i % 3;
    sparkMeta.push({
      curveIdx,
      phase: (i / sparkCount + (i % 7) * 0.13) % 1,
      speed: 0.34 + ((i * 19) % 11) * 0.032,
      spreadX: (((i * 37) % 100) / 100 - 0.5) * 0.18,
      spreadZ: (((i * 53) % 100) / 100 - 0.5) * 0.16,
      scale: 0.55 + ((i * 23) % 10) * 0.085,
    });
    sparksInst.setColorAt(i, sparkColors[curveIdx]);
  }
  if (sparksInst.instanceColor) sparksInst.instanceColor.needsUpdate = true;
  heroRoot.add(sparksInst);

  // Subtle floating studio atmosphere dust particles
  const dustCount = 48;
  const dustGeo = new THREE.SphereGeometry(0.016, 6, 6);
  const dustMat = new THREE.MeshBasicMaterial({
    color: 0x66ccff,
    transparent: true,
    opacity: 0.5,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const dustInst = new THREE.InstancedMesh(dustGeo, dustMat, dustCount);
  dustInst.frustumCulled = false;
  const dustBase: Array<{x: number; y: number; z: number; s: number; p: number}> = [];
  for (let i = 0; i < dustCount; i++) {
    const bx = (((i * 41) % 100) / 100 - 0.5) * 4.8;
    const by = (((i * 73) % 100) / 100 - 0.35) * 5.2;
    const bz = -1.6 + (((i * 29) % 100) / 100) * 2.8;
    dustBase.push({x: bx, y: by, z: bz, s: 0.6 + (i % 5) * 0.25, p: i * 0.7});
    _dummy.position.set(bx, by, bz);
    _dummy.scale.setScalar(dustBase[i].s);
    _dummy.updateMatrix();
    dustInst.setMatrixAt(i, _dummy.matrix);
  }
  dustInst.instanceMatrix.needsUpdate = true;
  heroRoot.add(dustInst);

  // =========================================================================
  // 7. STUDIO PROPS (Top-Right LED Light, Left Condenser Mic, Right Camera)
  // =========================================================================

  // --- Top-Right: 3D Barn-Door Studio LED Panel Light ---
  const ledGroup = new THREE.Group();
  const housingMat = new THREE.MeshStandardMaterial({
    color: 0x0e1424,
    metalness: 0.88,
    roughness: 0.32,
    envMapIntensity: 0.85,
  });
  const ledHousing = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.72, 0.22), housingMat);
  ledGroup.add(ledHousing);

  const ledFace = new THREE.Mesh(
    new THREE.PlaneGeometry(0.82, 0.60),
    new THREE.MeshBasicMaterial({
      map: textures.ledGrid,
      toneMapped: false,
    })
  );
  ledFace.position.z = 0.114;
  ledGroup.add(ledFace);

  // 4 Angled Barn-Door Flaps
  const flapTop = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.26, 0.025), housingMat);
  flapTop.position.set(0, 0.45, 0.19);
  flapTop.rotation.x = -0.58;
  ledGroup.add(flapTop);

  const flapBot = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.26, 0.025), housingMat);
  flapBot.position.set(0, -0.45, 0.19);
  flapBot.rotation.x = 0.58;
  ledGroup.add(flapBot);

  const flapLeft = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.68, 0.025), housingMat);
  flapLeft.position.set(-0.56, 0, 0.19);
  flapLeft.rotation.y = 0.62;
  ledGroup.add(flapLeft);

  const flapRight = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.68, 0.025), housingMat);
  flapRight.position.set(0.56, 0, 0.19);
  flapRight.rotation.y = -0.62;
  ledGroup.add(flapRight);

  const ledGlowSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: textures.glowSprite,
      color: 0xff8c00,
      transparent: true,
      opacity: 0.68,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    })
  );
  ledGlowSprite.scale.set(2.3, 2.3, 1);
  ledGlowSprite.position.z = 0.24;
  ledGroup.add(ledGlowSprite);

  ledGroup.position.set(2.05, 2.66, -0.75);
  ledGroup.rotation.set(0.45, -0.62, -0.48);
  heroRoot.add(ledGroup);

  // --- Mid-Left: 3D Condenser Microphone on Shock Mount ---
  const micGroup = new THREE.Group();
  const darkMetalMat = new THREE.MeshPhysicalMaterial({
    color: 0x0f1526,
    metalness: 0.92,
    roughness: 0.24,
    envMapIntensity: 0.95,
  });
  const chromeMat = new THREE.MeshPhysicalMaterial({
    color: 0x9cb4db,
    metalness: 0.97,
    roughness: 0.16,
    envMapIntensity: 1.25,
  });

  // Tapered mic body
  const micBody = new THREE.Mesh(new THREE.CylinderGeometry(0.20, 0.16, 0.68, 28), darkMetalMat);
  micBody.position.y = -0.22;
  micGroup.add(micBody);

  // Wire mesh capsule grille
  const micGrille = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.195, 0.36, 12, 28),
    new THREE.MeshStandardMaterial({
      color: 0x627aa0,
      metalness: 0.92,
      roughness: 0.30,
      bumpMap: textures.micMeshBump,
      bumpScale: 0.045,
      envMapIntensity: 0.95,
    })
  );
  micGrille.position.y = 0.30;
  micGroup.add(micGrille);

  // Shock mount outer spider rings
  const shockRing1 = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.022, 12, 36), chromeMat);
  shockRing1.rotation.x = Math.PI / 2;
  shockRing1.position.y = -0.10;
  micGroup.add(shockRing1);

  const shockRing2 = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.022, 12, 36), chromeMat);
  shockRing2.rotation.x = Math.PI / 2;
  shockRing2.position.y = -0.44;
  micGroup.add(shockRing2);

  // Vertical cradle struts
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.42, 8), chromeMat);
    strut.position.set(Math.cos(a) * 0.35, -0.27, Math.sin(a) * 0.35);
    micGroup.add(strut);
  }
  // Angled boom arm extending off-left
  const boomArm = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 1.3, 12), darkMetalMat);
  boomArm.position.set(-0.56, -0.78, -0.05);
  boomArm.rotation.z = -0.68;
  micGroup.add(boomArm);

  micGroup.position.set(-2.06, -0.20, -0.58);
  micGroup.rotation.set(0.18, 0.35, -0.32);
  micGroup.scale.setScalar(0.95);
  heroRoot.add(micGroup);

  // --- Mid-Right: 3D Broadcast Camera with LIVE Monitor on Tripod ---
  const camRig = new THREE.Group();
  const rigBodyMat = new THREE.MeshPhysicalMaterial({
    color: 0x0c111e,
    metalness: 0.78,
    roughness: 0.30,
    clearcoat: 0.5,
    envMapIntensity: 0.85,
  });

  // Camera body housing
  const rigBodyGeo = new THREE.ExtrudeGeometry(createRoundedRectShape(0.84, 0.56, 0.10), {
    depth: 0.44,
    bevelEnabled: true,
    bevelThickness: 0.04,
    bevelSize: 0.03,
    bevelSegments: 3,
  });
  rigBodyGeo.center();
  const rigBody = new THREE.Mesh(rigBodyGeo, rigBodyMat);
  camRig.add(rigBody);

  // Glowing LIVE viewfinder screen facing viewer
  const liveMonitor = new THREE.Mesh(
    new THREE.PlaneGeometry(0.72, 0.45),
    new THREE.MeshBasicMaterial({
      map: textures.cameraLiveScreen,
      toneMapped: false,
    })
  );
  liveMonitor.position.z = 0.265;
  camRig.add(liveMonitor);

  // Small top shotgun mic / flash shoe
  const topMic = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.34, 16), chromeMat);
  topMic.rotation.z = Math.PI / 2;
  topMic.position.set(-0.08, 0.42, 0.02);
  camRig.add(topMic);

  // Pan/tilt head stem
  const headStem = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 0.34, 16), darkMetalMat);
  headStem.position.y = -0.44;
  camRig.add(headStem);

  // 3 Splayed Tripod Legs
  for (let i = 0; i < 3; i++) {
    const legAngle = (i / 3) * Math.PI * 2 + 0.4;
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.022, 1.45, 10), darkMetalMat);
    leg.position.set(Math.cos(legAngle) * 0.26, -1.10, Math.sin(legAngle) * 0.26);
    leg.rotation.z = Math.cos(legAngle) * -0.34;
    leg.rotation.x = Math.sin(legAngle) * 0.34;
    camRig.add(leg);
  }

  camRig.position.set(2.04, -0.30, -0.60);
  camRig.rotation.set(0.04, -0.36, 0.02);
  camRig.scale.setScalar(0.95);
  heroRoot.add(camRig);

  // Pre-warm shaders once on real GPUs
  if (!isSoftwareGl) {
    renderer.compile(scene, camera);
  }

  // =========================================================================
  // 8. RESPONSIVE PORTRAIT 9:16 CAMERA FRAMING + INTERACTIVE TILT
  // =========================================================================
  let targetTiltX = 0;
  let targetTiltY = 0;
  let currentTiltX = 0;
  let currentTiltY = 0;

  function updateSize(): void {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;

    // Frame the full 3D composition (top LED ~y=+3.2 down to glowing rotating pedestal base & halo ~y=-1.78, z=+2.0)
    // completely inside the upper ~71% of mobile 9:16 screens so nothing crops behind the CTA/footer credits.
    const vFovRad = THREE.MathUtils.degToRad(camera.fov);
    const tanHalfV = Math.tan(vFovRad / 2);
    const distForHeight = 8.4 / (2 * tanHalfV);
    const distForWidth = 4.52 / (2 * tanHalfV * Math.max(0.42, camera.aspect));
    const camZ = Math.max(11.4, distForHeight, distForWidth);

    camera.position.set(0, 0.48, camZ);
    camera.lookAt(0, -0.88, 0);
    camera.updateProjectionMatrix();
  }

  updateSize();
  const resizeObserver = new ResizeObserver(updateSize);
  resizeObserver.observe(container);

  const onPointerMove = (e: PointerEvent) => {
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    targetTiltY = THREE.MathUtils.clamp(nx * 0.28, -0.18, 0.18);
    targetTiltX = THREE.MathUtils.clamp(ny * 0.12, -0.08, 0.08);
  };
  const onPointerLeave = () => {
    targetTiltX = 0;
    targetTiltY = 0;
  };
  container.addEventListener('pointermove', onPointerMove, {passive: true});
  container.addEventListener('pointerleave', onPointerLeave, {passive: true});

  const handleContextLost = (e: Event) => {
    e.preventDefault();
    if (onContextLost) onContextLost();
  };
  renderer.domElement.addEventListener('webglcontextlost', handleContextLost);

  // =========================================================================
  // 9. ANIMATION LOOP (Software-WebGL Safe via afterDraw pacing)
  // =========================================================================
  let frameId = 0;
  let lastNow = performance.now();
  let elapsed = 0;

  function afterDraw(cb: () => void): void {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    if (!gl || typeof gl.fenceSync !== 'function') {
      frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        frameId = window.setTimeout(cb, 80);
      }
    };
    frameId = window.setTimeout(poll, 5);
  }

  function renderFrame(): void {
    if (disposed) return;
    const now = performance.now();
    const dt = Math.min(0.05, (now - lastNow) / 1000);
    lastNow = now;
    if (!reducedMotion) {
      elapsed += dt;
    }

    // Interactive tilt damping
    currentTiltX = THREE.MathUtils.damp(currentTiltX, targetTiltX, 5.5, dt);
    currentTiltY = THREE.MathUtils.damp(currentTiltY, targetTiltY, 5.5, dt);
    heroRoot.rotation.x = currentTiltX;
    heroRoot.rotation.y = currentTiltY + Math.sin(elapsed * 0.35) * 0.04;

    // Rotating 3D platform rings & notches
    rotatingRingsGroup.rotation.y = elapsed * 0.55;

    // Central JEENEX LIVE badge gentle heroic float/sway
    logoGroup.position.y = logoBaseY + Math.sin(elapsed * 1.4) * 0.032;
    logoGroup.rotation.y = Math.sin(elapsed * 0.65) * 0.085;
    logoEdgeMat.emissiveIntensity = 1.9 + Math.sin(elapsed * 2.4) * 0.4;

    // Social platform icons gentle out-of-phase float
    ytGroup.position.y = ytBasePos.y + Math.sin(elapsed * 1.55 + 0.0) * 0.048;
    ytGroup.rotation.y = 0.30 + Math.sin(elapsed * 0.72) * 0.05;

    fbGroup.position.y = fbBasePos.y + Math.sin(elapsed * 1.55 + 1.1) * 0.055;
    fbGroup.rotation.y = Math.sin(elapsed * 0.62 + 0.8) * 0.06;

    igGroup.position.y = igBasePos.y + Math.sin(elapsed * 1.55 + 2.2) * 0.048;
    igGroup.rotation.y = -0.30 + Math.sin(elapsed * 0.72 + 1.4) * 0.05;

    // Shader uniforms for streams & neon rings
    for (const sm of streamMaterials) {
      sm.uniforms.uTime.value = elapsed;
    }
    for (const rm of ringMaterials) {
      rm.uniforms.uTime.value = elapsed;
    }

    // Update rising sparks along all 3 connection curves (zero allocations)
    for (let i = 0; i < sparkCount; i++) {
      const meta = sparkMeta[i];
      const t = (meta.phase + elapsed * meta.speed) % 1;
      streamCurves[meta.curveIdx].getPointAt(t, _v0);
      const env = Math.sin(t * Math.PI);
      _dummy.position.set(
        _v0.x + meta.spreadX * env,
        _v0.y,
        _v0.z + meta.spreadZ * env
      );
      _dummy.scale.setScalar(meta.scale * (0.4 + env * 0.85));
      _dummy.updateMatrix();
      sparksInst.setMatrixAt(i, _dummy.matrix);
    }
    sparksInst.instanceMatrix.needsUpdate = true;

    // Gentle floating background dust motes
    for (let i = 0; i < dustCount; i++) {
      const d = dustBase[i];
      _dummy.position.set(
        d.x + Math.sin(elapsed * 0.38 + d.p) * 0.14,
        d.y + Math.cos(elapsed * 0.32 + d.p) * 0.16,
        d.z
      );
      _dummy.scale.setScalar(d.s);
      _dummy.updateMatrix();
      dustInst.setMatrixAt(i, _dummy.matrix);
    }
    dustInst.instanceMatrix.needsUpdate = true;

    // Subtle LED light breathing glow (matched to rich dark-studio key intensity)
    rightWarmKey.intensity = 4.6 + Math.sin(elapsed * 2.2) * 0.55;
    ledGlowSprite.material.opacity = 0.62 + Math.sin(elapsed * 2.2) * 0.08;

    renderer.render(scene, camera);

    if (!reducedMotion) {
      if (isSoftwareGl) afterDraw(renderFrame);
      else frameId = requestAnimationFrame(renderFrame);
    }
  }

  renderFrame();

  return {
    dispose: () => {
      disposed = true;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      resizeObserver.disconnect();
      container.removeEventListener('pointermove', onPointerMove);
      container.removeEventListener('pointerleave', onPointerLeave);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);

      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        if (mesh.material) {
          if (Array.isArray(mesh.material)) {
            for (const m of mesh.material) m.dispose();
          } else {
            mesh.material.dispose();
          }
        }
      });

      jeenexLogoTexture?.dispose();
      textures.dispose();
      envTarget.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    },
  };
}
