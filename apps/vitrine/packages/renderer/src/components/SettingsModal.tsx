import React, { useEffect, useRef, useState } from 'react';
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
import { CardBundleModal } from './CardBundleModal';

export const SettingsModal: React.FC = () => {
  const {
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

  const cachedList = listCachedRoms();
  const cachedTotalBytes = cachedList.reduce((acc, c) => acc + c.sizeBytes, 0);

  const tabs: { id: SettingsTab; label: string }[] = [
    { id: 'libraries', label: '🌐 服务连接与状态' },
    { id: 'global', label: '🎛 全局默认' },
    { id: 'platforms', label: '🎮 平台默认' },
    { id: 'custom', label: '🔒 独立配置列表' },
    { id: 'screenscraper', label: '🕹 ScreenScraper' },
    { id: 'cleanup', label: '🧹 启动页清理' },
  ];

  useEffect(() => {
    if (!settingsModal.open || cardImportOpen) return;
    const raf = requestAnimationFrame(() => {
      if (panelRef.current) focusFirstInScope(panelRef.current);
    });
    return () => cancelAnimationFrame(raf);
  }, [settingsModal.open, cardImportOpen]);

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

  if (!settingsModal.open) return null;

  const isCenter = frontendState.global.queuePos === 'center';
  const customGames = games.filter((g) => {
    const c = frontendState.gameConfigs?.[g.id];
    return c?.hasCustomConfig || c?.configLocked;
  });

  const handleTestConnection = async () => {
    setApiBase(apiBaseInput);
    setAdminUrl(adminUrlInput);
    setLegacyToken(apiTokenInput);
    setProbeMsg('正在探测 /api/v2/health ...');
    try {
      const h = await vitrineClient.getHealth();
      const rttTxt = h.rttMs ? ` · RTT ${h.rttMs}ms` : '';
      setProbeMsg(`✅ 已连接 (${h.mode}${rttTxt}) · 作品数 ${h.gamesCount} · ROM根 ${h.roms_root || '—'}`);
      await refreshAll(false);
    } catch (err: unknown) {
      setProbeMsg(`❌ 连接失败: ${(err as Error).message}`);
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

  return (
    <div className="modal-backdrop" data-nav-scope="settings" onClick={closeSettings}>
      <div ref={panelRef} className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div style={{ fontSize: 11.5, color: 'var(--accent)', fontWeight: 700 }}>
              SETTINGS · 路径存储与三级配置体系
            </div>
            <h3>全局设置中心</h3>
          </div>
          <button className="btn-ghost btn-sm" onClick={closeSettings}>
            关闭
          </button>
        </div>

        {/* 二级 Tab 条 */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 6,
            padding: '10px 20px',
            borderBottom: '1px solid var(--border)',
            background: 'rgba(0,0,0,0.2)',
          }}
        >
          {tabs.map((t) => (
            <button
              key={t.id}
              className={`nav-tab ${settingsModal.tab === t.id ? 'is-active' : ''}`}
              style={{ padding: '6px 12px', fontSize: 12.5 }}
              onClick={() => openSettings(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="modal-body">
          {/* 1. 服务端连接与能力边界 */}
          {settingsModal.tab === 'libraries' && (
            <>
              <div className="cfg-row">
                <div>
                  <strong>服务端连接状态（apps/server · 8780）</strong>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {backendOnline
                      ? `✅ 已在线 · 共 ${games.length} 部作品 / ${platforms.filter((p) => p.count > 0).length} 个有游戏平台`
                      : `○ 离线演示模式（${backendError || '未检测到本地/远端服务端'}）`}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                    当前网页入口: <code>{window.location.origin}</code> · 接口模式:{' '}
                    <code>{apiBaseInput.trim() ? `直连 ${apiBaseInput.trim()}` : '同源代理（单端口映射推荐）'}</code>
                  </div>
                </div>
                <a
                  className="btn-secondary btn-sm"
                  style={{ textDecoration: 'none' }}
                  href={resolveAdminConsoleUrl()}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  🛠 打开管理台 ↗
                </a>
              </div>

              <div className="cfg-row">
                <div>
                  <strong>双屏协同展示模式（快捷键 F10）</strong>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    在独立辅助屏或分屏视图中展示 3D 盒卡模型与说明书同步控制台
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
                  📱 开启双屏 (F10)
                </button>
              </div>

              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: 12,
                  border: '1px solid rgba(56, 189, 248, 0.3)',
                  background: 'rgba(56, 189, 248, 0.08)',
                  fontSize: 12,
                  lineHeight: 1.6,
                  color: '#e0f2fe',
                }}
              >
                <strong style={{ color: '#7dd3fc' }}>UU远程端口映射测试指引（推荐单端口模式）：</strong>
                <div>
                  1. <strong>单端口映射（最简，推荐）</strong>：被控端运行{' '}
                  <code>apps/vitrine/scripts/start-web-remote.ps1</code>（或 <code>pnpm --dir apps/vitrine preview:renderer</code>），在 UU远程 仅映射本机 <code>4173</code>（预览极速模式）或 <code>5173</code>（开发模式）。下方「服务端地址」<strong>保持留空</strong>，所有 API、封面、视频、ROM 下载均走同源代理直通本机 <code>8780</code>。
                </div>
                <div>
                  2. <strong>双端口映射（如需远端同时打开原版管理台）</strong>：在 UU远程 额外映射本机 <code>8780</code>，并在下方填入远端映射后的地址（例如 <code>http://127.0.0.1:18780</code>）。
                </div>
              </div>

              <div className="form-grid-2">
                <label>
                  服务端 API 地址（UU远程单端口模式请留空）
                  <input
                    className="input-field"
                    value={apiBaseInput}
                    onChange={(e) => setApiBaseInput(e.target.value)}
                    placeholder="留空 = 同源代理 → 8780（双端口直连可填 http://127.0.0.1:18780）"
                  />
                </label>
                <label>
                  原版管理台地址（可选，仅双端口映射时需要）
                  <input
                    className="input-field"
                    value={adminUrlInput}
                    onChange={(e) => setAdminUrlInput(e.target.value)}
                    placeholder="留空 = 自动推导 :8780"
                  />
                </label>
                <label style={{ gridColumn: '1 / -1' }}>
                  旧共享访问 Token（兼容模式 / 自动化）
                  <input
                    type="password"
                    className="input-field"
                    value={apiTokenInput}
                    onChange={(e) => setApiTokenInput(e.target.value)}
                    placeholder="账户模式请用右上角头像登录；此处仅用于旧共享 Token"
                  />
                </label>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <button className="btn-primary btn-sm" onClick={handleTestConnection}>
                  保存地址并测试连接
                </button>
                <button className="btn-secondary btn-sm" onClick={() => refreshAll(false)}>
                  🔄 重新拉取目录
                </button>
                {backendOnline && (
                  <button className="btn-secondary btn-sm" onClick={() => refreshAll(true)}>
                    ⚡ 触发服务端全库重扫
                  </button>
                )}
                <button className="btn-ghost btn-sm" onClick={() => setCardImportOpen(true)}>
                  🃏 导入 .vitrine.jpg 卡牌包
                </button>
                <button className="btn-ghost btn-sm" onClick={handleExportConfig}>
                  ⬇ 导出本地配置 JSON
                </button>
                <label data-nav-item="true" tabIndex={0} className="btn-ghost btn-sm" style={{ cursor: 'pointer' }}>
                  ⬆ 导入配置 JSON
                  <input
                    type="file"
                    accept="application/json"
                    style={{ display: 'none' }}
                    onChange={(e) => handleImportConfig(e.target.files?.[0])}
                  />
                </label>
              </div>
              {probeMsg && <div style={{ fontSize: 12.5, color: 'var(--accent)' }}>{probeMsg}</div>}

              {libraries.map((lib) => (
                <div
                  key={lib.id}
                  style={{
                    padding: '10px 14px',
                    borderRadius: 12,
                    border: '1px solid var(--border)',
                    background: 'rgba(255,255,255,0.03)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong>{lib.name}</strong>
                    <span className="pill-badge">{lib.kind}</span>
                    <span className={`pill-badge ${lib.status?.online ? 'local' : ''}`}>
                      {lib.status?.online ? `在线 · ${lib.status.gamesCount} 项` : '离线'}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
                    {lib.status?.message || lib.url}
                  </div>
                </div>
              ))}

              <div className="cfg-row">
                <div>
                  <strong>浏览器本地 ROM 离线缓存 ({getCacheBackendKind()})</strong>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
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
                  清空本地缓存
                </button>
              </div>

              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 12,
                  border: '1px solid rgba(56, 189, 248, 0.3)',
                  background: 'rgba(56, 189, 248, 0.06)',
                  fontSize: 12,
                  lineHeight: 1.65,
                  color: '#e2e8f0',
                }}
              >
                <strong style={{ color: '#7dd3fc' }}>当前浏览器应用端能力与服务端边界说明：</strong>
                <div>• 网页直玩：FC 使用内置 jsnes；SFC/GB/GBC/GBA/MD/PCE/PS1/N64/街机 使用 RetroArch Wasm (Nostalgist)；PS2/3DS/Switch 等支持伴侣/vitrine:// 与 ROM 下载。</div>
                <div>• 前端已实装：OPFS/IndexedDB 离线缓存、pdf.js 说明书翻页、.vitrine.jpg 卡牌包导入导出、云存档上传/下载、单作刮削与元数据同步。</div>
                <div>• 账户体系：登录后自动登记设备；游玩时间与云存档按账户隔离，右上角头像可随时切换本机档案。账户由服务器端管理，旧共享 Token 仅保留兼容。</div>
              </div>
            </>
          )}

          {/* 2. 全局默认 & 方案预设 */}
          {settingsModal.tab === 'global' && (
            <>
              <div>
                <h4 style={{ fontSize: 13.5, marginBottom: 8 }}>主机级界面方案预设（切换即时生效）</h4>
                <div className="preset-grid">
                  {[
                    {
                      id: 'ps5-3d' as FrontendTheme,
                      title: '4. PS5 × 无框展柜（默认）',
                      desc: '左下方 Wheel Logo 与作品信息 + 阴影后靠右 4:3 CRT 演示视频 + 底部平滑队列',
                    },
                    {
                      id: 'ns' as FrontendTheme,
                      title: '1. Switch Horizon OS',
                      desc: '纯净 1:1 大方卡 + 双层青蓝脉冲焦点 + 底部圆形托盘（支持黑/白主题）',
                    },
                    {
                      id: 'ps5' as FrontendTheme,
                      title: '2. PS5 Home OS',
                      desc: '顶部紧凑小方块队列 + 左下无框大字排版 + 右下游玩统计小卡',
                    },
                    {
                      id: 'ps4' as FrontendTheme,
                      title: '3. PS4 Dynamic Menu',
                      desc: '流动蓝丝带背景 + 镜面倒影横列 + 焦点下方纵向延展三栏区',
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
                  <span>Switch Horizon 主题底色（基本黑 / 基本白）</span>
                  <button
                    className="btn-secondary btn-sm"
                    onClick={() => updateGlobalSettings({ nsLight: !frontendState.global.nsLight })}
                  >
                    {frontendState.global.nsLight ? '☀️ 当前：基本白（切到深色）' : '🌙 当前：基本黑（切到白色）'}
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
                <span>方块图标大小（居中时锁定）</span>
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
                <span>双屏协同展示模式（快捷键 F10）</span>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => {
                    closeSettings();
                    window.dispatchEvent(new CustomEvent('vitrine:enter-dual-screen'));
                  }}
                >
                  📱 开启双屏 (F10)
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
                <span>游戏库视图模式（列表式 / 图块式）</span>
                <select
                  className="select-field"
                  style={{ width: 200 }}
                  value={frontendState.global.libraryViewMode || 'list'}
                  onChange={(e) => updateGlobalSettings({ libraryViewMode: e.target.value as 'list' | 'grid' })}
                >
                  <option value="list">列表式（双栏预览）</option>
                  <option value="grid">图块式（封面瀑布墙）</option>
                </select>
              </div>

              <div className="cfg-row">
                <span>游戏库图块密集度（自动对齐铺满横行）</span>
                <select
                  className="select-field"
                  style={{ width: 200 }}
                  value={frontendState.global.libraryGridDensity || 'medium'}
                  onChange={(e) => updateGlobalSettings({ libraryGridDensity: e.target.value as 'large' | 'medium' | 'small' })}
                >
                  <option value="large">大 · 宽松大图块</option>
                  <option value="medium">中 · 均衡（默认）</option>
                  <option value="small">小 · 高密度小图块</option>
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
                          {c.configLocked ? '🔒 已锁定(解锁)' : '🔓 未锁定(锁定)'}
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

              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: 10,
                  border: '1px solid var(--border)',
                  background: 'rgba(255,255,255,0.03)',
                  fontSize: 12.5,
                  color: 'var(--text-muted)',
                  lineHeight: 1.6,
                }}
              >
                修改 ScreenScraper 凭据与触发批量刮削：待实现（实现方式：待服务端完成管理鉴权收口后按角色开放；当前可点击顶栏「🛠 管理台 ↗」配置）。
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
                      setSsStatusMsg(`✅ 连接成功！等级 ${u.niveau || '-'} · 今日已用 ${u.requeststoday || 0}/${u.maxrequestsperday || '-'}`);
                    } catch (err: unknown) {
                      setSsStatusMsg(`❌ ${(err as Error).message}`);
                    }
                  }}
                >
                  测试连接并查配额
                </button>
              </div>
              {ssStatusMsg && <div style={{ fontSize: 12.5, color: 'var(--accent)' }}>{ssStatusMsg}</div>}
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
};
