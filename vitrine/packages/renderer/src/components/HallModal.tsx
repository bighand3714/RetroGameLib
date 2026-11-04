import React, { useEffect } from 'react';
import { X, ArrowRight, ShieldCheck, Sparkles, ChevronRight } from 'lucide-react';
import { sound } from '../utils/audioEngine';

export interface PlatformInfo {
  id: string;
  name: string;
  alias: string;
  releaseYear: number;
  family: 'handheld' | 'home';
  accent: string;
  cpu: string;
  significance: string;
  collectionCount: number;
  highlightGames: string[];
}

export const PLATFORM_DATA: PlatformInfo[] = [
  {
    id: 'famicom',
    name: 'Family Computer',
    alias: '红白机 (FC / NES)',
    releaseYear: 1983,
    family: 'home',
    accent: '#9E2A2B',
    cpu: 'Ricoh 2A03 (8-bit @ 1.79 MHz)',
    significance: '奠定现代电子游戏工业标准的划时代家用主机，十字键与第三方软件许可机制的摇篮。',
    collectionCount: 4,
    highlightGames: ['气球大战', '太空侵略者', '港口镇连续杀人事件'],
  },
  {
    id: 'gb',
    name: 'Game Boy',
    alias: '初代经典掌机 (DMG)',
    releaseYear: 1989,
    family: 'handheld',
    accent: '#C83E37',
    cpu: 'Sharp LR35902 (8-bit @ 4.19 MHz)',
    significance: '横井军平「枯竭技术的水平思考」哲学之集大成者，全球累计销量破亿台的掌机帝国神话。',
    collectionCount: 10,
    highlightGames: ['星之卡比', '精灵宝可梦 红', '梦见岛', '马力欧大陆'],
  },
  {
    id: 'sfc',
    name: 'Super Famicom',
    alias: '超级任天堂 (SFC / SNES)',
    releaseYear: 1990,
    family: 'home',
    accent: '#38B000',
    cpu: 'Ricoh 5A22 (16-bit 65C816 @ 3.58 MHz)',
    significance: '16 位色彩风暴与 Mode 7 旋转缩放特效，黄金时代的日式 RPG 与平台动作顶峰。',
    collectionCount: 3,
    highlightGames: ['超级马力欧世界', '最终幻想IV', '众神的三角力量'],
  },
  {
    id: 'n64',
    name: 'Nintendo 64',
    alias: '64位三维革命 (N64)',
    releaseYear: 1996,
    family: 'home',
    accent: '#FFB703',
    cpu: 'NEC VR4300 (64-bit MIPS @ 93.75 MHz)',
    significance: '开创真实三维箱庭探索规范与类比摇杆操控，3D 电子游戏文法的开山鼻祖。',
    collectionCount: 1,
    highlightGames: ['超级马力欧64 (神游马力欧/四区合一)'],
  },
  {
    id: 'gba',
    name: 'Game Boy Advance',
    alias: '终极 2D 掌机 (GBA)',
    releaseYear: 2001,
    family: 'handheld',
    accent: '#3A86FF',
    cpu: 'ARM7TDMI (32-bit @ 16.78 MHz)',
    significance: '将 16/32 位主机级视听搬进掌心的便携巨匠，2D 像素点阵艺术的终极辉煌之作。',
    collectionCount: 6,
    highlightGames: ['极速零式赛车', '魂斗罗EX', '双截龙', '红白机MINI'],
  },
];

interface HallModalProps {
  currentPlatform: string;
  collectionCounts?: Record<string, number>;
  onSelectPlatform: (platformId: string) => void;
  onClose: () => void;
}

export const HallModal: React.FC<HallModalProps> = ({
  currentPlatform,
  collectionCounts,
  onSelectPlatform,
  onClose,
}) => {
  useEffect(() => {
    sound.playModalOpen();
    return () => {
      sound.playModalClose();
    };
  }, []);

  const handleSelect = (platId: string) => {
    sound.playWoodSlide();
    onSelectPlatform(platId);
    onClose();
  };

  const handleClose = () => {
    sound.playModalClose();
    onClose();
  };

  // 键盘快捷键监听 (ESC 关闭，1~5 快速切换展区)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'h' || e.key === 'H') {
        e.preventDefault();
        handleClose();
        return;
      }
      const num = parseInt(e.key, 10);
      if (num >= 1 && num <= PLATFORM_DATA.length) {
        e.preventDefault();
        handleSelect(PLATFORM_DATA[num - 1].id);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, onSelectPlatform]);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 120,
        backgroundColor: 'rgba(5, 4, 3, 0.88)',
        backdropFilter: 'blur(20px)',
        WebkitBackdropFilter: 'blur(20px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '30px',
        animation: 'fadeIn 0.22s ease-out',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        className="glass-panel"
        style={{
          width: '94%',
          maxWidth: 1180,
          maxHeight: '92vh',
          borderRadius: 24,
          padding: '36px 42px',
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '0 36px 100px rgba(0,0,0,0.9), inset 0 1px 0 rgba(255, 235, 205, 0.18)',
          border: '1px solid rgba(255, 230, 200, 0.14)',
          overflowY: 'auto',
        }}
      >
        {/* 关闭按钮 */}
        <button
          onClick={handleClose}
          style={{
            position: 'absolute',
            top: 28,
            right: 32,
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

        {/* 顶部标题栏 */}
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 14 }}>
          <span style={{ fontSize: 11, letterSpacing: '3px', color: '#E8A75D', fontWeight: 800 }}>
            🏛️ 展馆主殿 · GRAND ROTUNDA
          </span>
          <span className="mono" style={{ fontSize: 12, color: 'rgba(214,202,188,0.6)' }}>
            跨机种全景展区导航 (按 1–5 直接进入)
          </span>
        </div>

        <div style={{ marginTop: 6, display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <h1 className="serif" style={{ fontSize: 32, margin: 0, color: '#FAF4EC', fontWeight: 700 }}>
            五大主机历史典藏展厅
          </h1>
          <span className="mono" style={{ fontSize: 12.5, color: 'rgba(232,167,93,0.9)' }}>
            1983 – 2001 · 黄金二十年
          </span>
        </div>

        {/* 五大机种展厅卡片阵列 */}
        <div
          style={{
            marginTop: 26,
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
            gap: 18,
          }}
        >
          {PLATFORM_DATA.map((p, idx) => {
            const isCurrent = p.id === currentPlatform;
            const collectionCount = collectionCounts?.[p.id] ?? p.collectionCount;
            return (
              <div
                key={p.id}
                onClick={() => handleSelect(p.id)}
                style={{
                  background: isCurrent
                    ? 'linear-gradient(155deg, rgba(46, 32, 22, 0.9) 0%, rgba(20, 14, 10, 0.95) 100%)'
                    : 'rgba(255, 255, 255, 0.03)',
                  borderRadius: 18,
                  padding: '22px 18px',
                  border: isCurrent
                    ? `2px solid ${p.accent}`
                    : '1px solid rgba(255, 255, 255, 0.08)',
                  boxShadow: isCurrent
                    ? `0 12px 32px rgba(0,0,0,0.7), 0 0 20px ${p.accent}33`
                    : '0 8px 24px rgba(0,0,0,0.4)',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  transition: 'all 0.22s cubic-bezier(0.16, 1, 0.3, 1)',
                  position: 'relative',
                  overflow: 'hidden',
                }}
              >
                {/* 顶部机种年份与序号 */}
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span
                      style={{
                        padding: '2px 8px',
                        borderRadius: 8,
                        fontSize: 10,
                        fontWeight: 800,
                        background: `${p.accent}33`,
                        color: p.accent,
                        border: `1px solid ${p.accent}66`,
                      }}
                    >
                      {p.releaseYear}
                    </span>
                    <span className="mono" style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)' }}>
                      0{idx + 1}
                    </span>
                  </div>

                  <h3 className="serif" style={{ fontSize: 19, margin: '12px 0 2px 0', color: '#FAF4EC', fontWeight: 700 }}>
                    {p.name}
                  </h3>
                  <div style={{ fontSize: 11.5, color: 'rgba(214,202,188,0.7)', fontWeight: 500 }}>
                    {p.alias}
                  </div>

                  <div
                    style={{
                      marginTop: 12,
                      paddingTop: 10,
                      borderTop: '1px solid rgba(255,255,255,0.06)',
                      fontSize: 11,
                      color: 'rgba(200,190,180,0.85)',
                      lineHeight: 1.5,
                      minHeight: 48,
                    }}
                  >
                    {p.significance}
                  </div>
                </div>

                {/* 底部参数与进入按钮 */}
                <div style={{ marginTop: 18 }}>
                  <div
                    className="mono"
                    style={{
                      fontSize: 10.5,
                      color: 'rgba(232,167,93,0.9)',
                      background: 'rgba(0,0,0,0.25)',
                      padding: '4px 8px',
                      borderRadius: 6,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                    title={p.cpu}
                  >
                    {p.cpu}
                  </div>

                  <div
                    style={{
                      marginTop: 12,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <span className="mono" style={{ fontSize: 11, color: '#FAF4EC', fontWeight: 600 }}>
                      {collectionCount} 款藏品
                    </span>
                    <button
                      style={{
                        padding: '4px 10px',
                        borderRadius: 8,
                        background: isCurrent ? p.accent : 'rgba(255,255,255,0.08)',
                        color: isCurrent ? '#FFFFFF' : 'rgba(235,225,212,0.85)',
                        border: 'none',
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 4,
                      }}
                    >
                      <span>进入</span>
                      <ChevronRight size={13} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* 底部快捷键提示 */}
        <div
          style={{
            marginTop: 24,
            paddingTop: 16,
            borderTop: '1px solid rgba(255,255,255,0.08)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: 11.5,
            color: 'rgba(214,202,188,0.6)',
          }}
        >
          <span>按 <kbd className="mono" style={{ color: '#E8A75D', fontWeight: 700 }}>Q</kbd> / <kbd className="mono" style={{ color: '#E8A75D', fontWeight: 700 }}>E</kbd> 可在展柜中直接无缝轮巡切换机种</span>
          <span className="mono">VITRINE MULTI-PLATFORM MUSEUM ENGINE · 16:9 PROPORTIONAL ARCHIVE</span>
        </div>
      </div>
    </div>
  );
};
