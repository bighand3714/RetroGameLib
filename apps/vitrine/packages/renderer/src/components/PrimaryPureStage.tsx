import React, { useCallback, useState } from 'react';
import type { LibraryGameItem, ModelMode } from '@vitrine/core';
import { useVitrine } from '../store/VitrineContext';
import { makeFallbackFanart } from '../utils/coverArt';
import { Showcase3D } from './Showcase3D';
import { SyncBadge } from './SyncBadge';

interface PrimaryPureStageProps {
  game: LibraryGameItem;
  modelMode: ModelMode;
  onToggleModelMode: () => void;
  onExitDual?: () => void;
  badgeText?: string;
}

/**
 * 安卓双屏 / RP Duo 上屏：16:9 纯净 3D 展陈大幕
 * 保留模糊 Fanart 氛围底图，同时叠加 3DS 上屏风 3D 透视空间背景 + 立体模型视差
 */
export const PrimaryPureStage: React.FC<PrimaryPureStageProps> = ({
  game,
  modelMode,
  onToggleModelMode,
  onExitDual,
  badgeText = '上屏 · 16:9 纯净 3D 空间展陈',
}) => {
  const { frontendState } = useVitrine();
  const spatialEnabled = frontendState.global.spatialBackdrop !== false;
  const [parallax, setParallax] = useState({ x: 0, y: 0 });

  const handleParallax = useCallback((nx: number, ny: number) => {
    setParallax({ x: nx, y: ny });
  }, []);

  const backdrop =
    game.media?.fanart ||
    game.media?.screenshot ||
    makeFallbackFanart(game.title, game.platformShort, game.accent);

  return (
    <div className="ds-primary-stage">
      <div
        className="ds-primary-bg"
        style={{
          backgroundImage: `url("${backdrop}")`,
          transform: `scale(1.09) translate3d(${(-parallax.x * 14).toFixed(1)}px, ${(-parallax.y * 10).toFixed(1)}px, 0)`,
        }}
      />
      <div className="ds-primary-scrim" />

      <div className="ds-primary-topbar">
        <span className="pill-badge synced">{badgeText}</span>
        {onExitDual && (
          <button className="btn-ghost btn-sm" onClick={onExitDual}>
            退出双屏 (F10)
          </button>
        )}
      </div>

      <div className="ds-primary-center">
        <Showcase3D
          game={game}
          modelMode={modelMode}
          interactive={true}
          frameless={true}
          showRing={false}
          spatialBg={spatialEnabled}
          height={310}
          onParallax={handleParallax}
          onToggleMode={onToggleModelMode}
        />
      </div>

      <div className="ds-primary-caption">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--accent)' }}>
            {game.platformShort} · {game.platformName} · {game.releaseDate || '—'}
          </span>
          <SyncBadge state={game.syncState} compact />
        </div>
        <h1 style={{ fontSize: 'clamp(20px, 2.8vw, 32px)', fontWeight: 900 }}>{game.title}</h1>
        <div style={{ fontSize: 12.5, color: 'rgba(255,255,255,0.72)' }}>
          {game.titleEn} · {game.developer || '未知开发商'}
        </div>
      </div>
    </div>
  );
};
