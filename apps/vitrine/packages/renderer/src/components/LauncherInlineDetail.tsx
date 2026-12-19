import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  GameConfigEntry,
  GameStatBreakdownMap,
  GameStatBreakdownValue,
  LibraryGameItem,
  ModelMode,
} from '@vitrine/core';
import { type SaveResolvePayload, getApiBase, vitrineClient } from '../api/vitrineClient';
import { useVitrine } from '../store/VitrineContext';
import { makeFallbackCover, makeFallbackScreenshot } from '../utils/coverArt';
import { triggerBlobDownload } from '../utils/download';
import { useHorizontalDragScroll } from '../utils/horizontalDragScroll';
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

type DualTextTab = 'synopsis' | 'han' | 'charts' | 'credits';

interface GalleryThumbItem {
  key: string;
  label: string;
  subLabel?: string;
  url: string;
  mode: 'miximage' | 'screenshot' | 'gallery';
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

function formatFileSize(bytes?: number): string {
  const n = Number(bytes || 0);
  if (n <= 0) return '';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

function parseStatPct(val: GameStatBreakdownValue): { pct: number | null; text: string } {
  if (val === null || val === undefined || val === '') return { pct: null, text: '—' };
  if (typeof val === 'object') {
    const rawPct = val.pct ?? val.percent;
    if (typeof rawPct === 'number' && Number.isFinite(rawPct)) {
      const p = rawPct <= 1 && rawPct > 0 ? rawPct * 100 : rawPct;
      return {
        pct: Math.min(100, Math.max(0, p)),
        text: `${p.toFixed(p >= 10 || p === 0 ? 1 : 2)}%`,
      };
    }
    const cnt = val.count ?? val.votes;
    if (typeof cnt === 'number' && Number.isFinite(cnt)) {
      return { pct: null, text: `${cnt} 票` };
    }
    return { pct: null, text: '—' };
  }
  const s = String(val).trim();
  if (!s) return { pct: null, text: '—' };
  if (s.endsWith('%')) {
    const n = parseFloat(s.slice(0, -1));
    if (Number.isFinite(n)) {
      return {
        pct: Math.min(100, Math.max(0, n)),
        text: `${n.toFixed(n >= 10 || n === 0 ? 1 : 2)}%`,
      };
    }
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return { pct: null, text: s };
  const pct = n <= 1 && n > 0 ? n * 100 : n;
  return {
    pct: Math.min(100, Math.max(0, pct)),
    text: `${pct.toFixed(pct >= 10 || pct === 0 ? 1 : 2)}%`,
  };
}

const GfBreakdownCard: React.FC<{
  title: string;
  subtitle?: string;
  data?: GameStatBreakdownMap;
  barColor: string;
}> = ({ title, subtitle, data, barColor }) => {
  const entries = useMemo(() => Object.entries(data || {}), [data]);
  if (entries.length === 0) return null;
  return (
    <div className="ld-chart-card">
      <div className="ld-chart-head">
        <strong>{title}</strong>
        {subtitle && <span>{subtitle}</span>}
      </div>
      <div className="ld-chart-rows">
        {entries.map(([label, raw]) => {
          const { pct, text } = parseStatPct(raw);
          return (
            <div key={label} className="ld-chart-row">
              <span className="ld-chart-label" title={label}>
                {label}
              </span>
              <div className="ld-chart-track">
                <div
                  className="ld-chart-fill"
                  style={{ width: `${(pct ?? 0).toFixed(1)}%`, background: barColor }}
                />
              </div>
              <span className="ld-chart-val">{text}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

const REGION_LABEL: Record<string, string> = {
  jp: '日版 JP',
  us: '美版 US',
  eu: '欧版 EU',
  wor: '世界 WOR',
  cn: '中版 CN',
  zh: '中文 ZH',
};

const MEDIA_TYPE_LABEL: Record<string, string> = {
  miximage: 'Miximage',
  screenshot: '实机截图',
  box2dfront: '正面封面',
  box2dback: '背面封底',
  box3d: '3D 盒绘',
  support: '载体/卡带',
  fanart: 'Fanart',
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
  const [visualMode, setVisualMode] = useState<'3d' | 'miximage' | 'screenshot' | 'gallery'>('screenshot');
  const [selectedGalleryUrl, setSelectedGalleryUrl] = useState<string>('');
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [localModelOverride, setLocalModelOverride] = useState<ModelMode | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [cardModalOpen, setCardModalOpen] = useState(false);
  const [activeDocIdx, setActiveDocIdx] = useState<number | null>(null);
  const [dualTextTab, setDualTextTab] = useState<DualTextTab>('synopsis');
  const [expandedCreditPlats, setExpandedCreditPlats] = useState<Record<string, boolean>>({});
  const [versionsOpen, setVersionsOpen] = useState(false);

  const { dragScrollProps: thumbDragProps } = useHorizontalDragScroll<HTMLDivElement>();
  const { dragScrollProps: alsoDragProps } = useHorizontalDragScroll<HTMLDivElement>();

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
    setDualTextTab('synopsis');
    setExpandedCreditPlats({});
    setVersionsOpen(false);
    setLightboxUrl(null);
    if (variant === 'dual-aux') {
      setVisualMode(game.media?.miximage ? 'miximage' : game.media?.screenshot ? 'screenshot' : 'gallery');
    } else {
      setVisualMode(game.media?.screenshot ? 'screenshot' : game.media?.miximage ? 'miximage' : '3d');
    }
    setSelectedGalleryUrl(game.media?.screenshot || game.media?.cover || game.media?.miximage || '');
  }, [game.id, game.media?.screenshot, game.media?.miximage, game.media?.cover, variant]);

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

  const { hanDocs, guideDocs, textDocs } = useMemo(() => {
    const han: Array<{ name: string; kind: string; text: string }> = [];
    const guide: Array<{ name: string; kind: string; text: string }> = [];
    const all: Array<{ name: string; kind: string; text: string }> = [];
    for (const rel of game.releases) {
      for (const doc of rel.releaseDocs || []) {
        const item = { name: `${doc.name} (${rel.region})`, kind: '说明', text: doc.text };
        han.push(item);
        all.push(item);
      }
      for (const g of rel.guides || []) {
        const item = { name: `${g.name} (${rel.region})`, kind: '攻略', text: g.text };
        guide.push(item);
        all.push(item);
      }
    }
    return { hanDocs: han, guideDocs: guide, textDocs: all };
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
    return (game.alsoPlaying || []).slice(0, 10).map((ap) => {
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

  const galleryThumbs = useMemo<GalleryThumbItem[]>(() => {
    const items: GalleryThumbItem[] = [];
    const seen = new Set<string>();
    const pushItem = (item: GalleryThumbItem) => {
      if (!item.url || seen.has(item.url)) return;
      seen.add(item.url);
      items.push(item);
    };
    if (miximageUrl) pushItem({ key: 'mix', label: 'Miximage', url: miximageUrl, mode: 'miximage' });
    if (game.media?.screenshot) {
      pushItem({ key: 'shot', label: '实机截图', url: game.media.screenshot, mode: 'screenshot' });
    }
    if (game.media?.cover) pushItem({ key: 'cover', label: '封面', url: game.media.cover, mode: 'gallery' });
    if (game.media?.backCover) pushItem({ key: 'back', label: '封底', url: game.media.backCover, mode: 'gallery' });
    if (game.media?.cart) pushItem({ key: 'cart', label: '载体/卡带', url: game.media.cart, mode: 'gallery' });
    if (game.media?.fanart) pushItem({ key: 'fanart', label: 'Fanart', url: game.media.fanart, mode: 'gallery' });
    for (const mg of game.mediaGallery || []) {
      pushItem({
        key: `mg-${mg.type}-${mg.region}-${mg.url}`,
        label: MEDIA_TYPE_LABEL[mg.type] || mg.type,
        subLabel: mg.region,
        url: mg.url,
        mode: mg.type === 'miximage' ? 'miximage' : mg.type === 'screenshot' ? 'screenshot' : 'gallery',
      });
    }
    return items;
  }, [miximageUrl, game.media, game.mediaGallery]);

  const hasChartsData = Boolean(
    game.gfStats &&
      (Object.keys(game.gfStats.ratingBreakdown || {}).length > 0 ||
        Object.keys(game.gfStats.difficultyBreakdown || {}).length > 0 ||
        Object.keys(game.gfStats.lengthBreakdown || {}).length > 0 ||
        Object.keys(game.gfStats.ownershipBreakdown || {}).length > 0 ||
        Object.keys(game.gfStats.progressBreakdown || {}).length > 0)
  );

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
    game.metascore != null ||
    gfRating != null ||
    Boolean(game.ratingSs) ||
    Boolean(game.gfStats?.lengthHours) ||
    Boolean(game.gfStats?.difficulty);

  const romStatusText = activeRel
    ? `${activeRel.isLocal ? '已本地缓存' : game.hasLocal ? '部分本地' : 'NAS 在线'}${activeRel.sizeBytes ? ` · ${formatFileSize(activeRel.sizeBytes)}` : ''}`
    : game.syncState === 'synced'
      ? '已本地缓存'
      : 'NAS 在线';

  const cloudSaveText = saveInfo?.has_archive
    ? `云存档 v${saveMeta?.version ?? 1}${saveMeta?.last_device_id ? ` · ${saveMeta.last_device_id}` : ''}`
    : game.hasSave
      ? '已有云存档'
      : '暂无云存档';

  const activeVisualSrc =
    visualMode === 'miximage' && miximageUrl
      ? miximageUrl
      : visualMode === 'gallery' && selectedGalleryUrl
        ? selectedGalleryUrl
        : shotUrl;

  if (variant === 'dual-aux') {
    const creditPlats = game.credits || [];
    return (
      <div className="launcher-detail-inner is-dual-aux is-three-block">
        {/* 第一块：游戏信息块（LOGO / 中英日名 / 平台 / ROM / 游玩 / 云存档 / 奖杯 / 评分难度时长 / 版本启动） */}
        <section className="ld-dual-card ld-dual-block1" aria-label="游戏信息块">
          <div className="ld-dual-hero-row">
            <div className="ld-dual-identity">
              {game.media?.wheel && (
                <div className="ld-dual-logo-box">
                  <img className="ld-dual-wheel" src={game.media.wheel} alt={game.title} />
                </div>
              )}
              <div className="ld-dual-names">
                <div className="ld-dual-title-line">
                  <h2 className="ld-dual-title">{game.title}</h2>
                </div>
                {(game.titleEn || game.titleJp) && (
                  <div className="ld-dual-alt-names">
                    {game.titleEn && game.titleEn !== game.title && (
                      <span className="ld-alt-tag">EN {game.titleEn}</span>
                    )}
                    {game.titleJp && game.titleJp !== game.title && game.titleJp !== game.titleEn && (
                      <span className="ld-alt-tag">JP {game.titleJp}</span>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="ld-dual-actions">
              <HeroLaunchVersionButton
                game={game}
                dropdownPlacement="down"
                compact={true}
                gameConfigOverride={cfg}
                onLaunchOverride={doLaunch}
                onSelectReleaseOverride={doSelectRelease}
              />
              <button
                type="button"
                className="btn-circle-more"
                onClick={() => doOpenDetail(game.id)}
                title="打开全屏档案"
                aria-label="打开全屏档案"
              >
                <Icons.ExternalLink size={14} />
              </button>
              <button
                type="button"
                className="btn-circle-more"
                onClick={() => doOpenMenu(game.id, 'menu')}
                title="更多操作与独立设置"
                aria-label="更多操作"
              >
                <Icons.More size={14} />
              </button>
            </div>
          </div>

          {/* 状态徽章行：平台 · ROM状态 · 云存档 · 奖杯（仅真实存在数据时显示） */}
          <div className="ld-dual-status-strip">
            <span className="ld-status-chip is-plat">
              <Icons.Gamepad size={11} />
              <span>{game.platformName || game.platformShort}</span>
            </span>
            <span className="ld-status-chip">
              <SyncBadge state={game.syncState} compact />
              <span>{romStatusText}</span>
            </span>
            <span className={`ld-status-chip ${saveInfo?.has_archive || game.hasSave ? 'is-ok' : ''}`}>
              <Icons.Cloud size={11} />
              <span>{cloudSaveText}</span>
            </span>
            {game.achievements && game.achievements.total > 0 && (
              <span className={`ld-status-chip is-trophy ${game.achievements.mastery ? 'is-mastered' : ''}`}>
                <Icons.Trophy size={11} />
                <span>
                  成就 {game.achievements.unlocked} / {game.achievements.total}
                  {game.achievements.mastery ? ' · 已白金' : ''}
                </span>
              </span>
            )}
          </div>

          {/* 游玩与口碑指标矩阵 */}
          <div className="ld-dual-metrics-grid">
            <div className="ld-metric-cell">
              <span>累计游玩</span>
              <strong>{formatPlayDuration(game.playSeconds, cfg.playMinutes)}</strong>
            </div>
            <div className="ld-metric-cell">
              <span>最近游玩</span>
              <strong>{formatShortDate(game.lastPlayedAt || saveMeta?.last_played_at)}</strong>
            </div>
            {game.metascore != null && (
              <div className="ld-metric-cell is-accent">
                <span>Metascore</span>
                <strong>{game.metascore}</strong>
              </div>
            )}
            {gfRating != null && (
              <div className="ld-metric-cell">
                <span>GameFAQs</span>
                <strong>{gfRating} / 5</strong>
              </div>
            )}
            {game.ratingSs && (
              <div className="ld-metric-cell">
                <span>ScreenScraper</span>
                <strong>{game.ratingSs}</strong>
              </div>
            )}
            {game.gfStats?.difficulty && (
              <div className="ld-metric-cell">
                <span>难度评级</span>
                <strong>{game.gfStats.difficulty}</strong>
              </div>
            )}
            {game.gfStats?.lengthHours != null && (
              <div className="ld-metric-cell">
                <span>通关耗时</span>
                <strong>约 {game.gfStats.lengthHours}h</strong>
              </div>
            )}
          </div>
        </section>

        {/* 第二块：文字信息块（剧情简介 / 汉化说明 / GameFAQs统计图表 / 制作名单） */}
        <section className="ld-dual-card ld-dual-block2" aria-label="文字信息块">
          <div className="ld-dual-card-head">
            <div className="stage-mode-capsule ld-dual-tabs" role="tablist" aria-label="游戏资料文字分页">
              <button
                type="button"
                role="tab"
                aria-selected={dualTextTab === 'synopsis'}
                className={`stage-capsule-btn ${dualTextTab === 'synopsis' ? 'is-active' : ''}`}
                onClick={() => setDualTextTab('synopsis')}
              >
                <Icons.Info size={11} />
                <span>简介</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={dualTextTab === 'han'}
                className={`stage-capsule-btn ${dualTextTab === 'han' ? 'is-active' : ''}`}
                onClick={() => setDualTextTab('han')}
              >
                <Icons.FileText size={11} />
                <span>汉化/说明{hanDocs.length + (game.documents?.length || 0) > 0 ? ` (${hanDocs.length + (game.documents?.length || 0)})` : ''}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={dualTextTab === 'charts'}
                className={`stage-capsule-btn ${dualTextTab === 'charts' ? 'is-active' : ''}`}
                onClick={() => setDualTextTab('charts')}
              >
                <Icons.Chart size={11} />
                <span>统计图表</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={dualTextTab === 'credits'}
                className={`stage-capsule-btn ${dualTextTab === 'credits' ? 'is-active' : ''}`}
                onClick={() => setDualTextTab('credits')}
              >
                <Icons.Users size={11} />
                <span>制作名单</span>
              </button>
            </div>
            <div className="ld-dual-head-extras">
              {game.media?.manual && (
                <button type="button" className="btn-ghost btn-sm" onClick={() => setManualOpen(true)}>
                  <Icons.BookOpen size={11} />
                  <span>说明书</span>
                </button>
              )}
              <button type="button" className="btn-ghost btn-sm" onClick={() => setCardModalOpen(true)}>
                <Icons.Card size={11} />
                <span>卡牌包</span>
              </button>
            </div>
          </div>

          <div className="ld-dual-text-body">
            {dualTextTab === 'synopsis' && (
              <div className="ld-tab-pane">
                <p className="ld-synopsis">
                  {game.synopsis || '暂无剧情简介，可通过独立设置或刮削补全元数据。'}
                </p>
                <div className="meta-facts">
                  {game.genre && <span className="meta-fact-chip">类型 {game.genre}</span>}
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
            )}

            {dualTextTab === 'han' && (
              <div className="ld-tab-pane">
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
                {hanDocs.length > 0 ? (
                  <div className="ld-docs-list">
                    {hanDocs.map((d, idx) => {
                      const expanded = activeDocIdx === idx || hanDocs.length === 1;
                      return (
                        <div key={`${d.name}-${idx}`} className="ld-doc-box">
                          <button
                            type="button"
                            className="ld-doc-toggle"
                            onClick={() => setActiveDocIdx(expanded && hanDocs.length > 1 ? null : idx)}
                          >
                            <span>
                              <span className="pill-badge" style={{ marginRight: 6 }}>{d.kind}</span>
                              {d.name}
                            </span>
                            {hanDocs.length > 1 && (
                              <Icons.ChevronDown size={13} style={{ transform: expanded ? 'rotate(180deg)' : 'none' }} />
                            )}
                          </button>
                          {expanded && <pre className="ld-doc-pre vitrine-scroll">{d.text}</pre>}
                        </div>
                      );
                    })}
                  </div>
                ) : !(game.documents && game.documents.length > 0) ? (
                  <div className="ld-empty-hint">
                    该版本暂无附带汉化说明或 Readme 文本（支持在服务端 `docs/` 目录或 ROM 压缩包内自动识别）。
                  </div>
                ) : null}
              </div>
            )}

            {dualTextTab === 'charts' && (
              <div className="ld-tab-pane">
                {hasChartsData ? (
                  <div className="ld-charts-grid">
                    <GfBreakdownCard
                      title="玩家评分分布 (Rating)"
                      subtitle={
                        game.gfStats?.ratingVotes
                          ? `${gfRating ?? '—'}/5 · ${game.gfStats.ratingVotes} 票`
                          : gfRating != null
                            ? `${gfRating} / 5`
                            : undefined
                      }
                      data={game.gfStats?.ratingBreakdown}
                      barColor="#38bdf8"
                    />
                    <GfBreakdownCard
                      title="难度分布 (Difficulty)"
                      subtitle={
                        game.gfStats?.difficultyVotes
                          ? `${game.gfStats?.difficulty || '—'} · ${game.gfStats.difficultyVotes} 票`
                          : game.gfStats?.difficulty || undefined
                      }
                      data={game.gfStats?.difficultyBreakdown}
                      barColor="#f59e0b"
                    />
                    <GfBreakdownCard
                      title="通关耗时分布 (Length)"
                      subtitle={
                        game.gfStats?.lengthVotes
                          ? `${game.gfStats?.lengthHours ?? '—'}h · ${game.gfStats.lengthVotes} 票`
                          : game.gfStats?.lengthHours != null
                            ? `约 ${game.gfStats.lengthHours} 小时`
                            : undefined
                      }
                      data={game.gfStats?.lengthBreakdown}
                      barColor="#34d399"
                    />
                    <GfBreakdownCard
                      title="收藏拥有分布 (Ownership)"
                      data={game.gfStats?.ownershipBreakdown}
                      barColor="#a78bfa"
                    />
                    <GfBreakdownCard
                      title="游玩进度分布 (Progress)"
                      data={game.gfStats?.progressBreakdown}
                      barColor="#2dd4bf"
                    />
                  </div>
                ) : (
                  <div className="ld-empty-hint">
                    暂未关联 GameFAQs 统计图表数据（评分/难度/耗时/收藏/进度分布）。
                  </div>
                )}

                {guideDocs.length > 0 && (
                  <div className="ld-docs-list" style={{ marginTop: 6 }}>
                    <span className="ld-sub-label">附带文本攻略 ({guideDocs.length})</span>
                    {guideDocs.map((d, idx) => {
                      const docKey = 1000 + idx;
                      const expanded = activeDocIdx === docKey;
                      return (
                        <div key={`${d.name}-${idx}`} className="ld-doc-box">
                          <button
                            type="button"
                            className="ld-doc-toggle"
                            onClick={() => setActiveDocIdx(expanded ? null : docKey)}
                          >
                            <span>
                              <span className="pill-badge" style={{ marginRight: 6 }}>攻略</span>
                              {d.name}
                            </span>
                            <Icons.ChevronDown size={13} style={{ transform: expanded ? 'rotate(180deg)' : 'none' }} />
                          </button>
                          {expanded && <pre className="ld-doc-pre vitrine-scroll">{d.text}</pre>}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {dualTextTab === 'credits' && (
              <div className="ld-tab-pane">
                {creditPlats.length > 0 ? (
                  <div className="ld-credits-wrap">
                    {creditPlats.map((cp) => {
                      const isExpanded = Boolean(expandedCreditPlats[cp.platform]);
                      const shownRoles = isExpanded ? cp.roles : cp.roles.slice(0, 10);
                      const extraCnt = Math.max(0, cp.roles.length - 10);
                      return (
                        <div key={cp.platform} className="ld-credit-plat">
                          <div className="ld-credit-plat-head">
                            <span className="pill-badge">{cp.platform}</span>
                            <span className="ld-credit-cnt">{cp.roles.length} 项职位</span>
                          </div>
                          <div className="ld-credit-grid">
                            {shownRoles.map((r, i) => (
                              <div key={`${r.role}-${i}`} className="ld-credit-row">
                                <span className="ld-credit-role">{r.role}</span>
                                <span className="ld-credit-names">{r.names.join('、')}</span>
                              </div>
                            ))}
                          </div>
                          {extraCnt > 0 && (
                            <button
                              type="button"
                              className="btn-ghost btn-sm"
                              onClick={() =>
                                setExpandedCreditPlats((prev) => ({
                                  ...prev,
                                  [cp.platform]: !isExpanded,
                                }))
                              }
                            >
                              {isExpanded ? '收起部分职位' : `展开其余 ${extraCnt} 项职位`}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="ld-credits-fallback">
                    <div className="meta-facts">
                      {game.developer && <span className="meta-fact-chip">开发团队 · {game.developer}</span>}
                      {game.publisher && <span className="meta-fact-chip">发行商 · {game.publisher}</span>}
                    </div>
                    <div className="ld-empty-hint" style={{ marginTop: 6 }}>
                      暂无详细 GameFAQs 职员制作名单数据。
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* 第三块：图片信息块（Miximage / 实机截图 / 图集封绘 / 3D 盒卡 + 可拖拽缩略图条 + 点击放大灯箱） */}
        <section className="ld-dual-card ld-dual-block3" aria-label="图片信息块">
          <div className="ld-dual-card-head">
            <span className="detail-card-label">视觉画廊 ({galleryThumbs.length})</span>
            <div className="stage-mode-capsule" role="group" aria-label="视觉模式">
              {miximageUrl && (
                <button
                  type="button"
                  className={`stage-capsule-btn ${visualMode === 'miximage' ? 'is-active' : ''}`}
                  onClick={() => setVisualMode('miximage')}
                >
                  <Icons.Layers size={11} />
                  <span>Miximage</span>
                </button>
              )}
              <button
                type="button"
                className={`stage-capsule-btn ${visualMode === 'screenshot' ? 'is-active' : ''}`}
                onClick={() => setVisualMode('screenshot')}
              >
                <Icons.Image size={11} />
                <span>截图</span>
              </button>
              <button
                type="button"
                className={`stage-capsule-btn ${visualMode === 'gallery' ? 'is-active' : ''}`}
                onClick={() => {
                  setVisualMode('gallery');
                  if (!selectedGalleryUrl) {
                    setSelectedGalleryUrl(coverUrl);
                  }
                }}
              >
                <Icons.Grid size={11} />
                <span>图集</span>
              </button>
              <button
                type="button"
                className={`stage-capsule-btn ${visualMode === '3d' ? 'is-active' : ''}`}
                onClick={() => setVisualMode('3d')}
              >
                <Icons.Box size={11} />
                <span>3D</span>
              </button>
            </div>
          </div>

          <div className="ld-visual-stage ld-dual-visual-stage">
            {visualMode === '3d' ? (
              <Showcase3D
                game={game}
                modelMode={modelMode}
                interactive={true}
                frameless={true}
                showRing={false}
                spatialBg={false}
                height={180}
                onToggleMode={() =>
                  setLocalModelOverride(modelMode === 'box' ? 'cart' : modelMode === 'cart' ? 'vc' : 'box')
                }
              />
            ) : (
              <button
                type="button"
                className="ld-visual-zoom-btn"
                onClick={() => setLightboxUrl(activeVisualSrc)}
                title="点击放大查看原图"
              >
                <img className="ld-visual-img" src={activeVisualSrc} alt={game.title} />
                <span className="ld-visual-zoom-badge">
                  <Icons.ZoomIn size={12} />
                </span>
              </button>
            )}
          </div>

          {galleryThumbs.length > 0 && (
            <div className="ld-dual-thumb-rail" {...thumbDragProps}>
              {galleryThumbs.map((item) => {
                const isActive =
                  visualMode !== '3d' &&
                  ((visualMode === 'miximage' && item.url === miximageUrl) ||
                    (visualMode === 'screenshot' && item.url === shotUrl) ||
                    (visualMode === 'gallery' && item.url === (selectedGalleryUrl || coverUrl)));
                return (
                  <button
                    key={item.key}
                    type="button"
                    className={`ld-dual-thumb-item ${isActive ? 'is-active' : ''}`}
                    onClick={() => {
                      if (item.mode === 'miximage' && item.url === miximageUrl) {
                        setVisualMode('miximage');
                      } else if (item.mode === 'screenshot' && item.url === shotUrl) {
                        setVisualMode('screenshot');
                      } else {
                        setSelectedGalleryUrl(item.url);
                        setVisualMode('gallery');
                      }
                    }}
                    title={item.subLabel ? `${item.label} (${item.subLabel})` : item.label}
                  >
                    <img src={item.url} alt={item.label} loading="lazy" draggable={false} />
                    <span>{item.subLabel ? `${item.label}·${item.subLabel}` : item.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* 底部保留区：版本管理与云存档工具 + 玩家也在玩 */}
        <section className="ld-dual-card ld-dual-footer-card">
          <div className="ld-dual-footer-bar">
            <button
              type="button"
              className="btn-ghost btn-sm"
              onClick={() => setVersionsOpen((v) => !v)}
            >
              <Icons.ChevronDown size={12} style={{ transform: versionsOpen ? 'rotate(180deg)' : 'none' }} />
              <span>版本清单 ({game.releases.length}) 与云存档操作</span>
            </button>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="btn-ghost btn-sm" onClick={doToggleInLauncher}>
                {cfg.inLauncher ? <Icons.Check size={12} /> : <Icons.Plus size={12} />}
                <span>{cfg.inLauncher ? '已在启动页' : '加入启动页'}</span>
              </button>
              <button type="button" className="btn-ghost btn-sm" onClick={() => doOpenMenu(game.id, 'config')}>
                <Icons.Sliders size={12} />
                <span>独立设置</span>
              </button>
            </div>
          </div>

          {versionsOpen && (
            <div className="ld-dual-versions-drawer">
              <div className="ld-dual-save-toolbar">
                {backendOnline && game.syncState !== 'synced' && (
                  <button type="button" className="btn-ghost btn-sm" onClick={() => pullGamesToLocal({ gameKeys: [game.id] })}>
                    <Icons.Download size={12} />
                    <span>缓存到本地</span>
                  </button>
                )}
                {game.syncState === 'synced' && (
                  <button type="button" className="btn-ghost btn-sm" onClick={() => removeLocalCopy(game.id)} title="清理本地缓存">
                    <Icons.Trash size={12} />
                    <span>清缓存</span>
                  </button>
                )}
                {backendOnline && activeRel && (
                  <label data-nav-item="true" tabIndex={0} className="btn-ghost btn-sm" style={{ cursor: 'pointer' }}>
                    <Icons.Upload size={12} />
                    <span>上传云存档</span>
                    <input
                      type="file"
                      style={{ display: 'none' }}
                      onChange={(e) => handleUploadSaveFile(e.target.files?.[0])}
                    />
                  </label>
                )}
                {saveInfo && saveInfo.has_archive && (
                  <button type="button" className="btn-secondary btn-sm" onClick={handleDownloadSave}>
                    <Icons.Download size={12} />
                    <span>下载云存档 v{saveMeta?.version ?? 1}</span>
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {game.releases.map((rel) => {
                  const isDef = activeRel?.id === rel.id;
                  return (
                    <div key={rel.id} className={`release-row ${isDef ? 'is-selected' : ''}`}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {rel.region} · {rel.filename || rel.label}
                        </div>
                        <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          {formatFileSize(rel.sizeBytes)}
                          {rel.crc32 ? ` · ${rel.crc32}` : ''}
                          {rel.isLocal ? ' · 已缓存' : ''}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                        {!isDef && (
                          <button
                            type="button"
                            className="btn-ghost btn-sm"
                            style={{ padding: '4px 7px', fontSize: 11 }}
                            onClick={() => doSelectRelease(game.id, rel.id)}
                          >
                            设为默认
                          </button>
                        )}
                        {backendOnline && (
                          <button type="button" className="btn-ghost btn-sm" style={{ padding: '4px 7px' }} onClick={() => handleDownloadRom(rel)} title="下载 ROM">
                            <Icons.Download size={11} />
                          </button>
                        )}
                        <button type="button" className="btn-secondary btn-sm" style={{ padding: '4px 9px' }} onClick={() => doLaunch(game.id, rel.id)} title="以此版本启动">
                          <Icons.Play size={11} fill="currentColor" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {matchedAlsoPlaying.length > 0 && (
          <section className="detail-card">
            <div className="detail-card-head">
              <span className="detail-card-label">玩家也在玩</span>
              <span className="hero-more-meta">GameFAQs 同好推荐</span>
            </div>
            <div className="ld-also-rail" {...alsoDragProps}>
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
                      <img src={ap.coverUrl} alt={ap.title} loading="lazy" draggable={false} />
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

        {lightboxUrl && (() => {
          const auxHost = typeof document !== 'undefined' ? document.getElementById('rpduo-aux-modal-host') : null;
          const lb = (
            <div className="ld-lightbox" role="dialog" aria-modal="true" onClick={() => setLightboxUrl(null)}>
              <button
                type="button"
                className="ld-lightbox-close"
                onClick={() => setLightboxUrl(null)}
                aria-label="关闭大图预览"
              >
                <Icons.Close size={16} />
              </button>
              <img src={lightboxUrl} alt={game.title} onClick={(e) => e.stopPropagation()} />
            </div>
          );
          return auxHost ? createPortal(lb, auxHost) : lb;
        })()}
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
  }

  return (
    <div className="launcher-detail-inner">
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
                {game.achievements && game.achievements.total > 0 && (
                  <span className="pill-badge">
                    🏆 {game.achievements.unlocked}/{game.achievements.total}
                  </span>
                )}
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
          {onBackToTop && (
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
          <GameMoreButton game={game} detailBackRoute="launcher" align="right" />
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

      {/* 3. 双栏详细档案 */}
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

          {hasChartsData && (
            <div className="detail-card">
              <div className="detail-card-head">
                <span className="detail-card-label">GameFAQs 社区统计图表</span>
              </div>
              <div className="ld-charts-grid">
                <GfBreakdownCard
                  title="评分分布"
                  subtitle={game.gfStats?.ratingVotes ? `${game.gfStats.ratingVotes} 票` : undefined}
                  data={game.gfStats?.ratingBreakdown}
                  barColor="#38bdf8"
                />
                <GfBreakdownCard
                  title="难度分布"
                  subtitle={game.gfStats?.difficulty || undefined}
                  data={game.gfStats?.difficultyBreakdown}
                  barColor="#f59e0b"
                />
                <GfBreakdownCard
                  title="通关耗时分布"
                  subtitle={game.gfStats?.lengthHours != null ? `约 ${game.gfStats.lengthHours}h` : undefined}
                  data={game.gfStats?.lengthBreakdown}
                  barColor="#34d399"
                />
                <GfBreakdownCard title="收藏拥有" data={game.gfStats?.ownershipBreakdown} barColor="#a78bfa" />
                <GfBreakdownCard title="游玩进度" data={game.gfStats?.progressBreakdown} barColor="#2dd4bf" />
              </div>
            </div>
          )}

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
                        {expanded && <pre className="ld-doc-pre vitrine-scroll">{d.text}</pre>}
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
              ) : (
                <img className="ld-visual-img" src={activeVisualSrc} alt={game.title} />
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
                        {formatFileSize(rel.sizeBytes)}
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
              <button type="button" className="btn-ghost btn-sm" onClick={doToggleInLauncher}>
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
