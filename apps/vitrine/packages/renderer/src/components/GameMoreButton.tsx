import React, { useEffect, useRef, useState } from 'react';
import type { LibraryGameItem } from '@vitrine/core';
import { type AppRoute, useVitrine } from '../store/VitrineContext';

interface GameMoreButtonProps {
  game: LibraryGameItem;
  detailBackRoute: AppRoute;
  size?: 'md' | 'sm';
  align?: 'left' | 'right';
  showVideoAction?: boolean;
  videoLabel?: string;
  onVideoClick?: () => void;
}

/**
 * 正圆形 `⋯` 操作按钮与主机级弹出菜单（启动页与「全部」页复用）。
 */
export const GameMoreButton: React.FC<GameMoreButtonProps> = ({
  game,
  detailBackRoute,
  size = 'md',
  align = 'left',
  showVideoAction = false,
  videoLabel,
  onVideoClick,
}) => {
  const {
    getGameConfig,
    openGameDetail,
    openVersionModal,
    pullGamesToLocal,
    openGameMenu,
  } = useVitrine();

  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setOpen(false);
  }, [game.id]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const gcfg = getGameConfig(game.id);
  const currentRel = game.releases.find((r) => r.id === gcfg.selectedReleaseId) || game.releases[0];

  return (
    <div className="hero-more-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`btn-circle-more ${size === 'sm' ? 'is-sm' : ''} ${open ? 'is-open' : ''}`}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        title="更多操作与独立设置"
        aria-label="更多操作"
        aria-expanded={open}
      >
        ⋯
      </button>

      {open && (
        <div
          className={`hero-more-menu ${align === 'right' ? 'is-align-right' : ''}`}
          role="menu"
          onClick={(e) => e.stopPropagation()}
        >
          {showVideoAction && videoLabel && onVideoClick && (
            <button
              type="button"
              className="hero-more-item"
              onClick={() => {
                setOpen(false);
                onVideoClick();
              }}
            >
              <span>{videoLabel}</span>
            </button>
          )}
          <button
            type="button"
            className="hero-more-item"
            onClick={() => {
              setOpen(false);
              openGameDetail(game.id, detailBackRoute);
            }}
          >
            <span>📖 详情</span>
            <span className="hero-more-meta">{game.releases.length} 版本</span>
          </button>
          <button
            type="button"
            className="hero-more-item"
            onClick={() => {
              setOpen(false);
              openVersionModal(game.id, false);
            }}
          >
            <span>🗂 切换版本</span>
            <span className="hero-more-meta">{currentRel?.region || '默认'}</span>
          </button>
          {game.hasNas && !game.hasLocal && (
            <button
              type="button"
              className="hero-more-item"
              onClick={() => {
                setOpen(false);
                pullGamesToLocal({ gameKeys: [game.id] });
              }}
            >
              <span>📥 拉取到本地</span>
            </button>
          )}
          <button
            type="button"
            className="hero-more-item"
            onClick={() => {
              setOpen(false);
              openGameMenu(game.id, 'menu');
            }}
          >
            <span>⊕ 独立设置与菜单</span>
            <span className="hero-more-meta">+</span>
          </button>
        </div>
      )}
    </div>
  );
};
