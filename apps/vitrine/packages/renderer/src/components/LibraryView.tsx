import React, { useMemo, useState } from 'react';
import { useVitrine } from '../store/VitrineContext';
import { makeFallbackCover } from '../utils/coverArt';
import { Showcase3D } from './Showcase3D';
import { SyncBadge } from './SyncBadge';

export const LibraryView: React.FC = () => {
  const {
    route,
    setRoute,
    platforms,
    games,
    selectedPlatformId,
    setSelectedPlatformId,
    selectedGameId,
    setSelectedGameId,
    getEffectiveConfig,
    getMergedGameDisplay,
    openGameDetail,
    openGameMenu,
    launchGame,
    pullGamesToLocal,
    scrapeGame,
    refreshAll,
  } = useVitrine();

  const [sourceFilter, setSourceFilter] = useState<'all' | 'local' | 'nas'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const currentPlatform = useMemo(
    () => platforms.find((p) => p.id === selectedPlatformId) || platforms[0],
    [platforms, selectedPlatformId]
  );

  const platformGames = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return games
      .filter((g) => g.platformId === selectedPlatformId)
      .filter((g) => {
        if (sourceFilter === 'local' && !g.hasLocal) return false;
        if (sourceFilter === 'nas' && !g.hasNas) return false;
        if (q) {
          const m = getMergedGameDisplay(g);
          return `${m.title} ${m.titleEn} ${m.developer} ${m.publisher}`.toLowerCase().includes(q);
        }
        return true;
      });
  }, [games, selectedPlatformId, sourceFilter, searchQuery, getMergedGameDisplay]);

  const previewGameRaw = platformGames.find((g) => g.id === selectedGameId) || platformGames[0];
  const previewGame = previewGameRaw ? getMergedGameDisplay(previewGameRaw) : null;
  const previewEff = previewGame ? getEffectiveConfig(previewGame) : null;

  // 1. 平台总览页（ES-DE Artbook 占位入口）
  if (route === 'library-platforms') {
    return (
      <div className="scroll-page">
        <div className="page-toolbar">
          <div>
            <h2 style={{ fontSize: 20 }}>游戏库 · 选择平台（ES-DE Artbook 占位）</h2>
            <p style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 4 }}>
              共扫描到 {platforms.length} 个平台 · {games.length} 款游戏（不含收藏功能，专注收藏分类与跨设备同步）
            </p>
          </div>
          <button className="btn-secondary" onClick={() => refreshAll(true)}>
            🔄 重新扫描本地与 NAS 库
          </button>
        </div>

        <div className="platform-grid">
          {platforms.map((p) => (
            <div
              key={p.id}
              className="platform-card"
              style={{ borderLeftColor: p.accent }}
              onClick={() => {
                setSelectedPlatformId(p.id);
                setRoute('library-list');
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 800, fontSize: 16, color: p.accent }}>{p.short}</span>
                <span className="pill-badge">{p.count} 款</span>
              </div>
              <div style={{ fontWeight: 700, fontSize: 14.5 }}>{p.name}</div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {p.manufacturer} · {p.year}
              </div>
              <div style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                <span className="pill-badge local">💻 本地 {p.localCount}</span>
                {p.nasCount > 0 && <span className="pill-badge nas">🗄️ NAS {p.nasCount}</span>}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 2. 平台内游戏列表页（ES-DE Artbook 左右分栏占位）
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div
        className="page-toolbar"
        style={{
          padding: '12px 24px',
          borderBottom: '1px solid var(--border)',
          background: 'rgba(18, 22, 30, 0.7)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button className="btn-ghost btn-sm" onClick={() => setRoute('library-platforms')}>
            ← 返回平台
          </button>
          <h2 style={{ fontSize: 17 }}>
            {currentPlatform?.name || selectedPlatformId} ({platformGames.length})
          </h2>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              className={`nav-tab ${sourceFilter === 'all' ? 'is-active' : ''}`}
              style={{ padding: '5px 10px', fontSize: 12 }}
              onClick={() => setSourceFilter('all')}
            >
              全部
            </button>
            <button
              className={`nav-tab ${sourceFilter === 'local' ? 'is-active' : ''}`}
              style={{ padding: '5px 10px', fontSize: 12 }}
              onClick={() => setSourceFilter('local')}
            >
              💻 本地可用
            </button>
            <button
              className={`nav-tab ${sourceFilter === 'nas' ? 'is-active' : ''}`}
              style={{ padding: '5px 10px', fontSize: 12 }}
              onClick={() => setSourceFilter('nas')}
            >
              🗄️ 仅在 NAS
            </button>
          </div>
          <input
            className="input-field"
            style={{ width: 190 }}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="过滤当前平台游戏..."
          />
          {currentPlatform && currentPlatform.nasCount > 0 && (
            <button
              className="btn-secondary btn-sm"
              onClick={() => pullGamesToLocal({ platformId: currentPlatform.id })}
            >
              📥 整平台从 NAS 拉取到本地
            </button>
          )}
        </div>
      </div>

      <div className="artbook-split">
        {/* 左栏：列表 */}
        <div className="artbook-list">
          {platformGames.length === 0 && (
            <div style={{ padding: 24, color: 'var(--text-muted)', textAlign: 'center' }}>
              当前筛选条件下暂无游戏
            </div>
          )}
          {platformGames.map((raw) => {
            const g = getMergedGameDisplay(raw);
            const active = previewGame?.id === g.id;
            return (
              <div
                key={g.id}
                className={`artbook-row ${active ? 'is-active' : ''}`}
                onClick={() => setSelectedGameId(g.id)}
                onDoubleClick={() => launchGame(g.id)}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {g.title}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    {g.titleEn} · {g.releases.length} 个版本
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  <SyncBadge state={g.syncState} compact />
                </div>
              </div>
            );
          })}
        </div>

        {/* 右栏：Artbook 详情与 3D 预览区 */}
        {previewGame && previewEff ? (
          <div className="artbook-preview">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
              <div>
                <h3 style={{ fontSize: 20 }}>{previewGame.title}</h3>
                <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 2 }}>{previewGame.titleEn}</div>
              </div>
              <SyncBadge state={previewGame.syncState} />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '140px minmax(0, 1fr)', gap: 14, alignItems: 'center' }}>
              <img
                src={
                  previewGame.media?.cover ||
                  makeFallbackCover(previewGame.title, previewGame.titleEn, previewGame.platformShort, previewGame.accent)
                }
                alt={previewGame.title}
                style={{ width: '100%', borderRadius: 10, border: '1px solid var(--border)' }}
              />
              <Showcase3D game={previewGame} modelMode={previewEff.modelMode} interactive={false} height={185} />
            </div>

            <div className="meta-facts">
              {previewGame.developer && <span className="meta-fact-chip">开发: {previewGame.developer}</span>}
              {previewGame.publisher && <span className="meta-fact-chip">发行: {previewGame.publisher}</span>}
              {previewGame.releaseDate && <span className="meta-fact-chip">发售: {previewGame.releaseDate}</span>}
              <span className="meta-fact-chip">{previewGame.scraped ? '已刮削元数据' : '仅 ROM 文件名'}</span>
            </div>

            <p style={{ fontSize: 13, lineHeight: 1.55, color: '#cbd5e1' }}>
              {previewGame.synopsis || '暂无简介。可执行刮削自动获取 ScreenScraper 资料，或按 + 在独立设置中手工补充。'}
            </p>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 'auto' }}>
              <button className="btn-primary" onClick={() => launchGame(previewGame.id)}>
                ▶ 直接启动
              </button>
              <button className="btn-secondary" onClick={() => openGameDetail(previewGame.id, 'library-list')}>
                📖 游戏详情
              </button>
              <button className="btn-ghost" onClick={() => openGameMenu(previewGame.id, 'menu')}>
                + 独立设置
              </button>
              {previewGame.hasNas && !previewGame.hasLocal && (
                <button className="btn-secondary" onClick={() => pullGamesToLocal({ gameKeys: [previewGame.id] })}>
                  📥 拉取到本地
                </button>
              )}
              {!previewGame.scraped && (
                <button className="btn-ghost" onClick={() => scrapeGame(previewGame.id)}>
                  ⚡ 刮削元数据
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="artbook-preview" style={{ justifyContent: 'center', alignItems: 'center', color: 'var(--text-muted)' }}>
            请在左侧选择一款游戏预览
          </div>
        )}
      </div>
    </div>
  );
};
