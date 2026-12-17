import React, { useMemo, useRef, useState } from 'react';
import type { LibraryGameItem } from '@vitrine/core';
import { vitrineClient } from '../api/vitrineClient';
import { useVitrine } from '../store/VitrineContext';
import { makeFallbackCover, makeFallbackFanart } from '../utils/coverArt';
import { Showcase3D } from './Showcase3D';
import { SyncBadge } from './SyncBadge';
import { RETRO_WASM_CORES } from './WebRetroPlayer';

const ALPHABET_KEYS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')];

function getGameLetter(g: LibraryGameItem): string {
  const ch = (g.pinyinInitial || g.titleEn?.slice(0, 1) || g.title?.slice(0, 1) || '#').toUpperCase();
  return /[A-Z]/.test(ch) ? ch : '#';
}

export const LibraryView: React.FC = () => {
  const {
    backendOnline,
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
    removeLocalCopy,
    scrapeGame,
    refreshAll,
  } = useVitrine();

  const [bindFilter, setBindFilter] = useState<'all' | 'bound' | 'unbound'>('all');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [activeLetter, setActiveLetter] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [showEmptyPlatforms, setShowEmptyPlatforms] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const visiblePlatforms = useMemo(() => {
    return showEmptyPlatforms ? platforms : platforms.filter((p) => p.count > 0);
  }, [platforms, showEmptyPlatforms]);

  const currentPlatform = useMemo(
    () => platforms.find((p) => p.id === selectedPlatformId) || visiblePlatforms[0] || platforms[0],
    [platforms, visiblePlatforms, selectedPlatformId]
  );

  const allPlatformGames = useMemo(
    () => games.filter((g) => g.platformId === selectedPlatformId),
    [games, selectedPlatformId]
  );

  const boundStatsByPlatform = useMemo(() => {
    const map: Record<string, { total: number; bound: number }> = {};
    games.forEach((g) => {
      if (!map[g.platformId]) map[g.platformId] = { total: 0, bound: 0 };
      map[g.platformId].total += 1;
      if (g.scraped) map[g.platformId].bound += 1;
    });
    return map;
  }, [games]);

  const boundCount = useMemo(
    () => allPlatformGames.filter((g) => g.scraped).length,
    [allPlatformGames]
  );
  const unboundCount = allPlatformGames.length - boundCount;

  const platformGames = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = allPlatformGames.filter((g) => {
      if (bindFilter === 'bound' && !g.scraped) return false;
      if (bindFilter === 'unbound' && g.scraped) return false;
      if (q) {
        const m = getMergedGameDisplay(g);
        return `${m.title} ${m.titleEn} ${m.developer} ${m.publisher}`.toLowerCase().includes(q);
      }
      return true;
    });
    const dir = sortDir === 'asc' ? 1 : -1;
    return filtered.slice().sort((a, b) => {
      const la = getGameLetter(a);
      const lb = getGameLetter(b);
      if (la !== lb) {
        if (la === '#') return -1 * dir;
        if (lb === '#') return 1 * dir;
        return la.localeCompare(lb) * dir;
      }
      const ka = (a.sortTitle || a.titleEn || a.title || '').toLowerCase();
      const kb = (b.sortTitle || b.titleEn || b.title || '').toLowerCase();
      return ka.localeCompare(kb) * dir;
    });
  }, [allPlatformGames, bindFilter, searchQuery, sortDir, getMergedGameDisplay]);

  const availableLetterCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    platformGames.forEach((g) => {
      const lt = getGameLetter(g);
      counts[lt] = (counts[lt] || 0) + 1;
    });
    return counts;
  }, [platformGames]);

  const alphaOrder = useMemo(
    () => (sortDir === 'asc' ? ALPHABET_KEYS : [...ALPHABET_KEYS].reverse()),
    [sortDir]
  );

  const previewGameRaw = platformGames.find((g) => g.id === selectedGameId) || platformGames[0];
  const previewGame = previewGameRaw ? getMergedGameDisplay(previewGameRaw) : null;
  const previewEff = previewGame ? getEffectiveConfig(previewGame) : null;
  const currentLetter = previewGame ? getGameLetter(previewGame) : activeLetter;

  const jumpToLetter = (lt: string) => {
    setActiveLetter(lt);
    const targetGame = platformGames.find((g) => getGameLetter(g) === lt);
    if (targetGame) setSelectedGameId(targetGame.id);
    const listEl = listRef.current;
    if (!listEl) return;
    const rowEl = listEl.querySelector<HTMLElement>(`[data-letter="${lt}"]`);
    if (rowEl) {
      rowEl.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  };

  // 1. 平台总览页（ES-DE Artbook 占位入口）
  if (route === 'library-platforms') {
    return (
      <div className="scroll-page">
        <div className="page-toolbar">
          <div>
            <h2 style={{ fontSize: 20 }}>游戏库 · 选择平台（ES-DE Artbook）</h2>
            <p style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 4 }}>
              共加载 {visiblePlatforms.length} 个有游戏平台 · {games.length} 部作品（不含收藏功能）
            </p>
          </div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={showEmptyPlatforms}
                onChange={(e) => setShowEmptyPlatforms(e.target.checked)}
              />
              <span>显示空平台 ({platforms.length})</span>
            </label>
            <button className="btn-secondary" onClick={() => refreshAll(false)}>
              🔄 刷新目录
            </button>
          </div>
        </div>

        <div className="platform-grid">
          {visiblePlatforms.map((p) => {
            const webPlayable = p.id === 'famicom' || Boolean(RETRO_WASM_CORES[p.id]);
            return (
              <div
                key={p.id}
                className="platform-card"
                style={{ borderLeftColor: p.accent, opacity: p.count === 0 ? 0.55 : 1 }}
                onClick={() => {
                  setSelectedPlatformId(p.id);
                  setActiveLetter('');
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
                  {webPlayable ? (
                    <span className="pill-badge synced">▶ 支持网页直玩</span>
                  ) : (
                    <span className="pill-badge">浏览 / 下载 / 伴侣启动</span>
                  )}
                  {p.count > 0 && (
                    <span
                      className={`pill-badge ${(boundStatsByPlatform[p.id]?.bound || 0) > 0 ? 'local' : ''}`}
                      title="服务端已绑定 ScreenScraper / GameFAQs 元数据的作品数"
                    >
                      元数据 {boundStatsByPlatform[p.id]?.bound || 0}/{p.count}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // 2. 平台内游戏列表页（ES-DE Artbook 左右分栏 + 模糊 Fanart 底图）
  const previewVisual =
    previewGame?.media?.miximage ||
    previewGame?.media?.cover ||
    (previewGame ? makeFallbackCover(previewGame.title, previewGame.titleEn, previewGame.platformShort, previewGame.accent) : '');

  const previewFanartBg = previewGame
    ? previewGame.media?.fanart ||
      previewGame.media?.screenshot ||
      previewGame.media?.miximage ||
      makeFallbackFanart(previewGame.title, previewGame.platformShort, previewGame.accent)
    : '';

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
          {(selectedPlatformId === 'famicom' || RETRO_WASM_CORES[selectedPlatformId]) && (
            <span className="pill-badge synced">支持网页直玩</span>
          )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              className={`nav-tab ${bindFilter === 'all' ? 'is-active' : ''}`}
              style={{ padding: '5px 10px', fontSize: 12 }}
              onClick={() => setBindFilter('all')}
            >
              全部 ({allPlatformGames.length})
            </button>
            <button
              className={`nav-tab ${bindFilter === 'bound' ? 'is-active' : ''}`}
              style={{ padding: '5px 10px', fontSize: 12 }}
              onClick={() => setBindFilter('bound')}
            >
              已匹配元数据 ({boundCount})
            </button>
            <button
              className={`nav-tab ${bindFilter === 'unbound' ? 'is-active' : ''}`}
              style={{ padding: '5px 10px', fontSize: 12 }}
              onClick={() => setBindFilter('unbound')}
            >
              未绑定 ({unboundCount})
            </button>
          </div>
          <input
            className="input-field"
            style={{ width: 200 }}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="过滤当前平台游戏..."
          />
        </div>
      </div>

      <div className="artbook-split">
        {/* 左栏：最左侧竖向排序/字母快速跳转栏 + 游戏列表 */}
        <div className="artbook-list-body">
          <div className="artbook-alpha-bar" aria-label="排序与按字母快速跳转">
            <button
              type="button"
              className="artbook-alpha-btn is-dir"
              title={sortDir === 'asc' ? '当前正序（点击切换倒序）' : '当前倒序（点击切换正序）'}
              onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
            >
              {sortDir === 'asc' ? '↑' : '↓'}
            </button>
            {alphaOrder.map((lt) => {
              const count = availableLetterCounts[lt] || 0;
              const isAct = currentLetter === lt && count > 0;
              return (
                <button
                  key={lt}
                  type="button"
                  disabled={count === 0}
                  className={`artbook-alpha-btn ${isAct ? 'is-active' : ''}`}
                  title={count > 0 ? `${lt}（${count} 部）` : `${lt}（0）`}
                  onClick={() => jumpToLetter(lt)}
                >
                  {lt}
                </button>
              );
            })}
          </div>

          <div ref={listRef} className="artbook-list">
            {platformGames.length === 0 && (
              <div style={{ padding: 24, color: 'var(--text-muted)', textAlign: 'center' }}>
                当前筛选条件下暂无游戏
              </div>
            )}
            {platformGames.map((raw) => {
              const g = getMergedGameDisplay(raw);
              const active = previewGame?.id === g.id;
              const lt = getGameLetter(raw);
              return (
                <div
                  key={g.id}
                  data-letter={lt}
                  className={`artbook-row ${active ? 'is-active' : ''}`}
                  onClick={() => {
                    setActiveLetter(lt);
                    setSelectedGameId(g.id);
                  }}
                  onDoubleClick={() => launchGame(g.id)}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {g.title}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {[g.developer, g.releaseDate || (g.year ? String(g.year) : ''), g.genre]
                        .filter(Boolean)
                        .join(' · ') || `${g.titleEn} · 未绑定元数据`}{' '}
                      · {g.releases.length} 个版本
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    <SyncBadge state={g.syncState} compact />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* 右栏：Artbook 详情与 Miximage / 3D 预览区（带模糊 Fanart 背景） */}
        {previewGame && previewEff ? (
          <div className="artbook-preview">
            {previewFanartBg && (
              <div
                className="artbook-preview-fanart"
                style={{ backgroundImage: `url("${previewFanartBg}")` }}
              />
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
              <div>
                <h3 style={{ fontSize: 20 }}>{previewGame.title}</h3>
                <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 2 }}>{previewGame.titleEn}</div>
              </div>
              <SyncBadge state={previewGame.syncState} />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '180px minmax(0, 1fr)', gap: 14, alignItems: 'center' }}>
              <img
                src={previewVisual}
                alt={previewGame.title}
                style={{
                  width: '100%',
                  maxHeight: 185,
                  objectFit: 'contain',
                  borderRadius: 10,
                  border: '1px solid var(--border)',
                  background: '#0b101b',
                }}
              />
              <Showcase3D game={previewGame} modelMode={previewEff.modelMode} interactive={false} height={185} />
            </div>

            <div className="meta-facts">
              <span className={`meta-fact-chip ${previewGame.scraped ? 'is-bound' : 'is-unbound'}`}>
                {previewGame.scraped ? '已绑定元数据' : '未绑定元数据 (服务端 unbound)'}
              </span>
              {previewGame.developer && <span className="meta-fact-chip">开发: {previewGame.developer}</span>}
              {previewGame.publisher && <span className="meta-fact-chip">发行: {previewGame.publisher}</span>}
              {previewGame.releaseDate && <span className="meta-fact-chip">发售: {previewGame.releaseDate}</span>}
              {previewGame.genre && <span className="meta-fact-chip">类型: {previewGame.genre}</span>}
              {previewGame.players && <span className="meta-fact-chip">人数: {previewGame.players}</span>}
              {previewGame.ratingSs && <span className="meta-fact-chip">SS 评分: {previewGame.ratingSs}</span>}
              {previewGame.ratingGf != null && <span className="meta-fact-chip">GF 评分: {previewGame.ratingGf}</span>}
              {previewGame.hasSave && <span className="meta-fact-chip">💾 服务端有云存档</span>}
            </div>

            <p style={{ fontSize: 13, lineHeight: 1.55, color: '#cbd5e1' }}>
              {previewGame.synopsis ||
                (previewGame.scraped
                  ? '该作品已绑定，但服务端暂无文字简介，可点击「+ 独立设置」手动补充。'
                  : '该作品在服务端处于未绑定状态（尚未匹配 ScreenScraper / GameFAQs），故暂无开发商、发售日与简介；可点击下方「⚡ 刮削元数据」或在服务端管理台绑定。')}
            </p>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 'auto' }}>
              <button className="btn-primary" onClick={() => launchGame(previewGame.id)}>
                ▶ 启动游戏
              </button>
              <button className="btn-secondary" onClick={() => openGameDetail(previewGame.id, 'library-list')}>
                📖 游戏详情
              </button>
              <button className="btn-ghost" onClick={() => openGameMenu(previewGame.id, 'menu')}>
                + 独立设置
              </button>
              {backendOnline && previewGame.syncState !== 'synced' && (
                <button className="btn-secondary" onClick={() => pullGamesToLocal({ gameKeys: [previewGame.id] })}>
                  📥 缓存到浏览器
                </button>
              )}
              {previewGame.syncState === 'synced' && (
                <button className="btn-danger" onClick={() => removeLocalCopy(previewGame.id)}>
                  🧹 释放缓存
                </button>
              )}
              {backendOnline && !previewGame.scraped && (
                <button className="btn-ghost" onClick={() => scrapeGame(previewGame.id)}>
                  ⚡ 刮削元数据
                </button>
              )}
              {backendOnline && previewGame.releases[0] && (
                <a
                  className="btn-ghost"
                  style={{ textDecoration: 'none' }}
                  href={vitrineClient.getRomDownloadUrl(
                    previewGame.releases[0].id,
                    Boolean(previewGame.releases[0].companionFiles?.length)
                  )}
                  download
                >
                  ⬇ 下载 ROM
                </a>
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
