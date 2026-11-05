import React, { useState, useRef, useEffect } from 'react';
import { Star, RefreshCw, Landmark } from 'lucide-react';
import { GameWork } from '../data/games';
import { PLATFORM_DATA } from './HallModal';
import { generateProceduralCoverUrl } from '../utils/proceduralCover';
import { sound } from '../utils/audioEngine';

interface DirectoryPanelProps {
  works: GameWork[];
  selectedId: string;
  onSelect: (id: string) => void;
  favorites: Set<string>;
  onToggleFavorite: (id: string, e?: React.MouseEvent) => void;
  activePlatform: string;
  onSelectPlatform: (platformId: string) => void;
  onOpenHall: () => void;
  onRescan?: () => void;
  isScanning?: boolean;
  embedded?: boolean;
}

const PLATFORM_SHORT_NAMES: Record<string, string> = {
  famicom: 'FC',
  gb: 'GB',
  sfc: 'SFC',
  n64: 'N64',
  gba: 'GBA',
};

export const DirectoryPanel: React.FC<DirectoryPanelProps> = ({
  works,
  selectedId,
  onSelect,
  favorites,
  onToggleFavorite,
  activePlatform,
  onSelectPlatform,
  onOpenHall,
  onRescan,
  isScanning,
  embedded = false,
}) => {
  const [filterMode, setFilterMode] = useState<'all' | 'fav' | 'multi'>('all');
  const [sortAsc, setSortAsc] = useState<boolean>(true);
  const activeItemRef = useRef<HTMLDivElement>(null);

  // 过滤
  let displayGames = works.filter((item) => {
    if (filterMode === 'fav') return favorites.has(String(item.id));
    if (filterMode === 'multi') return item.variants && item.variants.length > 1;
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

  const curPlatformInfo = PLATFORM_DATA.find((p) => p.id === activePlatform) || PLATFORM_DATA[1];

  return (
    <div
      className="glass-panel"
      style={{
        position: embedded ? 'relative' : 'absolute',
        left: embedded ? undefined : 44,
        top: embedded ? undefined : 60,
        bottom: embedded ? undefined : 56,
        width: embedded ? '100%' : 446,
        height: embedded ? '100%' : undefined,
        borderRadius: 24,
        padding: '20px 20px 18px',
        display: 'flex',
        flexDirection: 'column',
        zIndex: 20,
        boxShadow: '0 24px 70px rgba(0, 0, 0, 0.75), inset 0 1px 0 rgba(255, 235, 205, 0.15)',
      }}
    >
      {/* 头部标题与大厅入口 */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontSize: 11, letterSpacing: '2.5px', color: '#E8A75D', fontWeight: 700, textTransform: 'uppercase' }}>
          藏品库房 · ARCHIVE
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button
            onClick={onOpenHall}
            style={{
              background: 'rgba(232,167,93,0.15)',
              border: '1px solid rgba(232,167,93,0.3)',
              color: '#F0B875',
              borderRadius: 8,
              padding: '2px 8px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 11,
              fontWeight: 600,
            }}
          >
            <Landmark size={12} />
            <span>展馆大厅 (H)</span>
          </button>

          {onRescan && (
            <button
              onClick={onRescan}
              title="重新扫描本地 ROM 库"
              style={{
                background: 'transparent',
                border: 'none',
                color: 'rgba(232,167,93,0.8)',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 11,
              }}
            >
              <RefreshCw size={12} className={isScanning ? 'spin' : ''} />
              <span>{isScanning ? '扫描中' : '刷新'}</span>
            </button>
          )}
        </div>
      </div>

      {/* 五大机种快速切换滑动条 (支持 Q / E 轮巡) */}
      <div
        style={{
          display: 'flex',
          gap: 6,
          marginTop: 10,
          overflowX: 'auto',
          paddingBottom: 4,
        }}
        className="custom-scroll"
      >
        {PLATFORM_DATA.map((plat) => {
          const isAct = plat.id === activePlatform;
          return (
            <button
              key={plat.id}
              onClick={() => {
                sound.playWoodSlide();
                onSelectPlatform(plat.id);
              }}
              style={{
                padding: '4px 10px',
                borderRadius: 9,
                border: isAct ? `1.5px solid ${plat.accent}` : '1px solid rgba(255,255,255,0.08)',
                background: isAct ? `${plat.accent}26` : 'rgba(255,255,255,0.02)',
                color: isAct ? '#FAF4EC' : 'rgba(214,202,188,0.6)',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                transition: 'all 0.15s ease',
              }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: plat.accent,
                  display: 'inline-block',
                }}
              />
              <span>{PLATFORM_SHORT_NAMES[plat.id] || plat.name}</span>
            </button>
          );
        })}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginTop: 10 }}>
        <h2 className="serif" style={{ fontSize: 24, fontWeight: 700, color: '#FAF4EC', letterSpacing: '0.5px', margin: 0 }}>
          {curPlatformInfo.name} 展区
        </h2>
        <span className="mono" style={{ fontSize: 12, color: 'rgba(232,167,93,0.92)', fontWeight: 600 }}>
          {works.length} 款逻辑作品
        </span>
      </div>
      <div style={{ fontSize: 11, color: 'rgba(226,214,200,0.68)', marginTop: 2 }}>
        {curPlatformInfo.alias} · {curPlatformInfo.cpu.split(' ')[0]} · 按 Q / E 快速换展区
      </div>

      {/* 筛选标签条 */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginTop: 10,
          paddingBottom: 8,
          borderBottom: '1px solid rgba(255,238,214,0.08)',
        }}
      >
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            onClick={() => {
              sound.playSelect();
              setFilterMode('all');
            }}
            style={{
              padding: '3px 10px',
              borderRadius: 10,
              fontSize: 11,
              border: 'none',
              background: filterMode === 'all' ? '#E8A75D' : 'rgba(255,255,255,0.06)',
              color: filterMode === 'all' ? '#19110A' : 'rgba(235,225,212,0.75)',
              fontWeight: filterMode === 'all' ? 700 : 500,
              cursor: 'pointer',
              transition: 'all 0.15s ease',
            }}
          >
            全部 {works.length}
          </button>
          <button
            onClick={() => {
              sound.playSelect();
              setFilterMode('fav');
            }}
            style={{
              padding: '3px 10px',
              borderRadius: 10,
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
            onClick={() => {
              sound.playSelect();
              setFilterMode('multi');
            }}
            style={{
              padding: '3px 10px',
              borderRadius: 10,
              fontSize: 11,
              border: 'none',
              background: filterMode === 'multi' ? '#E8A75D' : 'rgba(255,255,255,0.06)',
              color: filterMode === 'multi' ? '#19110A' : 'rgba(235,225,212,0.75)',
              fontWeight: filterMode === 'multi' ? 700 : 500,
              cursor: 'pointer',
              transition: 'all 0.15s ease',
            }}
          >
            多版本
          </button>
        </div>
        <button
          onClick={() => {
            sound.playSelect();
            setSortAsc(!sortAsc);
          }}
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
          marginTop: 8,
          flex: 1,
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          paddingRight: 4,
        }}
      >
        {displayGames.map((item) => {
          const isAct = String(item.id) === String(selectedId);
          const isFav = favorites.has(String(item.id));
          const defaultVariant = item.variants?.[item.defaultVariantIndex] || item.variants?.[0];

          return (
            <div
              key={item.id}
              ref={isAct ? activeItemRef : null}
              onClick={() => {
                sound.playSelect();
                onSelect(String(item.id));
              }}
              style={{
                height: 56,
                borderRadius: 12,
                padding: '0 12px 0 8px',
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                cursor: 'pointer',
                background: isAct ? 'rgba(255, 248, 238, 0.13)' : 'rgba(255,255,255,0.02)',
                borderLeft: isAct ? `4px solid ${curPlatformInfo.accent}` : '4px solid transparent',
                boxShadow: isAct ? '0 4px 16px rgba(0,0,0,0.4)' : 'none',
                transition: 'all 0.18s ease',
              }}
            >
              {/* 实体盒微缩预览 */}
              <div
                style={{
                  width: 36,
                  height: 44,
                  borderRadius: 4,
                  overflow: 'hidden',
                  background: 'rgba(30, 22, 16, 0.8)',
                  border: isAct ? `1.5px solid ${curPlatformInfo.accent}` : '1px solid rgba(255,255,255,0.12)',
                  flexShrink: 0,
                  boxShadow: '0 2px 6px rgba(0,0,0,0.5)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {(() => {
                  const makeFallbackCover = () =>
                    generateProceduralCoverUrl({
                      titleZh: item.titleZh,
                      titleOriginal: item.titleOriginal,
                      platformId: activePlatform,
                      platformName: curPlatformInfo.name,
                      year: item.releaseYear,
                      accentColor: curPlatformInfo.accent,
                      isSpine: false,
                    });
                  // 只有真正缺封面时才生成 Canvas 回退；大库不能给 200+ 行都生成一遍
                  const coverSrc = defaultVariant?.frontCover || makeFallbackCover();
                  return (
                    <img
                      src={coverSrc}
                      alt={item.titleZh}
                      loading="lazy"
                      decoding="async"
                      draggable={false}
                      style={{
                        width: '100%',
                        height: '100%',
                        objectFit: 'cover',
                      }}
                      onError={(e) => {
                        const target = e.currentTarget as HTMLImageElement;
                        if (!target.dataset.fallback) {
                          target.dataset.fallback = '1';
                          target.src = makeFallbackCover();
                        }
                      }}
                    />
                  );
                })()}
              </div>

              {/* 标题与副标题 */}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 13,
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
                <div style={{ fontSize: 10.5, color: 'rgba(206,194,180,0.72)', marginTop: 2 }}>
                  {item.subInfo}
                </div>
              </div>

              {/* 收藏星标 */}
              <div
                onClick={(e) => {
                  sound.playSelect();
                  onToggleFavorite(String(item.id), e);
                }}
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
                    padding: '2px 7px',
                    borderRadius: 8,
                    fontSize: 9.5,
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
