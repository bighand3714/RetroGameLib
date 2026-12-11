import React, { useState } from 'react';
import type { ModelMode } from '@vitrine/core';
import { useVitrine } from '../store/VitrineContext';
import { makeFallbackCover } from '../utils/coverArt';
import { Showcase3D } from './Showcase3D';
import { SyncBadge } from './SyncBadge';

export const GameDetailView: React.FC = () => {
  const {
    games,
    frontendState,
    selectedGameId,
    detailBackRoute,
    setRoute,
    getGameConfig,
    getEffectiveConfig,
    getMergedGameDisplay,
    openVersionModal,
    openGameMenu,
    launchGame,
    pullGamesToLocal,
    removeLocalCopy,
    scrapeGame,
    updateGameConfig,
  } = useVitrine();

  const raw = games.find((g) => g.id === selectedGameId) || games[0];
  const [localModelOverride, setLocalModelOverride] = useState<ModelMode | null>(null);

  if (!raw) {
    return (
      <div className="scroll-page">
        <button className="btn-ghost" onClick={() => setRoute(detailBackRoute)}>
          ← 返回
        </button>
        <p>未找到游戏数据</p>
      </div>
    );
  }

  const game = getMergedGameDisplay(raw);
  const cfg = getGameConfig(game.id);
  const eff = getEffectiveConfig(game);
  const modelMode = localModelOverride || eff.modelMode;
  const activeRel = game.releases.find((r) => r.id === cfg.selectedReleaseId) || game.releases[0];
  const coverUrl = game.media?.cover || makeFallbackCover(game.title, game.titleEn, game.platformShort, game.accent);

  return (
    <div className="scroll-page">
      <div className="page-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button className="btn-ghost" onClick={() => setRoute(detailBackRoute || 'launcher')}>
            ← 返回
          </button>
          <div>
            <h1 style={{ fontSize: 22 }}>{game.title}</h1>
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
              {game.titleEn} · {game.platformName}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <SyncBadge state={game.syncState} />
          <button className="btn-primary" onClick={() => launchGame(game.id)}>
            ▶ 启动游戏
          </button>
          <button className="btn-secondary" onClick={() => openGameMenu(game.id, 'config')}>
            + 独立设置 / 元数据编辑
          </button>
          <button className="btn-ghost" onClick={() => scrapeGame(game.id)}>
            ⚡ 刮削更新
          </button>
        </div>
      </div>

      <div className="detail-layout">
        {/* 左栏：自由旋转 3D 展台 + 2D 封面 */}
        <div className="detail-card">
          <Showcase3D
            game={game}
            modelMode={modelMode}
            interactive={true}
            spatialBg={false}
            height={320}
            onToggleMode={() =>
              setLocalModelOverride(modelMode === 'box' ? 'cart' : modelMode === 'cart' ? 'vc' : 'box')
            }
          />

          <div style={{ display: 'grid', gridTemplateColumns: '96px 1fr', gap: 12, alignItems: 'center' }}>
            <img
              src={coverUrl}
              alt={game.title}
              style={{ width: '100%', borderRadius: 8, border: '1px solid var(--border)' }}
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>来源与离线状态</div>
              {game.hasNas && !game.hasLocal && (
                <button className="btn-primary btn-sm" onClick={() => pullGamesToLocal({ gameKeys: [game.id] })}>
                  📥 从 NAS 拉取到本地
                </button>
              )}
              {game.syncState === 'synced' && (
                <button
                  className="btn-danger btn-sm"
                  onClick={() => {
                    if (window.confirm('确认只删除本地 ROM 副本以释放空间？（NAS 源仍保留）')) {
                      removeLocalCopy(game.id);
                    }
                  }}
                >
                  🧹 释放本地副本
                </button>
              )}
              <button
                className="btn-secondary btn-sm"
                onClick={() =>
                  updateGameConfig(game.id, {
                    inLauncher: !cfg.inLauncher,
                    lastTouchAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
                  })
                }
              >
                {cfg.inLauncher ? '从启动页移出' : '+ 添加到启动页'}
              </button>
            </div>
          </div>
        </div>

        {/* 右栏：完整元数据 + 多版本选择 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="detail-card">
            <h3 style={{ fontSize: 15 }}>作品档案与简介</h3>
            <div className="form-grid-2" style={{ fontSize: 13 }}>
              <div className="cfg-row">
                <span style={{ color: 'var(--text-muted)' }}>开发商</span>
                <strong>{game.developer || '—'}</strong>
              </div>
              <div className="cfg-row">
                <span style={{ color: 'var(--text-muted)' }}>发行商</span>
                <strong>{game.publisher || '—'}</strong>
              </div>
              <div className="cfg-row">
                <span style={{ color: 'var(--text-muted)' }}>发售日期</span>
                <strong>{game.releaseDate || '—'}</strong>
              </div>
              <div className="cfg-row">
                <span style={{ color: 'var(--text-muted)' }}>类型 / 人数</span>
                <strong>
                  {game.genre || '—'} · {game.players || '1人'}
                </strong>
              </div>
            </div>
            <p style={{ fontSize: 13.5, lineHeight: 1.65, color: '#cbd5e1' }}>
              {game.synopsis || '暂无剧情简介，可点击右上角「+ 独立设置 / 元数据编辑」补充或「⚡ 刮削更新」获取。'}
            </p>
          </div>

          <div className="detail-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ fontSize: 15 }}>多版本与存储路径 ({game.releases.length})</h3>
              <button className="btn-ghost btn-sm" onClick={() => openVersionModal(game.id, false)}>
                ⋯ 切换默认版本
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {game.releases.map((rel) => {
                const isDef = activeRel?.id === rel.id;
                return (
                  <div key={rel.id} className={`release-row ${isDef ? 'is-selected' : ''}`}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 13 }}>
                        {rel.region} · {rel.filename}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)', wordBreak: 'break-all' }}>
                        {rel.libraryName} ({rel.isLocal ? '本地' : 'NAS'}) ·{' '}
                        {rel.sizeBytes > 1024 * 1024
                          ? `${(rel.sizeBytes / (1024 * 1024)).toFixed(1)} MB`
                          : `${Math.max(1, Math.round(rel.sizeBytes / 1024))} KB`}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                      {isDef && <span className="pill-badge synced">默认</span>}
                      <button className="btn-primary btn-sm" onClick={() => launchGame(game.id, rel.id)}>
                        ▶ 启动此版本
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
