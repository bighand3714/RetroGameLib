import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import type { LibraryGameItem, ModelMode } from '@vitrine/core';
import { makeFallbackCover, makeFallbackScreenshot, makeFallbackWheel } from '../utils/coverArt';
import {
  buildSpatialBackdrop,
  buildVcConsoleStage,
  loadCustomGlbModel,
  resolveCustomGlbUrl,
} from '../utils/vcStageModels';

interface Showcase3DProps {
  game: LibraryGameItem;
  modelMode: ModelMode;
  interactive?: boolean;
  frameless?: boolean;
  showRing?: boolean;
  spatialBg?: boolean;
  onToggleMode?: () => void;
  onParallax?: (nx: number, ny: number) => void;
  height?: number;
}

const PLATFORM_DIMENSIONS: Record<string, { box: [number, number, number]; cart: [number, number, number]; shell: string }> = {
  famicom: { box: [0.95, 1.32, 0.2], cart: [1.08, 0.69, 0.14], shell: '#191b20' },
  sfc: { box: [0.98, 1.38, 0.21], cart: [1.06, 0.68, 0.17], shell: '#9fa2a8' },
  gb: { box: [0.92, 1.08, 0.2], cart: [0.78, 0.88, 0.12], shell: '#8b8f86' },
  gbc: { box: [0.92, 1.08, 0.2], cart: [0.78, 0.88, 0.12], shell: '#5b349e' },
  gba: { box: [1.05, 1.05, 0.2], cart: [0.96, 0.56, 0.13], shell: '#2d3145' },
  n64: { box: [0.95, 1.32, 0.21], cart: [1.04, 0.72, 0.18], shell: '#575b66' },
  megadrive: { box: [0.96, 1.32, 0.22], cart: [1.0, 0.7, 0.17], shell: '#1f242d' },
  psx: { box: [1.14, 1.08, 0.14], cart: [1.02, 1.02, 0.04], shell: '#1d222b' },
  ps2: { box: [0.96, 1.36, 0.16], cart: [1.02, 1.02, 0.04], shell: '#192238' },
  psp: { box: [0.84, 1.4, 0.14], cart: [0.72, 0.72, 0.07], shell: '#e2e8f0' },
};

const MODEL_LABELS: Record<ModelMode, string> = {
  box: '包装盒',
  cart: '实体卡带',
  vc: 'VC 主机展台',
};

function nextModeLabel(mode: ModelMode): string {
  if (mode === 'box') return '实体卡带';
  if (mode === 'cart') return 'VC 主机展台';
  return '包装盒';
}

export const Showcase3D: React.FC<Showcase3DProps> = ({
  game,
  modelMode,
  interactive = true,
  frameless = true,
  showRing = true,
  spatialBg = true,
  onToggleMode,
  onParallax,
  height = 320,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<THREE.Group | null>(null);
  const ringMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const texLoaderRef = useRef<THREE.TextureLoader | null>(null);
  const targetRotRef = useRef({ x: -0.04, y: -0.24 });
  const parallaxTargetRef = useRef({ x: 0, y: 0 });
  const dragRef = useRef({ active: false, lastX: 0, lastY: 0 });
  const onParallaxRef = useRef(onParallax);
  onParallaxRef.current = onParallax;

  // Effect A：持久化 WebGLRenderer / 相机 / 光源 / 3DS 弧形背景，切换游戏绝不销毁重建上下文
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const width = Math.max(container.clientWidth || 320, 200);
    const h = Math.max(container.clientHeight || height, 160);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, width / h, 0.1, 45);
    camera.position.set(0, 0.1, 3.25);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    } catch {
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, h);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    scene.add(new THREE.AmbientLight(0xffffff, 0.96));
    scene.add(new THREE.HemisphereLight(0xeef6ff, 0x151a24, 0.85));
    const key = new THREE.DirectionalLight(0xffffff, 0.78);
    key.position.set(2.5, 3.2, 3.8);
    scene.add(key);

    const spatialRig = spatialBg ? buildSpatialBackdrop('#38bdf8') : null;
    if (spatialRig) {
      scene.add(spatialRig.group);
    }

    if (showRing) {
      const ringGeo = new THREE.TorusGeometry(0.98, 0.01, 12, 64);
      const ringMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color('#38bdf8'),
        transparent: true,
        opacity: 0.65,
      });
      ringMatRef.current = ringMat;
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = -0.84;
      scene.add(ring);
    } else {
      ringMatRef.current = null;
    }

    const group = new THREE.Group();
    scene.add(group);
    groupRef.current = group;

    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin('anonymous');
    texLoaderRef.current = loader;

    const handleOrientation = (ev: DeviceOrientationEvent) => {
      if (dragRef.current.active) return;
      const gamma = typeof ev.gamma === 'number' ? Math.max(-25, Math.min(25, ev.gamma)) : 0;
      const beta = typeof ev.beta === 'number' ? Math.max(-25, Math.min(25, ev.beta - 35)) : 0;
      const nx = gamma / 25;
      const ny = beta / 25;
      parallaxTargetRef.current = { x: nx, y: ny };
      onParallaxRef.current?.(nx, ny);
    };
    if (typeof window !== 'undefined' && 'DeviceOrientationEvent' in window) {
      window.addEventListener('deviceorientation', handleOrientation, true);
    }

    let animId = 0;
    let elapsed = 0;
    const animate = () => {
      animId = requestAnimationFrame(animate);
      elapsed += 0.016;

      group.rotation.x += (targetRotRef.current.x - group.rotation.x) * 0.16;
      group.rotation.y += (targetRotRef.current.y - group.rotation.y) * 0.16;

      const camTargetX = parallaxTargetRef.current.x * 0.22;
      const camTargetY = 0.1 - parallaxTargetRef.current.y * 0.12;
      camera.position.x += (camTargetX - camera.position.x) * 0.1;
      camera.position.y += (camTargetY - camera.position.y) * 0.1;
      camera.lookAt(0, -0.04, 0);

      if (spatialRig) {
        for (const tile of spatialRig.tiles) {
          const half = tile.wrapWidth / 2;
          // 随时间稳定向左 (-X) 流动，并实时贴合凹弧形环绕曲线
          let x = (tile.baseX - elapsed * tile.speed + half) % tile.wrapWidth;
          if (x < 0) x += tile.wrapWidth;
          const worldX = x - half;
          tile.mesh.position.x = worldX;
          tile.mesh.position.z = tile.baseZ + tile.curvature * worldX * worldX;
          tile.mesh.rotation.y = -Math.atan(2 * tile.curvature * worldX);
        }
        spatialRig.midGroup.rotation.x = -parallaxTargetRef.current.y * 0.025;
        spatialRig.backGroup.rotation.x = -parallaxTargetRef.current.y * 0.014;
      }

      renderer.render(scene, camera);
    };
    animate();

    const handleResize = () => {
      if (!container) return;
      const nw = Math.max(container.clientWidth, 160);
      const nh = Math.max(container.clientHeight, 160);
      camera.aspect = nw / nh;
      camera.updateProjectionMatrix();
      renderer.setSize(nw, nh);
    };
    window.addEventListener('resize', handleResize);
    const resizeObs = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handleResize) : null;
    resizeObs?.observe(container);

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', handleResize);
      resizeObs?.disconnect();
      if (typeof window !== 'undefined' && 'DeviceOrientationEvent' in window) {
        window.removeEventListener('deviceorientation', handleOrientation, true);
      }
      groupRef.current = null;
      ringMatRef.current = null;
      renderer.dispose();
      container.innerHTML = '';
    };
  }, [height, showRing, spatialBg]);

  // Effect B：轻量级刷新前景 3D 展品模型与贴图，零上下文卡顿
  useEffect(() => {
    const group = groupRef.current;
    const loader = texLoaderRef.current;
    if (!group || !loader) return;

    group.clear();

    if (ringMatRef.current) {
      ringMatRef.current.color.set(game.accent || '#38bdf8');
    }

    const dim = PLATFORM_DIMENSIONS[game.platformId] || {
      box: [0.96, 1.34, 0.2],
      cart: [1.02, 0.68, 0.15],
      shell: '#2a303c',
    };

    const fallbackFront = makeFallbackCover(game.title, game.titleEn, game.platformShort, game.accent);
    const fallbackShot = makeFallbackScreenshot(game.title, game.platformShort, game.accent);
    const fallbackWheel = makeFallbackWheel(game.title, game.titleEn, game.platformShort, game.accent);
    const frontUrl = game.media?.cover || fallbackFront;
    const backUrl = game.media?.backCover || frontUrl;
    const spineUrl = game.media?.spine || frontUrl;
    const labelUrl = game.media?.cartLabel || game.media?.cart || frontUrl;
    const screenUrl = game.media?.screenshot || game.media?.cover || fallbackShot;
    const wheelUrl = game.media?.wheel || fallbackWheel;

    const loadTex = (url: string, fbUrl = fallbackFront) => {
      const tex = loader.load(url, undefined, undefined, () => {
        if (url !== fbUrl) {
          loader.load(fbUrl, (fbTex) => {
            tex.image = fbTex.image;
            tex.needsUpdate = true;
          });
        }
      });
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    };

    let cancelGlbLoad: (() => void) | null = null;

    if (modelMode === 'vc') {
      const screenTex = loadTex(screenUrl, fallbackShot);
      const frontTex = loadTex(frontUrl, fallbackFront);
      const backTex = loadTex(backUrl, fallbackFront);
      const spineTex = loadTex(spineUrl, fallbackFront);
      const labelTex = loadTex(labelUrl, fallbackFront);
      const wheelTex = loadTex(wheelUrl, fallbackWheel);

      const diorama = buildVcConsoleStage(game, {
        screenTex,
        frontTex,
        backTex,
        spineTex,
        labelTex,
        wheelTex,
      });
      group.add(diorama);
      group.position.set(0, -0.02, 0);

      const customGlb = resolveCustomGlbUrl(game);
      if (customGlb) {
        cancelGlbLoad = loadCustomGlbModel(customGlb, screenTex, labelTex, (glbRoot) => {
          group.clear();
          group.add(glbRoot);
        });
      }
    } else if (modelMode === 'box') {
      const [bw, bh, bd] = dim.box;
      const boxGeo = new THREE.BoxGeometry(bw, bh, bd);
      const edgeMat = new THREE.MeshStandardMaterial({ color: 0x161b24, roughness: 0.6 });
      const frontMat = new THREE.MeshStandardMaterial({ map: loadTex(frontUrl), roughness: 0.42 });
      const backMat = new THREE.MeshStandardMaterial({ map: loadTex(backUrl), roughness: 0.48 });
      const spineMat = new THREE.MeshStandardMaterial({ map: loadTex(spineUrl), roughness: 0.48 });
      const boxMesh = new THREE.Mesh(boxGeo, [edgeMat, spineMat, edgeMat, edgeMat, frontMat, backMat]);
      group.add(boxMesh);
      group.position.set(0, -0.02, 0);
    } else {
      const [cw, ch, cd] = dim.cart;
      const shellColor = game.shellColor || dim.shell;
      const shellMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(shellColor),
        roughness: 0.42,
        metalness: 0.14,
      });

      const bodyMesh = new THREE.Mesh(new THREE.BoxGeometry(cw, ch, cd), shellMat);
      group.add(bodyMesh);

      for (let i = 0; i < 4; i++) {
        const rib = new THREE.Mesh(
          new THREE.BoxGeometry(cw * 0.22, ch * 0.04, cd * 1.04),
          new THREE.MeshStandardMaterial({ color: 0x0f131a, roughness: 0.7 })
        );
        rib.position.set(-cw * 0.28 + i * (cw * 0.19), ch * 0.43, 0);
        group.add(rib);
      }

      const labelGeo = new THREE.PlaneGeometry(cw * 0.8, ch * 0.66);
      const labelMat = new THREE.MeshStandardMaterial({
        map: loadTex(labelUrl),
        roughness: 0.3,
      });
      const labelMesh = new THREE.Mesh(labelGeo, labelMat);
      labelMesh.position.set(0, -ch * 0.04, cd / 2 + 0.005);
      group.add(labelMesh);

      if (game.media?.cartBackLabel) {
        const backLabelMat = new THREE.MeshStandardMaterial({
          map: loadTex(game.media.cartBackLabel),
          roughness: 0.4,
        });
        const backLabel = new THREE.Mesh(new THREE.PlaneGeometry(cw * 0.78, ch * 0.56), backLabelMat);
        backLabel.rotation.y = Math.PI;
        backLabel.position.set(0, 0, -cd / 2 - 0.005);
        group.add(backLabel);
      }

      group.position.set(0, -0.06, 0);
    }

    return () => {
      cancelGlbLoad?.();
    };
  }, [
    game.id,
    game.platformId,
    game.shellColor,
    game.accent,
    game.media?.cover,
    game.media?.backCover,
    game.media?.spine,
    game.media?.cartLabel,
    game.media?.cartBackLabel,
    game.media?.screenshot,
    game.media?.wheel,
    game.media?.modelGlb,
    modelMode,
  ]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (!interactive) return;
    if ((e.target as HTMLElement).closest('button, .showcase-3d-float-bar')) return;
    dragRef.current = { active: true, lastX: e.clientX, lastY: e.clientY };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
      const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
      parallaxTargetRef.current = { x: nx, y: ny };
      onParallax?.(nx, ny);
    }
    if (!interactive || !dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.lastX;
    const dy = e.clientY - dragRef.current.lastY;
    dragRef.current.lastX = e.clientX;
    dragRef.current.lastY = e.clientY;
    targetRotRef.current.y += dx * 0.012;
    targetRotRef.current.x = Math.max(-0.8, Math.min(0.8, targetRotRef.current.x + dy * 0.01));
  };

  const onPointerUp = () => {
    dragRef.current.active = false;
  };

  return (
    <div
      className={`showcase-3d ${frameless ? 'is-frameless' : ''} ${interactive ? 'is-interactive' : ''}`}
      style={{ height }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onMouseLeave={() => {
        parallaxTargetRef.current = { x: 0, y: 0 };
        onParallax?.(0, 0);
      }}
    >
      <div ref={containerRef} className="showcase-3d-canvas" />
      {onToggleMode && (
        <div className="showcase-3d-float-bar">
          <span>{interactive ? `手动拖拽旋转 · ${MODEL_LABELS[modelMode]}` : `3D ${MODEL_LABELS[modelMode]}`}</span>
          <span>·</span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleMode();
            }}
          >
            切到{nextModeLabel(modelMode)}
          </button>
        </div>
      )}
    </div>
  );
};
