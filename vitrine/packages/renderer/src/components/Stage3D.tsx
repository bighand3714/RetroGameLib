import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { GameWork } from '../data/games';
import walnutPlate from '../assets/plate_walnut.jpg';
import walnutZoomPlate from '../assets/plate_walnut_zoom.jpg';

interface Stage3DProps {
  works: GameWork[];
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
  works,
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

  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onOpenVariantRef = useRef(onOpenVariant);
  onOpenVariantRef.current = onOpenVariant;

  // 初始化场景基础（相机、灯光、背景、渲染器）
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

    // 动态 FOV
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
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    rendererRef.current = renderer;

    container.appendChild(renderer.domElement);

    // 物理布光 (§7.6: 典藏黑胡桃展厅物理布光)
    const ambientLight = new THREE.AmbientLight(0xffeedd, 0.55);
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
          onOpenVariantRef.current();
        } else {
          onSelectRef.current(clickedId);
        }
      }
    };

    renderer.domElement.addEventListener('mousemove', handlePointerMove);
    renderer.domElement.addEventListener('click', handleClick);

    // 窗口尺寸自适应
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

    // 动画渲染主循环
    let animId: number;
    let targetCameraX = 0.35;
    let targetCameraZ = viewMode === 'single' ? 1.55 : 2.5;

    const animate = () => {
      animId = requestAnimationFrame(animate);
      const t = performance.now() * 0.001;
      const isSingle = viewModeRef.current === 'single';

      const activeBoxData = boxesRef.current.find((b) => String(b.workId) === String(selectedIdRef.current));

      if (isSingle && activeBoxData) {
        targetCameraX = activeBoxData.baseX;
        targetCameraZ = 1.45;
      } else {
        targetCameraX = 0.38;
        targetCameraZ = 2.45;
      }

      camera.position.x += (targetCameraX - camera.position.x) * 0.08;
      camera.position.z += (targetCameraZ - camera.position.z) * 0.08;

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
          const breatheY = Math.sin(t * 1.6) * 0.004;
          const breatheRot = Math.sin(t * 1.2) * 0.015;

          boxData.targetPos.set(boxData.baseX, -0.05 + breatheY, 0.22);
          boxData.targetRot.set(-0.04, 0.35 + breatheRot, 0);
        } else {
          boxData.targetPos.set(boxData.baseX, -0.08, 0);
          boxData.targetRot.set(0, 0, 0);
        }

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

  // 当 works 列表更新时，动态重建 3D 卡盒网格
  useEffect(() => {
    if (!boxesGroupRef.current || !sceneRef.current) return;
    const group = boxesGroupRef.current;

    // 清空现有网格
    while (group.children.length > 0) {
      const child = group.children[0] as THREE.Mesh;
      group.remove(child);
      if (child.geometry) child.geometry.dispose();
    }
    boxesRef.current = [];

    if (!works || works.length === 0) return;

    const textureLoader = new THREE.TextureLoader();
    const boxW = 0.22;
    const boxH = 0.28;
    const boxD = 0.052;
    const boxGeo = new THREE.BoxGeometry(boxW, boxH, boxD);

    const cardboardMat = new THREE.MeshStandardMaterial({
      color: 0x241a14,
      roughness: 0.55,
      metalness: 0.05,
    });

    const total = works.length;
    const spacing = 0.19;
    const centerIndex = (total - 1) / 2;

    const newBoxes: BoxMeshData[] = [];

    works.forEach((game, index) => {
      const defaultVariant = game.variants?.[game.defaultVariantIndex] || game.variants?.[0];

      let frontMat = cardboardMat;
      let sideMat = cardboardMat;
      let backMat = cardboardMat;

      if (defaultVariant?.frontCover) {
        const frontTex = textureLoader.load(defaultVariant.frontCover);
        frontTex.colorSpace = THREE.SRGBColorSpace;
        frontTex.generateMipmaps = true;
        frontMat = new THREE.MeshStandardMaterial({ map: frontTex, roughness: 0.38, metalness: 0.05 });
      }

      if (defaultVariant?.sideCover) {
        const sideTex = textureLoader.load(defaultVariant.sideCover);
        sideTex.colorSpace = THREE.SRGBColorSpace;
        sideTex.generateMipmaps = true;
        sideMat = new THREE.MeshStandardMaterial({ map: sideTex, roughness: 0.38, metalness: 0.05 });
      }

      if (defaultVariant?.backCover) {
        const backTex = textureLoader.load(defaultVariant.backCover);
        backTex.colorSpace = THREE.SRGBColorSpace;
        backTex.generateMipmaps = true;
        backMat = new THREE.MeshStandardMaterial({ map: backTex, roughness: 0.42, metalness: 0.05 });
      }

      const materials = [
        cardboardMat, // +X
        sideMat,      // -X (书脊)
        cardboardMat, // +Y
        cardboardMat, // -Y
        frontMat,     // +Z (封面)
        backMat,      // -Z (封底)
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
      });
    });

    boxesRef.current = newBoxes;
  }, [works]);

  // 背景切换联动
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
