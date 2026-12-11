import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { LibraryGameItem } from '@vitrine/core';

export interface TileLayerEntry {
  mesh: THREE.Mesh;
  baseX: number;
  baseY: number;
  baseZ: number;
  wrapWidth: number;
  speed: number;
  curvature: number;
}

export interface SpatialBackdropRig {
  group: THREE.Group;
  tiles: TileLayerEntry[];
  midGroup: THREE.Group;
  backGroup: THREE.Group;
}

export interface VcStageTextures {
  screenTex: THREE.Texture;
  frontTex: THREE.Texture;
  backTex: THREE.Texture;
  spineTex: THREE.Texture;
  labelTex: THREE.Texture;
  wheelTex: THREE.Texture;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function createFrostedSquircleTexture(blurPx: number, alphaScale: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    if (blurPx > 0 && 'filter' in ctx) {
      ctx.filter = `blur(${blurPx}px)`;
    }

    ctx.save();
    ctx.shadowColor = `rgba(255, 255, 255, ${0.18 * alphaScale})`;
    ctx.shadowBlur = 12;
    const outerGrad = ctx.createLinearGradient(18, 18, 18, size - 18);
    outerGrad.addColorStop(0, `rgba(255, 255, 255, ${0.32 * alphaScale})`);
    outerGrad.addColorStop(1, `rgba(255, 255, 255, ${0.14 * alphaScale})`);
    drawRoundedRectPath(ctx, 18, 18, size - 36, size - 36, 30);
    ctx.fillStyle = outerGrad;
    ctx.fill();
    ctx.restore();

    const innerGrad = ctx.createLinearGradient(36, 36, 36, size - 36);
    innerGrad.addColorStop(0, `rgba(12, 18, 30, ${0.22 * alphaScale})`);
    innerGrad.addColorStop(0.55, `rgba(255, 255, 255, ${0.06 * alphaScale})`);
    innerGrad.addColorStop(1, `rgba(255, 255, 255, ${0.16 * alphaScale})`);
    drawRoundedRectPath(ctx, 36, 36, size - 72, size - 72, 22);
    ctx.fillStyle = innerGrad;
    ctx.fill();

    drawRoundedRectPath(ctx, 20, 20, size - 40, size - 40, 28);
    ctx.strokeStyle = `rgba(255, 255, 255, ${0.24 * alphaScale})`;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 构建 3DS HOME / ddscitra 同款「弧形环绕 3D 磨砂圆角方格空间壁面」：
 * - 整体呈凹弧形环绕曲线（z = baseZ + k * x^2，两侧向内面向镜头弯曲）
 * - 随时间稳定向左（-X）柔和流动，透明叠加在模糊 Fanart 底图上方
 */
export function buildSpatialBackdrop(_accentHex = '#38bdf8'): SpatialBackdropRig {
  const group = new THREE.Group();
  const midGroup = new THREE.Group();
  const backGroup = new THREE.Group();
  group.add(backGroup, midGroup);

  const tiles: TileLayerEntry[] = [];

  const midTex = createFrostedSquircleTexture(0, 1.0);
  const midMat = new THREE.MeshBasicMaterial({
    map: midTex,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  const midGeo = new THREE.PlaneGeometry(0.84, 0.84);
  const midCols = 9;
  const midRows = 3;
  const midStepX = 1.02;
  const midStepY = 0.96;
  const midWrap = midCols * midStepX;

  for (let r = 0; r < midRows; r++) {
    for (let c = 0; c < midCols; c++) {
      const mesh = new THREE.Mesh(midGeo, midMat);
      const bx = (c - (midCols - 1) / 2) * midStepX;
      const by = (r - (midRows - 1) / 2) * midStepY + 0.04;
      const bz = -2.15;
      const curvature = 0.072;
      mesh.position.set(bx, by, bz + curvature * bx * bx);
      mesh.rotation.y = -Math.atan(2 * curvature * bx);
      midGroup.add(mesh);
      tiles.push({
        mesh,
        baseX: bx,
        baseY: by,
        baseZ: bz,
        wrapWidth: midWrap,
        speed: 0.11, // 向左 (-X) 流动
        curvature,
      });
    }
  }

  const backTex = createFrostedSquircleTexture(3, 0.65);
  const backMat = new THREE.MeshBasicMaterial({
    map: backTex,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  const backGeo = new THREE.PlaneGeometry(1.04, 1.04);
  const backCols = 10;
  const backRows = 4;
  const backStepX = 1.22;
  const backStepY = 1.14;
  const backWrap = backCols * backStepX;

  for (let r = 0; r < backRows; r++) {
    for (let c = 0; c < backCols; c++) {
      const mesh = new THREE.Mesh(backGeo, backMat);
      const bx = (c - (backCols - 1) / 2) * backStepX + 0.45;
      const by = (r - (backRows - 1) / 2) * backStepY;
      const bz = -3.45;
      const curvature = 0.052;
      mesh.position.set(bx, by, bz + curvature * bx * bx);
      mesh.rotation.y = -Math.atan(2 * curvature * bx);
      backGroup.add(mesh);
      tiles.push({
        mesh,
        baseX: bx,
        baseY: by,
        baseZ: bz,
        wrapWidth: backWrap,
        speed: 0.058,
        curvature,
      });
    }
  }

  return { group, tiles, midGroup, backGroup };
}

const HANDHELD_PLATFORMS = new Set(['gb', 'gbc', 'gba', 'psp', 'nds', '3ds', 'ngp', 'ws', 'gg']);

function createHandheldDeviceOnly(
  platformId: string,
  screenTex: THREE.Texture,
  accentHex: string
): THREE.Group {
  const root = new THREE.Group();
  const isVerticalGb = platformId === 'gb' || platformId === 'gbc';
  const isPsp = platformId === 'psp';
  const isClamshell = platformId === 'nds' || platformId === '3ds';

  const shellHex =
    platformId === 'gb'
      ? '#c8c4b4'
      : platformId === 'gbc'
        ? '#5b349e'
        : platformId === 'gba'
          ? '#3730a3'
          : platformId === 'psp'
            ? '#161b22'
            : '#1f2937';

  const shellMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(shellHex),
    roughness: 0.42,
    metalness: isPsp ? 0.36 : 0.1,
  });
  const bezelMat = new THREE.MeshStandardMaterial({ color: 0x0b0f17, roughness: 0.32 });
  const screenMat = new THREE.MeshBasicMaterial({ map: screenTex });
  const btnDark = new THREE.MeshStandardMaterial({ color: 0x1e2430, roughness: 0.55 });
  const btnAccent = new THREE.MeshStandardMaterial({
    color: new THREE.Color(isVerticalGb ? '#a8225a' : accentHex || '#38bdf8'),
    roughness: 0.45,
  });

  if (isVerticalGb) {
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.92, 1.38, 0.18), shellMat);
    root.add(body);

    const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.58, 0.03), bezelMat);
    bezel.position.set(0, 0.28, 0.09);
    root.add(bezel);

    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.46), screenMat);
    screen.position.set(0, 0.28, 0.108);
    root.add(screen);

    const dpadH = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.065, 0.04), btnDark);
    dpadH.position.set(-0.22, -0.24, 0.1);
    const dpadV = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.2, 0.04), btnDark);
    dpadV.position.set(-0.22, -0.24, 0.1);
    root.add(dpadH, dpadV);

    const btnA = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.052, 0.04, 18), btnAccent);
    btnA.rotation.x = Math.PI / 2;
    btnA.position.set(0.26, -0.2, 0.1);
    const btnB = btnA.clone();
    btnB.position.set(0.14, -0.29, 0.1);
    root.add(btnA, btnB);
  } else if (isClamshell) {
    const lower = new THREE.Mesh(new THREE.BoxGeometry(1.26, 0.64, 0.12), shellMat);
    lower.position.set(0, -0.32, 0.14);
    lower.rotation.x = -0.28;
    root.add(lower);

    const lowerScr = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.44), screenMat);
    lowerScr.position.set(0, -0.3, 0.205);
    lowerScr.rotation.x = -0.28;
    root.add(lowerScr);

    const upper = new THREE.Mesh(new THREE.BoxGeometry(1.26, 0.68, 0.1), shellMat);
    upper.position.set(0, 0.34, -0.02);
    root.add(upper);

    const upperBezel = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.56, 0.02), bezelMat);
    upperBezel.position.set(0, 0.34, 0.03);
    root.add(upperBezel);

    const upperScr = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.48), screenMat);
    upperScr.position.set(0, 0.34, 0.044);
    root.add(upperScr);
  } else {
    const width = isPsp ? 1.66 : 1.48;
    const height = isPsp ? 0.74 : 0.78;
    const body = new THREE.Mesh(new THREE.BoxGeometry(width, height, 0.16), shellMat);
    root.add(body);

    const bezelW = isPsp ? 1.02 : 0.86;
    const bezelH = isPsp ? 0.58 : 0.56;
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(bezelW, bezelH, 0.03), bezelMat);
    bezel.position.set(0, 0.02, 0.08);
    root.add(bezel);

    const screen = new THREE.Mesh(new THREE.PlaneGeometry(bezelW - 0.08, bezelH - 0.08), screenMat);
    screen.position.set(0, 0.02, 0.098);
    root.add(screen);

    const dpadH = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.055, 0.04), btnDark);
    dpadH.position.set(-width * 0.38, 0.04, 0.09);
    const dpadV = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.17, 0.04), btnDark);
    dpadV.position.set(-width * 0.38, 0.04, 0.09);
    root.add(dpadH, dpadV);

    const btnA = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.04, 18), btnAccent);
    btnA.rotation.x = Math.PI / 2;
    btnA.position.set(width * 0.4, 0.08, 0.09);
    const btnB = btnA.clone();
    btnB.position.set(width * 0.33, -0.05, 0.09);
    root.add(btnA, btnB);
  }

  return root;
}

function createCrtTvDeviceOnly(
  platformId: string,
  screenTex: THREE.Texture,
  accentHex: string
): THREE.Group {
  const root = new THREE.Group();
  const cabinetColor =
    platformId === 'famicom'
      ? 0x3b2f2f
      : platformId === 'psx' || platformId === 'ps2'
        ? 0x1b212c
        : 0x2a303c;
  const cabinetMat = new THREE.MeshStandardMaterial({ color: cabinetColor, roughness: 0.55, metalness: 0.12 });
  const bezelMat = new THREE.MeshStandardMaterial({ color: 0x0b0e14, roughness: 0.36 });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.3, metalness: 0.6 });

  const frontCab = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.98, 0.48), cabinetMat);
  root.add(frontCab);

  const rearTube = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.66, 0.38), cabinetMat);
  rearTube.position.set(0, -0.02, -0.38);
  root.add(rearTube);

  const bezel = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.78, 0.04), bezelMat);
  bezel.position.set(-0.1, 0.02, 0.245);
  root.add(bezel);

  const screen = new THREE.Mesh(
    new THREE.PlaneGeometry(0.94, 0.66),
    new THREE.MeshBasicMaterial({ map: screenTex })
  );
  screen.position.set(-0.1, 0.02, 0.27);
  root.add(screen);

  for (let i = 0; i < 2; i++) {
    const dial = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.05, 18), trimMat);
    dial.rotation.x = Math.PI / 2;
    dial.position.set(0.54, 0.22 - i * 0.18, 0.25);
    root.add(dial);
  }
  const led = new THREE.Mesh(
    new THREE.SphereGeometry(0.022, 12, 12),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(accentHex || '#22d3ee') })
  );
  led.position.set(0.54, -0.22, 0.25);
  root.add(led);

  const antL = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.014, 0.4, 8), trimMat);
  antL.position.set(-0.14, 0.64, -0.04);
  antL.rotation.z = 0.45;
  const antR = antL.clone();
  antR.position.set(0.12, 0.64, -0.04);
  antR.rotation.z = -0.45;
  root.add(antL, antR);

  return root;
}

/**
 * Skraper MixImage 经典四件套 3D 展台组合：
 * 1) 居中偏后上方：主机 / 掌机 / CRT 电视 + 实时游戏截图
 * 2) 左前方斜立：3D 游戏包装盒（封面 + 侧脊）
 * 3) 中下方：实体卡带 / 光盘 / UMD
 * 4) 右下方：游戏标题 Wheel / Logo 标牌
 */
export function buildVcConsoleStage(game: LibraryGameItem, tex: VcStageTextures): THREE.Group {
  const root = new THREE.Group();

  // 1. 主机 / 掌机 / CRT 电视（居上偏右后方，贴实机截图）
  const device = HANDHELD_PLATFORMS.has(game.platformId)
    ? createHandheldDeviceOnly(game.platformId, tex.screenTex, game.accent)
    : createCrtTvDeviceOnly(game.platformId, tex.screenTex, game.accent);
  device.position.set(0.12, 0.24, -0.18);
  device.scale.setScalar(0.95);
  root.add(device);

  // 2. 左前斜立 3D 包装盒（封面 + 书脊 + 背面）
  const edgeMat = new THREE.MeshStandardMaterial({ color: 0x161b24, roughness: 0.6 });
  const frontMat = new THREE.MeshStandardMaterial({ map: tex.frontTex, roughness: 0.4 });
  const backMat = new THREE.MeshStandardMaterial({ map: tex.backTex, roughness: 0.48 });
  const spineMat = new THREE.MeshStandardMaterial({ map: tex.spineTex, roughness: 0.45 });
  const boxMesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.62, 0.88, 0.14),
    [edgeMat, spineMat, edgeMat, edgeMat, frontMat, backMat]
  );
  boxMesh.position.set(-0.62, -0.14, 0.28);
  boxMesh.rotation.set(-0.04, 0.44, 0);
  root.add(boxMesh);

  // 3. 前中下方 实体卡带 / 光盘 / UMD
  const isDiscPlatform = new Set(['psx', 'ps2', 'psp', 'dc', 'saturn', 'gc', 'wii']).has(game.platformId);
  const supportGroup = new THREE.Group();
  if (isDiscPlatform) {
    const discRing = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.24, 0.015, 28),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.25, metalness: 0.35 })
    );
    discRing.rotation.x = Math.PI / 2;
    const discArt = new THREE.Mesh(
      new THREE.CircleGeometry(0.22, 28),
      new THREE.MeshStandardMaterial({ map: tex.labelTex, roughness: 0.3 })
    );
    discArt.position.z = 0.009;
    supportGroup.add(discRing, discArt);
  } else {
    const cartColor =
      game.platformId === 'famicom'
        ? '#b91c1c'
        : game.platformId === 'gbc'
          ? '#5b349e'
          : '#334155';
    const cartMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.46, 0.4, 0.07),
      new THREE.MeshStandardMaterial({ color: new THREE.Color(cartColor), roughness: 0.42 })
    );
    const labelMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.38, 0.28),
      new THREE.MeshStandardMaterial({ map: tex.labelTex, roughness: 0.3 })
    );
    labelMesh.position.z = 0.037;
    supportGroup.add(cartMesh, labelMesh);
  }
  supportGroup.position.set(-0.14, -0.44, 0.36);
  supportGroup.rotation.set(-0.1, 0.08, 0);
  root.add(supportGroup);

  // 4. 右下方 Wheel / Clear Logo 标题牌
  const wheelPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(0.96, 0.41),
    new THREE.MeshBasicMaterial({ map: tex.wheelTex, transparent: true, depthWrite: false })
  );
  wheelPlane.position.set(0.48, -0.34, 0.44);
  wheelPlane.rotation.set(-0.04, -0.14, 0);
  root.add(wheelPlane);

  root.position.y = -0.02;
  return root;
}

export function resolveCustomGlbUrl(game: LibraryGameItem): string | null {
  if (game.media?.modelGlb) return game.media.modelGlb;
  try {
    if (window.VitrineAndroidBridge?.hasLocalModel?.(game.platformId)) {
      return `https://appassets.vitrine.local/android-model/${encodeURIComponent(game.platformId)}.glb`;
    }
  } catch {
    // ignore
  }
  return null;
}

export function loadCustomGlbModel(
  glbUrl: string,
  screenTex: THREE.Texture,
  labelTex: THREE.Texture,
  onLoaded: (model: THREE.Group) => void
): () => void {
  let cancelled = false;
  const loader = new GLTFLoader();
  loader.load(
    glbUrl,
    (gltf) => {
      if (cancelled) return;
      const root = gltf.scene;
      const box = new THREE.Box3().setFromObject(root);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);
      const maxDim = Math.max(size.x, size.y, size.z, 0.001);
      const scale = 1.65 / maxDim;
      root.scale.setScalar(scale);
      root.position.sub(center.multiplyScalar(scale));

      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const name = (mesh.name || '').toLowerCase();
        if (name.includes('screen') || name.includes('display') || name.includes('lcd')) {
          mesh.material = new THREE.MeshBasicMaterial({ map: screenTex });
        } else if (name.includes('label') || name.includes('cover') || name.includes('sticker')) {
          mesh.material = new THREE.MeshStandardMaterial({ map: labelTex, roughness: 0.35 });
        }
      });
      onLoaded(root);
    },
    undefined,
    () => {
      // 无可用 glb 时静默回退到内置程序化模型
    }
  );
  return () => {
    cancelled = true;
  };
}
