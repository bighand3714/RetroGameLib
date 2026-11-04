import React, { useState, useEffect } from 'react';
import { X, Play, FileText, CheckCircle2 } from 'lucide-react';
import { GameWork, GameVariant } from '../data/games';
import { sound } from '../utils/audioEngine';

interface VariantModalProps {
  game: GameWork;
  onClose: () => void;
  onOpenManual: () => void;
}

export const VariantModal: React.FC<VariantModalProps> = ({ game, onClose, onOpenManual }) => {
  const [selectedVariantIndex, setSelectedVariantIndex] = useState<number>(game.defaultVariantIndex || 0);
  const [launching, setLaunching] = useState<boolean>(false);
  const [launchMessage, setLaunchMessage] = useState<string | null>(null);

  const activeVariant: GameVariant = game.variants[selectedVariantIndex] || game.variants[0];

  useEffect(() => {
    sound.playModalOpen();
    return () => {
      sound.playModalClose();
    };
  }, []);

  const handleClose = () => {
    sound.playModalClose();
    onClose();
  };

  const handleSelectVariant = (index: number) => {
    sound.playCartridgeSnap();
    setSelectedVariantIndex(index);
  };

  // 键盘快捷键支持 (ESC/B 关闭, 左右切换版本, Enter/A 启动)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'b' || e.key === 'B') {
        e.preventDefault();
        handleClose();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const prevIdx = selectedVariantIndex > 0 ? selectedVariantIndex - 1 : game.variants.length - 1;
        handleSelectVariant(prevIdx);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        const nextIdx = selectedVariantIndex < game.variants.length - 1 ? selectedVariantIndex + 1 : 0;
        handleSelectVariant(nextIdx);
      } else if (e.key === 'Enter' || e.key === 'a' || e.key === 'A') {
        e.preventDefault();
        handleLaunch();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [game, selectedVariantIndex]);

  const handleLaunch = () => {
    sound.playCartridgeSnap();
    setLaunching(true);
    setLaunchMessage(`已载入 ${activeVariant.regionLabel} ROM (${activeVariant.romCode})，模拟器调度中...`);
    setTimeout(() => {
      setLaunching(false);
      setLaunchMessage(`模拟器启动成功！正在运行 ${game.titleZh} [${activeVariant.region}]`);
      setTimeout(() => {
        setLaunchMessage(null);
      }, 3500);
    }, 1200);
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 100,
        backgroundColor: 'rgba(5, 4, 3, 0.82)',
        backdropFilter: 'blur(20px)',
        WebkitBackdropFilter: 'blur(20px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        animation: 'fadeIn 0.2s ease-out',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        className="glass-panel"
        style={{
          width: '92%',
          maxWidth: 960,
          maxHeight: '90vh',
          borderRadius: 24,
          padding: '32px 36px',
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '0 30px 90px rgba(0,0,0,0.85), inset 0 1px 0 rgba(255, 235, 205, 0.2)',
          border: '1px solid rgba(255, 230, 200, 0.16)',
          overflowY: 'auto',
        }}
      >
        {/* 关闭按钮 */}
        <button
          onClick={handleClose}
          style={{
            position: 'absolute',
            top: 24,
            right: 28,
            width: 36,
            height: 36,
            borderRadius: '50%',
            background: 'rgba(255,255,255,0.08)',
            border: '1px solid rgba(255,255,255,0.15)',
            color: 'rgba(235,225,212,0.85)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            transition: 'background 0.2s',
          }}
        >
          <X size={18} />
        </button>

        {/* 顶部标题区 */}
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 14 }}>
          <span style={{ fontSize: 11, letterSpacing: '2.5px', color: '#E8A75D', fontWeight: 700 }}>
            实体藏品开盒 · MULTI-RELEASE
          </span>
          <span className="mono" style={{ fontSize: 12, color: 'rgba(214,202,188,0.6)' }}>
            合并卡带与说明书展示
          </span>
        </div>

        <div style={{ marginTop: 6, display: 'flex', alignItems: 'baseline', gap: 16 }}>
          <h1 className="serif" style={{ fontSize: 32, margin: 0, color: '#FAF4EC', fontWeight: 700 }}>
            {game.titleZh}
          </h1>
          <span style={{ fontSize: 15, color: 'rgba(226,214,200,0.7)', fontStyle: 'italic' }}>
            {game.titleOriginal}
          </span>
        </div>

        {/* 展开的实体卡带扇形陈列区 */}
        <div
          style={{
            marginTop: 24,
            padding: '24px 20px',
            background: 'radial-gradient(circle at 50% 60%, rgba(46, 33, 23, 0.5) 0%, rgba(14, 10, 8, 0.8) 100%)',
            borderRadius: 18,
            border: '1px solid rgba(255,230,200,0.08)',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'flex-end',
            gap: 28,
            minHeight: 240,
            boxShadow: 'inset 0 10px 30px rgba(0,0,0,0.6)',
          }}
        >
          {game.variants.map((v, idx) => {
            const isSelected = idx === selectedVariantIndex;
            return (
              <div
                key={v.id}
                onClick={() => handleSelectVariant(idx)}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  cursor: 'pointer',
                  transform: isSelected ? 'scale(1.08) translateY(-8px)' : 'scale(0.96)',
                  transition: 'all 0.24s cubic-bezier(0.16, 1, 0.3, 1)',
                  opacity: isSelected ? 1 : 0.72,
                }}
              >
                {/* 卡带图片卡片 */}
                <div
                  style={{
                    width: 140,
                    height: 155,
                    borderRadius: 10,
                    padding: 8,
                    background: isSelected
                      ? 'linear-gradient(145deg, rgba(232,167,93,0.3), rgba(60,42,28,0.7))'
                      : 'rgba(30, 22, 16, 0.6)',
                    border: isSelected
                      ? '2px solid #E8A75D'
                      : '1px solid rgba(255,255,255,0.1)',
                    boxShadow: isSelected
                      ? '0 16px 36px rgba(232,167,93,0.25), 0 6px 12px rgba(0,0,0,0.8)'
                      : '0 6px 16px rgba(0,0,0,0.5)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    position: 'relative',
                  }}
                >
                  <img
                    src={v.cartridge}
                    alt={v.regionLabel}
                    style={{
                      maxWidth: '100%',
                      maxHeight: '100%',
                      objectFit: 'contain',
                      filter: isSelected ? 'drop-shadow(0 4px 8px rgba(0,0,0,0.6))' : 'none',
                    }}
                    onError={(e) => {
                      // 备选降级为前封面
                      (e.target as HTMLImageElement).src = v.frontCover;
                    }}
                  />
                  {isSelected && (
                    <div
                      style={{
                        position: 'absolute',
                        top: 6,
                        right: 6,
                        background: '#E8A75D',
                        borderRadius: '50%',
                        width: 20,
                        height: 20,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <CheckCircle2 size={14} color="#150E0A" strokeWidth={3} />
                    </div>
                  )}
                </div>

                {/* 卡带标签与地区 */}
                <div style={{ marginTop: 10, textAlign: 'center' }}>
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: isSelected ? 700 : 500,
                      color: isSelected ? '#FAF4EC' : 'rgba(214,202,188,0.7)',
                    }}
                  >
                    {v.regionLabel}
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: '#E8A75D', marginTop: 2, maxWidth: 150, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={v.fileName || v.romCode}>
                    {v.fileName || v.romCode || '—'}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* 所选版本详细元数据区 */}
        <div
          style={{
            marginTop: 20,
            display: 'grid',
            gridTemplateColumns: '1.2fr 1fr',
            gap: 24,
            padding: '18px 24px',
            background: 'rgba(255,255,255,0.03)',
            borderRadius: 16,
            border: '1px solid rgba(255,235,205,0.06)',
          }}
        >
          <div>
            <div style={{ fontSize: 11, color: '#E8A75D', fontWeight: 600, letterSpacing: '1px' }}>
              版本档案与特色 · RELEASE NOTES
            </div>
            <div style={{ fontSize: 13.5, color: '#FAF4EC', marginTop: 8, lineHeight: 1.6 }}>
              {activeVariant.description}
            </div>
            <div style={{ fontSize: 12, color: 'rgba(214,202,188,0.7)', marginTop: 8 }}>
              {game.summary}
            </div>
          </div>

          <div
            className="mono"
            style={{
              fontSize: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              justifyContent: 'center',
              borderLeft: '1px solid rgba(255,255,255,0.08)',
              paddingLeft: 20,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
              <span style={{ color: 'rgba(214,202,188,0.6)' }}>发行日期：</span>
              <span style={{ color: '#FAF4EC' }}>{activeVariant.releaseDate || '—'}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
              <span style={{ color: 'rgba(214,202,188,0.6)' }}>ROM 体积：</span>
              <span style={{ color: '#FAF4EC' }}>{activeVariant.fileSize || '—'}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
              <span style={{ color: 'rgba(214,202,188,0.6)' }}>文件 CRC32：</span>
              <span style={{ color: '#E8A75D' }}>{activeVariant.crc32 || '—'}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
              <span style={{ color: 'rgba(214,202,188,0.6)' }}>开发 / 发行：</span>
              <span style={{ color: '#FAF4EC' }}>{game.publisher || '—'}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
              <span style={{ color: 'rgba(214,202,188,0.6)', flexShrink: 0 }}>ROM 文件：</span>
              <span
                title={activeVariant.fileName || activeVariant.romCode || '—'}
                style={{
                  color: '#FAF4EC',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  textAlign: 'right',
                }}
              >
                {activeVariant.fileName || activeVariant.romCode || '—'}
              </span>
            </div>
          </div>
        </div>

        {/* 启动提示栏 */}
        {launchMessage && (
          <div
            style={{
              marginTop: 14,
              padding: '10px 18px',
              borderRadius: 10,
              background: 'rgba(124, 224, 198, 0.15)',
              border: '1px solid rgba(124, 224, 198, 0.4)',
              color: '#7CE0C6',
              fontSize: 13,
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <CheckCircle2 size={16} />
            <span>{launchMessage}</span>
          </div>
        )}

        {/* 底部操作按钮栏 */}
        <div
          style={{
            marginTop: 20,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <div style={{ display: 'flex', gap: 14 }}>
            <button
              onClick={handleLaunch}
              disabled={launching}
              style={{
                padding: '10px 28px',
                borderRadius: 14,
                background: 'linear-gradient(135deg, #E8A75D, #C67E30)',
                color: '#150E0A',
                border: 'none',
                fontWeight: 700,
                fontSize: 14,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                boxShadow: '0 4px 16px rgba(232,167,93,0.35)',
              }}
            >
              <Play size={16} fill="#150E0A" />
              <span>{launching ? '载入中...' : `启动 ${activeVariant.regionLabel} (A / Enter)`}</span>
            </button>

            <button
              onClick={() => {
                onClose();
                onOpenManual();
              }}
              style={{
                padding: '10px 20px',
                borderRadius: 14,
                background: 'rgba(255,255,255,0.07)',
                color: '#FAF4EC',
                border: '1px solid rgba(255,255,255,0.14)',
                fontWeight: 600,
                fontSize: 13,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <FileText size={15} color="#E8A75D" />
              <span>查阅原版说明书 (Y)</span>
            </button>
          </div>

          <div className="mono" style={{ fontSize: 12, color: 'rgba(214,202,188,0.5)' }}>
            按 ← / → 切换卡带 · 按 ESC / B 关闭
          </div>
        </div>
      </div>
    </div>
  );
};
