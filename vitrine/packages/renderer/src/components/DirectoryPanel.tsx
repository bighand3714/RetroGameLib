import React, { useState, useRef, useEffect } from 'react';
import { Star, Image as ImageIcon } from 'lucide-react';
import { GameWork, GAME_CATALOG } from '../data/games';

interface DirectoryPanelProps {
  selectedId: string;
  onSelect: (id: string) => void;
  favorites: Set<string>;
  onToggleFavorite: (id: string, e?: React.MouseEvent) => void;
}

export const DirectoryPanel: React.FC<DirectoryPanelProps> = ({
  selectedId,
  onSelect,
  favorites,
  onToggleFavorite,
}) => {
  const [filterMode, setFilterMode] = useState<'all' | 'fav' | 'multi'>('all');
  const [sortAsc, setSortAsc] = useState<boolean>(true);
  const activeItemRef = useRef<HTMLDivElement>(null);

  // 过滤
  let displayGames = GAME_CATALOG.filter((item) => {
    if (filterMode === 'fav') return favorites.has(item.id);
    if (filterMode === 'multi') return item.variants.length > 1;
    return true;
  });

  // 排序
  displayGames = [...displayGames].sort((a, b) => {
    return sortAsc ? a.releaseYear - b.releaseYear : b.releaseYear - a.releaseYear;
  });

  // 选中项滚动进视野
  useEffect(() => {
    if (activeItemRef.current) {
      activeItemRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [selectedId]);

  return (
    <div
      className="glass-panel"
      style={{
        position: 'absolute',
        left: 44,
        top: 60,
        bottom: 56,
        width: 446,
        borderRadius: 24,
        padding: '22px 20px 18px',
        display: 'flex',
        flexDirection: 'column',
        zIndex: 20,
        boxShadow: '0 24px 70px rgba(0, 0, 0, 0.75), inset 0 1px 0 rgba(255, 235, 205, 0.15)',
      }}
    >
      {/* 头部标题与年代 */}
      <div style={{ fontSize: 11, letterSpacing: '2.5px', color: '#E8A75D', fontWeight: 700, textTransform: 'uppercase' }}>
        藏品库房 · ARCHIVE
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginTop: 4 }}>
        <h2 className="serif" style={{ fontSize: 28, fontWeight: 700, color: '#FAF4EC', letterSpacing: '0.5px', margin: 0 }}>
          GAME BOY
        </h2>
        <span className="mono" style={{ fontSize: 13, color: 'rgba(232,167,93,0.92)', fontWeight: 600 }}>
          1989 – 1996
        </span>
      </div>
      <div style={{ fontSize: 12, color: 'rgba(226,214,200,0.72)', marginTop: 4 }}>
        共 9 款作品（已合并 17 个多区/汉化 ROM） · 无栏杆全开放层板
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
          <button
            onClick={() => setFilterMode('all')}
            style={{
              padding: '3px 11px',
              borderRadius: 12,
              fontSize: 11,
              border: 'none',
              background: filterMode === 'all' ? '#E8A75D' : 'rgba(255,255,255,0.06)',
              color: filterMode === 'all' ? '#19110A' : 'rgba(235,225,212,0.75)',
              fontWeight: filterMode === 'all' ? 700 : 500,
              cursor: 'pointer',
              transition: 'all 0.15s ease',
            }}
          >
            全部 9
          </button>
          <button
            onClick={() => setFilterMode('fav')}
            style={{
              padding: '3px 11px',
              borderRadius: 12,
              fontSize: 11,
              border: 'none',
              background: filterMode === 'fav' ? '#E8A75D' : 'rgba(255,255,255,0.06)',
              color: filterMode === 'fav' ? '#19110A' : 'rgba(235,225,212,0.75)',
              fontWeight: filterMode === 'fav' ? 700 : 500,
              cursor: 'pointer',
              transition: 'all 0.15s ease',
            }}
          >
            收藏 {favorites.size}
          </button>
          <button
            onClick={() => setFilterMode('multi')}
            style={{
              padding: '3px 11px',
              borderRadius: 12,
              fontSize: 11,
              border: 'none',
              background: filterMode === 'multi' ? '#E8A75D' : 'rgba(255,255,255,0.06)',
              color: filterMode === 'multi' ? '#19110A' : 'rgba(235,225,212,0.75)',
              fontWeight: filterMode === 'multi' ? 700 : 500,
              cursor: 'pointer',
              transition: 'all 0.15s ease',
            }}
          >
            多版本 7
          </button>
        </div>
        <button
          onClick={() => setSortAsc(!sortAsc)}
          className="mono"
          style={{
            fontSize: 11,
            color: '#E8A75D',
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            fontWeight: 600,
          }}
        >
          年份 {sortAsc ? '↑' : '↓'}
        </button>
      </div>

      {/* 滚动作品列表 */}
      <div
        className="custom-scroll"
        style={{
          marginTop: 10,
          flex: 1,
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          paddingRight: 4,
        }}
      >
        {displayGames.map((item) => {
          const isAct = item.id === selectedId;
          const isFav = favorites.has(item.id);
          const defaultVariant = item.variants[item.defaultVariantIndex] || item.variants[0];

          return (
            <div
              key={item.id}
              ref={isAct ? activeItemRef : null}
              onClick={() => onSelect(item.id)}
              style={{
                height: 58,
                borderRadius: 12,
                padding: '0 12px 0 8px',
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                cursor: 'pointer',
                background: isAct ? 'rgba(255, 248, 238, 0.13)' : 'rgba(255,255,255,0.02)',
                borderLeft: isAct ? '4px solid #E8A75D' : '4px solid transparent',
                boxShadow: isAct ? '0 4px 16px rgba(0,0,0,0.4)' : 'none',
                transition: 'all 0.18s ease',
              }}
            >
              {/* 实体盒封面微缩预览 */}
              <div
                style={{
                  width: 36,
                  height: 44,
                  borderRadius: 4,
                  overflow: 'hidden',
                  background: 'rgba(30, 22, 16, 0.8)',
                  border: isAct ? '1.5px solid rgba(232,167,93,0.7)' : '1px solid rgba(255,255,255,0.12)',
                  flexShrink: 0,
                  boxShadow: '0 2px 6px rgba(0,0,0,0.5)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <img
                  src={defaultVariant.frontCover}
                  alt={item.titleZh}
                  style={{
                    width: '100%',
                    height: '100%',
                    objectFit: 'cover',
                  }}
                  onError={(e) => {
                    // 容错降级
                    (e.target as HTMLElement).style.display = 'none';
                  }}
                />
              </div>

              {/* 标题与副标题 */}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 13.5,
                    fontWeight: isAct ? 700 : 500,
                    color: isAct ? '#FFFDF9' : 'rgba(242,235,226,0.92)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    letterSpacing: '0.2px',
                  }}
                >
                  {item.titleZh}
                </div>
                <div style={{ fontSize: 11, color: 'rgba(206,194,180,0.72)', marginTop: 2 }}>
                  {item.subInfo}
                </div>
              </div>

              {/* 收藏星标 */}
              <div
                onClick={(e) => onToggleFavorite(item.id, e)}
                style={{
                  padding: 4,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                }}
                title={isFav ? '已收藏' : '添加收藏'}
              >
                <Star
                  size={14}
                  color={isFav ? '#E8A75D' : 'rgba(235,225,212,0.25)'}
                  fill={isFav ? '#E8A75D' : 'transparent'}
                />
              </div>

              {/* 徽章 (多版本 / 原版地图) */}
              {item.badge && (
                <span
                  style={{
                    padding: '2px 8px',
                    borderRadius: 9,
                    fontSize: 10,
                    fontWeight: 700,
                    background: isAct ? 'rgba(232,167,93,0.28)' : 'rgba(232,167,93,0.15)',
                    color: '#F0B875',
                    border: '1px solid rgba(232,167,93,0.35)',
                    whiteSpace: 'nowrap',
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
