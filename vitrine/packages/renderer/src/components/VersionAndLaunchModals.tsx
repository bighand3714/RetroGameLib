import React from 'react';
import { useVitrine } from '../store/VitrineContext';

export const VersionModal: React.FC = () => {
  const { games, versionModal, closeVersionModal, getGameConfig, selectGameRelease } = useVitrine();
  if (!versionModal) return null;

  const game = games.find((g) => g.id === versionModal.gameId);
  if (!game) return null;
  const cfg = getGameConfig(game.id);

  return (
    <div className="modal-backdrop" onClick={closeVersionModal}>
      <div className="modal-panel" style={{ maxWidth: 540 }} onClick={(e) => e.stopPropagation()}>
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
                  className={`release-row ${active ? 'is-selected' : ''}`}
                  style={{ cursor: 'pointer', color: 'var(--text)', textAlign: 'left' }}
                  onClick={() => selectGameRelease(game.id, r.id, versionModal.launchAfterPick)}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>{r.label}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      {r.libraryName} ({r.isLocal ? '本地' : 'NAS'})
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
  const { launchOverlay, closeLaunchOverlay, launchGame, pullGamesToLocal } = useVitrine();
  if (!launchOverlay || !launchOverlay.open) return null;

  const { game, app, prep, releaseId } = launchOverlay;

  return (
    <div className="modal-backdrop">
      <div className="modal-panel" style={{ maxWidth: 560 }}>
        <div className="modal-head">
          <div>
            <div style={{ fontSize: 11.5, color: 'var(--accent)', fontWeight: 700 }}>
              {app ? '应用拉起' : prep?.requiresConfirm ? 'NAS 大镜像启动确认' : 'ES-DE 前后台挂起状态'}
            </div>
            <h3>{app ? app.name : game?.title}</h3>
          </div>
        </div>

        <div className="modal-body">
          {app ? (
            <>
              <p style={{ fontSize: 13 }}>
                正在打开应用：<strong>{app.name}</strong>
              </p>
              <code style={{ fontSize: 12, padding: 8, background: 'rgba(0,0,0,0.4)', borderRadius: 8 }}>
                {app.packageName}
              </code>
              <p style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                Android 端拉起本地 Intent / Windows 端执行路径（当前演示模拟返回）。
              </p>
            </>
          ) : prep?.requiresConfirm && game ? (
            <>
              <p style={{ fontSize: 13.5 }}>{prep.note}</p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                <button
                  className="btn-primary"
                  onClick={() => launchGame(game.id, releaseId, true)}
                >
                  确认临时缓存并立即启动
                </button>
                <button
                  className="btn-secondary"
                  onClick={() => {
                    closeLaunchOverlay();
                    pullGamesToLocal({ gameKeys: [game.id] });
                  }}
                >
                  📥 转为拉取到本地永久收藏
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="cfg-row">
                <span style={{ color: 'var(--text-muted)' }}>启动模式</span>
                <strong>{prep?.mode || 'local_direct'}</strong>
              </div>
              <div className="cfg-row">
                <span style={{ color: 'var(--text-muted)' }}>目标路径</span>
                <code style={{ fontSize: 11.5, wordBreak: 'break-all' }}>{prep?.launchPath || '—'}</code>
              </div>
              <p style={{ fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.55 }}>
                {prep?.note || '前端已进入 ES-DE 式挂起（停止背景视频与 3D 渲染、静音）；模拟器映射目前标记为【暂搁置】。点击下方按钮模拟退出游戏返回并更新游玩队列。'}
              </p>
            </>
          )}
        </div>

        <div className="modal-foot">
          <div />
          <button className="btn-primary" onClick={closeLaunchOverlay}>
            {prep?.requiresConfirm ? '取消' : '返回 VITRINE 前端'}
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
