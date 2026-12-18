import React, { useEffect, useMemo, useState } from 'react';
import type { LibraryGameItem, ModelMode } from '@vitrine/core';
import { useVitrine } from '../store/VitrineContext';
import { makeFallbackCover } from '../utils/coverArt';
import { sound } from '../utils/audioEngine';
import { type VitrineNavEventDetail, getTopNavScope } from '../utils/spatialNav';
import { Icons } from './Icons';
import { SyncBadge } from './SyncBadge';
import {
  AndroidHostConfigSnapshot,
  hasAndroidSecondaryDisplay,
  isAndroidNativeHost,
} from '../utils/dualScreenBridge';

type AuxTab = 'catalog' | 'manual' | 'launch' | 'topology';

interface AuxiliaryScreenProps {
  selectedGame: LibraryGameItem;
  modelMode: ModelMode;
  manualPage: number;
  isStandaloneAux?: boolean;
  onSelectGame: (gameId: string) => void;
  onToggleModelMode: () => void;
  onChangeManualPage: (page: number) => void;
  onTriggerLaunch: (gameId: string, releaseId?: string) => void;
  onExitDual?: () => void;
  onOpenExternalAux?: () => void;
}

/**
 * 安卓双屏 / RP Duo 下屏：4:3 触控目录、原版说明书翻阅台与快速启动台
 */
export const AuxiliaryScreen: React.FC<AuxiliaryScreenProps> = ({
  selectedGame,
  modelMode,
  manualPage,
  isStandaloneAux = false,
  onSelectGame,
  onToggleModelMode,
  onChangeManualPage,
  onTriggerLaunch,
  onExitDual,
  onOpenExternalAux,
}) => {
  const {
    platforms,
    games,
    getGameConfig,
    getMergedGameDisplay,
    pullGamesToLocal,
    openGameMenu,
    selectGameRelease,
    refreshAll,
    showToast,
  } = useVitrine();

  const [auxTab, setAuxTab] = useState<AuxTab>('catalog');
  const [platFilter, setPlatFilter] = useState<string>('all');
  const [searchText, setSearchText] = useState('');
  const [hostCfg, setHostCfg] = useState<AndroidHostConfigSnapshot | null>(() => {
    try {
      const raw = window.VitrineAndroidBridge?.getHostConfig?.();
      return raw ? (JSON.parse(raw) as AndroidHostConfigSnapshot) : null;
    } catch {
      return null;
    }
  });

  const refreshHostCfg = () => {
    try {
      const raw = window.VitrineAndroidBridge?.getHostConfig?.();
      if (raw) setHostCfg(JSON.parse(raw) as AndroidHostConfigSnapshot);
    } catch {
      // ignore
    }
  };

  const filteredGames = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return games
      .filter((g) => platFilter === 'all' || g.platformId === platFilter)
      .filter((g) => {
        if (!q) return true;
        const m = getMergedGameDisplay(g);
        return `${m.title} ${m.titleEn} ${m.platformShort}`.toLowerCase().includes(q);
      });
  }, [games, platFilter, searchText, getMergedGameDisplay]);

  const game = getMergedGameDisplay(selectedGame);
  const cfg = getGameConfig(game.id);
  const activeRelease = game.releases.find((r) => r.id === cfg.selectedReleaseId) || game.releases[0];
  const hasPdfManual = Boolean(game.media?.manual && game.media.manual.toLowerCase().endsWith('.pdf'));

  const switchTab = (next: AuxTab) => {
    sound.playSelect();
    setAuxTab(next);
  };

  useEffect(() => {
    const onNav = (ev: Event) => {
      const detail = (ev as CustomEvent<VitrineNavEventDetail>).detail;
      if (!detail || getTopNavScope()) return;

      if (detail.kind === 'shoulder' && (detail.shoulder === 'l1' || detail.shoulder === 'r1')) {
        ev.preventDefault();
        const order: AuxTab[] = ['catalog', 'manual', 'launch', 'topology'];
        const cur = Math.max(0, order.indexOf(auxTab));
        const delta = detail.shoulder === 'r1' ? 1 : -1;
        sound.playSelect();
        setAuxTab(order[(cur + delta + order.length) % order.length]);
      } else if (detail.kind === 'more') {
        ev.preventDefault();
        onToggleModelMode();
      } else if (detail.kind === 'detail') {
        ev.preventDefault();
        openGameMenu(game.id, 'config');
      }
    };
    window.addEventListener('vitrine:nav', onNav);
    return () => window.removeEventListener('vitrine:nav', onNav);
  }, [auxTab, game.id, onToggleModelMode, openGameMenu]);

  return (
    <div className="ds-aux-root">
      {/* 触控导航条 */}
      <div className="ds-aux-nav">
        <div className="ds-aux-tabs">
          <button
            className={`ds-aux-tab ${auxTab === 'catalog' ? 'is-active' : ''}`}
            onClick={() => switchTab('catalog')}
          >
            触控目录
          </button>
          <button
            className={`ds-aux-tab ${auxTab === 'manual' ? 'is-active' : ''}`}
            onClick={() => switchTab('manual')}
          >
            说明书
          </button>
          <button
            className={`ds-aux-tab ${auxTab === 'launch' ? 'is-active' : ''}`}
            onClick={() => switchTab('launch')}
          >
            选版/启动
          </button>
          <button
            className={`ds-aux-tab ${auxTab === 'topology' ? 'is-active' : ''}`}
            onClick={() => switchTab('topology')}
          >
            双屏控制
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="pill-badge" style={{ fontSize: 10.5 }}>
            {isStandaloneAux ? '独立副屏' : '下屏 · 4:3 触控台'}
          </span>
          <button
            className="btn-primary btn-sm"
            onClick={() => onTriggerLaunch(game.id, activeRelease?.id)}
          >
            <Icons.Play size={12} fill="currentColor" />
            <span>启动</span>
          </button>
        </div>
      </div>

      {/* 下屏主内容区 */}
      <div className="ds-aux-body">
        {/* 1. 触控目录：拇指滑动选游戏，上屏 3D 实时同步 */}
        {auxTab === 'catalog' && (
          <div className="ds-aux-catalog">
            <div className="ds-aux-filterbar">
              <div className="ds-plat-pills">
                <button
                  className={`ds-plat-pill ${platFilter === 'all' ? 'active' : ''}`}
                  onClick={() => setPlatFilter('all')}
                >
                  全部 ({games.length})
                </button>
                {platforms.slice(0, 12).map((p) => (
                  <button
                    key={p.id}
                    className={`ds-plat-pill ${platFilter === p.id ? 'active' : ''}`}
                    onClick={() => setPlatFilter(p.id)}
                  >
                    {p.short} ({p.count})
                  </button>
                ))}
              </div>
              <input
                className="input-field"
                style={{ width: 175, padding: '6px 10px' }}
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="搜游戏名..."
              />
            </div>

            <div className="ds-aux-grid">
              {filteredGames.map((raw) => {
                const g = getMergedGameDisplay(raw);
                const focused = g.id === game.id;
                const cover = g.media?.cover || makeFallbackCover(g.title, g.titleEn, g.platformShort, g.accent);
                return (
                  <button
                    key={g.id}
                    className={`ds-aux-item ${focused ? 'is-focused' : ''}`}
                    onClick={() => {
                      sound.playWoodSlide();
                      onSelectGame(g.id);
                    }}
                  >
                    <img src={cover} alt={g.title} />
                    <div style={{ minWidth: 0, textAlign: 'left', flex: 1 }}>
                      <div style={{ fontWeight: 700, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {g.title}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {g.platformShort} · {g.releases.length} 版本
                      </div>
                    </div>
                    <SyncBadge state={g.syncState} compact />
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 2. 原版说明书双页翻阅台 */}
        {auxTab === 'manual' && (
          <div className="ds-aux-manual">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
              <div>
                <strong style={{ fontSize: 14 }}>{game.title} · 取扱説明書</strong>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)', marginLeft: 10 }}>
                  {hasPdfManual ? '已加载原版扫描 PDF' : `纸质档案预览 · 第 ${manualPage} / 4 页`}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                {hasPdfManual ? (
                  <a
                    href={game.media.manual}
                    target="_blank"
                    rel="noreferrer"
                    className="btn-secondary btn-sm"
                    style={{ textDecoration: 'none' }}
                  >
                    ↗ 独立阅读 PDF
                  </a>
                ) : (
                  <>
                    <button
                      className="btn-secondary btn-sm"
                      disabled={manualPage <= 1}
                      onClick={() => {
                        sound.playPaperFlip();
                        onChangeManualPage(Math.max(1, manualPage - 1));
                      }}
                    >
                      ◀ 上一页
                    </button>
                    <button
                      className="btn-secondary btn-sm"
                      disabled={manualPage >= 4}
                      onClick={() => {
                        sound.playPaperFlip();
                        onChangeManualPage(Math.min(4, manualPage + 1));
                      }}
                    >
                      下一页 ▶
                    </button>
                  </>
                )}
              </div>
            </div>

            {hasPdfManual ? (
              <iframe
                title="Game Manual PDF"
                src={`${game.media.manual}#view=FitH`}
                style={{
                  flex: 1,
                  width: '100%',
                  borderRadius: 10,
                  border: '1px solid var(--border)',
                  background: '#111622',
                }}
              />
            ) : (
              <div className="ds-manual-spread">
                <div className="ds-manual-page">
                  <div className="ds-manual-kicker">PAGE {manualPage * 2 - 1} · 游戏档案与背景</div>
                  <h4>{game.title} ({game.titleEn})</h4>
                  <p>{game.synopsis || '暂无完整文本简介，可通过 ScreenScraper 刮削自动补齐说明书与故事背景。'}</p>
                  <div style={{ marginTop: 'auto', fontSize: 11, color: '#64748b' }}>
                    {game.developer || '—'} / {game.releaseDate || '—'}
                  </div>
                </div>
                <div className="ds-manual-page">
                  <div className="ds-manual-kicker">PAGE {manualPage * 2} · 实机画面与操作指引</div>
                  <img
                    src={
                      game.media?.screenshot ||
                      game.media?.cover ||
                      makeFallbackCover(game.title, game.titleEn, game.platformShort, game.accent)
                    }
                    alt="manual spread"
                    style={{ width: '100%', maxHeight: 130, objectFit: 'contain', borderRadius: 6 }}
                  />
                  <div style={{ fontSize: 12, color: '#334155', lineHeight: 1.5 }}>
                    十字键移动 · A/Enter 启动 · 上屏独占 3D 展示盒装/卡带
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 3. 多版本与上屏 3D 联动控制台 */}
        {auxTab === 'launch' && (
          <div className="ds-aux-launch">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
              <button className="btn-secondary btn-sm" onClick={onToggleModelMode}>
                <Icons.Box size={13} />
                <span>切换上屏 3D 形态（{modelMode === 'box' ? '包装盒' : modelMode === 'cart' ? '实体卡带' : 'VC 展台'}）</span>
              </button>
              <button className="btn-secondary btn-sm" onClick={() => openGameMenu(game.id, 'config')}>
                <Icons.Sliders size={13} />
                <span>独立设置与编辑</span>
              </button>
              {game.hasNas && !game.hasLocal && (
                <button className="btn-primary btn-sm" onClick={() => pullGamesToLocal({ gameKeys: [game.id] })}>
                  <Icons.Download size={13} />
                  <span>缓存到本地</span>
                </button>
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, overflowY: 'auto' }}>
              {game.releases.map((rel) => {
                const isDef = activeRelease?.id === rel.id;
                return (
                  <div key={rel.id} className={`release-row ${isDef ? 'is-selected' : ''}`}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 12.5 }}>{rel.label}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {rel.libraryName} ({rel.isLocal ? '本地' : 'NAS'})
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {!isDef && (
                        <button
                          className="btn-ghost btn-sm"
                          onClick={() => selectGameRelease(game.id, rel.id, false)}
                        >
                          设为默认
                        </button>
                      )}
                      <button
                        className="btn-primary btn-sm"
                        onClick={() => onTriggerLaunch(game.id, rel.id)}
                      >
                        <Icons.Play size={11} fill="currentColor" />
                        <span>启动</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 4. 安卓双屏拓扑与硬件桥接控制 */}
        {auxTab === 'topology' && (
          <div className="ds-aux-topo">
            <div className="cfg-row">
              <div>
                <strong>Android 原生双屏容器检测</strong>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  {isAndroidNativeHost()
                    ? hasAndroidSecondaryDisplay()
                      ? '已检测到物理副屏（RP Duo / Presentation），双 WebView 桥接已就绪'
                      : '运行于 Android WebView 宿主，当前仅检测到单屏'
                    : '当前运行于标准浏览器 / 桌面环境，可使用 F10 虚拟双屏或独立副屏窗口'}
                </div>
              </div>
              <span className={`pill-badge ${isAndroidNativeHost() ? 'synced' : ''}`}>
                {isAndroidNativeHost() ? 'Android Bridge Ready' : 'Web Simulator'}
              </span>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              {!isStandaloneAux && onOpenExternalAux && (
                <button className="btn-primary btn-sm" onClick={onOpenExternalAux}>
                  <Icons.ExternalLink size={13} />
                  <span>独立窗口打开下屏</span>
                </button>
              )}
              {isAndroidNativeHost() && (
                <>
                  <button
                    className="btn-secondary btn-sm"
                    onClick={() => {
                      if (!window.VitrineAndroidBridge?.hasStoragePermission?.()) {
                        window.VitrineAndroidBridge?.requestStoragePermission?.();
                        showToast('请授予本机文件访问权限后再次点扫描');
                        return;
                      }
                      refreshAll(true);
                      refreshHostCfg();
                      showToast('已扫描本机 ROM 与自定义模型目录');
                    }}
                  >
                    <Icons.Refresh size={13} />
                    <span>扫描本机 ROM / 模型</span>
                  </button>
                  <button
                    className="btn-secondary btn-sm"
                    onClick={() => {
                      const next = !(hostCfg?.autoStartOnBoot ?? true);
                      window.VitrineAndroidBridge?.setAutoStartOnBoot?.(next);
                      refreshHostCfg();
                      showToast(next ? '已开启：开机自动启动 VITRINE' : '已关闭开机自启动');
                    }}
                  >
                    <span>开机自启：{hostCfg?.autoStartOnBoot ?? true ? '开启' : '关闭'}</span>
                  </button>
                  <button
                    className="btn-secondary btn-sm"
                    onClick={() => {
                      const next = !(hostCfg?.homeLauncherEnabled ?? false);
                      window.VitrineAndroidBridge?.setHomeLauncherEnabled?.(next);
                      refreshHostCfg();
                      if (next) {
                        window.VitrineAndroidBridge?.openSystemHomeSettings?.();
                      }
                      showToast(next ? '已开启 Home 桌面入口，请在系统设置中设为默认' : '已停用 Home 桌面入口');
                    }}
                  >
                    <span>默认桌面：{hostCfg?.homeLauncherEnabled ? '已启用' : '未启用'}</span>
                  </button>
                  <button
                    className="btn-ghost btn-sm"
                    onClick={() => window.VitrineAndroidBridge?.openServerSettings?.()}
                  >
                    <Icons.Settings size={13} />
                    <span>宿主与服务设置</span>
                  </button>
                </>
              )}
              {onExitDual && (
                <button className="btn-secondary btn-sm" onClick={onExitDual}>
                  退出双屏视图
                </button>
              )}
            </div>

            {isAndroidNativeHost() && (
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                <b>独立离线模式：</b>前端与 3D 引擎已内置于 APK；本机 ROM 默认扫描 <code>/sdcard/ROMs</code>，自定义 3DS/VC <code>.glb</code> 模型可放于 <code>{hostCfg?.localModelsDir || '/storage/emulated/0/VITRINE/models'}</code>（按平台名如 <code>famicom.glb</code> / <code>gb.glb</code>）。
              </div>
            )}

            <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.6 }}>
              <b>跨屏联动协议：</b>支持 <code>BroadcastChannel</code>（同源多窗零延迟）、<code>VitrineAndroidBridge</code>（Android 原生 Presentation 双 WebView），以及服务端 <code>/api/v2/dual-screen/state</code>（支持手机+平板无线副屏联动）。
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
