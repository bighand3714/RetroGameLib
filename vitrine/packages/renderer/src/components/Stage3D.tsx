import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { GameWork, GameVariant } from '../data/games';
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
  variantId: string;
  variantIndex: number;
  mesh: THREE.Mesh;
  targetPos: THREE.Vector3;
  targetRot: THREE.Euler;
  baseX: number;
  rowTop: number;
  boxHeight: number;
  isSleeping: boolean;
}

// 方案 §4.3.1：三层无栏杆胡桃木层板（层间距压紧，接近实体书架）
const SHELF_TOPS = [0.18, -0.21, -0.60];
const SHELF_DEPTH = 0.55;
const SPINE_ROTATION = Math.PI / 2;
// 大库性能保护：只渲染焦点附近的书架窗口，避免一次创建数百个盒子/贴图把渲染线程卡死
const MAX_SHELF_BOXES = 36;

function makeVariantFallback(work: GameWork, index: number): GameVariant {
  const isSpine = false;
  return {
    id: `${work.id}-fallback-${index}`,
    region: 'WORLD',
    regionLabel: '世界版',
    romCode: '',
    fileName: '',
    releaseDate: '',
    fileSize: '',
    crc32: '',
    frontCover: generateProceduralCoverUrl({
      titleZh: work.titleZh,
      titleOriginal: work.titleOriginal,
      platformId: work.platformId || 'unknown',
      platformName: work.platformId || 'ARCHIVE',
      year: work.releaseYear,
      accentColor: '#E8A75D',
      isSpine,
    }),
    sideCover: generateProceduralCoverUrl({
      titleZh: work.titleZh,
      titleOriginal: work.titleOriginal,
      platformId: work.platformId || 'unknown',
      platformName: work.platformId || 'ARCHIVE',
      year: work.releaseYear,
      accentColor: '#E8A75D',
      isSpine: true,
    }),
    backCover: '',
    cartridge: '',
    manualPdf: '',
    description: '',
  };
}

export const Stage3D: React.FC<Stage3DProps> = ({
  works,
  activePlatform,
  viewMode,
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
  const shelfObjectsRef = useRef<THREE.Object3D[]>([]);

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

  // 1. 初始化场景基础（相机、灯光、三层背景、渲染器）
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

    scene.background = bgMulti;

    const fv0 = 42;
    const curAspect = width / height;
    const targetFov =
      2 *
      Math.atan(Math.tan((fv0 * Math.PI) / 360) * Math.max(1, (16 / 9) / curAspect)) *
      (180 / Math.PI);

    const camera = new THREE.PerspectiveCamera(targetFov, curAspect, 0.05, 50);
    camera.position.set(0.42, -0.18, 2.35);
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
    scene.add(new THREE.AmbientLight(0xffeedd, 0.55));

    const spotLight = new THREE.SpotLight(0xfff1db, 4.6);
    spotLight.position.set(0.42, 2.4, 2.1);
    spotLight.angle = Math.PI / 4.8;
    spotLight.penumbra = 0.62;
    spotLight.castShadow = true;
    spotLight.shadow.mapSize.width = 1024;
    spotLight.shadow.mapSize.height = 1024;
    spotLight.shadow.bias = -0.0001;
    scene.add(spotLight);
    spotLightRef.current = spotLight;

    const rimLight = new THREE.DirectionalLight(0xffaa55, 1.15);
    rimLight.position.set(3, 1.5, -0.8);
    scene.add(rimLight);

    const fillLight = new THREE.DirectionalLight(0xd9c0a3, 0.35);
    fillLight.position.set(-2, 0.5, 1.5);
    scene.add(fillLight);

    // 方案 §4.3.1：三块无栏杆胡桃木层板 + 每层 2700K 灯带
    const shelfGeo = new THREE.BoxGeometry(10.0, 0.035, SHELF_DEPTH);
    shelfGeo.userData.shared = true;
    const shelfMat = new THREE.MeshStandardMaterial({
      color: 0x1f140e,
      roughness: 0.68,
      metalness: 0.08,
    });

    const ledGeo = new THREE.BoxGeometry(10.0, 0.005, 0.012);
    const ledMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xffb055,
      emissiveIntensity: 3.6,
      roughness: 0.2,
    });

    for (const top of SHELF_TOPS) {
      const shelfMesh = new THREE.Mesh(shelfGeo, shelfMat);
      shelfMesh.position.set(0.42, top - 0.0175, 0);
      shelfMesh.receiveShadow = true;
      shelfMesh.userData.shelfTop = top;
      scene.add(shelfMesh);
      shelfObjectsRef.current.push(shelfMesh);

      const ledMesh = new THREE.Mesh(ledGeo, ledMat);
      ledMesh.position.set(0.42, top - 0.034, SHELF_DEPTH / 2 - 0.02);
      ledMesh.userData.shelfTop = top;
      scene.add(ledMesh);
      shelfObjectsRef.current.push(ledMesh);

      const shelfDownLight = new THREE.PointLight(0xffa23a, 0.9, 2.2);
      shelfDownLight.position.set(0.42, top - 0.16, 0.28);
      scene.add(shelfDownLight);
    }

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

      const interactiveMeshes = boxesRef.current.map((box) => box.mesh);
      const intersects = raycaster.intersectObjects(interactiveMeshes, false);
      return intersects.length > 0 ? (intersects[0].object as THREE.Mesh) : null;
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
      rendererRef.current.shadowMap.needsUpdate = true;
    };
    window.addEventListener('resize', handleResize);

    // 动画渲染主循环
    let animId: number;
    let targetCameraX = 0.42;
    let targetCameraY = -0.18;
    let targetCameraZ = 2.35;

    const animate = () => {
      animId = requestAnimationFrame(animate);
      const t = performance.now() * 0.001;
      const isSingle = viewModeRef.current === 'single';

      const selectedBoxes = boxesRef.current.filter(
        (box) => String(box.workId) === String(selectedIdRef.current)
      );
      const selectedBox = selectedBoxes.find((box) => box.variantIndex === 0) || selectedBoxes[0];

      // 单行模式：只保留当前焦点所在的一层书架与盒体，其余层隐藏（方案 §4.3.2）
      const singleRowTop = isSingle && selectedBox ? selectedBox.rowTop : null;
      boxesRef.current.forEach((box) => {
        box.mesh.visible =
          !isSingle || singleRowTop === null || Math.abs(box.rowTop - singleRowTop) < 0.001;
      });
      shelfObjectsRef.current.forEach((object) => {
        const shelfTop = object.userData.shelfTop as number | undefined;
        object.visible =
          !isSingle || singleRowTop === null || shelfTop === undefined || Math.abs(shelfTop - singleRowTop) < 0.001;
      });

      if (isSingle && selectedBox) {
        targetCameraX = selectedBox.baseX;
        targetCameraY = selectedBox.rowTop + selectedBox.boxHeight / 2;
        targetCameraZ = 1.35;
      } else {
        targetCameraX = 0.42;
        targetCameraY = -0.18;
        targetCameraZ = 2.35;
      }

      const camDiffX = targetCameraX - camera.position.x;
      const camDiffY = targetCameraY - camera.position.y;
      const camDiffZ = targetCameraZ - camera.position.z;
      let isSceneMoving =
        Math.abs(camDiffX) > 0.002 || Math.abs(camDiffY) > 0.002 || Math.abs(camDiffZ) > 0.002;

      camera.position.x += camDiffX * 0.08;
      camera.position.y += camDiffY * 0.08;
      camera.position.z += camDiffZ * 0.08;

      if (spotLightRef.current && selectedBox) {
        const spotTargetX = selectedBox.mesh.position.x;
        const spotTargetY = selectedBox.rowTop + selectedBox.boxHeight * 0.45;
        spotLightRef.current.target.position.set(spotTargetX, spotTargetY, 0.15);
        spotLightRef.current.target.updateMatrixWorld();
        spotLightRef.current.position.x += (spotTargetX - spotLightRef.current.position.x) * 0.08;
      }

      boxesRef.current.forEach((boxData) => {
        const selectedWork = String(boxData.workId) === String(selectedIdRef.current);
        const isFocusedBox = selectedBox === boxData;
        const mesh = boxData.mesh;
        const centerY = boxData.rowTop + boxData.boxHeight / 2;

        if (isFocusedBox) {
          const breatheY = Math.sin(t * 1.6) * 0.0035;
          const breatheRot = Math.sin(t * 1.2) * 0.012;
          boxData.targetPos.set(boxData.baseX, centerY + 0.035 + breatheY, 0.24);
          boxData.targetRot.set(-0.04, 0.08 + breatheRot, 0);
          boxData.isSleeping = false;
          isSceneMoving = true;
        } else if (selectedWork) {
          // 同一作品的其他区域版本：仍以书脊朝向镜头，但略微抽出
          boxData.targetPos.set(boxData.baseX, centerY, 0.055);
          boxData.targetRot.set(0, SPINE_ROTATION, 0);
          boxData.isSleeping = false;
        } else {
          boxData.targetPos.set(boxData.baseX, centerY, 0);
          boxData.targetRot.set(0, SPINE_ROTATION, 0);
        }

        const distance = mesh.position.distanceTo(boxData.targetPos);
        if (distance > 0.001 || !boxData.isSleeping) {
          mesh.position.lerp(boxData.targetPos, 0.1);
          mesh.rotation.x += (boxData.targetRot.x - mesh.rotation.x) * 0.1;
          mesh.rotation.y += (boxData.targetRot.y - mesh.rotation.y) * 0.1;
          mesh.rotation.z += (boxData.targetRot.z - mesh.rotation.z) * 0.1;

          if (distance > 0.002) isSceneMoving = true;
          if (distance < 0.0008 && !isFocusedBox) boxData.isSleeping = true;
        }
      });

      if (isSceneMoving) renderer.shadowMap.needsUpdate = true;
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

  // 2. 三层书架 + 多版本盒体：每个 release 占一个书脊位
  useEffect(() => {
    if (!boxesGroupRef.current || !sceneRef.current) return;
    const group = boxesGroupRef.current;

    while (group.children.length > 0) {
      const child = group.children[0] as THREE.Mesh;
      group.remove(child);
      child.geometry?.dispose();
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) {
        const mat = material as THREE.MeshStandardMaterial;
        mat.map?.dispose();
        // paperBump 是跨刷新的共享纹理，不能随单个材质释放
        mat.dispose();
      }
    }
    boxesRef.current = [];

    if (!works || works.length === 0) return;

    const textureLoader = new THREE.TextureLoader();
    const platInfo = PLATFORM_DATA.find((p) => p.id === activePlatform) || PLATFORM_DATA[1];

    // 竖排卡带采用“书脊贴书脊”的紧凑排布：间距 = 盒厚 + 6mm 微缝
    let boxW = 0.22;
    let boxH = 0.28;
    let boxD = 0.052;
    let spacing = boxD + 0.006;

    switch (activePlatform) {
      case 'famicom':
        boxW = 0.31;
        boxH = 0.20;
        boxD = 0.050;
        spacing = boxD + 0.006;
        break;
      case 'sfc':
        boxW = 0.21;
        boxH = 0.36;
        boxD = 0.058;
        spacing = boxD + 0.006;
        break;
      case 'gba':
        boxW = 0.25;
        boxH = 0.25;
        boxD = 0.048;
        spacing = boxD + 0.006;
        break;
      case 'n64':
        boxW = 0.35;
        boxH = 0.25;
        boxD = 0.062;
        spacing = boxD + 0.006;
        break;
      case 'gb':
      default:
        boxW = 0.22;
        boxH = 0.28;
        boxD = 0.052;
        spacing = boxD + 0.006;
        break;
    }

    const paperBump = getProceduralPaperBumpTexture();
    const cardboardMat = new THREE.MeshStandardMaterial({
      color: 0x241a14,
      roughness: 0.58,
      metalness: 0.05,
      bumpMap: paperBump,
      bumpScale: 0.0018,
    });

    // 每个 release 都作为书架上的一个独立条目；大库只取焦点附近的窗口。
    const allShelfItems = works.flatMap((work) => {
      const variants = work.variants && work.variants.length > 0 ? work.variants : [makeVariantFallback(work, 0)];
      return variants.map((variant, variantIndex) => ({ work, variant, variantIndex }));
    });

    let windowStart = 0;
    if (allShelfItems.length > MAX_SHELF_BOXES) {
      const selectedIndex = allShelfItems.findIndex(
        (item) => String(item.work.id) === String(selectedId)
      );
      const anchor = selectedIndex >= 0 ? selectedIndex : 0;
      windowStart = Math.max(
        0,
        Math.min(allShelfItems.length - MAX_SHELF_BOXES, anchor - Math.floor(MAX_SHELF_BOXES / 2))
      );
    }
    const shelfItems = allShelfItems.slice(windowStart, windowStart + MAX_SHELF_BOXES);

    const total = shelfItems.length;
    const rowCount = Math.min(SHELF_TOPS.length, Math.max(1, total));
    const columns = Math.max(1, Math.ceil(total / rowCount));

    shelfItems.forEach(({ work, variant, variantIndex }, index) => {
      const row = Math.floor(index / columns);
      const col = index % columns;
      const rowItems = Math.min(columns, total - row * columns);
      const centerCol = (rowItems - 1) / 2;
      const rowTop = SHELF_TOPS[Math.min(row, SHELF_TOPS.length - 1)];
      const centerY = rowTop + boxH / 2;
      const baseX = 0.42 + (col - centerCol) * spacing;

      // 只有焦点盒需要正面封面贴图；其余盒子书脊朝外，正面不可见。
      // 这样 FC 大库不需要一次解码几十张封面，避免渲染线程卡死/显存爆掉。
      const isFocusedBox =
        String(work.id) === String(selectedId) && variantIndex === 0;

      const sideUrl = variant.sideCover || generateProceduralCoverUrl({
        titleZh: work.titleZh,
        titleOriginal: work.titleOriginal,
        platformId: activePlatform,
        platformName: platInfo.name,
        year: work.releaseYear,
        accentColor: platInfo.accent,
        isSpine: true,
      });

      let frontMat = cardboardMat;
      if (isFocusedBox) {
        const frontUrl = variant.frontCover || generateProceduralCoverUrl({
          titleZh: work.titleZh,
          titleOriginal: work.titleOriginal,
          platformId: activePlatform,
          platformName: platInfo.name,
          year: work.releaseYear,
          accentColor: platInfo.accent,
          isSpine: false,
        });
        const frontTex = textureLoader.load(frontUrl);
        frontTex.colorSpace = THREE.SRGBColorSpace;
        frontTex.generateMipmaps = true;
        frontMat = new THREE.MeshStandardMaterial({
          map: frontTex,
          bumpMap: paperBump,
          bumpScale: 0.0012,
          roughness: 0.38,
          metalness: 0.04,
        });
      }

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

      // BoxGeometry 材质顺序：+X, -X(书脊), +Y, -Y, +Z(正面), -Z(背面)
      const materials = [cardboardMat, sideMat, cardboardMat, cardboardMat, frontMat, cardboardMat];
      const boxGeo = new THREE.BoxGeometry(boxW, boxH, boxD);
      const mesh = new THREE.Mesh(boxGeo, materials);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData = { workId: work.id, variantId: variant.id, variantIndex };
      mesh.position.set(baseX, centerY, 0);
      mesh.rotation.set(0, SPINE_ROTATION, 0);
      group.add(mesh);

      boxesRef.current.push({
        workId: String(work.id),
        variantId: variant.id,
        variantIndex,
        mesh,
        baseX,
        rowTop,
        boxHeight: boxH,
        targetPos: new THREE.Vector3(baseX, centerY, 0),
        targetRot: new THREE.Euler(0, SPINE_ROTATION, 0),
        isSleeping: false,
      });
    });

    if (rendererRef.current) {
      rendererRef.current.shadowMap.needsUpdate = true;
    }
  }, [works, activePlatform, selectedId]);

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
