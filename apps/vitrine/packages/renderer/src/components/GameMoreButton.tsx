import React, { useEffect, useRef, useState } from 'react';
import type { LibraryGameItem } from '@vitrine/core';
import { type AppRoute, useVitrine } from '../store/VitrineContext';
import {
  type VitrineNavEventDetail,
  clearNavFocus,
  focusFirstInScope,
  getTopNavScope,
} from '../utils/spatialNav';
import { Icons } from './Icons';

interface GameMoreButtonProps {
  game: LibraryGameItem;
  detailBackRoute: AppRoute;
  size?: 'md' | 'sm';
  align?: 'left' | 'right';
  showVideoAction?: boolean;
  videoLabel?: string;
  onVideoClick?: () => void;
  /** 是否响应全局 `M` / 手柄 `X` 快捷键打开菜单（当前焦点作品传 true） */
  shortcutActive?: boolean;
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
  shortcutActive = false,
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
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setOpen(false);
  }, [game.id]);

  useEffect(() => {
    if (open && menuRef.current) {
      const raf = requestAnimationFrame(() => {
        if (menuRef.current) focusFirstInScope(menuRef.current);
      });
      return () => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [open]);

  useEffect(() => {
    if (!open && !shortcutActive) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (open && wrapRef.current && !wrapRef.current.contains(ev.target as Node)) {
        setOpen(false);
        clearNavFocus();
      }
    };
    const onNav = (ev: Event) => {
      const detail = (ev as CustomEvent<VitrineNavEventDetail>).detail;
      if (!detail) return;
      if (open) {
        if (detail.kind === 'back' || detail.kind === 'more') {
          ev.preventDefault();
          setOpen(false);
          clearNavFocus();
        }
        return;
      }
      if (shortcutActive && detail.kind === 'more' && !getTopNavScope()) {
        ev.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('vitrine:nav', onNav);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('vitrine:nav', onNav);
    };
  }, [open, shortcutActive]);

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
        title="更多操作与独立设置 (M / X)"
        aria-label="更多操作"
        aria-expanded={open}
      >
        <Icons.More size={size === 'sm' ? 15 : 17} />
      </button>

      {open && (
        <div
          ref={menuRef}
          className={`hero-more-menu ${align === 'right' ? 'is-align-right' : ''}`}
          role="menu"
          data-nav-scope="popover"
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
              <span className="hero-more-item-label">
                <Icons.Film size={14} />
                <span>{videoLabel}</span>
              </span>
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
            <span className="hero-more-item-label">
              <Icons.BookOpen size={14} />
              <span>游戏详情</span>
            </span>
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
            <span className="hero-more-item-label">
              <Icons.Layers size={14} />
              <span>切换版本</span>
            </span>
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
              <span className="hero-more-item-label">
                <Icons.Download size={14} />
                <span>缓存到本地</span>
              </span>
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
            <span className="hero-more-item-label">
              <Icons.Sliders size={14} />
              <span>独立设置与操作</span>
            </span>
            <span className="hero-more-meta">+</span>
          </button>
        </div>
      )}
    </div>
  );
};
