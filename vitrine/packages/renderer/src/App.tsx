import React, { useState, useEffect, useCallback } from 'react';
import { Volume2, VolumeX, Radio } from 'lucide-react';
import { Stage3D } from './components/Stage3D';
import { DirectoryPanel } from './components/DirectoryPanel';
import { DualScreenSimulator } from './components/DualScreenSimulator';
import { VariantModal } from './components/VariantModal';
import { ManualModal } from './components/ManualModal';
import { HallModal, PLATFORM_DATA } from './components/HallModal';
import { GAME_CATALOG, FAMICOM_CATALOG, getCatalogByPlatform, GameWork } from './data/games';
import { sound } from './utils/audioEngine';
import './styles/index.css';

export const App: React.FC = () => {
  const [activePlatform, setActivePlatform] = useState<string>('gb');
  const [works, setWorks] = useState<GameWork[]>(GAME_CATALOG);
  const [selectedId, setSelectedId] = useState<string>('kirby-1');
  const [viewMode, setViewMode] = useState<'multi' | 'single'>('multi');
  const [isDualSimulated, setIsDualSimulated] = useState<boolean>(false);
  const [isVariantOpen, setIsVariantOpen] = useState<boolean>(false);
  const [isManualOpen, setIsManualOpen] = useState<boolean>(false);
  const [isHallOpen, setIsHallOpen] = useState<boolean>(false);
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [isAmbientOn, setIsAmbientOn] = useState<boolean>(false);
  const [platformCounts, setPlatformCounts] = useState<Record<string, number>>({});

  // 收藏集合
  const [favorites, setFavorites] = useState<Set<string>>(() => {
    const initialFavs = new Set<string>();
    GAME_CATALOG.forEach((g) => {
      if (g.isFavorite) initialFavs.add(String(g.id));
    });
    return initialFavs;
  });

  // 从 SQLite / 后端同步真实作品数据
  const loadWorksFromDB = useCallback(async (platId: string) => {
    if (window.vitrine && window.vitrine.getWorks) {
      try {
        const rawWorks = await window.vitrine.getWorks(platId);
        if (rawWorks && rawWorks.length > 0) {
          setWorks(rawWorks);
          const favs = new Set<string>();
          rawWorks.forEach((w: any) => {
            if (w.isFavorite) favs.add(String(w.id));
          });
          setFavorites(favs);
          setSelectedId(String(rawWorks[0].id));
          return;
        }
      } catch (err) {
        console.warn('[Vitrine] SQLite query failed, using static fallback:', err);
      }
    }
    // 纯前端或 IPC 连接前降级：按平台载入真实预设
    const fallback = getCatalogByPlatform(platId);
    setWorks(fallback);
    if (fallback.length > 0) {
      setSelectedId(String(fallback[0].id));
    }
  }, []);

  useEffect(() => {
    loadWorksFromDB(activePlatform);
  }, [activePlatform, loadWorksFromDB]);

  // 读取各平台真实作品数，用于展馆大厅卡片（避免 HallModal 硬编码）
  useEffect(() => {
    if (!window.vitrine?.getWorks) return;
    window.vitrine
      .getWorks()
      .then((allWorks: any[]) => {
        const counts: Record<string, number> = {};
        for (const work of allWorks || []) {
          if (work?.platformId) counts[work.platformId] = (counts[work.platformId] || 0) + 1;
        }
        setPlatformCounts(counts);
      })
      .catch(() => {});
  }, []);

  // 重新扫描本地磁盘
  const handleRescan = async () => {
    if (!window.vitrine?.rescan) return;
    setIsScanning(true);
    try {
      await window.vitrine.rescan();
      await loadWorksFromDB(activePlatform);
    } finally {
      setIsScanning(false);
    }
  };

  // 切换收藏状态并持久化至 SQLite
  const toggleFavorite = useCallback(
    async (id: string, e?: React.MouseEvent) => {
      if (e) e.stopPropagation();
      setFavorites((prev) => {
        const next = new Set(prev);
        if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return next;
      });

      // 持久化至 SQLite
      const numId = parseInt(id, 10);
      if (!isNaN(numId) && window.vitrine?.toggleFavorite) {
        try {
          await window.vitrine.toggleFavorite(numId);
        } catch (err) {
          console.error('[Vitrine] Toggle favorite SQLite error:', err);
        }
      }
    },
    []
  );

  // 当前选中的作品对象
  const activeGame: GameWork =
    works.find((g) => String(g.id) === String(selectedId)) || works[0] || GAME_CATALOG[0];

  // 键盘快捷键监听
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isVariantOpen || isManualOpen || isHallOpen) return;

      if (e.key === 'F10') {
        e.preventDefault();
        setIsDualSimulated((prev) => !prev);
        return;
      }

      // H 键：打开大厅全景模式 (Mockup 02)
      if (e.key === 'h' || e.key === 'H') {
        e.preventDefault();
        sound.playModalOpen();
        setIsHallOpen(true);
        return;
      }

      // Q 键 / PageUp：切换到上一机种展区
      if (e.key === 'q' || e.key === 'Q' || e.key === 'PageUp') {
        e.preventDefault();
        sound.playWoodSlide();
        const platformIds = PLATFORM_DATA.map((p) => p.id);
        const curIdx = platformIds.indexOf(activePlatform);
        const prevIdx = curIdx > 0 ? curIdx - 1 : platformIds.length - 1;
        setActivePlatform(platformIds[prevIdx]);
        return;
      }

      // E 键 / PageDown：切换到下一机种展区
      if (e.key === 'e' || e.key === 'E' || e.key === 'PageDown') {
        e.preventDefault();
        sound.playWoodSlide();
        const platformIds = PLATFORM_DATA.map((p) => p.id);
        const curIdx = platformIds.indexOf(activePlatform);
        const nextIdx = curIdx < platformIds.length - 1 ? curIdx + 1 : 0;
        setActivePlatform(platformIds[nextIdx]);
        return;
      }

      if (e.key === 'Tab') {
        e.preventDefault();
        sound.playWoodSlide();
        setViewMode((prev) => (prev === 'multi' ? 'single' : 'multi'));
        return;
      }

      if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') {
        e.preventDefault();
        const currentIndex = works.findIndex((g) => String(g.id) === String(selectedId));
        const prevIndex = currentIndex > 0 ? currentIndex - 1 : works.length - 1;
        if (works[prevIndex]) {
          sound.playSelect();
          setSelectedId(String(works[prevIndex].id));
        }
        return;
      }

      if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') {
        e.preventDefault();
        const currentIndex = works.findIndex((g) => String(g.id) === String(selectedId));
        const nextIndex = currentIndex < works.length - 1 ? currentIndex + 1 : 0;
        if (works[nextIndex]) {
          sound.playSelect();
          setSelectedId(String(works[nextIndex].id));
        }
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const currentIndex = works.findIndex((g) => String(g.id) === String(selectedId));
        const prevIndex = currentIndex > 0 ? currentIndex - 1 : works.length - 1;
        if (works[prevIndex]) {
          sound.playSelect();
          setSelectedId(String(works[prevIndex].id));
        }
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        const currentIndex = works.findIndex((g) => String(g.id) === String(selectedId));
        const nextIndex = currentIndex < works.length - 1 ? currentIndex + 1 : 0;
        if (works[nextIndex]) {
          sound.playSelect();
          setSelectedId(String(works[nextIndex].id));
        }
        return;
      }

      if (e.key === 'a' || e.key === 'A' || e.key === 'Enter') {
        e.preventDefault();
        sound.playCartridgeSnap();
        setIsVariantOpen(true);
        return;
      }

      if (e.key === 'y' || e.key === 'Y') {
        e.preventDefault();
        sound.playPaperFlip();
        setIsManualOpen(true);
        return;
      }

      if (e.key === 'x' || e.key === 'X') {
        e.preventDefault();
        sound.playSelect();
        toggleFavorite(selectedId);
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedId, works, activePlatform, isVariantOpen, isManualOpen, isHallOpen, toggleFavorite]);

  // 主屏 3D 展柜视图
  const primaryView = (
    <div style={{ width: '100%', height: '100%', position: 'relative', overflow: 'hidden' }}>
      <Stage3D
        works={works}
        activePlatform={activePlatform}
        viewMode={viewMode}
        aspectRatio={16 / 9}
        selectedId={selectedId}
        onSelect={setSelectedId}
        onOpenVariant={() => setIsVariantOpen(true)}
      />

      {!isDualSimulated && (
        <DirectoryPanel
          works={works}
          selectedId={selectedId}
          onSelect={setSelectedId}
          favorites={favorites}
          onToggleFavorite={toggleFavorite}
          activePlatform={activePlatform}
          onSelectPlatform={setActivePlatform}
          onOpenHall={() => setIsHallOpen(true)}
          onRescan={handleRescan}
          isScanning={isScanning}
        />
      )}

      {/* 3D 画廊浮动作品信息便签 */}
      {activeGame && (
        <div
          className="glass-panel"
          style={{
            position: 'absolute',
            top: 28,
            left: isDualSimulated ? 44 : 510,
            padding: '10px 18px',
            borderRadius: 16,
            zIndex: 25,
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
            animation: 'fadeIn 0.25s ease',
          }}
        >
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              backgroundColor: '#E8A75D',
              boxShadow: '0 0 10px #E8A75D',
            }}
          />
          <div>
            <span style={{ fontSize: 13, fontWeight: 700, color: '#FAF4EC' }}>
              {activeGame.titleZh}
            </span>
            <span style={{ fontSize: 11, color: 'rgba(214,202,188,0.7)', marginLeft: 8 }}>
              {activeGame.titleOriginal} · {activeGame.releaseYear || '年份未知'}
            </span>
          </div>
        </div>
      )}

      {/* 右上角单行/多行切换钮与 RP Duo 双屏模拟钮 */}
      <div style={{ position: 'absolute', top: 28, right: 44, zIndex: 30, display: 'flex', gap: 10 }}>
        {/* 音效与空间氛围控制 (Stage 5.1) */}
        <div className="glass-panel" style={{ padding: '3px 6px', borderRadius: 14, display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            onClick={() => {
              const nextMuted = !isMuted;
              setIsMuted(nextMuted);
              sound.setMuted(nextMuted);
              if (!nextMuted) sound.playSelect();
            }}
            title={isMuted ? '点击开启声音' : '静音'}
            style={{
              background: 'transparent',
              border: 'none',
              color: isMuted ? 'rgba(255,255,255,0.3)' : '#E8A75D',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              padding: '4px 6px',
              borderRadius: 8,
            }}
          >
            {isMuted ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </button>

          <button
            onClick={() => {
              const active = sound.toggleAmbient();
              setIsAmbientOn(active);
            }}
            title="展厅 55Hz 变压器低频暖光底噪与微弱空间白噪"
            style={{
              background: isAmbientOn ? 'rgba(232,167,93,0.18)' : 'transparent',
              border: isAmbientOn ? '1px solid rgba(232,167,93,0.35)' : '1px solid transparent',
              color: isAmbientOn ? '#FAF4EC' : 'rgba(214,202,188,0.6)',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 11,
              fontWeight: 600,
              padding: '3px 8px',
              borderRadius: 8,
            }}
          >
            <Radio size={13} color={isAmbientOn ? '#E8A75D' : 'currentColor'} />
            <span>{isAmbientOn ? '氛围音 ON' : '氛围音'}</span>
          </button>
        </div>

        <button
          onClick={() => {
            sound.playModalOpen();
            setIsHallOpen(true);
          }}
          className="glass-panel"
          style={{
            padding: '5px 14px',
            borderRadius: 12,
            background: 'rgba(232,167,93,0.18)',
            border: '1px solid rgba(232,167,93,0.35)',
            color: '#F0B875',
            fontSize: 12,
            fontWeight: 700,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <span>🏛️ 展馆大厅 (H)</span>
        </button>

        <div
          className="glass-panel"
          style={{ padding: '3px 4px', borderRadius: 16, display: 'flex', alignItems: 'center' }}
        >
          <button
            onClick={() => {
              sound.playWoodSlide();
              setViewMode('single');
            }}
            style={{
              padding: '5px 14px',
              borderRadius: 12,
              border: 'none',
              background: viewMode === 'single' ? '#E8A75D' : 'transparent',
              color: viewMode === 'single' ? '#1A120B' : 'rgba(235,225,212,0.7)',
              fontSize: 12,
              fontWeight: viewMode === 'single' ? 700 : 500,
              cursor: 'pointer',
              transition: 'all 0.15s ease',
            }}
          >
            ● 单行近景
          </button>
          <button
            onClick={() => {
              sound.playWoodSlide();
              setViewMode('multi');
            }}
            style={{
              padding: '5px 14px',
              borderRadius: 12,
              border: 'none',
              background: viewMode === 'multi' ? '#E8A75D' : 'transparent',
              color: viewMode === 'multi' ? '#1A120B' : 'rgba(235,225,212,0.7)',
              fontSize: 12,
              fontWeight: viewMode === 'multi' ? 700 : 500,
              cursor: 'pointer',
              transition: 'all 0.15s ease',
            }}
          >
            多行模式
          </button>
        </div>

        <button
          className="glass-panel mono"
          onClick={() => setIsDualSimulated(!isDualSimulated)}
          style={{
            padding: '5px 14px',
            borderRadius: 14,
            fontSize: 11.5,
            color: isDualSimulated ? '#7CE0C6' : 'rgba(232,167,93,0.92)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            border: isDualSimulated
              ? '1px solid rgba(124, 224, 198, 0.4)'
              : '1px solid rgba(255, 235, 205, 0.1)',
          }}
        >
          <span>{isDualSimulated ? '● RP Duo 模拟中 (F10)' : '按 F10 模拟 RP Duo 双屏'}</span>
        </button>
      </div>

      {/* 底部 HUD 提示栏 */}
      <div
        style={{
          position: 'absolute',
          left: 44,
          right: 44,
          bottom: 16,
          height: 32,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          fontSize: 12.5,
          color: 'rgba(235, 225, 212, 0.92)',
          zIndex: 30,
          textShadow: '0 1px 4px rgba(0,0,0,0.85)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
          <div
            onClick={() => setIsVariantOpen(true)}
            style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
          >
            <span className="btn-glyph">A</span>
            <span>开盒选版</span>
          </div>

          <div
            onClick={() => setIsManualOpen(true)}
            style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
          >
            <span className="btn-glyph">Y</span>
            <span>详情与原版说明书</span>
          </div>

          <div
            onClick={() => toggleFavorite(selectedId)}
            style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
          >
            <span className="btn-glyph">X</span>
            <span>{favorites.has(selectedId) ? '取消收藏' : '收藏'}</span>
          </div>

          <div
            onClick={() => setViewMode((m) => (m === 'multi' ? 'single' : 'multi'))}
            style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
          >
            <span className="btn-glyph">Tab</span>
            <span>切换{viewMode === 'multi' ? '单行近景' : '多行排架'}</span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="btn-glyph">Q</span>
            <span className="btn-glyph">E</span>
            <span>轮巡换展区</span>
          </div>
        </div>

        <div className="mono" style={{ fontSize: 11, color: 'rgba(214,202,188,0.7)' }}>
          按 H 打开大厅 · Q / E 切换机种 · Windows 16:9
        </div>
      </div>

      {isVariantOpen && activeGame && (
        <VariantModal
          game={activeGame}
          onClose={() => setIsVariantOpen(false)}
          onOpenManual={() => setIsManualOpen(true)}
        />
      )}

      {isManualOpen && activeGame && (
        <ManualModal game={activeGame} onClose={() => setIsManualOpen(false)} />
      )}

      {isHallOpen && (
        <HallModal
          currentPlatform={activePlatform}
          collectionCounts={platformCounts}
          onSelectPlatform={(platId) => {
            setActivePlatform(platId);
            setIsHallOpen(false);
          }}
          onClose={() => setIsHallOpen(false)}
        />
      )}
    </div>
  );

  // 副屏 触控查阅台内容
  const auxiliaryView = (
    <div style={{ width: '100%', height: '100%', padding: '16px 24px', display: 'flex', gap: 20 }}>
      <div style={{ width: 400, height: '100%' }}>
        <DirectoryPanel
          works={works}
          selectedId={selectedId}
          onSelect={setSelectedId}
          favorites={favorites}
          onToggleFavorite={toggleFavorite}
          activePlatform={activePlatform}
          onSelectPlatform={setActivePlatform}
          onOpenHall={() => setIsHallOpen(true)}
          onRescan={handleRescan}
          isScanning={isScanning}
          embedded
        />
      </div>
      <div
        className="glass-panel"
        style={{
          flex: 1,
          borderRadius: 20,
          padding: 24,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
        }}
      >
        <div>
          <div style={{ fontSize: 11, letterSpacing: '2px', color: '#7CE0C6', fontWeight: 700 }}>
            RP DUO 副屏 · 实体说明书查阅台
          </div>
          <div className="serif" style={{ fontSize: 24, marginTop: 8, color: '#FAF4EC', fontWeight: 700 }}>
            {activeGame?.titleZh} · 取扱説明書
          </div>
          <div style={{ fontSize: 12, color: 'rgba(220,208,194,0.75)', marginTop: 6 }}>
            双手捧持设备，在下屏左右轻扫即可双页平铺翻阅实体说明书
          </div>
        </div>

        <div
          style={{
            margin: '16px 0',
            flex: 1,
            borderRadius: 12,
            border: '1px solid rgba(255,255,255,0.12)',
            background: 'rgba(0,0,0,0.3)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 20,
            padding: 16,
          }}
        >
          <img
            src={activeGame?.screenshot || (activeGame?.variants?.[0] && activeGame.variants[0].frontCover)}
            alt="manual preview"
            style={{ maxHeight: '90%', maxWidth: '45%', objectFit: 'contain', borderRadius: 6 }}
          />
          <img
            src={activeGame?.variants?.[0] && activeGame.variants[0].cartridge}
            alt="cartridge preview"
            style={{ maxHeight: '90%', maxWidth: '45%', objectFit: 'contain', borderRadius: 6 }}
          />
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span className="mono" style={{ fontSize: 11, color: '#E8A75D' }}>
            下屏触摸手势就绪 · 轻触左右侧可翻页
          </span>
          <button
            onClick={() => setIsVariantOpen(true)}
            style={{
              padding: '6px 16px',
              borderRadius: 10,
              background: '#E8A75D',
              color: '#150E0A',
              border: 'none',
              fontWeight: 700,
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            在副屏展开多版本
          </button>
        </div>
      </div>
    </div>
  );

  return isDualSimulated ? (
    <DualScreenSimulator primaryContent={primaryView} auxiliaryContent={auxiliaryView} />
  ) : (
    primaryView
  );
};
