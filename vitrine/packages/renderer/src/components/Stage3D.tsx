import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';

interface Stage3DProps {
  viewMode: 'multi' | 'single';
  aspectRatio: number;
}

export const Stage3D: React.FC<Stage3DProps> = ({ viewMode, aspectRatio }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const boxesGroupRef = useRef<THREE.Group | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    const width = containerRef.current.clientWidth;
    const height = containerRef.current.clientHeight;

    // 1. 场景与基准机位 (§3.1 & §3.3)
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0a0807);
    sceneRef.current = scene;

    // 动态 FOV: 基准 16:9 下 42度，窄屏自动拉开视距保护主体
    const fv0 = 42;
    const targetFov = 2 * Math.atan(Math.tan((fv0 * Math.PI) / 360) * Math.max(1, (16 / 9) / (width / height))) * (180 / Math.PI);
    const camera = new THREE.PerspectiveCamera(targetFov, width / height, 0.05, 50);
    camera.position.set(0, 0.1, viewMode === 'single' ? 1.5 : 2.6);
    cameraRef.current = camera;

    // 2. 渲染器
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    rendererRef.current = renderer;

    containerRef.current.appendChild(renderer.domElement);

    // 3. 物理布光 (§7.6: 3000K 顶部聚光灯 + 2700K 层板环境微光)
    const ambientLight = new THREE.AmbientLight(0xffeedd, 0.45);
    scene.add(ambientLight);

    const spotLight = new THREE.SpotLight(0xffe8cc, 4.5);
    spotLight.position.set(0, 2.8, 1.2);
    spotLight.angle = Math.PI / 4.2;
    spotLight.penumbra = 0.65;
    spotLight.castShadow = true;
    spotLight.shadow.mapSize.width = 1024;
    spotLight.shadow.mapSize.height = 1024;
    scene.add(spotLight);

    // 4. 北美黑胡桃木平整层板 (无栏杆 §4.3)
    const shelfGeo = new THREE.BoxGeometry(4.2, 0.032, 0.32);
    const shelfMat = new THREE.MeshStandardMaterial({
      color: 0x221711,
      roughness: 0.72,
      metalness: 0.12
    });
    const shelfMesh = new THREE.Mesh(shelfGeo, shelfMat);
    shelfMesh.position.set(0.35, -0.22, 0);
    shelfMesh.receiveShadow = true;
    scene.add(shelfMesh);

    // 5. 虚拟抽出的 Game Boy / FC 藏品盒 (§4.4)
    const boxesGroup = new THREE.Group();
    boxesGroupRef.current = boxesGroup;
    scene.add(boxesGroup);

    // 生成一组带金黄色质感的小书脊模拟排架
    const boxMat = new THREE.MeshStandardMaterial({ color: 0xc83e37, roughness: 0.4, metalness: 0.2 });
    const focusedMat = new THREE.MeshStandardMaterial({ color: 0xf5a623, roughness: 0.3, metalness: 0.3 });

    for (let i = -4; i <= 4; i++) {
      const isFocus = i === 0;
      const bGeo = new THREE.BoxGeometry(isFocus ? 0.13 : 0.024, 0.17, 0.11);
      const m = new THREE.Mesh(bGeo, isFocus ? focusedMat : boxMat);
      m.position.set(0.35 + i * 0.08, -0.12 + (isFocus ? 0.04 : 0), isFocus ? 0.14 : 0);
      m.rotation.y = isFocus ? 0.32 : 0;
      m.castShadow = true;
      m.receiveShadow = true;
      boxesGroup.add(m);
    }

    // 6. 动画主循环
    let animId: number;
    const animate = () => {
      animId = requestAnimationFrame(animate);
      // 微视差呼吸动效
      if (boxesGroupRef.current) {
        const t = performance.now() * 0.001;
        const focusMesh = boxesGroupRef.current.children[4];
        if (focusMesh) {
          focusMesh.rotation.y = 0.28 + Math.sin(t * 1.5) * 0.04;
        }
      }
      renderer.render(scene, camera);
    };
    animate();

    const handleResize = () => {
      if (!containerRef.current || !rendererRef.current || !cameraRef.current) return;
      const w = containerRef.current.clientWidth;
      const h = containerRef.current.clientHeight;
      const curAspect = w / h;
      cameraRef.current.aspect = curAspect;
      cameraRef.current.fov = 2 * Math.atan(Math.tan((fv0 * Math.PI) / 360) * Math.max(1, (16 / 9) / curAspect)) * (180 / Math.PI);
      cameraRef.current.updateProjectionMatrix();
      rendererRef.current.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', handleResize);
      renderer.dispose();
      if (containerRef.current && renderer.domElement) {
        containerRef.current.removeChild(renderer.domElement);
      }
    };
  }, [viewMode]);

  return <div ref={containerRef} style={{ width: '100%', height: '100%', position: 'absolute', inset: 0, zIndex: 1 }} />;
};
