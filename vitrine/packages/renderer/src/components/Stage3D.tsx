import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { GAME_CATALOG, GameWork } from '../data/games';
import walnutPlate from '../assets/plate_walnut.jpg';
import walnutZoomPlate from '../assets/plate_walnut_zoom.jpg';

interface Stage3DProps {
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
}

export const Stage3D: React.FC<Stage3DProps> = ({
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

  // 记录选中的作品 ID，用于内部动画引用
  const selectedIdRef = useRef<string>(selectedId);
  selectedIdRef.current = selectedId;
  const viewModeRef = useRef<'multi' | 'single'>(viewMode);
  viewModeRef.current = viewMode;

  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onOpenVariantRef = useRef(onOpenVariant);
  onOpenVariantRef.current = onOpenVariant;

  useEffect(() => {
    if (!containerRef.current) return;
    const container = containerRef.current;
    const width = container.clientWidth;
    const height = container.clientHeight;

    // 1. 初始化场景与背景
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

    // 2. 动态 FOV 摄像机
    const fv0 = 42;
    const curAspect = width / height;
    const targetFov =
      2 *
      Math.atan(Math.tan((fv0 * Math.PI) / 360) * Math.max(1, (16 / 9) / curAspect)) *
      (180 / Math.PI);

    const camera = new THREE.PerspectiveCamera(targetFov, curAspect, 0.05, 50);
    camera.position.set(0.35, 0.08, viewMode === 'single' ? 1.55 : 2.5);
    cameraRef.current = camera;

    // 3. WebGL 渲染器
    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    rendererRef.current = renderer;

    container.appendChild(renderer.domElement);

    // 4. 灯光系统 (§7.6: 典藏黑胡桃展厅物理布光)
    // 4.1 环境微光
    const ambientLight = new THREE.AmbientLight(0xffeedd, 0.55);
    scene.add(ambientLight);

    // 4.2 3000K 主聚焦射灯（跟随选中卡盒）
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

    // 4.3 暖金色侧逆光
    const rimLight = new THREE.DirectionalLight(0xffaa55, 1.3);
    rimLight.position.set(3, 1.5, -0.8);
    scene.add(rimLight);

    // 4.4 弱底面漫反射补光
    const fillLight = new THREE.DirectionalLight(0xd9c0a3, 0.4);
    fillLight.position.set(-2, 0.5, 1.5);
    scene.add(fillLight);

    // 5. 北美黑胡桃木平整层板 (无栏杆 §4.3)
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

    // 6. 生成 9 个 GB 实体包装盒 (带真机尺寸比例与 6 面高精贴图)
    // Game Boy 标准实体纸盒比例：宽 9.8cm, 高 12.5cm, 厚 2.2cm
    const boxW = 0.22;
    const boxH = 0.28;
    const boxD = 0.052;
    const boxGeo = new THREE.BoxGeometry(boxW, boxH, boxD);

    const cardboardMat = new THREE.MeshStandardMaterial({
      color: 0x241a14,
      roughness: 0.55,
      metalness: 0.05,
    });

    const boxMeshes: BoxMeshData[] = [];
    const total = GAME_CATALOG.length;
    const spacing = 0.19;

    GAME_CATALOG.forEach((game, index) => {
      const defaultVariant = game.variants[game.defaultVariantIndex] || game.variants[0];

      // 异步载入贴图
      const frontTex = textureLoader.load(defaultVariant.frontCover);
      frontTex.colorSpace = THREE.SRGBColorSpace;
      frontTex.generateMipmaps = true;

      const sideTex = textureLoader.load(defaultVariant.sideCover);
      sideTex.colorSpace = THREE.SRGBColorSpace;
      sideTex.generateMipmaps = true;

      const backTex = textureLoader.load(defaultVariant.backCover);
      backTex.colorSpace = THREE.SRGBColorSpace;
      backTex.generateMipmaps = true;

      const frontMat = new THREE.MeshStandardMaterial({
        map: frontTex,
        roughness: 0.38,
        metalness: 0.05,
      });

      const sideMat = new THREE.MeshStandardMaterial({
        map: sideTex,
        roughness: 0.38,
        metalness: 0.05,
      });

      const backMat = new THREE.MeshStandardMaterial({
        map: backTex,
        roughness: 0.42,
        metalness: 0.05,
      });

      // BoxGeometry 面的材质分配:
      // [0]: +X (右侧), [1]: -X (书脊左侧), [2]: +Y (顶部), [3]: -Y (底部), [4]: +Z (正面), [5]: -Z (背面)
      const materials = [
        cardboardMat,
        sideMat,
        cardboardMat,
        cardboardMat,
        frontMat,
        backMat,
      ];

      const mesh = new THREE.Mesh(boxGeo, materials);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData = { workId: game.id };

      // 排架基准位置 (向右侧画廊区域偏移，为左侧 DirectoryPanel 留出空间)
      const centerIndex = (total - 1) / 2;
      const baseX = 0.42 + (index - centerIndex) * spacing;

      mesh.position.set(baseX, -0.08, 0);
      scene.add(mesh);

      boxMeshes.push({
        workId: game.id,
        mesh,
        baseX,
        targetPos: new THREE.Vector3(baseX, -0.08, 0),
        targetRot: new THREE.Euler(0, 0, 0),
      });
    });

    boxesRef.current = boxMeshes;

    // 7. 射线交互拾取 (点击卡盒直接选中，悬停指针变为手型)
    const raycaster = new THREE.Raycaster();
    const mouse = new THREE.Vector2();

    const getIntersectedMesh = (event: MouseEvent): THREE.Mesh | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(mouse, camera);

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
        const clickedId = hit.userData.workId;
        if (clickedId === selectedIdRef.current) {
          // 再次点击已选中的卡盒 -> 打开开盒选版抽屉
          onOpenVariantRef.current();
        } else {
          onSelectRef.current(clickedId);
        }
      }
    };

    renderer.domElement.addEventListener('mousemove', handlePointerMove);
    renderer.domElement.addEventListener('click', handleClick);

    // 8. 窗口尺寸调整自适应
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
    };
    window.addEventListener('resize', handleResize);

    // 9. 动画渲染主循环 (平滑插值移动与呼吸动效)
    let animId: number;
    let targetCameraX = 0.35;
    let targetCameraZ = viewMode === 'single' ? 1.55 : 2.5;

    const animate = () => {
      animId = requestAnimationFrame(animate);
      const t = performance.now() * 0.001;
      const isSingle = viewModeRef.current === 'single';

      // 找到当前选中的卡盒
      const activeBoxData = boxesRef.current.find((b) => b.workId === selectedIdRef.current);

      if (isSingle && activeBoxData) {
        // 单行模式：摄像机平滑横向跟踪当前选中的卡盒 (§4.3 用户定制：连续左向右跑动无换行)
        targetCameraX = activeBoxData.baseX;
        targetCameraZ = 1.45;
      } else {
        // 多行/全局模式：机位居中微偏右，纵览全展台
        targetCameraX = 0.38;
        targetCameraZ = 2.45;
      }

      // 摄像机平滑插值
      camera.position.x += (targetCameraX - camera.position.x) * 0.08;
      camera.position.z += (targetCameraZ - camera.position.z) * 0.08;

      // 聚光灯跟随选中卡盒
      if (spotLightRef.current && activeBoxData) {
        const spotTargetX = activeBoxData.mesh.position.x;
        spotLightRef.current.target.position.set(spotTargetX, -0.06, 0.15);
        spotLightRef.current.target.updateMatrixWorld();
        spotLightRef.current.position.x += (spotTargetX - spotLightRef.current.position.x) * 0.08;
      }

      // 卡盒位置与姿态平滑插值
      boxesRef.current.forEach((boxData) => {
        const isSelected = boxData.workId === selectedIdRef.current;
        const mesh = boxData.mesh;

        if (isSelected) {
          // 选中卡盒：前移 0.22，旋转 20° 展现实体正面封面，略微抬升并伴随微小呼吸动效
          const breatheY = Math.sin(t * 1.6) * 0.004;
          const breatheRot = Math.sin(t * 1.2) * 0.015;

          boxData.targetPos.set(boxData.baseX, -0.05 + breatheY, 0.22);
          boxData.targetRot.set(-0.04, 0.35 + breatheRot, 0);
        } else {
          // 未选卡盒：收回至排架基准线，整齐立放
          boxData.targetPos.set(boxData.baseX, -0.08, 0);
          boxData.targetRot.set(0, 0, 0);
        }

        // 柔和 Lerp 插值
        mesh.position.lerp(boxData.targetPos, 0.1);
        mesh.rotation.x += (boxData.targetRot.x - mesh.rotation.x) * 0.1;
        mesh.rotation.y += (boxData.targetRot.y - mesh.rotation.y) * 0.1;
        mesh.rotation.z += (boxData.targetRot.z - mesh.rotation.z) * 0.1;
      });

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

  // 监听 viewMode 切换更新背景
  useEffect(() => {
    if (!sceneRef.current) return;
    if (viewMode === 'single' && bgTextureSingleRef.current) {
      sceneRef.current.background = bgTextureSingleRef.current;
    } else if (viewMode === 'multi' && bgTextureMultiRef.current) {
      sceneRef.current.background = bgTextureMultiRef.current;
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
