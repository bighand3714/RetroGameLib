import React, { useState, useEffect } from 'react';
import { Stage3D } from './components/Stage3D';
import { DirectoryPanel } from './components/DirectoryPanel';
import { DualScreenSimulator } from './components/DualScreenSimulator';
import './styles/index.css';

export const App: React.FC = () => {
  const [viewMode, setViewMode] = useState<'multi' | 'single'>('multi');
  const [selectedId, setSelectedId] = useState<string>('4'); // 默认《星之卡比》
  const [isDualSimulated, setIsDualSimulated] = useState<boolean>(false);
  const [windowPreset, setWindowPreset] = useState<string>('900p');

  // 监听键盘快捷键 (F10 双屏模拟, F11 全屏, Ctrl+1..4 档位 §4.9 & §4.10)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F10') {
        e.preventDefault();
        setIsDualSimulated((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // 主屏 3D 内容
  const primaryView = (
    <div style={{ width: '100%', height: '100%', position: 'relative', overflow: 'hidden' }}>
      <Stage3D viewMode={viewMode} aspectRatio={16 / 9} />

      {/* 单屏模式下展示左侧目录面板；双屏模式下此面板移至副屏 */}
      {!isDualSimulated && <DirectoryPanel selectedId={selectedId} onSelect={setSelectedId} />}

      {/* 右上角单行/多行切换钮 (§4.3) */}
      <div style={{ position: 'absolute', top: 28, right: 44, zIndex: 30, display: 'flex', gap: 8 }}>
        <div
          className="glass-panel"
          style={{ padding: '3px 4px', borderRadius: 16, display: 'flex', alignItems: 'center' }}
        >
          <button
            onClick={() => setViewMode('single')}
            style={{
              padding: '4px 14px',
              borderRadius: 12,
              border: 'none',
              background: viewMode === 'single' ? '#E8A75D' : 'transparent',
              color: viewMode === 'single' ? '#1A120B' : 'rgba(235,225,212,0.7)',
              fontSize: 11.5,
              fontWeight: viewMode === 'single' ? 700 : 500,
              cursor: 'pointer',
            }}
          >
            ● 单行近景
          </button>
          <button
            onClick={() => setViewMode('multi')}
            style={{
              padding: '4px 14px',
              borderRadius: 12,
              border: 'none',
              background: viewMode === 'multi' ? '#E8A75D' : 'transparent',
              color: viewMode === 'multi' ? '#1A120B' : 'rgba(235,225,212,0.7)',
              fontSize: 11.5,
              fontWeight: viewMode === 'multi' ? 700 : 500,
              cursor: 'pointer',
            }}
          >
            多行模式
          </button>
        </div>

        {/* 窗口化档位与双屏模拟切换提示 */}
        <div
          className="glass-panel mono"
          onClick={() => setIsDualSimulated(!isDualSimulated)}
          style={{
            padding: '5px 12px',
            borderRadius: 14,
            fontSize: 11,
            color: isDualSimulated ? '#7CE0C6' : 'rgba(232,167,93,0.85)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <span>{isDualSimulated ? '● RP Duo 模拟中 (F10)' : '按 F10 模拟 RP Duo 双屏'}</span>
        </div>
      </div>

      {/* 底部 HUD 提示栏 (附录 A) */}
      <div
        style={{
          position: 'absolute',
          left: 44,
          right: 44,
          bottom: 16,
          height: 28,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          fontSize: 12.5,
          color: 'rgba(235, 225, 212, 0.88)',
          zIndex: 30,
          textShadow: '0 1px 4px rgba(0,0,0,0.8)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <span><span className="btn-glyph">A</span> 开盒选版（长按直启）</span>
          <span><span className="btn-glyph">Y</span> 详情与原版说明书</span>
          <span><span className="btn-glyph">X</span> 收藏</span>
          <span><span className="btn-glyph">⧉</span> 切换单行近景</span>
          <span><span className="btn-glyph">☰</span> 筛选与排序</span>
        </div>
        <div className="mono" style={{ fontSize: 11, color: 'rgba(214,202,188,0.7)' }}>
          Windows 16:9 窗口化运行 · 预留 RP Duo 双屏拓扑接口
        </div>
      </div>
    </div>
  );

  // 副屏 触控查阅台内容 (用于 RP Duo 下屏)
  const auxiliaryView = (
    <div style={{ width: '100%', height: '100%', padding: '16px 24px', display: 'flex', gap: 20 }}>
      <div style={{ width: 380 }}>
        <DirectoryPanel selectedId={selectedId} onSelect={setSelectedId} />
      </div>
      <div
        className="glass-panel"
        style={{
          flex: 1,
          borderRadius: 20,
          padding: 20,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          textAlign: 'center',
        }}
      >
        <div style={{ fontSize: 12, letterSpacing: '2px', color: '#7CE0C6', fontWeight: 600 }}>
          1984 原版说明书 (PDF 翻阅台)
        </div>
        <div className="serif" style={{ fontSize: 22, marginTop: 8, color: '#FAF4EC' }}>
          星之卡比 · 取扱説明書 (DMG-KYJ)
        </div>
        <div style={{ fontSize: 12, color: 'rgba(220,208,194,0.7)', marginTop: 6 }}>
          双手捧持设备，在下屏左右轻扫即可双页平铺翻阅实体说明书
        </div>
        <div
          style={{
            marginTop: 16,
            width: '80%',
            height: 120,
            borderRadius: 8,
            border: '1px dashed rgba(255,255,255,0.2)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'rgba(255,255,255,0.4)',
            fontSize: 12,
          }}
        >
          [ 说明书第 3–4 页 · 遊び方操作指南 ]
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
