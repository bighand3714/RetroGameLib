import React, { useEffect, useState } from 'react';
import type { ModelMode } from '@vitrine/core';
import { type SaveResolvePayload, getApiBase, vitrineClient } from '../api/vitrineClient';
import { useVitrine } from '../store/VitrineContext';
import { makeFallbackCover, makeFallbackScreenshot } from '../utils/coverArt';
import {
  type VitrineNavEventDetail,
  getCurrentNavFocus,
  getTopNavScope,
  setNavFocus,
} from '../utils/spatialNav';
import { CardBundleModal } from './CardBundleModal';
import { Icons } from './Icons';
import { SyncBadge } from './SyncBadge';
import { triggerBlobDownload } from '../utils/download';

const ManualModal = React.lazy(() =>
  import('./ManualModal').then((m) => ({ default: m.ManualModal }))
);
const Showcase3D = React.lazy(() =>
  import('./Showcase3D').then((m) => ({ default: m.Showcase3D }))
);

export const GameDetailView: React.FC = () => {
  const {
    backendOnline,
    games,
    selectedGameId,
    detailBackRoute,
    setRoute,
    getGameConfig,
    getEffectiveConfig,
    getMergedGameDisplay,
    openVersionModal,
    openGameMenu,
    launchGame,
    launchCardBundleRom,
    loadGameDetail,
    pullGamesToLocal,
    removeLocalCopy,
    scrapeGame,
    updateGameConfig,
    showToast,
  } = useVitrine();

  const raw = games.find((g) => g.id === selectedGameId) || games[0];
  const [localModelOverride, setLocalModelOverride] = useState<ModelMode | null>(null);
  const [visualMode, setVisualMode] = useState<'3d' | 'miximage'>('3d');
  const [saveInfo, setSaveInfo] = useState<SaveResolvePayload['save']>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [cardModalOpen, setCardModalOpen] = useState(false);

  useEffect(() => {
    if (backendOnline && raw?.id) {
      loadGameDetail(raw.id);
    }
  }, [backendOnline, raw?.id, loadGameDetail]);

  const activeRelPreview = raw
    ? raw.releases.find((r) => r.id === getGameConfig(raw.id).selectedReleaseId) || raw.releases[0]
    : undefined;

  useEffect(() => {
    let cancelled = false;
    if (!backendOnline || !raw) {
      setSaveInfo(null);
      return;
    }
    vitrineClient
      .resolveSave(raw.platformId, activeRelPreview?.relPath || '', activeRelPreview?.crc32 || '')
      .then((res) => {
        if (!cancelled) setSaveInfo(res.save || null);
      })
      .catch(() => {
        if (!cancelled) setSaveInfo(null);
      });
    return () => {
      cancelled = true;
    };
  }, [backendOnline, raw?.id, raw?.platformId, activeRelPreview?.relPath, activeRelPreview?.crc32]);

  const launchBtnRef = React.useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!raw) return;
    const onNav = (ev: Event) => {
      const detail = (ev as CustomEvent<VitrineNavEventDetail>).detail;
      if (!detail || manualOpen || cardModalOpen || getTopNavScope()) return;

      if (detail.kind === 'shoulder' && (detail.shoulder === 'r1' || detail.shoulder === 'r2')) {
        if (raw.media?.miximage) {
          ev.preventDefault();
          setVisualMode((m) => (m === '3d' ? 'miximage' : '3d'));
        } else {
          ev.preventDefault();
          const curM = localModelOverride || getEffectiveConfig(raw).modelMode;
          setLocalModelOverride(curM === 'box' ? 'cart' : curM === 'cart' ? 'vc' : 'box');
        }
        return;
      }

      if (detail.kind === 'dir' && !getCurrentNavFocus() && launchBtnRef.current) {
        ev.preventDefault();
        setNavFocus(launchBtnRef.current);
        return;
      }

      if (detail.kind === 'confirm' && !getCurrentNavFocus()) {
        ev.preventDefault();
        launchGame(raw.id);
      }
    };
    window.addEventListener('vitrine:nav', onNav);
    return () => window.removeEventListener('vitrine:nav', onNav);
  }, [raw, manualOpen, cardModalOpen, localModelOverride, getEffectiveConfig, launchGame]);

  if (!raw) {
    return (
      <div className="detail-hub">
        <div className="detail-hub-topbar">
          <button className="btn-ghost btn-sm" onClick={() => setRoute(detailBackRoute || 'launcher')}>
            <Icons.ArrowLeft size={14} />
            <span>返回</span>
          </button>
        </div>
        <p style={{ color: 'var(--text-muted)' }}>未找到游戏数据</p>
      </div>
    );
  }

  const game = getMergedGameDisplay(raw);
  const cfg = getGameConfig(game.id);
  const eff = getEffectiveConfig(game);
  const modelMode = localModelOverride || eff.modelMode;
  const activeRel = game.releases.find((r) => r.id === cfg.selectedReleaseId) || game.releases[0];
  const coverUrl = game.media?.cover || makeFallbackCover(game.title, game.titleEn, game.platformShort, game.accent);
  const miximageUrl = game.media?.miximage;
  const shotUrl = game.media?.screenshot || makeFallbackScreenshot(game.title, game.platformShort, game.accent);
  const base = getApiBase();
  const playedMin = Math.max(Math.floor((game.playSeconds || 0) / 60), cfg.playMinutes || 0);

  const handleUploadLocalSaveFile = async (file: File | undefined) => {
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
        playSeconds: (cfg.playMinutes || 0) * 60,
        force: baseVer === 0,
      });
      const refreshed = await vitrineClient.resolveSave(
        game.platformId,
        activeRel.relPath || '',
        activeRel.crc32 || ''
      );
      setSaveInfo(refreshed.save || null);
      showToast(`已上传云存档 ${file.name}`);
    } catch (err: unknown) {
      showToast(`上传云存档失败: ${(err as Error).message}`);
    }
  };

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

  return (
    <div className="detail-hub vitrine-scroll">
      <div className="detail-hub-topbar">
        <button className="btn-ghost btn-sm" onClick={() => setRoute(detailBackRoute || 'launcher')}>
          <Icons.ArrowLeft size={14} />
          <span>返回</span>
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <SyncBadge state={game.syncState} compact />
          {cfg.configLocked && (
            <span className="pill-badge" title="独立配置已锁定">
              <Icons.Lock size={11} />
              <span>已锁定</span>
            </span>
          )}
        </div>
      </div>

      {/* PS5 Game Hub 式全幅 Hero：左侧大标题与动作，右侧悬浮无框 3D 盒卡 */}
      <section className="detail-hub-hero">
        <div className="detail-hub-info">
          {game.media?.wheel ? (
            <div className="hero-logo-wrap" style={{ height: 'clamp(74px, 12vh, 116px)' }}>
              <img className="hero-wheel-logo" src={game.media.wheel} alt={game.title} />
            </div>
          ) : null}

          <h1 className="detail-hub-title">{game.title}</h1>

          <div className="detail-hub-kicker">
            <span>{game.platformName.toUpperCase()}</span>
            {game.releaseDate && (
              <>
                <span>·</span>
                <span>{game.releaseDate}</span>
              </>
            )}
            {game.developer && (
              <>
                <span>·</span>
                <span>{game.developer}</span>
              </>
            )}
            {playedMin > 0 && (
              <>
                <span>·</span>
                <span>游玩 {playedMin} 分钟</span>
              </>
            )}
          </div>

          <p className="detail-hub-synopsis">
            {game.synopsis || '暂无剧情简介，可通过右上角或菜单补充作品档案。'}
          </p>

          <div className="detail-hub-actions">
            <button ref={launchBtnRef} data-nav-default="true" className="btn-primary" onClick={() => launchGame(game.id)}>
              <Icons.Play size={14} fill="currentColor" />
              <span>开始游玩</span>
            </button>
            {game.media?.manual && (
              <button className="btn-secondary" onClick={() => setManualOpen(true)}>
                <Icons.BookOpen size={14} />
                <span>说明书</span>
              </button>
            )}
            <button
              className="btn-secondary"
              onClick={() =>
                updateGameConfig(game.id, {
                  inLauncher: !cfg.inLauncher,
                  lastTouchAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
                })
              }
            >
              {cfg.inLauncher ? <Icons.Check size={14} /> : <Icons.Plus size={14} />}
              <span>{cfg.inLauncher ? '已在启动页' : '添加到启动页'}</span>
            </button>
            <button className="btn-circle-more" onClick={() => setCardModalOpen(true)} title="卡牌包导出 / 3D 卡片" aria-label="卡牌包">
              <Icons.Card size={15} />
            </button>
            <button className="btn-circle-more" onClick={(e) => openGameMenu(game.id, 'menu', e.currentTarget)} title="更多操作与独立设置" aria-label="更多操作与独立设置">
              <Icons.More size={16} />
            </button>
          </div>
        </div>

        <div className="detail-hub-stage">
          {visualMode === 'miximage' && miximageUrl ? (
            <img
              src={miximageUrl}
              alt={`${game.title} Miximage`}
              decoding="async"
              style={{ width: '100%', height: 320, objectFit: 'contain', borderRadius: 12 }}
            />
          ) : (
            <React.Suspense fallback={null}>
              <Showcase3D
                game={game}
                modelMode={modelMode}
                interactive={true}
                frameless={true}
                showRing={false}
                spatialBg={false}
                height={320}
                onToggleMode={() =>
                  setLocalModelOverride(modelMode === 'box' ? 'cart' : modelMode === 'cart' ? 'vc' : 'box')
                }
              />
            </React.Suspense>
          )}

          {miximageUrl && (
            <div className="detail-hub-stage-toggle">
              <div className="stage-mode-capsule" role="group" aria-label="展示模式">
                <button
                  type="button"
                  className={`stage-capsule-btn ${visualMode === '3d' ? 'is-active' : ''}`}
                  onClick={() => setVisualMode('3d')}
                >
                  <Icons.Box size={12} />
                  <span>3D 盒卡</span>
                </button>
                <button
                  type="button"
                  className={`stage-capsule-btn ${visualMode === 'miximage' ? 'is-active' : ''}`}
                  onClick={() => setVisualMode('miximage')}
                >
                  <Icons.Image size={12} />
                  <span>Miximage</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 下方 3 张纯净信息枢纽卡（无双重模糊背景、无配置表单行） */}
      <section className="detail-hub-strip">
        {/* Card 1: 版本与 ROM */}
        <div className="detail-card">
          <div className="detail-card-head">
            <span className="detail-card-label">版本与 ROM ({game.releases.length})</span>
            <div style={{ display: 'flex', gap: 6 }}>
              {backendOnline && game.syncState !== 'synced' && (
                <button className="btn-ghost btn-sm" onClick={() => pullGamesToLocal({ gameKeys: [game.id] })} title="缓存到本地">
                  <Icons.Download size={12} />
                  <span>缓存</span>
                </button>
              )}
              {game.syncState === 'synced' && (
                <button className="btn-ghost btn-sm" onClick={() => removeLocalCopy(game.id)} title="释放本地缓存">
                  <Icons.Trash size={12} />
                </button>
              )}
              <button className="btn-ghost btn-sm" onClick={() => openVersionModal(game.id, false)}>
                切换默认
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {game.releases.map((rel) => {
              const isDef = activeRel?.id === rel.id;
              return (
                <div key={rel.id} className={`release-row ${isDef ? 'is-selected' : ''}`}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {rel.region} · {rel.filename}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {rel.sizeBytes > 1024 * 1024
                        ? `${(rel.sizeBytes / (1024 * 1024)).toFixed(1)} MB`
                        : `${Math.round(rel.sizeBytes / 1024)} KB`}
                      {rel.crc32 ? ` · ${rel.crc32}` : ''}
                      {rel.isLocal ? ' · 已缓存' : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                    {backendOnline && (
                      <button className="btn-ghost btn-sm" style={{ padding: '5px 8px' }} onClick={() => handleDownloadRom(rel)} title="下载 ROM">
                        <Icons.Download size={12} />
                      </button>
                    )}
                    <button className="btn-secondary btn-sm" style={{ padding: '5px 10px' }} onClick={() => launchGame(game.id, rel.id)} title="以此版本启动">
                      <Icons.Play size={11} fill="currentColor" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Card 2: 云存档 */}
        <div className="detail-card">
          <div className="detail-card-head">
            <span className="detail-card-label">云存档</span>
            {backendOnline && activeRel && (
              <label data-nav-item="true" tabIndex={0} className="btn-ghost btn-sm" style={{ cursor: 'pointer' }}>
                <Icons.Upload size={12} />
                <span>上传存档</span>
                <input
                  type="file"
                  style={{ display: 'none' }}
                  onChange={(e) => handleUploadLocalSaveFile(e.target.files?.[0])}
                />
              </label>
            )}
          </div>

          {saveInfo && saveInfo.has_archive ? (
            <div className="release-row">
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Icons.Cloud size={13} />
                  <span>云端存档 v{saveInfo.meta?.version ?? 1}</span>
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                  设备 {saveInfo.meta?.last_device_id || '—'} · {saveInfo.meta?.updated_at || '—'}
                </div>
              </div>
              <button className="btn-secondary btn-sm" onClick={handleDownloadSave}>
                <Icons.Download size={12} />
                <span>下载</span>
              </button>
            </div>
          ) : (
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.6 }}>
              {backendOnline
                ? '暂未检测到该版本的云存档，可直接上传本地存档或在游玩退出时自动同步。'
                : '离线模式：游玩进度将自动保存在浏览器本地。'}
            </div>
          )}

          {backendOnline && (
            <div style={{ marginTop: 'auto', paddingTop: 4, display: 'flex', gap: 8 }}>
              <button className="btn-ghost btn-sm" onClick={() => scrapeGame(game.id)}>
                <Icons.Zap size={12} />
                <span>更新刮削档案</span>
              </button>
              <button className="btn-ghost btn-sm" onClick={() => openGameMenu(game.id, 'config')}>
                <Icons.Sliders size={12} />
                <span>编辑元数据</span>
              </button>
            </div>
          )}
        </div>

        {/* Card 3: 档案与媒体 */}
        <div className="detail-card">
          <div className="detail-card-head">
            <span className="detail-card-label">档案与媒体</span>
            {game.genre && <span className="pill-badge">{game.genre}</span>}
          </div>

          <div className="meta-facts">
            {game.developer && <span className="meta-fact-chip">开发 {game.developer}</span>}
            {game.publisher && <span className="meta-fact-chip">发行 {game.publisher}</span>}
            {game.players && <span className="meta-fact-chip">{game.players}</span>}
            {game.ratingSs && <span className="meta-fact-chip">SS {game.ratingSs}</span>}
            {game.ratingGf != null && <span className="meta-fact-chip">GF {game.ratingGf}</span>}
          </div>

          <div className="detail-media-thumbs">
            <div className="detail-media-thumb" onClick={() => setVisualMode('3d')} title="封面">
              <img src={coverUrl} alt="封面" />
              <span>封面</span>
            </div>
            <div className="detail-media-thumb" onClick={() => miximageUrl && setVisualMode('miximage')} title="截图 / Miximage">
              <img src={miximageUrl || shotUrl} alt="画面" />
              <span>{miximageUrl ? 'Miximage' : '截图'}</span>
            </div>
            <div
              className="detail-media-thumb"
              onClick={() => (game.media?.manual ? setManualOpen(true) : setCardModalOpen(true))}
              title={game.media?.manual ? '查看说明书' : '3D 卡牌包'}
            >
              <img src={game.media?.fanart || coverUrl} alt="附带资料" />
              <span>{game.media?.manual ? '说明书' : '卡牌包'}</span>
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
        </div>
      </section>

      {manualOpen && (
        <React.Suspense fallback={null}>
          <ManualModal game={game} onClose={() => setManualOpen(false)} />
        </React.Suspense>
      )}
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
