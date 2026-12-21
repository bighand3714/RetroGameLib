import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { FrontendTheme, IconRadiusTier, ModelMode, QueuePosition } from '@vitrine/core';
import {
  getApiBase,
  getLegacyToken,
  getSavedAdminUrl,
  resolveAdminConsoleUrl,
  setAdminUrl,
  setApiBase,
  setLegacyToken,
  vitrineClient,
} from '../api/vitrineClient';
import { useVitrine, SettingsTab } from '../store/VitrineContext';
import { sound } from '../utils/audioEngine';
import { clearAllCachedRoms, getCacheBackendKind, listCachedRoms } from '../utils/opfsCache';
import { type VitrineNavEventDetail, focusFirstInScope } from '../utils/spatialNav';
import { isAndroidNativeHost } from '../utils/dualScreenBridge';
import { androidHost as nativeHost } from '../utils/androidHost';
import {
  getAndroidZoomPercent,
  isAndroidPrimaryScreen,
  navigateWithFreshViewport,
  setAndroidZoomPercent,
  type AndroidZoomPercent,
} from '../utils/androidScale';
import { CardBundleModal } from './CardBundleModal';
import { Icons } from './Icons';
import { ScreenSelect } from './ScreenSelect';

export const SettingsModal: React.FC = () => {
  const {
    dualActive,
    dualRole,
    settingsModal,
    openSettings,
    closeSettings,
    libraries,
    platforms,
    games,
    frontendState,
    ssSource,
    backendOnline,
    backendError,
    showToast,
    setQueuePos,
    updateGlobalSettings,
    updatePlatformDefault,
    updateGameConfig,
    clearGameOverride,
    clearUnlockedConfigs,
    clearLauncherByRule,
    exportFrontendStateJson,
    importFrontendStateJson,
    openGameMenu,
    refreshAll,
    launchCardBundleRom,
    confirmAction,
  } = useVitrine();
  const panelRef = useRef<HTMLDivElement>(null);

  // 远端 API Base、管理台地址与鉴权 Token（对接 apps/server:8780 / UU远程端口映射）
  const [apiBaseInput, setApiBaseInput] = useState(() => getApiBase());
  const [adminUrlInput, setAdminUrlInput] = useState(() => getSavedAdminUrl());
  const [apiTokenInput, setApiTokenInput] = useState(() => getLegacyToken());
  const [probeMsg, setProbeMsg] = useState('');
  const [ssStatusMsg, setSsStatusMsg] = useState('');
  const [cardImportOpen, setCardImportOpen] = useState(false);
  const androidHost = isAndroidNativeHost();
  const showAndroidScale = androidHost && isAndroidPrimaryScreen();
  const [androidZoomPercent, setAndroidZoomPercentState] = useState<AndroidZoomPercent>(() =>
    getAndroidZoomPercent()
  );

  const cachedList = listCachedRoms();
  const cachedTotalBytes = cachedList.reduce((acc, c) => acc + c.sizeBytes, 0);

  const tabs: { id: SettingsTab; label: string; icon: React.ReactNode }[] = [
    { id: 'libraries', label: '连接与存储', icon: <Icons.Globe size={15} /> },
    { id: 'global', label: '界面与布局', icon: <Icons.Sliders size={15} /> },
    { id: 'platforms', label: '平台默认', icon: <Icons.Gamepad size={15} /> },
    { id: 'custom', label: '独立配置', icon: <Icons.Lock size={15} /> },
    { id: 'screenscraper', label: '刮削源', icon: <Icons.Zap size={15} /> },
    { id: 'cleanup', label: '启动页清理', icon: <Icons.Trash size={15} /> },
  ];

  useEffect(() => {
    if (!settingsModal.open || cardImportOpen) return;
    const raf = requestAnimationFrame(() => {
      if (panelRef.current) focusFirstInScope(panelRef.current);
    });
    return () => cancelAnimationFrame(raf);
  }, [settingsModal.open, cardImportOpen]);

  useEffect(() => {
    if (!settingsModal.open || !showAndroidScale) return;
    setAndroidZoomPercentState(getAndroidZoomPercent());
  }, [settingsModal.open, showAndroidScale]);

  useEffect(() => {
    if (!settingsModal.open || cardImportOpen) return;
    const onNav = (ev: Event) => {
      const detail = (ev as CustomEvent<VitrineNavEventDetail>).detail;
      if (!detail) return;
      if (detail.kind === 'shoulder' && (detail.shoulder === 'l1' || detail.shoulder === 'r1')) {
        ev.preventDefault();
        const tabIds: SettingsTab[] = ['libraries', 'global', 'platforms', 'custom', 'screenscraper', 'cleanup'];
        const curIdx = Math.max(0, tabIds.indexOf(settingsModal.tab));
        const delta = detail.shoulder === 'r1' ? 1 : -1;
        sound.playSelect();
        openSettings(tabIds[(curIdx + delta + tabIds.length) % tabIds.length]);
      }
    };
    window.addEventListener('vitrine:nav', onNav);
    return () => window.removeEventListener('vitrine:nav', onNav);
  }, [settingsModal.open, settingsModal.tab, cardImportOpen, openSettings]);

  const handleAndroidZoomChange = (percent: AndroidZoomPercent) => {
    setAndroidZoomPercentState(percent);
    setAndroidZoomPercent(percent);
    // 页面级视口宽度需要重新加载才能生效；副屏会通过 storage 事件跟随。
    window.setTimeout(navigateWithFreshViewport, 80);
  };

  if (!settingsModal.open) return null;

  const isCenter = frontendState.global.queuePos === 'center';
  const customGames = games.filter((g) => {
    const c = frontendState.gameConfigs?.[g.id];
    return c?.hasCustomConfig || c?.configLocked;
  });

  const handleTestConnection = async () => {
    if (!androidHost) {
      setApiBase(apiBaseInput);
      setAdminUrl(adminUrlInput);
      setLegacyToken(apiTokenInput);
    }
    setProbeMsg('正在探测 /api/v2/health ...');
    try {
      const h = await vitrineClient.getHealth();
      const rttTxt = h.rttMs ? ` · RTT ${h.rttMs}ms` : '';
      setProbeMsg(`已连接 (${h.mode}${rttTxt}) · 作品数 ${h.gamesCount} · ROM根 ${h.roms_root || '—'}`);
      await refreshAll(false);
    } catch (err: unknown) {
      setProbeMsg(`连接失败: ${(err as Error).message}`);
    }
  };

  const handleExportConfig = () => {
    const blob = new Blob([exportFrontendStateJson()], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vitrine-web-config-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出网页端配置文件');
  };

  const handleImportConfig = async (file: File | undefined) => {
    if (!file) return;
    try {
      const txt = await file.text();
      importFrontendStateJson(txt);
    } catch (err: unknown) {
      showToast(`导入失败: ${(err as Error).message}`);
    }
  };

  const modalNode = (
    <div className="modal-backdrop" data-nav-scope="settings" onClick={closeSettings}>
      <div ref={panelRef} className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="modal-head-kicker">System Settings</div>
            <h3>系统设置</h3>
          </div>
          <button className="btn-ghost btn-sm" onClick={closeSettings} aria-label="关闭设置">
            <Icons.Close size={14} />
          </button>
        </div>

        <div className="settings-layout">
          <aside className="settings-sidebar" aria-label="设置分类">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`settings-nav-btn ${settingsModal.tab === t.id ? 'is-active' : ''}`}
                onClick={() => openSettings(t.id)}
              >
                {t.icon}
                <span>{t.label}</span>
              </button>
            ))}
          </aside>

          <div className="modal-body vitrine-scroll">
          {/* 1. 服务端连接与能力边界 */}
          {settingsModal.tab === 'libraries' && (
            <>
              <div className="cfg-row">
                <div>
                  <strong>服务端连接</strong>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                    {backendOnline
                      ? `已在线 · ${games.length} 部作品 / ${platforms.filter((p) => p.count > 0).length} 个平台`
                      : `离线模式（${backendError || '未连接服务端'}）`}
                  </div>
                </div>
                <a
                  className="btn-secondary btn-sm"
                  style={{ textDecoration: 'none' }}
                  href={resolveAdminConsoleUrl()}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Icons.ExternalLink size={13} />
                  <span>打开管理台</span>
                </a>
              </div>

              <div className="cfg-row">
                <div>
                  <strong>双屏协同展示</strong>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                    快捷键 F10 开启 3D 上屏与副屏控制台
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => {
                    closeSettings();
                    window.dispatchEvent(new CustomEvent('vitrine:enter-dual-screen'));
                  }}
                >
                  <Icons.Smartphone size={13} />
                  <span>开启双屏</span>
                </button>
              </div>

              <div className="form-grid-2">
                <label>
                  {androidHost ? '服务端地址（由 App 设置管理）' : '服务端地址（留空默认同源代理）'}
                  <input
                    className="input-field"
                    value={apiBaseInput}
                    onChange={(e) => setApiBaseInput(e.target.value)}
                    placeholder={androidHost ? '请在 App 设置中配置' : '留空 = 自动代理'}
                    disabled={androidHost}
                  />
                </label>
                <label>
                  管理台地址（可选）
                  <input
                    className="input-field"
                    value={adminUrlInput}
                    onChange={(e) => setAdminUrlInput(e.target.value)}
                    placeholder="留空 = 自动推导"
                  />
                </label>
                <label style={{ gridColumn: '1 / -1' }}>
                  兼容访问 Token（账户模式可留空）
                  <input
                    type="password"
                    className="input-field"
                    value={apiTokenInput}
                    onChange={(e) => setApiTokenInput(e.target.value)}
                    placeholder="右上角头像可直接登录账户"
                  />
                </label>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <button className="btn-primary btn-sm" onClick={handleTestConnection}>
                  保存并测试连接
                </button>
                {androidHost && (
                  <button
                    className="btn-secondary btn-sm"
                    onClick={() => {
                      void nativeHost.openServerSettings();
                    }}
                  >
                    打开 App 服务端设置
                  </button>
                )}
                <button className="btn-secondary btn-sm" onClick={() => refreshAll(false)}>
                  <Icons.Refresh size={13} />
                  <span>刷新目录</span>
                </button>
                {backendOnline && (
                  <button className="btn-secondary btn-sm" onClick={() => refreshAll(true)}>
                    <Icons.Zap size={13} />
                    <span>全库重扫</span>
                  </button>
                )}
                <button className="btn-ghost btn-sm" onClick={() => setCardImportOpen(true)}>
                  <Icons.Card size={13} />
                  <span>导入卡牌包</span>
                </button>
                <button className="btn-ghost btn-sm" onClick={handleExportConfig}>
                  <Icons.Download size={13} />
                  <span>导出配置</span>
                </button>
                <label data-nav-item="true" tabIndex={0} className="btn-ghost btn-sm" style={{ cursor: 'pointer' }}>
                  <Icons.Upload size={13} />
                  <span>导入配置</span>
                  <input
                    type="file"
                    accept="application/json"
                    style={{ display: 'none' }}
                    onChange={(e) => handleImportConfig(e.target.files?.[0])}
                  />
                </label>
              </div>
              {probeMsg && <div style={{ fontSize: 12.5, color: 'var(--text)' }}>{probeMsg}</div>}

              {libraries.map((lib) => (
                <div
                  key={lib.id}
                  className="cfg-row"
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong>{lib.name}</strong>
                      <span className="pill-badge">{lib.kind}</span>
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 3 }}>
                      {lib.status?.message || lib.url}
                    </div>
                  </div>
                  <span className={`pill-badge ${lib.status?.online ? 'local' : ''}`}>
                    {lib.status?.online ? `在线 · ${lib.status.gamesCount} 项` : '离线'}
                  </span>
                </div>
              ))}

              <div className="cfg-row">
                <div>
                  <strong>浏览器离线缓存 ({getCacheBackendKind()})</strong>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                    已缓存 {cachedList.length} 个 ROM · 占用 {(cachedTotalBytes / (1024 * 1024)).toFixed(2)} MB
                  </div>
                </div>
                <button
                  className="btn-danger btn-sm"
                  disabled={cachedList.length === 0}
                  onClick={async () => {
                    const n = await clearAllCachedRoms();
                    showToast(`已清空 ${n} 个浏览器本地 ROM 缓存`);
                    await refreshAll(false);
                  }}
                >
                  清空缓存
                </button>
              </div>

              {!androidHost && (
                <details className="info-banner-muted">
                <summary style={{ cursor: 'pointer', fontWeight: 600, color: 'var(--text)' }}>
                  端口映射与离线说明
                </summary>
                <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div>• 同源单端口模式：服务端地址留空，所有 API、封面与 ROM 请求自动代理至服务端。</div>
                  <div>• 独立直连模式：如需指定远端地址（如 http://127.0.0.1:18780），填入上方服务端地址并测试连接即可。</div>
                </div>
                </details>
              )}
            </>
          )}

          {/* 2. 全局默认 & 方案预设 */}
          {settingsModal.tab === 'global' && (
            <>
              {showAndroidScale && (
                <div className="cfg-row">
                  <div>
                    <strong>界面放大</strong>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      Android 上屏与副屏共用此倍率（副屏以自身屏幕分辨率为基准）；默认 200%，切换后自动重新加载
                    </div>
                  </div>
                  <select
                    className="select-field"
                    style={{ width: 180 }}
                    value={androidZoomPercent}
                    onChange={(e) => handleAndroidZoomChange(Number(e.target.value) as AndroidZoomPercent)}
                  >
                    <option value={100}>100%（原始 1080p）</option>
                    <option value={150}>150%</option>
                    <option value={200}>200%（默认）</option>
                  </select>
                </div>
              )}

              <div className="cfg-row">
                <div>
                  <strong>启动页布局编辑器（100% / 150% / 200%）</strong>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    仿服务端 Miximage 编辑器：可分别拖拽调整三档缩放下的 LOGO 显示区域与九宫格对齐、上屏信息及游戏队列参数，一键导出 JSON
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => {
                    closeSettings();
                    window.dispatchEvent(new CustomEvent('vitrine:open-layout-editor'));
                  }}
                >
                  打开编辑器 (F9)
                </button>
              </div>

              <div>
                <h4 style={{ fontSize: 13.5, marginBottom: 8 }}>主机级界面方案预设（切换即时生效）</h4>
                <div className="preset-grid">
                  {[
                    {
                      id: 'ps5-3d' as FrontendTheme,
                      title: 'Obsidian Console（默认 · 方案 B）',
                      desc: '曜石黑极简主机 OS + 纯白聚焦 + 右侧渐隐演示视频',
                    },
                    {
                      id: 'artbook' as FrontendTheme,
                      title: 'Artbook 典藏画册（方案 A）',
                      desc: '暖炭黑实体质感（对齐服务端）+ 赤陶橙点缀 + 精装档案排版',
                    },
                    {
                      id: 'ns' as FrontendTheme,
                      title: 'Switch Horizon OS',
                      desc: '纯净 1:1 大方卡 + 脉冲聚焦边框 + 底部圆形工具栏（支持浅色）',
                    },
                    {
                      id: 'ps5' as FrontendTheme,
                      title: 'PS5 Home OS',
                      desc: '顶部紧凑方阵队列 + 左下大字排版 + 右下游玩统计卡',
                    },
                    {
                      id: 'ps4' as FrontendTheme,
                      title: 'PS4 Dynamic Menu',
                      desc: '动态流光背景 + 镜面倒影横列 + 下方侧栏功能区',
                    },
                  ].map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={`preset-card ${frontendState.theme === p.id ? 'is-selected' : ''}`}
                      onClick={() => updateGlobalSettings({}, p.id)}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <strong style={{ fontSize: 13.5 }}>{p.title}</strong>
                        {frontendState.theme === p.id && <span className="pill-badge synced">使用中</span>}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.4 }}>{p.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {frontendState.theme === 'ns' && (
                <div className="cfg-row">
                  <span>Switch Horizon 主题底色</span>
                  <button
                    className="btn-secondary btn-sm"
                    onClick={() => updateGlobalSettings({ nsLight: !frontendState.global.nsLight })}
                  >
                    {frontendState.global.nsLight ? <Icons.Sun size={13} /> : <Icons.Moon size={13} />}
                    <span>{frontendState.global.nsLight ? '基本白（切到深色）' : '基本黑（切到白色）'}</span>
                  </button>
                </div>
              )}

              <div className="cfg-row">
                <div>
                  <strong>队列位置（上 / 中 / 下）</strong>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    切到「中」时强制锁定 NS 大图标 + 隐藏文字；切回上/下自动恢复原设置
                  </div>
                </div>
                <select
                  className="select-field"
                  style={{ width: 210 }}
                  value={frontendState.global.queuePos}
                  onChange={(e) => setQueuePos(e.target.value as QueuePosition)}
                >
                  <option value="bottom">下（默认 · 信息在上）</option>
                  <option value="top">上（信息自动在下）</option>
                  <option value="center">中（NS 锁定模式）</option>
                </select>
              </div>

              <div className="cfg-row">
                <span>方块图标大小（启动页 / 全部页 / 游戏库，居中时锁定）</span>
                <select
                  className="select-field"
                  style={{ width: 210 }}
                  disabled={isCenter}
                  value={frontendState.global.iconSize}
                  onChange={(e) => updateGlobalSettings({ iconSize: e.target.value as 'large' | 'medium' | 'small' })}
                >
                  <option value="large">大 (NS 模式 · ~18.5% 屏宽)</option>
                  <option value="medium">中 (PS4 / 默认 · ~11.2% 屏宽)</option>
                  <option value="small">小 (PS5 模式 · ~5.8% 屏宽)</option>
                </select>
              </div>

              <div className="cfg-row">
                <span>方块图标圆角（PS4 无 / NS 小 / PS5 大）</span>
                <select
                  className="select-field"
                  style={{ width: 210 }}
                  value={frontendState.global.iconRadius || 'small'}
                  onChange={(e) => updateGlobalSettings({ iconRadius: e.target.value as IconRadiusTier })}
                >
                  <option value="none">无圆角 (PS4 直角)</option>
                  <option value="small">小圆角 (NS 默认)</option>
                  <option value="large">大圆角 (PS5 22%)</option>
                </select>
              </div>

              <div className="cfg-row">
                <span>文字信息开关（居中时锁定）</span>
                <input
                  type="checkbox"
                  disabled={isCenter}
                  checked={frontendState.global.showText}
                  onChange={(e) => updateGlobalSettings({ showText: e.target.checked })}
                />
              </div>

              <div className="cfg-row">
                <span>3DS 风磨砂圆角方格 3D 空间背景（保留模糊背景）</span>
                <input
                  type="checkbox"
                  checked={frontendState.global.spatialBackdrop !== false}
                  onChange={(e) => updateGlobalSettings({ spatialBackdrop: e.target.checked })}
                />
              </div>

              <div className="cfg-row">
                <div>
                  <strong>掌机轻量渲染模式</strong>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    关闭高频毛玻璃模糊与动态 Canvas 背景，降低功耗与发热并提升 120Hz 滑动帧率
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(frontendState.global.handheldPerfMode)}
                  onChange={(e) => updateGlobalSettings({ handheldPerfMode: e.target.checked })}
                />
              </div>

              <div className="cfg-row">
                <span>双屏协同展示模式（快捷键 F10）</span>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => {
                    closeSettings();
                    window.dispatchEvent(new CustomEvent('vitrine:enter-dual-screen'));
                  }}
                >
                  <Icons.Smartphone size={13} />
                  <span>开启双屏</span>
                </button>
              </div>

              <div className="cfg-row">
                <span>背景元数据展示档位（默认档位 3）</span>
                <select
                  className="select-field"
                  style={{ width: 260 }}
                  value={frontendState.global.metaTier}
                  onChange={(e) => updateGlobalSettings({ metaTier: e.target.value as '1' | '2' | '3' })}
                >
                  <option value="1">1 · 仅背景图</option>
                  <option value="2">2 · 背景图 + 作品信息</option>
                  <option value="3">3 · 背景图 + 作品信息 + 演示视频</option>
                </select>
              </div>

              <div className="cfg-row">
                <span>游戏库视图模式（列表 / 图标）</span>
                <select
                  className="select-field"
                  style={{ width: 200 }}
                  value={frontendState.global.libraryViewMode || 'list'}
                  onChange={(e) => updateGlobalSettings({ libraryViewMode: e.target.value as 'list' | 'grid' })}
                >
                  <option value="list">列表（双栏预览）</option>
                  <option value="grid">图标（封面墙）</option>
                </select>
              </div>

              <div className="cfg-row">
                <span>启动页显示数量上限（默认 10）</span>
                <input
                  type="number"
                  min={3}
                  max={30}
                  className="input-field"
                  style={{ width: 120 }}
                  value={frontendState.global.launcherLimit}
                  onChange={(e) =>
                    updateGlobalSettings({ launcherLimit: Math.max(3, Math.min(30, Number(e.target.value) || 10)) })
                  }
                />
              </div>

              <div className="cfg-row">
                <span>启动页背景视频自动播放（默认关闭）</span>
                <input
                  type="checkbox"
                  checked={Boolean(frontendState.global.videoAutoPlay)}
                  onChange={(e) => updateGlobalSettings({ videoAutoPlay: e.target.checked })}
                />
              </div>

              <div className="cfg-row">
                <span>视频自动播放等待时间（5 ~ 60 秒，默认 15 秒）</span>
                <input
                  type="number"
                  min={5}
                  max={60}
                  className="input-field"
                  style={{ width: 120 }}
                  value={frontendState.global.videoDelaySec}
                  onChange={(e) =>
                    updateGlobalSettings({ videoDelaySec: Math.max(5, Math.min(60, Number(e.target.value) || 15)) })
                  }
                />
              </div>
            </>
          )}

          {/* 3. 平台默认 */}
          {settingsModal.tab === 'platforms' && (
            <>
              <p style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                为不同平台指定默认 3D 展陈形态（盒装 / 卡带 / VC 主机电视掌机展台）与背景元数据档位，未单独设置的游戏自动继承。
              </p>
              {platforms.map((p) => {
                const cur = frontendState.platformDefaults?.[p.id] || {};
                return (
                  <div key={p.id} className="cfg-row">
                    <div>
                      <strong>{p.short}</strong> · {p.name}
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <select
                        className="select-field"
                        style={{ width: 150 }}
                        value={cur.modelMode || p.defaultModel || 'box'}
                        onChange={(e) => updatePlatformDefault(p.id, { modelMode: e.target.value as ModelMode })}
                      >
                        <option value="box">3D 盒装</option>
                        <option value="cart">3D 卡带</option>
                        <option value="vc">VC 主机展台</option>
                      </select>
                    </div>
                  </div>
                );
              })}
            </>
          )}

          {/* 4. 独立配置管理 */}
          {settingsModal.tab === 'custom' && (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 13 }}>当前共有 {customGames.length} 款游戏存在独立配置或锁定</span>
                <button
                  className="btn-danger btn-sm"
                  onClick={async () => {
                    const ok = await confirmAction(
                      '确认清空所有【未锁定】的独立配置吗？已锁定项将被保护保留。',
                      '清空未锁定配置'
                    );
                    if (ok) {
                      clearUnlockedConfigs();
                    }
                  }}
                >
                  一键清空未锁定项
                </button>
              </div>
              {customGames.length === 0 ? (
                <p style={{ color: 'var(--text-muted)', padding: '16px 0' }}>暂无自定义独立配置的游戏。</p>
              ) : (
                customGames.map((g) => {
                  const c = frontendState.gameConfigs?.[g.id] || {};
                  return (
                    <div key={g.id} className="cfg-row">
                      <div>
                        <strong>{g.title}</strong> <span className="pill-badge">{g.platformShort}</span>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          className="btn-ghost btn-sm"
                          onClick={() => updateGameConfig(g.id, { configLocked: !c.configLocked })}
                        >
                          {c.configLocked ? <Icons.Lock size={12} /> : <Icons.Unlock size={12} />}
                          <span>{c.configLocked ? '已锁定' : '未锁定'}</span>
                        </button>
                        <button
                          className="btn-secondary btn-sm"
                          onClick={() => {
                            closeSettings();
                            openGameMenu(g.id, 'config');
                          }}
                        >
                          编辑
                        </button>
                        <button
                          className="btn-danger btn-sm"
                          disabled={Boolean(c.configLocked)}
                          onClick={() => clearGameOverride(g.id)}
                        >
                          清空
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </>
          )}

          {/* 5. ScreenScraper 账号（只读查验，修改凭据请前往服务管理台） */}
          {settingsModal.tab === 'screenscraper' && (
            <>
              <div className="cfg-row">
                <div>
                  <strong>账号连接状态</strong>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    当前账号：{ssSource?.ssid || '未设置'} · 开发者凭据：{ssSource?.devMode === 'custom' ? '自定义' : '服务端内置'}
                  </div>
                </div>
                <span className={`pill-badge ${ssSource?.configured ? 'local' : ''}`}>
                  {ssSource?.configured ? '已配置' : '待配置'}
                </span>
              </div>

              <div className="info-banner-muted">
                如需修改 ScreenScraper 账号凭据或执行平台级批量刮削，请前往服务端管理台操作。
              </div>

              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  className="btn-secondary"
                  disabled={!backendOnline}
                  onClick={async () => {
                    setSsStatusMsg('测试连接中...');
                    try {
                      const res = await vitrineClient.testScreenScraperSource();
                      const u = res.user as Record<string, string>;
                      setSsStatusMsg(`连接成功 · 等级 ${u.niveau || '-'} · 今日已用 ${u.requeststoday || 0}/${u.maxrequestsperday || '-'}`);
                    } catch (err: unknown) {
                      setSsStatusMsg(`连接失败: ${(err as Error).message}`);
                    }
                  }}
                >
                  测试连接并查配额
                </button>
              </div>
              {ssStatusMsg && <div style={{ fontSize: 12.5, color: 'var(--text)' }}>{ssStatusMsg}</div>}
            </>
          )}

          {/* 6. 启动页条件清理 */}
          {settingsModal.tab === 'cleanup' && (
            <>
              <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                按条件批量清理启动页队列（仅移出启动页展示队列，不会删除 ROM 与元数据文件）。每次清除均需二次确认。
              </p>
              <div className="cfg-row">
                <span>清理游玩时间小于 10 分钟的游戏</span>
                <button
                  className="btn-danger btn-sm"
                  onClick={async () => {
                    const ok = await confirmAction('确认移除启动页中游玩时间 < 10 分钟的全部游戏吗？', '启动页清理');
                    if (ok) clearLauncherByRule('lt10');
                  }}
                >
                  执行清理
                </button>
              </div>
              <div className="cfg-row">
                <span>清理排序在第 50 位之后的历史记录</span>
                <button
                  className="btn-danger btn-sm"
                  onClick={async () => {
                    const ok = await confirmAction('确认移除排序在 50 位之后的启动页记录吗？', '启动页清理');
                    if (ok) clearLauncherByRule('after50');
                  }}
                >
                  执行清理
                </button>
              </div>
              <div className="cfg-row">
                <span>清空启动页全部队列（演示空状态）</span>
                <button
                  className="btn-danger btn-sm"
                  onClick={async () => {
                    const ok = await confirmAction('确认清空启动页全部游戏吗？', '清空启动页');
                    if (ok) clearLauncherByRule('all');
                  }}
                >
                  全部清空
                </button>
              </div>
            </>
          )}
          </div>
        </div>
      </div>
      {cardImportOpen && (
        <CardBundleModal
          backendOnline={backendOnline}
          onPlayParsedRom={(bundle) => {
            setCardImportOpen(false);
            closeSettings();
            launchCardBundleRom(bundle);
          }}
          onClose={() => setCardImportOpen(false)}
        />
      )}
    </div>
  );

  const auxHost = dualActive && typeof document !== 'undefined' ? document.getElementById('rpduo-aux-modal-host') : null;
  if (dualRole === 'auxiliary' && auxHost) {
    return createPortal(modalNode, auxHost);
  }
  return auxHost ? createPortal(modalNode, auxHost) : modalNode;
};
