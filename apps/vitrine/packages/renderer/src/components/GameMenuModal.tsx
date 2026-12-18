import React, { useEffect, useRef, useState } from 'react';
import type { BackgroundMetaTier, ModelMode } from '@vitrine/core';
import { useVitrine } from '../store/VitrineContext';
import { sound } from '../utils/audioEngine';
import { type VitrineNavEventDetail, focusFirstInScope } from '../utils/spatialNav';
import { Icons } from './Icons';
import { SyncBadge } from './SyncBadge';
import { RETRO_WASM_CORES } from './WebRetroPlayer';

export const GameMenuModal: React.FC = () => {
  const {
    backendOnline,
    games,
    gameMenu,
    closeGameMenu,
    getGameConfig,
    getMergedGameDisplay,
    updateGameConfig,
    clearGameOverride,
    launchGame,
    openGameDetail,
    pullGamesToLocal,
    removeLocalCopy,
    scrapeGame,
    saveServerMetadata,
    route,
    launcherVideoStatus,
    setLauncherVideoStatus,
    triggerLauncherVideoPlay,
    confirmAction,
  } = useVitrine();
  const panelRef = useRef<HTMLDivElement>(null);

  const gameRaw = gameMenu ? games.find((g) => g.id === gameMenu.gameId) : undefined;
  const game = gameRaw ? getMergedGameDisplay(gameRaw) : undefined;

  const [tab, setTab] = useState<'menu' | 'config'>('menu');
  const [releaseId, setReleaseId] = useState('');
  const [metaTier, setMetaTier] = useState<string>('');
  const [modelMode, setModelMode] = useState<string>('');
  const [showTextOv, setShowTextOv] = useState<string>('');
  const [titleInput, setTitleInput] = useState('');
  const [devInput, setDevInput] = useState('');
  const [dateInput, setDateInput] = useState('');
  const [genreInput, setGenreInput] = useState('');
  const [synInput, setSynInput] = useState('');
  const [syncToServer, setSyncToServer] = useState(true);

  useEffect(() => {
    if (!gameMenu || !gameRaw) return;
    setTab(gameMenu.tab || 'menu');
    const cfg = getGameConfig(gameRaw.id);
    const ov = cfg.overrides || {};
    setReleaseId(cfg.selectedReleaseId || gameRaw.releases[0]?.id || '');
    setMetaTier(ov.metaTier || '');
    setModelMode(ov.modelMode || '');
    setShowTextOv(typeof ov.showText === 'boolean' ? String(ov.showText) : '');
    setTitleInput(ov.title || gameRaw.title);
    setDevInput(ov.developer || gameRaw.developer);
    setDateInput(ov.releaseDate || gameRaw.releaseDate);
    setGenreInput(ov.genre || gameRaw.genre);
    setSynInput(ov.synopsis || gameRaw.synopsis);
  }, [gameMenu, gameRaw, getGameConfig]);

  useEffect(() => {
    if (!gameMenu) return;
    const raf = requestAnimationFrame(() => {
      if (panelRef.current) focusFirstInScope(panelRef.current);
    });
    const onNav = (ev: Event) => {
      const detail = (ev as CustomEvent<VitrineNavEventDetail>).detail;
      if (!detail) return;
      if (detail.kind === 'shoulder' && (detail.shoulder === 'l1' || detail.shoulder === 'r1')) {
        ev.preventDefault();
        sound.playSelect();
        setTab((t) => (t === 'menu' ? 'config' : 'menu'));
      }
    };
    window.addEventListener('vitrine:nav', onNav);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('vitrine:nav', onNav);
    };
  }, [gameMenu]);

  if (!gameMenu || !gameRaw || !game) return null;

  const cfg = getGameConfig(game.id);
  const locked = Boolean(cfg.configLocked);

  const handleToggleLauncher = async () => {
    if (cfg.inLauncher) {
      const ok = await confirmAction(
        `确认将「${game.title}」从启动页清除吗？（不会删除游戏库记录）`,
        '移出启动页'
      );
      if (!ok) return;
      updateGameConfig(game.id, { inLauncher: false });
    } else {
      updateGameConfig(game.id, {
        inLauncher: true,
        lastTouchAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      });
    }
    closeGameMenu();
  };

  const handleSaveConfig = async () => {
    if (!locked) {
      const nextOv = {
        ...(metaTier ? { metaTier: metaTier as BackgroundMetaTier } : {}),
        ...(modelMode ? { modelMode: modelMode as ModelMode } : {}),
        ...(showTextOv === 'true' ? { showText: true } : showTextOv === 'false' ? { showText: false } : {}),
        ...(titleInput.trim() && titleInput.trim() !== gameRaw.title ? { title: titleInput.trim() } : {}),
        ...(devInput.trim() && devInput.trim() !== gameRaw.developer ? { developer: devInput.trim() } : {}),
        ...(dateInput.trim() && dateInput.trim() !== gameRaw.releaseDate ? { releaseDate: dateInput.trim() } : {}),
        ...(genreInput.trim() && genreInput.trim() !== gameRaw.genre ? { genre: genreInput.trim() } : {}),
        ...(synInput.trim() && synInput.trim() !== gameRaw.synopsis ? { synopsis: synInput.trim() } : {}),
      };
      updateGameConfig(game.id, {
        selectedReleaseId: releaseId,
        firstLaunchChosen: Boolean(releaseId),
        overrides: nextOv,
      });
      if (backendOnline && syncToServer && gameRaw.ssGameId) {
        await saveServerMetadata(game.id, {
          title_zh: titleInput.trim(),
          developer: devInput.trim(),
          release_date: dateInput.trim(),
          genres: genreInput
            .split('/')
            .map((x) => x.trim())
            .filter(Boolean),
          synopsis: synInput.trim(),
        });
      }
    }
    closeGameMenu();
  };

  return (
    <div className="modal-backdrop" data-nav-scope="game-menu" onClick={closeGameMenu}>
      <div ref={panelRef} className="modal-panel" style={{ maxWidth: 760 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="modal-head-kicker">
              {game.platformShort} · 快捷操作与独立配置
            </div>
            <h3 style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 }}>
              <span>{game.title}</span>
              <SyncBadge state={game.syncState} compact />
              {locked && (
                <span className="pill-badge">
                  <Icons.Lock size={11} />
                  <span>已锁定</span>
                </span>
              )}
            </h3>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              className={`nav-tab ${tab === 'menu' ? 'is-active' : ''}`}
              style={{ padding: '5px 10px', fontSize: 12.5 }}
              onClick={() => setTab('menu')}
            >
              快捷操作
            </button>
            <button
              className={`nav-tab ${tab === 'config' ? 'is-active' : ''}`}
              style={{ padding: '5px 10px', fontSize: 12.5 }}
              onClick={() => setTab('config')}
            >
              独立设置
            </button>
            <button className="btn-ghost btn-sm" onClick={closeGameMenu} aria-label="关闭">
              <Icons.Close size={14} />
            </button>
          </div>
        </div>

        {tab === 'menu' ? (
          <div className="modal-body">
            <div className="form-grid-2">
              <button
                className="btn-primary"
                onClick={() => {
                  closeGameMenu();
                  launchGame(game.id);
                }}
              >
                <Icons.Play size={14} fill="currentColor" />
                <span>直接启动游戏</span>
              </button>
              <button
                className="btn-secondary"
                onClick={() => {
                  closeGameMenu();
                  openGameDetail(game.id);
                }}
              >
                <Icons.BookOpen size={14} />
                <span>打开游戏详情页</span>
              </button>
              {game.media?.video && route === 'launcher' && (
                <button
                  className="btn-secondary"
                  onClick={() => {
                    if (launcherVideoStatus === 'playing') {
                      setLauncherVideoStatus('idle');
                    } else {
                      triggerLauncherVideoPlay();
                    }
                    closeGameMenu();
                  }}
                >
                  {launcherVideoStatus === 'playing' ? <Icons.Pause size={14} /> : <Icons.Film size={14} />}
                  <span>
                    {launcherVideoStatus === 'playing'
                      ? '停止背景演示'
                      : launcherVideoStatus === 'paused_tail'
                        ? '重播背景演示'
                        : '播放背景演示'}
                  </span>
                </button>
              )}
              <button className={cfg.inLauncher ? 'btn-danger' : 'btn-secondary'} onClick={handleToggleLauncher}>
                {cfg.inLauncher ? <Icons.Trash size={14} /> : <Icons.Plus size={14} />}
                <span>{cfg.inLauncher ? '从启动页移除' : '添加到启动页'}</span>
              </button>
              <button className="btn-secondary" onClick={() => setTab('config')}>
                <Icons.Sliders size={14} />
                <span>独立参数与元数据</span>
              </button>
              {game.hasNas && !game.hasLocal && (
                <button
                  className="btn-secondary"
                  onClick={() => {
                    closeGameMenu();
                    pullGamesToLocal({ gameKeys: [game.id] });
                  }}
                >
                  <Icons.Download size={14} />
                  <span>缓存到本地</span>
                </button>
              )}
              {game.syncState === 'synced' && (
                <button
                  className="btn-danger"
                  onClick={async () => {
                    const ok = await confirmAction(
                      '确认只删除本地 ROM 副本以释放空间？（服务端源仍保留）',
                      '释放本地缓存'
                    );
                    if (ok) {
                      closeGameMenu();
                      removeLocalCopy(game.id);
                    }
                  }}
                >
                  <Icons.Trash size={14} />
                  <span>释放本地缓存</span>
                </button>
              )}
              <button
                className="btn-ghost"
                onClick={() => {
                  closeGameMenu();
                  scrapeGame(game.id);
                }}
              >
                <Icons.Zap size={14} />
                <span>刮削更新档案</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="modal-body vitrine-scroll">
              <div className="cfg-row">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                  <Icons.Lock size={14} />
                  <span>独立配置锁定（防误改与防清空）</span>
                </span>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={locked}
                    onChange={(e) => updateGameConfig(game.id, { configLocked: e.target.checked })}
                  />
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{locked ? '已锁定' : '未锁定'}</span>
                </label>
              </div>

              <div className="form-grid-2">
                <label>
                  默认运行版本 (Release)
                  <select
                    className="select-field"
                    disabled={locked}
                    value={releaseId}
                    onChange={(e) => setReleaseId(e.target.value)}
                  >
                    {game.releases.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label>
                  背景元数据档位（三级继承）
                  <select
                    className="select-field"
                    disabled={locked}
                    value={metaTier}
                    onChange={(e) => setMetaTier(e.target.value)}
                  >
                    <option value="">继承上级默认</option>
                    <option value="1">1 · 仅背景图</option>
                    <option value="2">2 · 背景图 + 3D 盒卡</option>
                    <option value="3">3 · 背景图 + 3D 盒卡 + 视频演示</option>
                  </select>
                </label>

                <label>
                  3D 模型形态
                  <select
                    className="select-field"
                    disabled={locked}
                    value={modelMode}
                    onChange={(e) => setModelMode(e.target.value)}
                  >
                    <option value="">继承平台默认</option>
                    <option value="box">3D 盒装</option>
                    <option value="cart">3D 卡带</option>
                    <option value="vc">VC 主机/电视/掌机展台</option>
                  </select>
                </label>

                <label>
                  文字信息显隐
                  <select
                    className="select-field"
                    disabled={locked}
                    value={showTextOv}
                    onChange={(e) => setShowTextOv(e.target.value)}
                  >
                    <option value="">继承全局设置</option>
                    <option value="true">显示文字信息</option>
                    <option value="false">隐藏文字信息</option>
                  </select>
                </label>
              </div>

              <div className="cfg-row">
                <span>模拟器核心 / 启动方式</span>
                <span className="pill-badge">
                  {game.platformId === 'famicom'
                    ? 'FC 内置 jsnes 网页直玩'
                    : RETRO_WASM_CORES[game.platformId]
                      ? `${RETRO_WASM_CORES[game.platformId].label} (Wasm)`
                      : '本地伴侣 / ROM 下载'}
                </span>
              </div>

              {backendOnline && (
                <label className="cfg-row" style={{ fontSize: 12.5, cursor: 'pointer' }}>
                  <span>同时将元数据编辑同步回写到服务端 metadata.json（需已绑定 SS）</span>
                  <input
                    type="checkbox"
                    disabled={locked || !gameRaw.ssGameId}
                    checked={Boolean(syncToServer && gameRaw.ssGameId)}
                    onChange={(e) => setSyncToServer(e.target.checked)}
                  />
                </label>
              )}

              <h4 style={{ fontSize: 13.5, marginTop: 4 }}>元数据编辑（收口至独立设置）</h4>
              <div className="form-grid-2">
                <label>
                  显示标题
                  <input
                    className="input-field"
                    disabled={locked}
                    value={titleInput}
                    onChange={(e) => setTitleInput(e.target.value)}
                  />
                </label>
                <label>
                  开发商
                  <input
                    className="input-field"
                    disabled={locked}
                    value={devInput}
                    onChange={(e) => setDevInput(e.target.value)}
                  />
                </label>
                <label>
                  发售日期
                  <input
                    className="input-field"
                    disabled={locked}
                    value={dateInput}
                    onChange={(e) => setDateInput(e.target.value)}
                  />
                </label>
                <label>
                  游戏类型
                  <input
                    className="input-field"
                    disabled={locked}
                    value={genreInput}
                    onChange={(e) => setGenreInput(e.target.value)}
                  />
                </label>
              </div>

              <label>
                剧情简介
                <textarea
                  className="textarea-field"
                  rows={2}
                  disabled={locked}
                  value={synInput}
                  onChange={(e) => setSynInput(e.target.value)}
                />
              </label>
            </div>

            <div className="modal-foot">
              <button
                className="btn-danger"
                disabled={locked}
                onClick={async () => {
                  const ok = await confirmAction(
                    `确认清空「${game.title}」的独立配置并恢复继承？`,
                    '清空独立配置'
                  );
                  if (ok) {
                    clearGameOverride(game.id);
                    closeGameMenu();
                  }
                }}
              >
                清空本游戏独立配置
              </button>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn-ghost" onClick={closeGameMenu}>
                  取消
                </button>
                <button className="btn-primary" onClick={handleSaveConfig}>
                  保存配置
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
