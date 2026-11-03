import React, { useState, useEffect, useCallback } from 'react';
import { Stage3D } from './components/Stage3D';
import { DirectoryPanel } from './components/DirectoryPanel';
import { DualScreenSimulator } from './components/DualScreenSimulator';
import { VariantModal } from './components/VariantModal';
import { ManualModal } from './components/ManualModal';
import { GAME_CATALOG, GameWork } from './data/games';
import './styles/index.css';

export const App: React.FC = () => {
  const [viewMode, setViewMode] = useState<'multi' | 'single'>('multi');
  const [selectedId, setSelectedId] = useState<string>('kirby-1'); // 默认《星之卡比》
  const [isDualSimulated, setIsDualSimulated] = useState<boolean>(false);
  const [isVariantOpen, setIsVariantOpen] = useState<boolean>(false);
  const [isManualOpen, setIsManualOpen] = useState<boolean>(false);

  // 收藏夹状态
  const [favorites, setFavorites] = useState<Set<string>>(() => {
    const initialFavs = new Set<string>();
    GAME_CATALOG.forEach((g) => {
      if (g.isFavorite) initialFavs.add(g.id);
    });
    return initialFavs;
  });

  const toggleFavorite = useCallback((id: string, e?: React.MouseEvent) => {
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
  }, []);

  // 当前选中的作品对象
  const activeGame: GameWork =
    GAME_CATALOG.find((g) => g.id === selectedId) || GAME_CATALOG[3];

  // 键盘快捷键监听 (§4.4 / §4.6 / §4.9 / §4.10)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // 若当前已打开开盒或说明书弹窗，由弹窗内部处理键盘事件，此处仅拦截 ESC/B
      if (isVariantOpen || isManualOpen) {
        return;
      }

      // F10: 切换 RP Duo 双屏模拟
      if (e.key === 'F10') {
        e.preventDefault();
        setIsDualSimulated((prev) => !prev);
        return;
      }

      // Tab: 切换单行近景 / 多行排架
      if (e.key === 'Tab') {
        e.preventDefault();
        setViewMode((prev) => (prev === 'multi' ? 'single' : 'multi'));
        return;
      }

      // ↑ / W: 上一部作品
      if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') {
        e.preventDefault();
        const currentIndex = GAME_CATALOG.findIndex((g) => g.id === selectedId);
        const prevIndex = currentIndex > 0 ? currentIndex - 1 : GAME_CATALOG.length - 1;
        setSelectedId(GAME_CATALOG[prevIndex].id);
        return;
      }

      // ↓ / S: 下一部作品
      if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') {
        e.preventDefault();
        const currentIndex = GAME_CATALOG.findIndex((g) => g.id === selectedId);
        const nextIndex = currentIndex < GAME_CATALOG.length - 1 ? currentIndex + 1 : 0;
        setSelectedId(GAME_CATALOG[nextIndex].id);
        return;
      }

      // ← / →: 在单行近景模式下横向切换
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const currentIndex = GAME_CATALOG.findIndex((g) => g.id === selectedId);
        const prevIndex = currentIndex > 0 ? currentIndex - 1 : GAME_CATALOG.length - 1;
        setSelectedId(GAME_CATALOG[prevIndex].id);
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        const currentIndex = GAME_CATALOG.findIndex((g) => g.id === selectedId);
        const nextIndex = currentIndex < GAME_CATALOG.length - 1 ? currentIndex + 1 : 0;
        setSelectedId(GAME_CATALOG[nextIndex].id);
        return;
      }

      // A 键或 Enter: 开盒选版
      if (e.key === 'a' || e.key === 'A' || e.key === 'Enter') {
        e.preventDefault();
        setIsVariantOpen(true);
        return;
      }

      // Y 键: 查看详情与原版说明书
      if (e.key === 'y' || e.key === 'Y') {
        e.preventDefault();
        setIsManualOpen(true);
        return;
      }

      // X 键: 收藏 / 取消收藏
      if (e.key === 'x' || e.key === 'X') {
        e.preventDefault();
        toggleFavorite(selectedId);
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedId, isVariantOpen, isManualOpen, toggleFavorite]);

  // 主屏 3D 展柜视图
  const primaryView = (
    <div style={{ width: '100%', height: '100%', position: 'relative', overflow: 'hidden' }}>
      {/* 3D 舞台 */}
      <Stage3D
        viewMode={viewMode}
        aspectRatio={16 / 9}
        selectedId={selectedId}
        onSelect={setSelectedId}
        onOpenVariant={() => setIsVariantOpen(true)}
      />

      {/* 单屏模式下展示左侧目录面板；双屏模式下此面板移至副屏 */}
      {!isDualSimulated && (
        <DirectoryPanel
          selectedId={selectedId}
          onSelect={setSelectedId}
          favorites={favorites}
          onToggleFavorite={toggleFavorite}
        />
      )}

      {/* 3D 画廊浮动作品信息便签 (当前选中) */}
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
            {activeGame.titleOriginal} · {activeGame.releaseYear}
          </span>
        </div>
      </div>

      {/* 右上角单行/多行切换钮 (§4.3) 与 RP Duo 双屏模拟钮 */}
      <div style={{ position: 'absolute', top: 28, right: 44, zIndex: 30, display: 'flex', gap: 10 }}>
        <div
          className="glass-panel"
          style={{ padding: '3px 4px', borderRadius: 16, display: 'flex', alignItems: 'center' }}
        >
          <button
            onClick={() => setViewMode('single')}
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
            onClick={() => setViewMode('multi')}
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

        {/* 窗口化档位与双屏模拟切换提示 */}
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

      {/* 底部 HUD 提示栏 (可直接鼠标点击交互) */}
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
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
        </div>

        <div className="mono" style={{ fontSize: 11, color: 'rgba(214,202,188,0.7)' }}>
          ↑ / ↓ 选择藏品 · 双击或按 A 开盒 · Windows 16:9
        </div>
      </div>

      {/* 开盒选版弹窗 */}
      {isVariantOpen && (
        <VariantModal
          game={activeGame}
          onClose={() => setIsVariantOpen(false)}
          onOpenManual={() => setIsManualOpen(true)}
        />
      )}

      {/* 说明书研读弹窗 */}
      {isManualOpen && (
        <ManualModal game={activeGame} onClose={() => setIsManualOpen(false)} />
      )}
    </div>
  );

  // 副屏 触控查阅台内容 (用于 RP Duo 下屏)
  const auxiliaryView = (
    <div style={{ width: '100%', height: '100%', padding: '16px 24px', display: 'flex', gap: 20 }}>
      <div style={{ width: 400 }}>
        <DirectoryPanel
          selectedId={selectedId}
          onSelect={setSelectedId}
          favorites={favorites}
          onToggleFavorite={toggleFavorite}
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
            {activeGame.titleZh} · 取扱説明書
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
            src={activeGame.screenshot || (activeGame.variants[0] && activeGame.variants[0].frontCover)}
            alt="manual preview"
            style={{ maxHeight: '90%', maxWidth: '45%', objectFit: 'contain', borderRadius: 6 }}
          />
          <img
            src={activeGame.variants[0] && activeGame.variants[0].cartridge}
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
