import React, { useMemo, useState } from 'react';
import { useVitrine } from '../store/VitrineContext';
import { makeFallbackCover } from '../utils/coverArt';
import { SyncBadge } from './SyncBadge';

export const LauncherAllView: React.FC = () => {
  const {
    launcherGames,
    setRoute,
    getGameConfig,
    getMergedGameDisplay,
    launchGame,
    openGameDetail,
    openGameMenu,
    clearLauncherByRule,
  } = useVitrine();

  const [query, setQuery] = useState('');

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
            <h2 style={{ fontSize: 19 }}>启动页全部库（⋯ 展开）</h2>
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

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(185px, 1fr))',
          gap: 14,
        }}
      >
        {filtered.map((raw) => {
          const g = getMergedGameDisplay(raw);
          const cfg = getGameConfig(g.id);
          const cover = g.media?.cover || makeFallbackCover(g.title, g.titleEn, g.platformShort, g.accent);
          return (
            <div
              key={g.id}
              style={{
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                borderRadius: 14,
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              <div
                style={{ aspectRatio: '4 / 3', background: '#0e131c', cursor: 'pointer', position: 'relative' }}
                onClick={() => openGameDetail(g.id, 'launcher-all')}
              >
                <img src={cover} alt={g.title} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                <div style={{ position: 'absolute', top: 8, left: 8 }}>
                  <SyncBadge state={g.syncState} compact />
                </div>
              </div>
              <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
                <div style={{ fontWeight: 700, fontSize: 13.5 }}>{g.title}</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  {g.platformShort} · 游玩 {cfg.playMinutes || 0} 分钟
                </div>
                <div style={{ display: 'flex', gap: 6, marginTop: 'auto', paddingTop: 6 }}>
                  <button className="btn-primary btn-sm" style={{ flex: 1 }} onClick={() => launchGame(g.id)}>
                    ▶ 启动
                  </button>
                  <button className="btn-ghost btn-sm" onClick={() => openGameMenu(g.id, 'menu')}>
                    +
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
