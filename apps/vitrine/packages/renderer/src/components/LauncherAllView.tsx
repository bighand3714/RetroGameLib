import React, { useMemo, useState } from 'react';
import { useVitrine } from '../store/VitrineContext';
import { makeFallbackCover } from '../utils/coverArt';
import { GameMoreButton } from './GameMoreButton';
import { MarqueeTitle } from './MarqueeTitle';
import { SyncBadge } from './SyncBadge';

export const LauncherAllView: React.FC = () => {
  const {
    launcherGames,
    selectedGameId,
    setSelectedGameId,
    setRoute,
    getGameConfig,
    getMergedGameDisplay,
    launchGame,
    openGameDetail,
    clearLauncherByRule,
  } = useVitrine();

  const [query, setQuery] = useState('');
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return launcherGames;
    return launcherGames.filter((g) => {
      const m = getMergedGameDisplay(g);
      return `${m.title} ${m.titleEn} ${m.platformShort} ${m.developer}`.toLowerCase().includes(q);
    });
  }, [launcherGames, query, getMergedGameDisplay]);

  const handleConditionClear = async (rule: 'lt10' | 'after50' | 'all', desc: string) => {
    if (!window.confirm(`确认执行条件清除【${desc}】吗？仅从启动页移除，不会删除 ROM 文件。`)) return;
    await clearLauncherByRule(rule);
  };

  return (
    <div className="scroll-page">
      <div className="page-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button className="btn-ghost" onClick={() => setRoute('launcher')}>
            ← 返回启动页
          </button>
          <div>
            <h2 style={{ fontSize: 19 }}>全部</h2>
            <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              共 {launcherGames.length} 款固定/历史游戏，按最近开启倒序排列
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <input
            className="input-field"
            style={{ width: 220 }}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索游戏名 / 平台..."
          />
          <button className="btn-danger btn-sm" onClick={() => handleConditionClear('lt10', '游玩 < 10 分钟')}>
            清理游玩 &lt;10 分钟
          </button>
          <button className="btn-danger btn-sm" onClick={() => handleConditionClear('after50', '排序在 50 之后')}>
            清理 50 位之后
          </button>
          <button className="btn-danger btn-sm" onClick={() => handleConditionClear('all', '全部移出启动页')}>
            全部清除
          </button>
        </div>
      </div>

      <div className="launcher-all-grid">
        {filtered.map((raw) => {
          const g = getMergedGameDisplay(raw);
          const cfg = getGameConfig(g.id);
          const cover = g.media?.cover || makeFallbackCover(g.title, g.titleEn, g.platformShort, g.accent);
          const isDwellActive = hoveredId === g.id || selectedGameId === g.id;
          return (
            <div
              key={g.id}
              className={`launcher-all-card ${selectedGameId === g.id ? 'is-active' : ''}`}
              onMouseEnter={() => setHoveredId(g.id)}
              onMouseLeave={() => setHoveredId((prev) => (prev === g.id ? null : prev))}
              onClick={() => setSelectedGameId(g.id)}
            >
              <div
                className="launcher-all-cover"
                onClick={() => openGameDetail(g.id, 'launcher-all')}
              >
                <img src={cover} alt={g.title} loading="lazy" />
                <div style={{ position: 'absolute', top: 8, left: 8 }}>
                  <SyncBadge state={g.syncState} compact />
                </div>
              </div>
              <div className="launcher-all-body">
                <MarqueeTitle
                  text={g.title}
                  active={isDwellActive}
                  className="launcher-all-title"
                />
                <div className="launcher-all-sub">
                  {g.platformName || g.platformShort} · 游玩 {cfg.playMinutes || 0} 分钟
                </div>
                <div className="launcher-all-actions">
                  <button
                    className="btn-primary btn-sm"
                    style={{ flex: 1 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      launchGame(g.id);
                    }}
                  >
                    ▶ 启动
                  </button>
                  <GameMoreButton
                    game={g}
                    detailBackRoute="launcher-all"
                    size="sm"
                    align="right"
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
