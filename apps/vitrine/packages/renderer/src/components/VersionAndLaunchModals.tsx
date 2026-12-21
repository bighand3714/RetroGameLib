import React, { useEffect, useRef, useState } from 'react';
import { getApiToken, vitrineClient } from '../api/vitrineClient';
import { triggerBlobDownload } from '../utils/download';
import { useVitrine } from '../store/VitrineContext';
import { focusFirstInScope } from '../utils/spatialNav';
import { Icons } from './Icons';
import { RETRO_WASM_CORES } from '../utils/retroWasmCores';

// 两个播放器都只在真正启动 Web 模拟器时才需要：fflate / jsnes / Nostalgist 不进入首屏。
const WebNesPlayer = React.lazy(() =>
  import('./WebNesPlayer').then((m) => ({ default: m.WebNesPlayer }))
);
const WebRetroPlayer = React.lazy(() =>
  import('./WebRetroPlayer').then((m) => ({ default: m.WebRetroPlayer }))
);
const playerLoadingFallback = (
  <div style={{ position: 'fixed', inset: 0, background: '#000' }} />
);

export const VersionModal: React.FC = () => {
  const { games, versionModal, closeVersionModal, getGameConfig, selectGameRelease } = useVitrine();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!versionModal) return;
    const raf = requestAnimationFrame(() => {
      if (panelRef.current) focusFirstInScope(panelRef.current);
    });
    return () => cancelAnimationFrame(raf);
  }, [versionModal]);

  if (!versionModal) return null;

  const game = games.find((g) => g.id === versionModal.gameId);
  if (!game) return null;
  const cfg = getGameConfig(game.id);

  return (
    <div className="modal-backdrop" data-nav-scope="version" onClick={closeVersionModal}>
      <div ref={panelRef} className="modal-panel" style={{ maxWidth: 540 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="modal-head-kicker">
              {versionModal.launchAfterPick ? '首次启动版本选择' : '多版本切换'}
            </div>
            <h3>{game.title}</h3>
          </div>
          <button className="btn-ghost btn-sm" onClick={closeVersionModal} aria-label="关闭">
            <Icons.Close size={14} />
          </button>
        </div>

        <div className="modal-body">
          <p style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
            {versionModal.launchAfterPick
              ? '检测到多版本，首次启动请先选定一个默认版本（后续再次启动将直接运行，也可通过 ⋯ 或 + 随时切换）：'
              : '选择该游戏的默认运行版本：'}
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {game.releases.map((r) => {
              const active = r.id === cfg.selectedReleaseId;
              return (
                <button
                  key={r.id}
                  data-nav-default={active ? 'true' : undefined}
                  className={`release-row ${active ? 'is-selected' : ''}`}
                  style={{ cursor: 'pointer', color: 'var(--text)', textAlign: 'left' }}
                  onClick={() => selectGameRelease(game.id, r.id, versionModal.launchAfterPick)}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>{r.label}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      {r.libraryName} ({r.isLocal ? '已缓存' : '服务端'})
                    </div>
                  </div>
                  {active && <span className="pill-badge synced">当前默认</span>}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

export const LaunchOverlay: React.FC = () => {
  const {
    backendOnline,
    launchOverlay,
    closeLaunchOverlay,
    finishWebPlaySession,
    markReleaseCached,
    openGameDetail,
    showToast,
  } = useVitrine();
  const [companionMsg, setCompanionMsg] = useState('');
  const panelRef = useRef<HTMLDivElement>(null);

  const isOverlayDialog =
    Boolean(launchOverlay?.open) &&
    !(
      launchOverlay?.game &&
      (launchOverlay.prep?.mode === 'web_fc_wasm' ||
        ((launchOverlay.prep?.mode as string) === 'web_retro_wasm' &&
          RETRO_WASM_CORES[launchOverlay.game.platformId]))
    );

  useEffect(() => {
    if (!isOverlayDialog) return;
    const raf = requestAnimationFrame(() => {
      if (panelRef.current) focusFirstInScope(panelRef.current);
    });
    return () => cancelAnimationFrame(raf);
  }, [isOverlayDialog]);

  if (!launchOverlay || !launchOverlay.open) return null;

  const { game, app, prep, releaseId, bundledRomBytes, bundledRomFilename } = launchOverlay;
  const activeRelease = game
    ? game.releases.find((r) => r.id === releaseId) || game.releases[0]
    : undefined;

  if (game && prep?.mode === 'web_fc_wasm') {
    return (
      <React.Suspense fallback={playerLoadingFallback}>
        <WebNesPlayer
          game={game}
          release={activeRelease}
          backendOnline={backendOnline}
          initialRomBytes={bundledRomBytes}
          initialRomFilename={bundledRomFilename}
          onCached={markReleaseCached}
          onExit={(playedSeconds) => finishWebPlaySession(game.id, playedSeconds)}
        />
      </React.Suspense>
    );
  }

  if (game && (prep?.mode as string) === 'web_retro_wasm' && RETRO_WASM_CORES[game.platformId]) {
    return (
      <React.Suspense fallback={playerLoadingFallback}>
        <WebRetroPlayer
          game={game}
          release={activeRelease}
          backendOnline={backendOnline}
          initialRomBytes={bundledRomBytes}
          initialRomFilename={bundledRomFilename}
          onCached={markReleaseCached}
          onExit={(playedSeconds) => finishWebPlaySession(game.id, playedSeconds)}
        />
      </React.Suspense>
    );
  }

  const downloadUrl =
    backendOnline && activeRelease
      ? vitrineClient.getRomDownloadUrl(activeRelease.id, Boolean(activeRelease.companionFiles?.length))
      : '';

  const handleDownloadRom = async () => {
    if (!game || !activeRelease) return;
    const archive = Boolean(activeRelease.companionFiles?.length);
    try {
      const blob = await vitrineClient.downloadRomArchive(activeRelease.id, archive);
      const baseName = activeRelease.filename || activeRelease.label || activeRelease.id;
      triggerBlobDownload(blob, archive ? `${baseName.replace(/\.[^.]+$/, '')}.zip` : baseName);
    } catch (err: unknown) {
      showToast(`下载 ROM 失败: ${(err as Error).message}`);
    }
  };

  const handleTryCompanion = async () => {
    if (!game) return;
    setCompanionMsg('正在探测本机伴侣服务 http://127.0.0.1:8781 ...');
    try {
      const resp = await fetch('http://127.0.0.1:8781/launch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platformId: game.platformId,
          workKey: game.id,
          releaseId: activeRelease?.id || '',
          downloadUrl,
          authToken: getApiToken(),
        }),
      });
      if (resp.ok) {
        setCompanionMsg('✅ 已交由本机伴侣拉起本地模拟器');
        return;
      }
    } catch {
      // fallback to custom URI scheme
    }
    const uri = `vitrine://launch?platform=${encodeURIComponent(game.platformId)}&work=${encodeURIComponent(game.id)}&release=${encodeURIComponent(activeRelease?.id || '')}`;
    window.location.href = uri;
    setCompanionMsg(`未检测到本地伴侣 HTTP (8781)，已尝试拉起协议 ${uri}`);
    showToast('已触发 vitrine:// 协议唤起');
  };

  return (
    <div className="modal-backdrop" data-nav-scope="launch" onClick={closeLaunchOverlay}>
      <div ref={panelRef} className="modal-panel" style={{ maxWidth: 580 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="modal-head-kicker">
              {app ? '应用启动' : '本地模拟器 / ROM 下载'}
            </div>
            <h3>{app ? app.name : `${game?.title} (${game?.platformShort})`}</h3>
          </div>
          <button className="btn-ghost btn-sm" onClick={closeLaunchOverlay} aria-label="关闭">
            <Icons.Close size={14} />
          </button>
        </div>

        <div className="modal-body">
          {app ? (
            <>
              <p style={{ fontSize: 13 }}>
                目标应用：<strong>{app.name}</strong>
              </p>
              <code style={{ fontSize: 12, padding: 8, background: 'rgba(0,0,0,0.4)', borderRadius: 8 }}>
                {app.launchUrl || app.packageName}
              </code>
              <p style={{ fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.55 }}>
                浏览器无法直接拉起本地 .exe 或 Android Package。你可以在应用磁贴配置 <code>https://</code> 网页或 <code>kodi://</code> 等 URL Scheme。
              </p>
            </>
          ) : (
            <>
              <div className="cfg-row">
                <span style={{ color: 'var(--text-muted)' }}>当前平台</span>
                <strong>{game?.platformName} ({game?.platformShort})</strong>
              </div>
              <div className="cfg-row">
                <span style={{ color: 'var(--text-muted)' }}>选中版本</span>
                <code style={{ fontSize: 11.5, wordBreak: 'break-all' }}>
                  {activeRelease?.filename || prep?.launchPath || '—'}
                </code>
              </div>
              <div className="info-banner-muted">
                {prep?.note || '该机种需交由本地模拟器或伴侣服务运行，你也可以直接下载 ROM 文件。'}
              </div>
              {companionMsg && <div style={{ fontSize: 12, color: 'var(--text)' }}>{companionMsg}</div>}
            </>
          )}
        </div>

        <div className="modal-foot">
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {game && (
              <button className="btn-secondary btn-sm" onClick={handleTryCompanion}>
                <Icons.Link size={13} />
                <span>伴侣启动</span>
              </button>
            )}
            {downloadUrl && (
              <button className="btn-secondary btn-sm" onClick={handleDownloadRom}>
                <Icons.Download size={13} />
                <span>下载 ROM ({activeRelease?.companionFiles?.length ? 'ZIP' : '原文件'})</span>
              </button>
            )}
            {game && (
              <button
                className="btn-ghost btn-sm"
                onClick={() => {
                  closeLaunchOverlay();
                  openGameDetail(game.id);
                }}
              >
                <Icons.BookOpen size={13} />
                <span>详情页</span>
              </button>
            )}
          </div>
          <button data-nav-default="true" className="btn-primary" onClick={closeLaunchOverlay}>
            返回展柜
          </button>
        </div>
      </div>
    </div>
  );
};

export const TaskTray: React.FC = () => {
  const { jobs } = useVitrine();
  const active = jobs.filter((j) => j.state === 'queued' || j.state === 'running');
  if (active.length === 0) return null;

  return (
    <div className="task-tray">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5 }}>
        <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Icons.Zap size={13} />
          <span>后台任务 ({active.length})</span>
        </strong>
        <span style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>进行中</span>
      </div>
      {active.map((job) => {
        const pct = job.total > 0 ? Math.min(100, Math.round((job.completed / job.total) * 100)) : 15;
        return (
          <div key={job.jobId} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{job.title}</span>
              <span>{pct}%</span>
            </div>
            <div className="progress-bar">
              <i style={{ width: `${pct}%` }} />
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {job.currentFile || job.message}
            </div>
          </div>
        );
      })}
    </div>
  );
};
