import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { GameWork } from '../data/games';
import { generateProceduralCoverUrl } from '../utils/proceduralCover';
import { PLATFORM_DATA } from './HallModal';
import { sound } from '../utils/audioEngine';
import walnutPlate from '../assets/plate_walnut.jpg';
import walnutZoomPlate from '../assets/plate_walnut_zoom.jpg';

// 生成纸浆卡纸高频微凹凸法线贴图 (Stage 5.3 典藏材质精修)
let cachedPaperBumpTex: THREE.CanvasTexture | null = null;
function getProceduralPaperBumpTexture(): THREE.CanvasTexture {
  if (cachedPaperBumpTex) return cachedPaperBumpTex;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const imgData = ctx.createImageData(128, 128);
    for (let i = 0; i < imgData.data.length; i += 4) {
      // 细致温润的造纸纤维起伏
      const val = 128 + Math.floor((Math.random() - 0.5) * 32);
      imgData.data[i] = val;
      imgData.data[i + 1] = val;
      imgData.data[i + 2] = val;
      imgData.data[i + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  cachedPaperBumpTex = tex;
  return tex;
}

interface Stage3DProps {
  works: GameWork[];
  activePlatform: string;
  viewMode: 'multi' | 'single';
  aspectRatio: number;
  selectedId: string;
  onSelect: (id: string) => void;
  onOpenVariant: () => void;
}

interface BoxMeshData {
  workId: string;
  mesh: THREE.Mesh;
  targetPos: THREE.Vector3;
  targetRot: THREE.Euler;
  baseX: number;
  isSleeping: boolean;
}

export const Stage3D: React.FC<Stage3DProps> = ({
  works,
  activePlatform,
  viewMode,
  aspectRatio,
  selectedId,
  onSelect,
  onOpenVariant,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const boxesRef = useRef<BoxMeshData[]>([]);
  const spotLightRef = useRef<THREE.SpotLight | null>(null);
  const bgTextureMultiRef = useRef<THREE.Texture | null>(null);
  const bgTextureSingleRef = useRef<THREE.Texture | null>(null);
  const boxesGroupRef = useRef<THREE.Group | null>(null);

  const selectedIdRef = useRef<string>(selectedId);
  selectedIdRef.current = selectedId;
  const viewModeRef = useRef<'multi' | 'single'>(viewMode);
  viewModeRef.current = viewMode;
  const activePlatformRef = useRef<string>(activePlatform);
  activePlatformRef.current = activePlatform;

  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onOpenVariantRef = useRef(onOpenVariant);
  onOpenVariantRef.current = onOpenVariant;

  // 1. 初始化场景基础（相机、灯光、背景、渲染器）
  useEffect(() => {
    if (!containerRef.current) return;
    const container = containerRef.current;
    const width = container.clientWidth;
    const height = container.clientHeight;

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    const textureLoader = new THREE.TextureLoader();
    const bgMulti = textureLoader.load(walnutPlate);
    bgMulti.colorSpace = THREE.SRGBColorSpace;
    bgTextureMultiRef.current = bgMulti;

    const bgSingle = textureLoader.load(walnutZoomPlate);
    bgSingle.colorSpace = THREE.SRGBColorSpace;
    bgTextureSingleRef.current = bgSingle;

    scene.background = viewMode === 'single' ? bgSingle : bgMulti;

    const fv0 = 42;
    const curAspect = width / height;
    const targetFov =
      2 *
      Math.atan(Math.tan((fv0 * Math.PI) / 360) * Math.max(1, (16 / 9) / curAspect)) *
      (180 / Math.PI);

    const camera = new THREE.PerspectiveCamera(targetFov, curAspect, 0.05, 50);
    camera.position.set(0.35, 0.08, viewMode === 'single' ? 1.55 : 2.5);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;

    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    rendererRef.current = renderer;

    container.appendChild(renderer.domElement);

    // 物理布光
    const ambientLight = new THREE.AmbientLight(0xffeedd, 0.6);
    scene.add(ambientLight);

    const spotLight = new THREE.SpotLight(0xfff1db, 4.8);
    spotLight.position.set(0.4, 2.4, 1.8);
    spotLight.angle = Math.PI / 4.8;
    spotLight.penumbra = 0.6;
    spotLight.castShadow = true;
    spotLight.shadow.mapSize.width = 1024;
    spotLight.shadow.mapSize.height = 1024;
    spotLight.shadow.bias = -0.0001;
    scene.add(spotLight);
    spotLightRef.current = spotLight;

    const rimLight = new THREE.DirectionalLight(0xffaa55, 1.3);
    rimLight.position.set(3, 1.5, -0.8);
    scene.add(rimLight);

    const fillLight = new THREE.DirectionalLight(0xd9c0a3, 0.4);
    fillLight.position.set(-2, 0.5, 1.5);
    scene.add(fillLight);

    // 北美黑胡桃木平整层板
    const shelfGeo = new THREE.BoxGeometry(10.0, 0.038, 0.55);
    const shelfMat = new THREE.MeshStandardMaterial({
      color: 0x1f140e,
      roughness: 0.68,
      metalness: 0.08,
    });
    const shelfMesh = new THREE.Mesh(shelfGeo, shelfMat);
    shelfMesh.position.set(0.35, -0.22, 0);
    shelfMesh.receiveShadow = true;
    scene.add(shelfMesh);

    // 2700K 线性暖光内嵌灯带 (§4.3.1)
    const ledGeo = new THREE.BoxGeometry(10.0, 0.005, 0.012);
    const ledMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xffb055,
      emissiveIntensity: 3.6,
      roughness: 0.2,
    });
    const ledMesh = new THREE.Mesh(ledGeo, ledMat);
    ledMesh.position.set(0.35, -0.237, 0.24);
    scene.add(ledMesh);

    // 层架下沿柔和漫射射灯
    const shelfDownLight = new THREE.PointLight(0xffa23a, 1.4, 2.0);
    shelfDownLight.position.set(0.35, -0.27, 0.25);
    scene.add(shelfDownLight);

    // 卡盒 Group 容器
    const boxesGroup = new THREE.Group();
    boxesGroupRef.current = boxesGroup;
    scene.add(boxesGroup);

    // 射线拾取
    const raycaster = new THREE.Raycaster();
    const mouse = new THREE.Vector2();

    const getIntersectedMesh = (event: MouseEvent): THREE.Mesh | null => {
      if (!cameraRef.current || !rendererRef.current) return null;
      const rect = rendererRef.current.domElement.getBoundingClientRect();
      mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(mouse, cameraRef.current);

      const interactiveMeshes = boxesRef.current.map((b) => b.mesh);
      const intersects = raycaster.intersectObjects(interactiveMeshes, false);
      if (intersects.length > 0) {
        return intersects[0].object as THREE.Mesh;
      }
      return null;
    };

    const handlePointerMove = (event: MouseEvent) => {
      const hit = getIntersectedMesh(event);
      container.style.cursor = hit ? 'pointer' : 'default';
    };

    const handleClick = (event: MouseEvent) => {
      const hit = getIntersectedMesh(event);
      if (hit && hit.userData.workId) {
        const clickedId = String(hit.userData.workId);
        if (clickedId === selectedIdRef.current) {
          sound.playCartridgeSnap();
          onOpenVariantRef.current();
        } else {
          sound.playSelect();
          onSelectRef.current(clickedId);
        }
      }
    };

    renderer.domElement.addEventListener('mousemove', handlePointerMove);
    renderer.domElement.addEventListener('click', handleClick);

    const handleResize = () => {
      if (!containerRef.current || !rendererRef.current || !cameraRef.current) return;
      const w = containerRef.current.clientWidth;
      const h = containerRef.current.clientHeight;
      const aspect = w / h;
      cameraRef.current.aspect = aspect;
      cameraRef.current.fov =
        2 *
        Math.atan(Math.tan((fv0 * Math.PI) / 360) * Math.max(1, (16 / 9) / aspect)) *
        (180 / Math.PI);
      cameraRef.current.updateProjectionMatrix();
      rendererRef.current.setSize(w, h);
      renderer.shadowMap.needsUpdate = true;
    };
    window.addEventListener('resize', handleResize);

    // 动画渲染主循环
    let animId: number;
    let targetCameraX = 0.35;
    let targetCameraZ = viewMode === 'single' ? 1.55 : 2.5;

    const animate = () => {
      animId = requestAnimationFrame(animate);
      const t = performance.now() * 0.001;
      const isSingle = viewModeRef.current === 'single';

      const activeBoxData = boxesRef.current.find(
        (b) => String(b.workId) === String(selectedIdRef.current)
      );

      if (isSingle && activeBoxData) {
        targetCameraX = activeBoxData.baseX;
        targetCameraZ = 1.45;
      } else {
        targetCameraX = 0.38;
        targetCameraZ = 2.45;
      }

      const camDiffX = targetCameraX - camera.position.x;
      const camDiffZ = targetCameraZ - camera.position.z;
      let isSceneMoving = Math.abs(camDiffX) > 0.002 || Math.abs(camDiffZ) > 0.002;

      camera.position.x += camDiffX * 0.08;
      camera.position.z += camDiffZ * 0.08;

      if (spotLightRef.current && activeBoxData) {
        const spotTargetX = activeBoxData.mesh.position.x;
        spotLightRef.current.target.position.set(spotTargetX, -0.06, 0.15);
        spotLightRef.current.target.updateMatrixWorld();
        spotLightRef.current.position.x += (spotTargetX - spotLightRef.current.position.x) * 0.08;
      }

      boxesRef.current.forEach((boxData) => {
        const isSelected = String(boxData.workId) === String(selectedIdRef.current);
        const mesh = boxData.mesh;

        if (isSelected) {
          const breatheY = Math.sin(t * 1.6) * 0.0035;
          const breatheRot = Math.sin(t * 1.2) * 0.012;

          boxData.targetPos.set(boxData.baseX, -0.05 + breatheY, 0.22);
          boxData.targetRot.set(-0.04, 0.35 + breatheRot, 0);
          boxData.isSleeping = false;
          isSceneMoving = true;
        } else {
          boxData.targetPos.set(boxData.baseX, -0.08, 0);
          boxData.targetRot.set(0, 0, 0);
        }

        const dist = mesh.position.distanceTo(boxData.targetPos);
        if (dist > 0.001 || !boxData.isSleeping) {
          mesh.position.lerp(boxData.targetPos, 0.1);
          mesh.rotation.x += (boxData.targetRot.x - mesh.rotation.x) * 0.1;
          mesh.rotation.y += (boxData.targetRot.y - mesh.rotation.y) * 0.1;
          mesh.rotation.z += (boxData.targetRot.z - mesh.rotation.z) * 0.1;

          if (dist > 0.002) isSceneMoving = true;
          if (dist < 0.0008 && !isSelected) {
            boxData.isSleeping = true;
          }
        }
      });

      if (isSceneMoving) {
        renderer.shadowMap.needsUpdate = true;
      }

      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', handleResize);
      renderer.domElement.removeEventListener('mousemove', handlePointerMove);
      renderer.domElement.removeEventListener('click', handleClick);
      renderer.dispose();
      if (container && renderer.domElement) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  // 2. 阶段二重点：参数化卡盒几何体与多机种专属尺寸适配 (§4.4)
  useEffect(() => {
    if (!boxesGroupRef.current || !sceneRef.current) return;
    const group = boxesGroupRef.current;

    while (group.children.length > 0) {
      const child = group.children[0] as THREE.Mesh;
      group.remove(child);
      if (child.geometry) child.geometry.dispose();
    }
    boxesRef.current = [];

    if (!works || works.length === 0) return;

    const textureLoader = new THREE.TextureLoader();
    const platInfo = PLATFORM_DATA.find((p) => p.id === activePlatform) || PLATFORM_DATA[1];

    // 参数化盒体尺寸矩阵 (§4.4.1)
    // GB: 竖纸盒 (0.22 x 0.28 x 0.052)
    // FC: 横纸盒 (0.31 x 0.20 x 0.050)
    // SFC: 日本原装高立盒 (0.21 x 0.36 x 0.058)
    // GBA: 紧凑正方纸盒 (0.25 x 0.25 x 0.048)
    // N64: 宽大厚重横盒 (0.35 x 0.25 x 0.062)
    let boxW = 0.22;
    let boxH = 0.28;
    let boxD = 0.052;
    let spacing = 0.19;

    switch (activePlatform) {
      case 'famicom':
        boxW = 0.31;
        boxH = 0.20;
        boxD = 0.050;
        spacing = 0.24;
        break;
      case 'sfc':
        boxW = 0.21;
        boxH = 0.36;
        boxD = 0.058;
        spacing = 0.19;
        break;
      case 'gba':
        boxW = 0.25;
        boxH = 0.25;
        boxD = 0.048;
        spacing = 0.21;
        break;
      case 'n64':
        boxW = 0.35;
        boxH = 0.25;
        boxD = 0.062;
        spacing = 0.27;
        break;
      case 'gb':
      default:
        boxW = 0.22;
        boxH = 0.28;
        boxD = 0.052;
        spacing = 0.19;
        break;
    }

    const boxGeo = new THREE.BoxGeometry(boxW, boxH, boxD);
    const paperBump = getProceduralPaperBumpTexture();

    const cardboardMat = new THREE.MeshStandardMaterial({
      color: 0x241a14,
      roughness: 0.58,
      metalness: 0.05,
      bumpMap: paperBump,
      bumpScale: 0.0018,
    });

    const total = works.length;
    const centerIndex = (total - 1) / 2;
    const newBoxes: BoxMeshData[] = [];

    works.forEach((game, index) => {
      const defaultVariant = game.variants?.[game.defaultVariantIndex] || game.variants?.[0];
      const isFav = Boolean(game.isFavorite);

      // 提取或生成正面贴图
      let frontUrl = defaultVariant?.frontCover;
      if (!frontUrl) {
        frontUrl = generateProceduralCoverUrl({
          titleZh: game.titleZh,
          titleOriginal: game.titleOriginal,
          platformId: activePlatform,
          platformName: platInfo.name,
          year: game.releaseYear,
          accentColor: platInfo.accent,
          isSpine: false,
        });
      }

      // 提取或生成书脊贴图
      let sideUrl = defaultVariant?.sideCover;
      if (!sideUrl) {
        sideUrl = generateProceduralCoverUrl({
          titleZh: game.titleZh,
          titleOriginal: game.titleOriginal,
          platformId: activePlatform,
          platformName: platInfo.name,
          year: game.releaseYear,
          accentColor: platInfo.accent,
          isSpine: true,
        });
      }

      const frontTex = textureLoader.load(frontUrl);
      frontTex.colorSpace = THREE.SRGBColorSpace;
      frontTex.generateMipmaps = true;

      // 阶段 5.3：典藏特装覆膜与微反光质感 (收藏绝品赋予局部高光亮膜/金属微光)
      const frontMat = new THREE.MeshStandardMaterial({
        map: frontTex,
        bumpMap: paperBump,
        bumpScale: isFav ? 0.0007 : 0.0014,
        roughness: isFav ? 0.22 : 0.38,
        metalness: isFav ? 0.16 : 0.04,
      });

      const sideTex = textureLoader.load(sideUrl);
      sideTex.colorSpace = THREE.SRGBColorSpace;
      sideTex.generateMipmaps = true;
      const sideMat = new THREE.MeshStandardMaterial({
        map: sideTex,
        bumpMap: paperBump,
        bumpScale: 0.0012,
        roughness: 0.36,
        metalness: 0.04,
      });

      let backMat = cardboardMat;
      if (defaultVariant?.backCover) {
        const backTex = textureLoader.load(defaultVariant.backCover);
        backTex.colorSpace = THREE.SRGBColorSpace;
        backTex.generateMipmaps = true;
        backMat = new THREE.MeshStandardMaterial({
          map: backTex,
          bumpMap: paperBump,
          bumpScale: 0.0015,
          roughness: 0.44,
          metalness: 0.04,
        });
      }

      const materials = [
        cardboardMat, // +X
        sideMat,      // -X (书脊)
        cardboardMat, // +Y
        cardboardMat, // -Y
        frontMat,     // +Z (正面)
        backMat,      // -Z (背面)
      ];

      const mesh = new THREE.Mesh(boxGeo, materials);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData = { workId: game.id };

      const baseX = 0.42 + (index - centerIndex) * spacing;
      mesh.position.set(baseX, -0.08, 0);
      group.add(mesh);

      newBoxes.push({
        workId: String(game.id),
        mesh,
        baseX,
        targetPos: new THREE.Vector3(baseX, -0.08, 0),
        targetRot: new THREE.Euler(0, 0, 0),
        isSleeping: false,
      });
    });

    boxesRef.current = newBoxes;
    if (rendererRef.current) {
      rendererRef.current.shadowMap.needsUpdate = true;
    }
  }, [works, activePlatform]);

  useEffect(() => {
    if (!sceneRef.current) return;
    if (viewMode === 'single' && bgTextureSingleRef.current) {
      sceneRef.current.background = bgTextureSingleRef.current;
    } else if (viewMode === 'multi' && bgTextureMultiRef.current) {
      sceneRef.current.background = bgTextureMultiRef.current;
    }
    if (rendererRef.current) {
      rendererRef.current.shadowMap.needsUpdate = true;
    }
  }, [viewMode]);

  return (
    <div
      ref={containerRef}
      style={{
        width: '100%',
        height: '100%',
        position: 'absolute',
        inset: 0,
        zIndex: 1,
      }}
    />
  );
};
