import React, { useState, useEffect } from 'react';
import { X, ExternalLink, ChevronLeft, ChevronRight, BookOpen, Layers, Cpu, Music, FileText, Compass } from 'lucide-react';
import { GameWork } from '../data/games';
import { sound } from '../utils/audioEngine';

interface ManualModalProps {
  game: GameWork;
  onClose: () => void;
}

export const ManualModal: React.FC<ManualModalProps> = ({ game, onClose }) => {
  const defaultVariant = game.variants[game.defaultVariantIndex] || game.variants[0];
  const hasPdf = Boolean(defaultVariant?.manualPdf && defaultVariant.manualPdf.endsWith('.pdf'));
  const [viewTab, setViewTab] = useState<'pdf' | 'guide'>(hasPdf ? 'pdf' : 'guide');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const totalPages = 8;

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

  const handlePageChange = (newPage: number) => {
    sound.playPaperFlip();
    setCurrentPage(newPage);
  };

  const handleTabChange = (tab: 'pdf' | 'guide') => {
    sound.playPaperFlip();
    setViewTab(tab);
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'b' || e.key === 'B' || e.key === 'y' || e.key === 'Y') {
        e.preventDefault();
        handleClose();
      } else if (e.key === 'ArrowLeft' && viewTab === 'guide') {
        e.preventDefault();
        handlePageChange(Math.max(1, currentPage - 1));
      } else if (e.key === 'ArrowRight' && viewTab === 'guide') {
        e.preventDefault();
        handlePageChange(Math.min(totalPages, currentPage + 1));
      } else if (e.key === 'Tab') {
        if (hasPdf) {
          e.preventDefault();
          handleTabChange(viewTab === 'pdf' ? 'guide' : 'pdf');
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentPage, viewTab, hasPdf]);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 100,
        backgroundColor: 'rgba(5, 4, 3, 0.85)',
        backdropFilter: 'blur(22px)',
        WebkitBackdropFilter: 'blur(22px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        animation: 'fadeIn 0.2s ease-out',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="glass-panel"
        style={{
          width: '94%',
          maxWidth: 1080,
          height: '86vh',
          borderRadius: 24,
          padding: '28px 36px',
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '0 32px 100px rgba(0,0,0,0.9), inset 0 1px 0 rgba(255, 235, 205, 0.2)',
          border: '1px solid rgba(255, 230, 200, 0.16)',
          overflow: 'hidden',
        }}
      >
        {/* 关闭按钮 */}
        <button
          onClick={onClose}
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
            zIndex: 10,
          }}
        >
          <X size={18} />
        </button>

        {/* 顶部标题栏 */}
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 14 }}>
          <span style={{ fontSize: 11, letterSpacing: '2.5px', color: '#E8A75D', fontWeight: 700 }}>
            档案研读室 · ARCHIVE STUDY
          </span>
          <span className="mono" style={{ fontSize: 12, color: 'rgba(214,202,188,0.6)' }}>
            原版取扱説明書与硬件规格
          </span>
        </div>

        <div style={{ marginTop: 4, display: 'flex', alignItems: 'baseline', gap: 16 }}>
          <h1 className="serif" style={{ fontSize: 28, margin: 0, color: '#FAF4EC', fontWeight: 700 }}>
            {game.titleZh}
          </h1>
          <span style={{ fontSize: 14, color: 'rgba(226,214,200,0.7)', fontStyle: 'italic' }}>
            {game.titleOriginal} · {game.releaseYear}
          </span>
        </div>

        {/* 双栏展阅主体 */}
        <div
          style={{
            marginTop: 20,
            flex: 1,
            display: 'grid',
            gridTemplateColumns: '360px 1fr',
            gap: 28,
            overflow: 'hidden',
          }}
        >
          {/* 左侧：文献与技术档案 */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
              overflowY: 'auto',
              paddingRight: 8,
            }}
            className="custom-scroll"
          >
            {/* 概览卡片 */}
            <div
              style={{
                padding: '16px 18px',
                background: 'rgba(255,255,255,0.03)',
                borderRadius: 14,
                border: '1px solid rgba(255,235,205,0.08)',
              }}
            >
              <div style={{ fontSize: 11, color: '#E8A75D', fontWeight: 700, letterSpacing: '1px' }}>
                历史沿革与作品综述
              </div>
              <p style={{ fontSize: 13, color: '#FAF4EC', lineHeight: 1.6, marginTop: 8, margin: '8px 0 0 0' }}>
                {game.summary}
              </p>
            </div>

            {/* 技术规格参数 */}
            <div
              style={{
                padding: '16px 18px',
                background: 'rgba(255,255,255,0.03)',
                borderRadius: 14,
                border: '1px solid rgba(255,235,205,0.08)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ fontSize: 11, color: '#E8A75D', fontWeight: 700, letterSpacing: '1px' }}>
                掌机卡带硬件拓扑
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12 }}>
                <Cpu size={15} color="#E8A75D" />
                <span style={{ color: 'rgba(214,202,188,0.7)' }}>芯片架构：</span>
                <span className="mono" style={{ color: '#FAF4EC', fontWeight: 600 }}>
                  Sharp LR35902 (8-bit @ 4.19 MHz)
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12 }}>
                <Layers size={15} color="#E8A75D" />
                <span style={{ color: 'rgba(214,202,188,0.7)' }}>Mapper 映射：</span>
                <span className="mono" style={{ color: '#FAF4EC', fontWeight: 600 }}>
                  MBC1 / 电池记忆 SRAM (8 KB)
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12 }}>
                <Music size={15} color="#E8A75D" />
                <span style={{ color: 'rgba(214,202,188,0.7)' }}>音频声道：</span>
                <span className="mono" style={{ color: '#FAF4EC', fontWeight: 600 }}>
                  4 声道 PSG (双方波 + 自定义波形 + 白噪声)
                </span>
              </div>
            </div>

            {/* 原版地图预览 (若有) */}
            {game.map && (
              <div
                style={{
                  padding: '14px 16px',
                  background: 'rgba(232,167,93,0.08)',
                  borderRadius: 14,
                  border: '1px solid rgba(232,167,93,0.2)',
                }}
              >
                <div style={{ fontSize: 11, color: '#E8A75D', fontWeight: 700 }}>
                  ★ 附赠官方典藏折叠地图
                </div>
                <div style={{ fontSize: 12, color: 'rgba(240,230,220,0.85)', marginTop: 4 }}>
                  本作随盒附送完整探索大地图，可在展柜中随时全屏检阅。
                </div>
              </div>
            )}

            {/* 原版 PDF 链接 */}
            <a
              href={defaultVariant.manualPdf}
              target="_blank"
              rel="noreferrer"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                padding: '12px 18px',
                borderRadius: 12,
                background: 'rgba(232,167,93,0.16)',
                border: '1px solid rgba(232,167,93,0.35)',
                color: '#E8A75D',
                textDecoration: 'none',
                fontSize: 13,
                fontWeight: 600,
                marginTop: 'auto',
              }}
            >
              <ExternalLink size={15} />
              <span>在新窗口打开完整 PDF 原版说明书</span>
            </a>
          </div>

          {/* 右侧：说明书平铺展阅台 / 原版 PDF 视窗 */}
          <div
            style={{
              background: 'radial-gradient(circle at 50% 50%, rgba(38, 28, 20, 0.7) 0%, rgba(12, 9, 7, 0.9) 100%)',
              borderRadius: 18,
              border: '1px solid rgba(255,230,200,0.1)',
              padding: '16px 20px',
              display: 'flex',
              flexDirection: 'column',
              boxShadow: 'inset 0 10px 40px rgba(0,0,0,0.7)',
              position: 'relative',
              overflow: 'hidden',
            }}
          >
            {/* 顶部分页标签与操作栏 */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                paddingBottom: 12,
                borderBottom: '1px solid rgba(255,230,200,0.08)',
                marginBottom: 12,
              }}
            >
              <div style={{ display: 'flex', gap: 8 }}>
                {hasPdf && (
                  <button
                    onClick={() => handleTabChange('pdf')}
                    style={{
                      padding: '5px 14px',
                      borderRadius: 10,
                      border: viewTab === 'pdf' ? '1px solid #E8A75D' : '1px solid rgba(255,255,255,0.1)',
                      background: viewTab === 'pdf' ? 'rgba(232,167,93,0.18)' : 'rgba(255,255,255,0.03)',
                      color: viewTab === 'pdf' ? '#FAF4EC' : 'rgba(214,202,188,0.65)',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <BookOpen size={14} color={viewTab === 'pdf' ? '#E8A75D' : 'currentColor'} />
                    <span>原版全彩说明书 (PDF 内嵌检视)</span>
                  </button>
                )}

                <button
                  onClick={() => handleTabChange('guide')}
                  style={{
                    padding: '5px 14px',
                    borderRadius: 10,
                    border: viewTab === 'guide' ? '1px solid #E8A75D' : '1px solid rgba(255,255,255,0.1)',
                    background: viewTab === 'guide' ? 'rgba(232,167,93,0.18)' : 'rgba(255,255,255,0.03)',
                    color: viewTab === 'guide' ? '#FAF4EC' : 'rgba(214,202,188,0.65)',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <Compass size={14} color={viewTab === 'guide' ? '#E8A75D' : 'currentColor'} />
                  <span>按键操作与通关要领 (双折页)</span>
                </button>
              </div>

              {hasPdf && (
                <a
                  href={defaultVariant.manualPdf}
                  target="_blank"
                  rel="noreferrer"
                  style={{
                    fontSize: 11,
                    color: '#E8A75D',
                    textDecoration: 'none',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    opacity: 0.85,
                  }}
                >
                  <span>在新标签打开</span>
                  <ExternalLink size={12} />
                </a>
              )}
            </div>

            {/* 主视窗区：PDF 真实阅读器 或 双折页模拟册 */}
            {viewTab === 'pdf' && hasPdf ? (
              <div
                style={{
                  flex: 1,
                  width: '100%',
                  borderRadius: 10,
                  overflow: 'hidden',
                  background: '#140E0A',
                  boxShadow: '0 8px 32px rgba(0,0,0,0.8)',
                  position: 'relative',
                }}
              >
                <iframe
                  src={`${defaultVariant.manualPdf}#view=FitH&toolbar=1`}
                  style={{
                    width: '100%',
                    height: '100%',
                    border: 'none',
                    backgroundColor: '#1E1610',
                  }}
                  title="Manual PDF Viewer"
                />
              </div>
            ) : (
              /* 说明书页面展示区 */
              <div
                style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                <div
                  style={{
                    flex: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 20,
                  }}
                >
                  {/* 左页 */}
                  <div
                    style={{
                      width: '45%',
                      height: '86%',
                      background: '#FDFBF7',
                      borderRadius: 6,
                      padding: 16,
                      boxShadow: '0 12px 30px rgba(0,0,0,0.7), inset 0 0 12px rgba(0,0,0,0.06)',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      color: '#2A1F18',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 10, letterSpacing: '1px', color: '#9B5A24', fontWeight: 700 }}>
                        {defaultVariant.romCode.split('-')[0] || 'RETRO'} · 取扱説明書
                      </div>
                      <div style={{ fontSize: 16, fontWeight: 700, marginTop: 4 }}>
                        {game.titleZh}
                      </div>
                      <div style={{ fontSize: 10, color: '#776255', marginTop: 2 }}>
                        第 {currentPage * 2 - 1} 頁 · 遊び方と基本操作
                      </div>
                    </div>

                    <div
                      style={{
                        flex: 1,
                        margin: '12px 0',
                        borderRadius: 4,
                        overflow: 'hidden',
                        border: '1px solid rgba(0,0,0,0.1)',
                        background: '#150E0A',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <img
                        src={game.screenshot || defaultVariant.frontCover}
                        alt="gameplay"
                        style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                      />
                    </div>

                    <div style={{ fontSize: 10.5, lineHeight: 1.4, color: '#4A3B31' }}>
                      十字キー：方向移動 / 照準合わせ / 扉に入る<br />
                      A ボタン：主动作 / 跳跃 / 决定<br />
                      B ボタン：次要动作 / 攻击 / 取消 / 蓄力
                    </div>
                  </div>

                  {/* 右页 */}
                  <div
                    style={{
                      width: '45%',
                      height: '86%',
                      background: '#FAF6EF',
                      borderRadius: 6,
                      padding: 16,
                      boxShadow: '0 12px 30px rgba(0,0,0,0.7), inset 0 0 12px rgba(0,0,0,0.06)',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      color: '#2A1F18',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 10, letterSpacing: '1px', color: '#9B5A24', fontWeight: 700 }}>
                        {defaultVariant.romCode}
                      </div>
                      <div style={{ fontSize: 16, fontWeight: 700, marginTop: 4 }}>
                        アイテム & 冒険の心得
                      </div>
                      <div style={{ fontSize: 10, color: '#776255', marginTop: 2 }}>
                        第 {currentPage * 2} 頁 · 关卡要素与道具说明
                      </div>
                    </div>

                    <div
                      style={{
                        flex: 1,
                        margin: '12px 0',
                        borderRadius: 4,
                        overflow: 'hidden',
                        border: '1px solid rgba(0,0,0,0.1)',
                        background: '#221812',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <img
                        src={defaultVariant.cartridge || defaultVariant.frontCover}
                        alt="cartridge"
                        style={{ maxWidth: '80%', maxHeight: '80%', objectFit: 'contain' }}
                      />
                    </div>

                    <div style={{ fontSize: 10.5, lineHeight: 1.4, color: '#4A3B31' }}>
                      ※ 正しい取り扱いについて<br />
                      端子部には手を触れないでください。<br />
                      極端な温度変化や水濡れを避けて保管してください。
                    </div>
                  </div>
                </div>

                {/* 翻页控制器 */}
                <div
                  style={{
                    marginTop: 10,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '0 8px',
                  }}
                >
                  <button
                    onClick={() => handlePageChange(Math.max(1, currentPage - 1))}
                    disabled={currentPage <= 1}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '5px 14px',
                      borderRadius: 10,
                      background: 'rgba(255,255,255,0.08)',
                      border: '1px solid rgba(255,255,255,0.15)',
                      color: currentPage <= 1 ? 'rgba(255,255,255,0.25)' : '#FAF4EC',
                      cursor: currentPage <= 1 ? 'not-allowed' : 'pointer',
                      fontSize: 12,
                    }}
                  >
                    <ChevronLeft size={16} />
                    <span>上一折页</span>
                  </button>

                  <span className="mono" style={{ fontSize: 12, color: '#E8A75D' }}>
                    折页 {currentPage} / {totalPages} (按 ← / → 翻阅)
                  </span>

                  <button
                    onClick={() => handlePageChange(Math.min(totalPages, currentPage + 1))}
                    disabled={currentPage >= totalPages}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '5px 14px',
                      borderRadius: 10,
                      background: 'rgba(255,255,255,0.08)',
                      border: '1px solid rgba(255,255,255,0.15)',
                      color: currentPage >= totalPages ? 'rgba(255,255,255,0.25)' : '#FAF4EC',
                      cursor: currentPage >= totalPages ? 'not-allowed' : 'pointer',
                      fontSize: 12,
                    }}
                  >
                    <span>下一折页</span>
                    <ChevronRight size={16} />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
