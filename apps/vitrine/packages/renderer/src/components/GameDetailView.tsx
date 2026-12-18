import React, { useEffect, useState } from 'react';
import type { ModelMode } from '@vitrine/core';
import { type SaveResolvePayload, getApiBase, vitrineClient } from '../api/vitrineClient';
import { useVitrine } from '../store/VitrineContext';
import { makeFallbackCover, makeFallbackFanart } from '../utils/coverArt';
import {
  type VitrineNavEventDetail,
  getCurrentNavFocus,
  getTopNavScope,
  setNavFocus,
} from '../utils/spatialNav';
import { CardBundleModal } from './CardBundleModal';
import { ManualModal } from './ManualModal';
import { Showcase3D } from './Showcase3D';
import { SyncBadge } from './SyncBadge';
import { triggerBlobDownload } from '../utils/download';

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
  const miximageUrl = game.media?.miximage;
  const detailFanart =
    game.media?.fanart ||
    game.media?.screenshot ||
    miximageUrl ||
    makeFallbackFanart(game.title, game.platformShort, game.accent);
  const base = getApiBase();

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
      showToast(`✅ 已上传云存档 ${file.name}`);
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
          <button ref={launchBtnRef} data-nav-default="true" className="btn-primary" onClick={() => launchGame(game.id)}>
            ▶ 启动游戏
          </button>
          <button className="btn-secondary" onClick={() => openGameMenu(game.id, 'config')}>
            + 独立设置 / 元数据编辑
          </button>
          {backendOnline && (
            <button className="btn-ghost" onClick={() => scrapeGame(game.id)}>
              ⚡ 刮削更新
            </button>
          )}
          <button className="btn-ghost" onClick={() => setCardModalOpen(true)}>
            🃏 卡牌包导出 / 3D 卡片
          </button>
        </div>
      </div>

      <div className="detail-layout">
        {/* 左栏：带模糊 Fanart 底图的 3D 展台 / Miximage 切换 + 2D 封面 */}
        <div className="detail-card">
          <div className="detail-hero-backdrop" style={{ backgroundImage: `url("${detailFanart}")` }} />
          {miximageUrl && (
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                className={`nav-tab ${visualMode === '3d' ? 'is-active' : ''}`}
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => setVisualMode('3d')}
              >
                🧊 3D 盒卡展台
              </button>
              <button
                className={`nav-tab ${visualMode === 'miximage' ? 'is-active' : ''}`}
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => setVisualMode('miximage')}
              >
                🖼 Miximage 合成图
              </button>
            </div>
          )}

          {visualMode === 'miximage' && miximageUrl ? (
            <img
              src={miximageUrl}
              alt={`${game.title} Miximage`}
              style={{ width: '100%', height: 320, objectFit: 'contain', borderRadius: 12, background: 'rgba(9,13,22,0.72)' }}
            />
          ) : (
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
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '96px 1fr', gap: 12, alignItems: 'center' }}>
            <img
              src={coverUrl}
              alt={game.title}
              style={{ width: '100%', display: 'block', objectFit: 'cover', borderRadius: 8, border: '1px solid var(--border)' }}
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>启动页队列与浏览器缓存</div>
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
              {backendOnline && game.syncState !== 'synced' && (
                <button
                  className="btn-primary btn-sm"
                  onClick={() => pullGamesToLocal({ gameKeys: [game.id] })}
                >
                  📥 缓存 ROM 到浏览器本地
                </button>
              )}
              {game.syncState === 'synced' && (
                <button
                  className="btn-danger btn-sm"
                  onClick={() => removeLocalCopy(game.id)}
                >
                  🧹 释放浏览器本地缓存
                </button>
              )}
            </div>
          </div>
        </div>

        {/* 右栏：带模糊背景的档案 + 多版本 + 云存档 + 说明书 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="detail-card">
            <div className="detail-hero-backdrop" style={{ backgroundImage: `url("${detailFanart}")` }} />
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
              {(game.ratingSs || game.ratingGf) && (
                <div className="cfg-row" style={{ gridColumn: '1 / -1' }}>
                  <span style={{ color: 'var(--text-muted)' }}>双源评分</span>
                  <strong>
                    {game.ratingSs ? `ScreenScraper: ${game.ratingSs}` : ''}
                    {game.ratingSs && game.ratingGf ? ' · ' : ''}
                    {game.ratingGf ? `GameFAQs: ${game.ratingGf}` : ''}
                  </strong>
                </div>
              )}
            </div>
            <p style={{ fontSize: 13.5, lineHeight: 1.65, color: '#cbd5e1' }}>
              {game.synopsis || '暂无剧情简介，可点击右上角「+ 独立设置 / 元数据编辑」补充或「⚡ 刮削更新」获取。'}
            </p>
          </div>

          <div className="detail-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ fontSize: 15 }}>多版本与下载 ({game.releases.length})</h3>
              <button className="btn-ghost btn-sm" onClick={() => openVersionModal(game.id, false)}>
                ⋯ 切换默认版本
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {game.releases.map((rel) => {
                const isDef = activeRel?.id === rel.id;
                const canDownload = backendOnline;
                return (
                  <div key={rel.id} className={`release-row ${isDef ? 'is-selected' : ''}`}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 13 }}>
                        {rel.region} · {rel.filename} {rel.isLocal ? '· ✅ 已缓存' : ''}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)', wordBreak: 'break-all' }}>
                        {rel.libraryName} ·{' '}
                        {rel.sizeBytes > 1024 * 1024
                          ? `${(rel.sizeBytes / (1024 * 1024)).toFixed(1)} MB`
                          : `${Math.round(rel.sizeBytes / 1024)} KB`}
                        {rel.crc32 ? ` · CRC32: ${rel.crc32}` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                      {isDef && <span className="pill-badge synced">默认</span>}
                      {canDownload && (
                        <button className="btn-secondary btn-sm" onClick={() => handleDownloadRom(rel)}>
                          ⬇ 下载
                        </button>
                      )}
                      <button className="btn-primary btn-sm" onClick={() => launchGame(game.id, rel.id)}>
                        ▶ 启动
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 云存档与说明书 */}
          <div className="detail-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <h3 style={{ fontSize: 15 }}>云存档与说明书</h3>
              {backendOnline && activeRel && (
                <label data-nav-item="true" tabIndex={0} className="btn-ghost btn-sm" style={{ cursor: 'pointer' }}>
                  ☁ 上传本地存档 (.srm/.sav)
                  <input
                    type="file"
                    style={{ display: 'none' }}
                    onChange={(e) => handleUploadLocalSaveFile(e.target.files?.[0])}
                  />
                </label>
              )}
            </div>

            {saveInfo && saveInfo.has_archive ? (
              <div className="cfg-row">
                <div>
                  <strong>服务端云存档 v{saveInfo.meta?.version ?? 1}</strong>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    设备: {saveInfo.meta?.last_device_id || '—'} · 归属当前账户 · 更新于 {saveInfo.meta?.updated_at || '—'}
                  </div>
                </div>
                <button
                  className="btn-secondary btn-sm"
                  onClick={handleDownloadSave}
                >
                  ⬇ 下载存档包
                </button>
              </div>
            ) : (
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                {backendOnline ? '服务端暂未检测到该版本的云存档，可直接上传本地存档或在游玩时同步。' : '离线模式：支持浏览器本地即时存档。'}
              </div>
            )}

            {(game.media?.manual || (game.documents && game.documents.length > 0)) && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                {game.media?.manual && (
                  <button className="btn-secondary btn-sm" onClick={() => setManualOpen(true)}>
                    📘 在线翻阅 PDF 说明书 (pdf.js)
                  </button>
                )}
                {game.documents?.map((doc, idx) => (
                  <a
                    key={`${doc.name}-${idx}`}
                    className="btn-ghost btn-sm"
                    style={{ textDecoration: 'none' }}
                    href={doc.url ? `${base}${doc.url}` : '#'}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    📄 {doc.name}
                  </a>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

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
