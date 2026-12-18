import React, { useEffect, useRef, useState } from 'react';
import { getApiToken, vitrineClient } from '../api/vitrineClient';
import { triggerBlobDownload } from '../utils/download';
import { useVitrine } from '../store/VitrineContext';
import { focusFirstInScope } from '../utils/spatialNav';
import { WebNesPlayer } from './WebNesPlayer';
import { RETRO_WASM_CORES, WebRetroPlayer } from './WebRetroPlayer';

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
            <div style={{ fontSize: 11.5, color: 'var(--accent)', fontWeight: 700 }}>
              {versionModal.launchAfterPick ? '首次启动版本选择' : '多版本切换 (⋯)'}
            </div>
            <h3>{game.title}</h3>
          </div>
          <button className="btn-ghost btn-sm" onClick={closeVersionModal}>
            关闭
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
      <WebNesPlayer
        game={game}
        release={activeRelease}
        backendOnline={backendOnline}
        initialRomBytes={bundledRomBytes}
        initialRomFilename={bundledRomFilename}
        onCached={markReleaseCached}
        onExit={(playedSeconds) => finishWebPlaySession(game.id, playedSeconds)}
      />
    );
  }

  if (game && (prep?.mode as string) === 'web_retro_wasm' && RETRO_WASM_CORES[game.platformId]) {
    return (
      <WebRetroPlayer
        game={game}
        release={activeRelease}
        backendOnline={backendOnline}
        initialRomBytes={bundledRomBytes}
        initialRomFilename={bundledRomFilename}
        onCached={markReleaseCached}
        onExit={(playedSeconds) => finishWebPlaySession(game.id, playedSeconds)}
      />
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
            <div style={{ fontSize: 11.5, color: 'var(--accent)', fontWeight: 700 }}>
              {app ? '应用拉起 · 浏览器宿主边界' : '本地模拟器伴侣 / ROM 下载'}
            </div>
            <h3>{app ? app.name : `${game?.title} (${game?.platformShort})`}</h3>
          </div>
          <button className="btn-ghost btn-sm" onClick={closeLaunchOverlay}>
            ✕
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
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 12,
                  border: '1px solid rgba(56, 189, 248, 0.3)',
                  background: 'rgba(56, 189, 248, 0.08)',
                  fontSize: 12.5,
                  color: '#e0f2fe',
                  lineHeight: 1.6,
                }}
              >
                {prep?.note || '该机种暂不支持在纯浏览器内运行，可通过本机伴侣服务（127.0.0.1:8781 / vitrine://）唤起本机模拟器，或直接下载 ROM。'}
              </div>
              {companionMsg && <div style={{ fontSize: 12, color: '#67e8f9' }}>{companionMsg}</div>}
            </>
          )}
        </div>

        <div className="modal-foot">
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {game && (
              <button className="btn-secondary btn-sm" onClick={handleTryCompanion}>
                🔗 伴侣 / vitrine:// 启动
              </button>
            )}
            {downloadUrl && (
              <button className="btn-secondary btn-sm" onClick={handleDownloadRom}>
                ⬇ 下载 ROM ({activeRelease?.companionFiles?.length ? '多文件打包 ZIP' : '原文件'})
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
                📖 打开详情页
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
        <strong>⚡ 后台同步 / 刮削 ({active.length})</strong>
        <span style={{ color: 'var(--accent)' }}>进行中</span>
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
