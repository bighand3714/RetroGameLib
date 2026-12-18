import React, { useEffect, useMemo, useState } from 'react';
import type { GameConfigEntry, LibraryGameItem, ModelMode } from '@vitrine/core';
import { type SaveResolvePayload, getApiBase, vitrineClient } from '../api/vitrineClient';
import { useVitrine } from '../store/VitrineContext';
import { makeFallbackCover, makeFallbackScreenshot } from '../utils/coverArt';
import { triggerBlobDownload } from '../utils/download';
import { CardBundleModal } from './CardBundleModal';
import { GameMoreButton } from './GameMoreButton';
import { HeroLaunchVersionButton } from './HeroLaunchVersionButton';
import { Icons } from './Icons';
import { ManualModal } from './ManualModal';
import { Showcase3D } from './Showcase3D';
import { SyncBadge } from './SyncBadge';

interface LauncherInlineDetailProps {
  game: LibraryGameItem;
  active: boolean;
  variant?: 'inline' | 'dual-aux';
  gameConfigOverride?: GameConfigEntry;
  onLaunchOverride?: (gameId: string, releaseId?: string) => void;
  onSelectReleaseOverride?: (gameId: string, releaseId: string) => void;
  onToggleInLauncherOverride?: (gameId: string) => void;
  onOpenMenuOverride?: (gameId: string, tab?: 'menu' | 'config') => void;
  onOpenDetailOverride?: (gameId: string) => void;
  skipDetailFetch?: boolean;
  onSelectGameAndReturnTop: (gameId: string) => void;
  onBackToTop?: () => void;
}

function formatPlayDuration(playSeconds?: number, playMinutesFallback?: number): string {
  const totalSec = Math.max(Number(playSeconds || 0), Number(playMinutesFallback || 0) * 60);
  if (totalSec <= 0) return '尚未游玩';
  const mins = Math.floor(totalSec / 60);
  if (mins < 60) return `${Math.max(1, mins)} 分钟`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

function formatShortDate(raw?: string): string {
  if (!raw) return '—';
  return raw.slice(0, 10);
}

const REGION_LABEL: Record<string, string> = {
  jp: '日版 JP',
  us: '美版 US',
  eu: '欧版 EU',
  wor: '世界 WOR',
  cn: '中版 CN',
  zh: '中文 ZH',
};

export const LauncherInlineDetail: React.FC<LauncherInlineDetailProps> = ({
  game,
  active,
  variant = 'inline',
  gameConfigOverride,
  onLaunchOverride,
  onSelectReleaseOverride,
  onToggleInLauncherOverride,
  onOpenMenuOverride,
  onOpenDetailOverride,
  skipDetailFetch = false,
  onSelectGameAndReturnTop,
  onBackToTop,
}) => {
  const {
    backendOnline,
    games,
    getGameConfig,
    getEffectiveConfig,
    loadGameDetail,
    openGameDetail,
    openGameMenu,
    launchGame,
    launchCardBundleRom,
    pullGamesToLocal,
    removeLocalCopy,
    selectGameRelease,
    updateGameConfig,
    showToast,
  } = useVitrine();

  const [saveInfo, setSaveInfo] = useState<SaveResolvePayload['save']>(null);
  const [visualMode, setVisualMode] = useState<'3d' | 'miximage' | 'screenshot'>('screenshot');
  const [localModelOverride, setLocalModelOverride] = useState<ModelMode | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [cardModalOpen, setCardModalOpen] = useState(false);
  const [activeDocIdx, setActiveDocIdx] = useState<number | null>(null);

  const cfg = gameConfigOverride || getGameConfig(game.id);
  const eff = getEffectiveConfig(game);
  const modelMode = localModelOverride || eff.modelMode;
  const activeRel = game.releases.find((r) => r.id === cfg.selectedReleaseId) || game.releases[0];
  const base = getApiBase();

  const doLaunch = (gid: string, rid?: string) => (onLaunchOverride ? onLaunchOverride(gid, rid) : launchGame(gid, rid));
  const doSelectRelease = (gid: string, rid: string) =>
    onSelectReleaseOverride ? onSelectReleaseOverride(gid, rid) : selectGameRelease(gid, rid, false);
  const doOpenMenu = (gid: string, tab: 'menu' | 'config' = 'config') =>
    onOpenMenuOverride ? onOpenMenuOverride(gid, tab) : openGameMenu(gid, tab);
  const doOpenDetail = (gid: string) =>
    onOpenDetailOverride ? onOpenDetailOverride(gid) : openGameDetail(gid, 'launcher');
  const doToggleInLauncher = () => {
    if (onToggleInLauncherOverride) {
      onToggleInLauncherOverride(game.id);
      return;
    }
    updateGameConfig(game.id, {
      inLauncher: !cfg.inLauncher,
      lastTouchAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
    });
  };

  useEffect(() => {
    setActiveDocIdx(null);
    setLocalModelOverride(null);
    setVisualMode(game.media?.screenshot ? 'screenshot' : game.media?.miximage ? 'miximage' : '3d');
  }, [game.id, game.media?.screenshot, game.media?.miximage]);

  useEffect(() => {
    if (!active || skipDetailFetch || !backendOnline || !game.id) return;
    loadGameDetail(game.id);
  }, [active, skipDetailFetch, backendOnline, game.id, loadGameDetail]);

  useEffect(() => {
    let cancelled = false;
    if (!active || !backendOnline) {
      setSaveInfo(null);
      return;
    }
    vitrineClient
      .resolveSave(game.platformId, activeRel?.relPath || '', activeRel?.crc32 || '')
      .then((res) => {
        if (!cancelled) setSaveInfo(res.save || null);
      })
      .catch(() => {
        if (!cancelled) setSaveInfo(null);
      });
    return () => {
      cancelled = true;
    };
  }, [active, backendOnline, game.id, game.platformId, activeRel?.relPath, activeRel?.crc32]);

  const textDocs = useMemo(() => {
    const items: Array<{ name: string; kind: string; text: string }> = [];
    for (const rel of game.releases) {
      for (const doc of rel.releaseDocs || []) {
        items.push({ name: `${doc.name} (${rel.region})`, kind: '说明', text: doc.text });
      }
      for (const guide of rel.guides || []) {
        items.push({ name: `${guide.name} (${rel.region})`, kind: '攻略', text: guide.text });
      }
    }
    return items;
  }, [game.releases]);

  const regionReleaseEntries = useMemo(() => {
    if (!game.releaseDates) return [];
    const order = ['jp', 'us', 'eu', 'wor', 'cn', 'zh'];
    const entries = Object.entries(game.releaseDates).filter(([, dt]) => Boolean(dt && dt.trim()));
    entries.sort(([a], [b]) => {
      const ia = order.indexOf(a.toLowerCase());
      const ib = order.indexOf(b.toLowerCase());
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    return entries.slice(0, 5);
  }, [game.releaseDates]);

  const matchedAlsoPlaying = useMemo(() => {
    return (game.alsoPlaying || []).slice(0, 8).map((ap) => {
      const apLow = ap.title.trim().toLowerCase();
      const hit = games.find((cand) => {
        if (cand.id === game.id) return false;
        const tZh = cand.title.trim().toLowerCase();
        const tEn = (cand.titleEn || '').trim().toLowerCase();
        return tEn === apLow || tZh === apLow || (apLow.length >= 5 && (tEn.includes(apLow) || apLow.includes(tEn)));
      });
      return { ...ap, libraryGame: hit };
    });
  }, [game.alsoPlaying, game.id, games]);

  const coverUrl = game.media?.cover || makeFallbackCover(game.title, game.titleEn, game.platformShort, game.accent);
  const shotUrl = game.media?.screenshot || makeFallbackScreenshot(game.title, game.platformShort, game.accent);
  const miximageUrl = game.media?.miximage;

  const handleDownloadSave = async () => {
    if (!saveInfo) return;
    try {
      const blob = await vitrineClient.downloadSaveArchive(saveInfo.save_key);
      triggerBlobDownload(blob, `${saveInfo.save_key}.zip`);
      showToast('已下载云存档包');
    } catch (err: unknown) {
      showToast(`下载云存档失败: ${(err as Error).message}`);
    }
  };

  const handleUploadSaveFile = async (file: File | undefined) => {
    if (!file || !backendOnline || !activeRel) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const baseVer = Number(saveInfo?.meta?.version || 0);
      await vitrineClient.uploadSave({
        platformId: game.platformId,
        workKey: game.id,
        releaseKey: activeRel.id,
        romRelPath: activeRel.relPath || activeRel.filename,
        romCrc32: activeRel.crc32 || '',
        baseVersion: baseVer,
        files: { [file.name]: bytes },
        playSeconds: game.playSeconds || (cfg.playMinutes || 0) * 60,
        force: baseVer === 0,
      });
      const refreshed = await vitrineClient.resolveSave(game.platformId, activeRel.relPath || '', activeRel.crc32 || '');
      setSaveInfo(refreshed.save || null);
      showToast(`已上传云存档 ${file.name}`);
    } catch (err: unknown) {
      showToast(`上传云存档失败: ${(err as Error).message}`);
    }
  };

  const handleDownloadRom = async (rel: (typeof game.releases)[number]) => {
    if (!backendOnline) return;
    const archive = Boolean(rel.companionFiles?.length);
    try {
      showToast('正在准备 ROM 下载...');
      const blob = await vitrineClient.downloadRomArchive(rel.id, archive);
      const baseName = rel.filename || rel.label || rel.id;
      triggerBlobDownload(blob, archive ? `${baseName.replace(/\.[^.]+$/, '')}.zip` : baseName);
    } catch (err: unknown) {
      showToast(`下载 ROM 失败: ${(err as Error).message}`);
    }
  };

  const saveMeta = saveInfo?.meta;
  const saveHistory = saveInfo?.history || [];
  const gfRating = game.ratingGf ?? game.gfStats?.rating;
  const hasAnyRatings =
    game.metascore != null || gfRating != null || Boolean(game.ratingSs) || Boolean(game.gfStats?.lengthHours) || Boolean(game.gfStats?.difficulty);

  return (
    <div className={`launcher-detail-inner ${variant === 'dual-aux' ? 'is-dual-aux' : ''}`}>
      {/* 1. 顶部档案头 + 个人游玩条 + 融合启动框 */}
      <section className="ld-header-card">
        <div className="ld-header-left">
          <div className="ld-title-group">
            {game.media?.wheel && (
              <img className="ld-wheel-mini" src={game.media.wheel} alt={game.title} />
            )}
            <div style={{ minWidth: 0 }}>
              <div className="ld-title-row">
                <h2 className="ld-title">{game.title}</h2>
                <span className="pill-badge">{game.platformShort}</span>
                <SyncBadge state={game.syncState} compact />
              </div>
              {(game.titleEn || game.titleJp) && (
                <div className="ld-alt-titles">
                  {game.titleEn && game.titleEn !== game.title && <span>{game.titleEn}</span>}
                  {game.titleJp && game.titleJp !== game.title && game.titleJp !== game.titleEn && (
                    <span> · {game.titleJp}</span>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="ld-player-stats">
            <div className="ld-stat-item">
              <span>累计游玩</span>
              <strong>{formatPlayDuration(game.playSeconds, cfg.playMinutes)}</strong>
            </div>
            <div className="ld-stat-item">
              <span>最近游玩</span>
              <strong>{formatShortDate(game.lastPlayedAt || saveMeta?.last_played_at)}</strong>
            </div>
            <div className="ld-stat-item">
              <span>云端存档</span>
              <strong>
                {saveInfo?.has_archive
                  ? `v${saveMeta?.version ?? 1} · ${saveMeta?.last_device_id || '已同步'}`
                  : game.hasSave
                    ? '已有存档'
                    : '暂无存档'}
              </strong>
            </div>
          </div>
        </div>

        <div className="ld-header-actions">
          <HeroLaunchVersionButton
            game={game}
            dropdownPlacement="down"
            gameConfigOverride={cfg}
            onLaunchOverride={doLaunch}
            onSelectReleaseOverride={doSelectRelease}
          />
          {game.media?.manual && (
            <button type="button" className="btn-secondary" onClick={() => setManualOpen(true)}>
              <Icons.BookOpen size={14} />
              <span>说明书</span>
            </button>
          )}
          <button
            type="button"
            className="btn-secondary"
            onClick={() => doOpenDetail(game.id)}
            title="打开全屏独立详情页"
          >
            <Icons.ExternalLink size={14} />
            <span>全屏档案</span>
          </button>
          {variant !== 'dual-aux' && onBackToTop && (
            <button
              type="button"
              className="btn-circle-more"
              onClick={onBackToTop}
              title="回到首屏顶端 (↑ / Esc)"
              aria-label="回到首屏"
            >
              <Icons.ArrowUp size={16} />
            </button>
          )}
          {variant === 'dual-aux' ? (
            <button
              type="button"
              className="btn-circle-more"
              onClick={() => doOpenMenu(game.id, 'menu')}
              title="更多操作与设置"
              aria-label="更多操作"
            >
              <Icons.More size={16} />
            </button>
          ) : (
            <GameMoreButton game={game} detailBackRoute="launcher" align="right" />
          )}
        </div>
      </section>

      {/* 2. 多源评分 & 通关参考 */}
      {hasAnyRatings && (
        <section className="ld-ratings-strip">
          {game.metascore != null && (
            <div className="ld-score-pill is-meta">
              <span className="ld-score-label">Metascore</span>
              <strong className="ld-score-val">{game.metascore}</strong>
            </div>
          )}
          {gfRating != null && (
            <div className="ld-score-pill">
              <span className="ld-score-label">GameFAQs</span>
              <strong className="ld-score-val">{gfRating} / 5</strong>
            </div>
          )}
          {game.ratingSs && (
            <div className="ld-score-pill">
              <span className="ld-score-label">ScreenScraper</span>
              <strong className="ld-score-val">{game.ratingSs}</strong>
            </div>
          )}
          {game.gfStats?.lengthHours != null && (
            <div className="ld-score-pill">
              <span className="ld-score-label">平均通关时长</span>
              <strong className="ld-score-val">约 {game.gfStats.lengthHours} 小时</strong>
            </div>
          )}
          {game.gfStats?.difficulty && (
            <div className="ld-score-pill">
              <span className="ld-score-label">难度评级</span>
              <strong className="ld-score-val">{game.gfStats.difficulty}</strong>
            </div>
          )}
        </section>
      )}

      {/* 3. 双栏详细档案：左栏简介/发售/文档，右栏视觉台/版本/云存档 */}
      <section className="ld-grid">
        <div className="ld-col">
          <div className="detail-card">
            <div className="detail-card-head">
              <span className="detail-card-label">剧情简介与制作档案</span>
              {game.genre && <span className="pill-badge">{game.genre}</span>}
            </div>

            <p className="ld-synopsis">
              {game.synopsis || '暂无剧情简介，可通过右上角「独立设置」或自动刮削补全。'}
            </p>

            <div className="meta-facts">
              <span className="meta-fact-chip">平台 {game.platformName}</span>
              {game.developer && <span className="meta-fact-chip">开发 {game.developer}</span>}
              {game.publisher && <span className="meta-fact-chip">发行 {game.publisher}</span>}
              {game.players && <span className="meta-fact-chip">{game.players}</span>}
              {game.releaseDate && <span className="meta-fact-chip">首发 {game.releaseDate}</span>}
            </div>

            {regionReleaseEntries.length > 0 && (
              <div className="ld-region-dates">
                <span className="ld-sub-label">各区发售日</span>
                <div className="meta-facts">
                  {regionReleaseEntries.map(([reg, dt]) => (
                    <span key={reg} className="meta-fact-chip">
                      {REGION_LABEL[reg.toLowerCase()] || reg.toUpperCase()} · {dt}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {(textDocs.length > 0 || (game.documents && game.documents.length > 0) || game.media?.manual) && (
            <div className="detail-card">
              <div className="detail-card-head">
                <span className="detail-card-label">说明书与攻略文档</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  {game.media?.manual && (
                    <button type="button" className="btn-ghost btn-sm" onClick={() => setManualOpen(true)}>
                      <Icons.BookOpen size={12} />
                      <span>打开 PDF 说明书</span>
                    </button>
                  )}
                  <button type="button" className="btn-ghost btn-sm" onClick={() => setCardModalOpen(true)}>
                    <Icons.Card size={12} />
                    <span>3D 卡牌包</span>
                  </button>
                </div>
              </div>

              {game.documents && game.documents.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {game.documents.map((doc, idx) => (
                    <a
                      key={`${doc.name}-${idx}`}
                      className="btn-ghost btn-sm"
                      style={{ textDecoration: 'none' }}
                      href={doc.url ? `${base}${doc.url}` : '#'}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <Icons.FileText size={12} />
                      <span>{doc.name}</span>
                    </a>
                  ))}
                </div>
              )}

              {textDocs.length > 0 && (
                <div className="ld-docs-list">
                  {textDocs.map((d, idx) => {
                    const expanded = activeDocIdx === idx;
                    return (
                      <div key={`${d.name}-${idx}`} className="ld-doc-box">
                        <button
                          type="button"
                          className="ld-doc-toggle"
                          onClick={() => setActiveDocIdx(expanded ? null : idx)}
                        >
                          <span>
                            <span className="pill-badge" style={{ marginRight: 6 }}>{d.kind}</span>
                            {d.name}
                          </span>
                          <Icons.ChevronDown size={14} style={{ transform: expanded ? 'rotate(180deg)' : 'none' }} />
                        </button>
                        {expanded && (
                          <pre className="ld-doc-pre vitrine-scroll">{d.text}</pre>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="ld-col">
          {/* 视觉与媒体画廊 */}
          <div className="detail-card">
            <div className="detail-card-head">
              <span className="detail-card-label">媒体画廊</span>
              <div className="stage-mode-capsule" role="group" aria-label="媒体视图">
                <button
                  type="button"
                  className={`stage-capsule-btn ${visualMode === 'screenshot' ? 'is-active' : ''}`}
                  onClick={() => setVisualMode('screenshot')}
                >
                  <Icons.Image size={12} />
                  <span>截图</span>
                </button>
                {miximageUrl && (
                  <button
                    type="button"
                    className={`stage-capsule-btn ${visualMode === 'miximage' ? 'is-active' : ''}`}
                    onClick={() => setVisualMode('miximage')}
                  >
                    <Icons.Layers size={12} />
                    <span>Miximage</span>
                  </button>
                )}
                <button
                  type="button"
                  className={`stage-capsule-btn ${visualMode === '3d' ? 'is-active' : ''}`}
                  onClick={() => setVisualMode('3d')}
                >
                  <Icons.Box size={12} />
                  <span>3D 盒卡</span>
                </button>
              </div>
            </div>

            <div className="ld-visual-stage">
              {visualMode === '3d' ? (
                <Showcase3D
                  game={game}
                  modelMode={modelMode}
                  interactive={true}
                  frameless={true}
                  showRing={false}
                  spatialBg={false}
                  height={250}
                  onToggleMode={() =>
                    setLocalModelOverride(modelMode === 'box' ? 'cart' : modelMode === 'cart' ? 'vc' : 'box')
                  }
                />
              ) : visualMode === 'miximage' && miximageUrl ? (
                <img className="ld-visual-img" src={miximageUrl} alt={`${game.title} Miximage`} />
              ) : (
                <img className="ld-visual-img" src={shotUrl} alt={`${game.title} 实机截图`} />
              )}
            </div>

            <div className="detail-media-thumbs">
              <div className="detail-media-thumb" onClick={() => setVisualMode('screenshot')} title="实机截图">
                <img src={shotUrl} alt="实机截图" />
                <span>截图</span>
              </div>
              <div className="detail-media-thumb" onClick={() => setVisualMode('3d')} title="3D 盒卡">
                <img src={coverUrl} alt="封面" />
                <span>封面 / 3D</span>
              </div>
              {game.media?.backCover && (
                <div className="detail-media-thumb" onClick={() => setVisualMode('3d')} title="背面封面">
                  <img src={game.media.backCover} alt="封底" />
                  <span>封底</span>
                </div>
              )}
              {game.media?.cart && (
                <div className="detail-media-thumb" onClick={() => setVisualMode('3d')} title="卡带/光盘">
                  <img src={game.media.cart} alt="载体" />
                  <span>卡带</span>
                </div>
              )}
            </div>
          </div>

          {/* ROM 版本清单 & 云存档 */}
          <div className="detail-card">
            <div className="detail-card-head">
              <span className="detail-card-label">版本清单 ({game.releases.length}) & 云存档</span>
              <div style={{ display: 'flex', gap: 6 }}>
                {backendOnline && game.syncState !== 'synced' && (
                  <button type="button" className="btn-ghost btn-sm" onClick={() => pullGamesToLocal({ gameKeys: [game.id] })}>
                    <Icons.Download size={12} />
                    <span>缓存</span>
                  </button>
                )}
                {game.syncState === 'synced' && (
                  <button type="button" className="btn-ghost btn-sm" onClick={() => removeLocalCopy(game.id)} title="清理本地缓存">
                    <Icons.Trash size={12} />
                  </button>
                )}
                {backendOnline && activeRel && (
                  <label data-nav-item="true" tabIndex={0} className="btn-ghost btn-sm" style={{ cursor: 'pointer' }}>
                    <Icons.Upload size={12} />
                    <span>上传存档</span>
                    <input
                      type="file"
                      style={{ display: 'none' }}
                      onChange={(e) => handleUploadSaveFile(e.target.files?.[0])}
                    />
                  </label>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              {game.releases.map((rel) => {
                const isDef = activeRel?.id === rel.id;
                return (
                  <div key={rel.id} className={`release-row ${isDef ? 'is-selected' : ''}`}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {rel.region} · {rel.filename || rel.label}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {rel.sizeBytes > 1024 * 1024
                          ? `${(rel.sizeBytes / (1024 * 1024)).toFixed(1)} MB`
                          : `${Math.max(1, Math.round(rel.sizeBytes / 1024))} KB`}
                        {rel.crc32 ? ` · ${rel.crc32}` : ''}
                        {rel.isLocal ? ' · 已缓存' : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                      {!isDef && (
                        <button
                          type="button"
                          className="btn-ghost btn-sm"
                          style={{ padding: '4px 8px', fontSize: 11 }}
                          onClick={() => doSelectRelease(game.id, rel.id)}
                        >
                          设为默认
                        </button>
                      )}
                      {backendOnline && (
                        <button type="button" className="btn-ghost btn-sm" style={{ padding: '5px 8px' }} onClick={() => handleDownloadRom(rel)} title="下载 ROM">
                          <Icons.Download size={12} />
                        </button>
                      )}
                      <button type="button" className="btn-secondary btn-sm" style={{ padding: '5px 10px' }} onClick={() => doLaunch(game.id, rel.id)} title="以此版本启动">
                        <Icons.Play size={11} fill="currentColor" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {saveInfo && saveInfo.has_archive && (
              <div className="release-row" style={{ marginTop: 4 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Icons.Cloud size={13} />
                    <span>云端存档 v{saveMeta?.version ?? 1}</span>
                    {saveHistory.length > 0 && (
                      <span className="pill-badge">历史 {saveHistory.length} 份</span>
                    )}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                    设备 {saveMeta?.last_device_id || '—'} · {formatShortDate(saveMeta?.updated_at)}
                  </div>
                </div>
                <button type="button" className="btn-secondary btn-sm" onClick={handleDownloadSave}>
                  <Icons.Download size={12} />
                  <span>下载</span>
                </button>
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, marginTop: 2 }}>
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={doToggleInLauncher}
              >
                {cfg.inLauncher ? <Icons.Check size={12} /> : <Icons.Plus size={12} />}
                <span>{cfg.inLauncher ? '已在启动页' : '加入启动页'}</span>
              </button>
              <button type="button" className="btn-ghost btn-sm" onClick={() => doOpenMenu(game.id, 'config')}>
                <Icons.Sliders size={12} />
                <span>独立设置</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 4. 玩家也在玩（GameFAQs Also Playing） */}
      {matchedAlsoPlaying.length > 0 && (
        <section className="detail-card">
          <div className="detail-card-head">
            <span className="detail-card-label">玩家也在玩</span>
            <span className="hero-more-meta">GameFAQs 同好推荐</span>
          </div>
          <div className="ld-also-rail vitrine-scroll">
            {matchedAlsoPlaying.map((ap, idx) => (
              <button
                key={`${ap.title}-${idx}`}
                type="button"
                className={`ld-also-card ${ap.libraryGame ? 'is-playable' : ''}`}
                disabled={!ap.libraryGame}
                onClick={() => {
                  if (ap.libraryGame) onSelectGameAndReturnTop(ap.libraryGame.id);
                }}
                title={ap.libraryGame ? `跳转到《${ap.libraryGame.title}》` : `${ap.title}（尚未入库）`}
              >
                <div className="ld-also-cover">
                  {ap.coverUrl ? (
                    <img src={ap.coverUrl} alt={ap.title} loading="lazy" />
                  ) : (
                    <span>{ap.platform || 'GAME'}</span>
                  )}
                  {ap.libraryGame && <span className="ld-also-badge">库内可玩</span>}
                </div>
                <div className="ld-also-name">{ap.libraryGame?.title || ap.title}</div>
                {ap.platform && <div className="ld-also-plat">{ap.platform}</div>}
              </button>
            ))}
          </div>
        </section>
      )}

      {manualOpen && <ManualModal game={game} onClose={() => setManualOpen(false)} />}
      {cardModalOpen && (
        <CardBundleModal
          game={game}
          release={activeRel}
          backendOnline={backendOnline}
          onPlayParsedRom={(bundle) => {
            setCardModalOpen(false);
            launchCardBundleRom(bundle);
          }}
          onClose={() => setCardModalOpen(false)}
        />
      )}
    </div>
  );
};
