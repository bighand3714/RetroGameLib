import React from 'react';
import { Star } from 'lucide-react';

interface GameItem {
  id: string;
  name: string;
  sub: string;
  badge?: string;
  isFav?: boolean;
}

const SAMPLE_GAMES: GameItem[] = [
  { id: '1', name: '超级马力欧大陆', sub: '1989 · WORLD / CHT', badge: '2 版' },
  { id: '2', name: '密特罗德II 萨姆斯归来', sub: '1991 · WORLD · 含原版地图', isFav: true },
  { id: '3', name: '钟为蛙鸣', sub: '1992 · JP / EN', badge: '2 版' },
  { id: '4', name: '星之卡比', sub: '1992 · 日 / 美 / 简体汉化', badge: '3 版', isFav: true },
  { id: '5', name: '超级马力欧大陆2 六枚金币', sub: '1992 · JP / EN', badge: '2 版', isFav: true },
  { id: '6', name: '塞尔达传说 梦见岛', sub: '1993 · JP / EN', badge: '2 版', isFav: true },
  { id: '7', name: '瓦力欧大陆', sub: '1994 · WORLD · 含原版地图' },
  { id: '8', name: '星之卡比2', sub: '1995 · JP / EN', badge: '2 版' },
];

interface DirectoryPanelProps {
  selectedId: string;
  onSelect: (id: string) => void;
}

export const DirectoryPanel: React.FC<DirectoryPanelProps> = ({ selectedId, onSelect }) => {
  return (
    <div
      className="glass-panel"
      style={{
        position: 'absolute',
        left: 44,
        top: 60,
        bottom: 56,
        width: 436,
        borderRadius: 24,
        padding: '22px 20px 18px',
        display: 'flex',
        flexDirection: 'column',
        zIndex: 20,
      }}
    >
      <div style={{ fontSize: 11, letterSpacing: '2px', color: '#E8A75D', fontWeight: 600 }}>
        藏品库房 · ARCHIVE
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginTop: 4 }}>
        <h2 className="serif" style={{ fontSize: 26, fontWeight: 600, color: '#FAF4EC' }}>
          GAME BOY
        </h2>
        <span className="mono" style={{ fontSize: 12, color: 'rgba(232,167,93,0.88)' }}>
          1989 – 1996
        </span>
      </div>
      <div style={{ fontSize: 11.5, color: 'rgba(226,214,200,0.72)', marginTop: 4 }}>
        9 款作品（已合并 17 个多区/汉化 ROM） · 无栏杆全开放层板
      </div>

      {/* 筛选标签条 */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginTop: 14,
          paddingBottom: 10,
          borderBottom: '1px solid rgba(255,238,214,0.08)',
        }}
      >
        <div style={{ display: 'flex', gap: 6 }}>
          <span
            style={{
              padding: '3px 10px',
              borderRadius: 12,
              fontSize: 11,
              background: '#E8A75D',
              color: '#19110A',
              fontWeight: 700,
            }}
          >
            全部 9
          </span>
          <span
            style={{
              padding: '3px 10px',
              borderRadius: 12,
              fontSize: 11,
              background: 'rgba(255,255,255,0.05)',
              color: 'rgba(235,225,212,0.72)',
            }}
          >
            收藏 5
          </span>
          <span
            style={{
              padding: '3px 10px',
              borderRadius: 12,
              fontSize: 11,
              background: 'rgba(255,255,255,0.05)',
              color: 'rgba(235,225,212,0.72)',
            }}
          >
            多版本 7
          </span>
        </div>
        <span className="mono" style={{ fontSize: 11, color: '#E8A75D' }}>
          年份 ↑
        </span>
      </div>

      {/* 滚动作品列表 */}
      <div style={{ marginTop: 10, flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
        {SAMPLE_GAMES.map((item) => {
          const isAct = item.id === selectedId;
          return (
            <div
              key={item.id}
              onClick={() => onSelect(item.id)}
              style={{
                height: 52,
                borderRadius: 10,
                padding: '0 10px',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                cursor: 'pointer',
                background: isAct ? 'rgba(255, 248, 238, 0.11)' : 'transparent',
                borderLeft: isAct ? '3.5px solid #E8A75D' : '3.5px solid transparent',
                transition: 'background 0.2s',
              }}
            >
              <div
                style={{
                  width: 34,
                  height: 40,
                  borderRadius: 4,
                  background: 'linear-gradient(135deg, #3d2c1e, #1f1610)',
                  border: '1px solid rgba(255,255,255,0.12)',
                  flexShrink: 0,
                }}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: isAct ? '#FFFFFF' : 'rgba(242,235,226,0.9)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {item.name}
                </div>
                <div style={{ fontSize: 10.5, color: 'rgba(206,194,180,0.68)', marginTop: 2 }}>{item.sub}</div>
              </div>
              {item.isFav && <Star size={12} color="#E8A75D" fill="#E8A75D" />}
              {item.badge && (
                <span
                  style={{
                    padding: '2px 7px',
                    borderRadius: 8,
                    fontSize: 9.5,
                    fontWeight: 700,
                    background: 'rgba(232,167,93,0.18)',
                    color: '#F0B875',
                    border: '1px solid rgba(232,167,93,0.3)',
                  }}
                >
                  {item.badge}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
