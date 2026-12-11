import React, { useState } from 'react';
import type { FrontendTheme, LibraryKind, ModelMode, QueuePosition } from '@vitrine/core';
import { getApiBase, setApiBase, vitrineClient } from '../api/vitrineClient';
import { SettingsTab, useVitrine } from '../store/VitrineContext';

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
    showToast,
    setQueuePos,
    updateGlobalSettings,
    updatePlatformDefault,
    updateGameConfig,
    clearGameOverride,
    clearUnlockedConfigs,
    clearLauncherByRule,
    openGameMenu,
    refreshAll,
    refreshScreenScraper,
  } = useVitrine();

  // 添加库表单状态
  const [newKind, setNewKind] = useState<LibraryKind>('nas_mount');
  const [newName, setNewName] = useState('');
  const [newPath, setNewPath] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newUser, setNewUser] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [newWritable, setNewWritable] = useState(true);
  const [newDefaultLocal, setNewDefaultLocal] = useState(false);
  const [probeMsg, setProbeMsg] = useState('');

  // 远端 API Base（方便 Android 设备直连 Unraid / PC 服务）
  const [apiBaseInput, setApiBaseInput] = useState(() => getApiBase());

  // ScreenScraper 账号表单
  const [ssid, setSsid] = useState('');
  const [sspwd, setSspwd] = useState('');
  const [devid, setDevid] = useState('');
  const [devpwd, setDevpwd] = useState('');
  const [ssStatusMsg, setSsStatusMsg] = useState('');

  if (!settingsModal.open) return null;

  const tabs: { id: SettingsTab; label: string }[] = [
    { id: 'libraries', label: '📂 游戏库与 NAS' },
    { id: 'global', label: '🎛 全局默认' },
    { id: 'platforms', label: '🎮 平台默认' },
    { id: 'custom', label: '🔒 独立配置列表' },
    { id: 'screenscraper', label: '🕹 ScreenScraper' },
    { id: 'cleanup', label: '🧹 启动页清理' },
  ];

  const isCenter = frontendState.global.queuePos === 'center';
  const customGames = games.filter((g) => {
    const c = frontendState.gameConfigs?.[g.id];
    return c?.hasCustomConfig || c?.configLocked;
  });

  const handleTestNewLib = async () => {
    setProbeMsg('测试连接中...');
    try {
      const res = await vitrineClient.testLibrary({
        kind: newKind,
        path: newPath,
        url: newUrl,
        username: newUser,
        password: newPwd,
        token: newPwd,
        writable: newWritable,
      });
      setProbeMsg(res.ok ? `✅ ${res.message}` : `❌ ${res.message}`);
    } catch (err: unknown) {
      setProbeMsg(`❌ ${(err as Error).message}`);
    }
  };

  const handleAddLibrary = async () => {
    try {
      await vitrineClient.saveLibrary({
        name: newName,
        kind: newKind,
        path: newPath,
        url: newUrl,
        username: newUser,
        password: newPwd,
        token: newPwd,
        writable: newWritable,
        isDefaultLocal: newKind === 'local' ? newDefaultLocal : false,
        enabled: true,
      });
      setNewName('');
      setNewPath('');
      setNewUrl('');
      setNewUser('');
      setNewPwd('');
      setProbeMsg('');
      await refreshAll(false);
      showToast('已添加游戏库并完成扫描');
    } catch (err: unknown) {
      showToast(`添加失败: ${(err as Error).message}`);
    }
  };

  return (
    <div className="modal-backdrop" onClick={closeSettings}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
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
          {/* 1. 游戏库路径与 NAS 管理 */}
          {settingsModal.tab === 'libraries' && (
            <>
              <div className="cfg-row">
                <div>
                  <strong>允许向 NAS 写入刮削元数据（`.vitrine/`）</strong>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    开启后，NAS 库刮削结果直接存入 NAS 的 `.vitrine/` 目录（实现多端共享）；关闭则只写本机侧挂影子目录。
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={frontendState.global.writeNasMetadata}
                  onChange={(e) => updateGlobalSettings({ writeNasMetadata: e.target.checked })}
                />
              </div>

              <h4 style={{ fontSize: 13.5 }}>已挂载游戏库 ({libraries.length})</h4>
              {libraries.map((lib) => (
                <div
                  key={lib.id}
                  style={{
                    padding: '10px 14px',
                    borderRadius: 12,
                    border: '1px solid var(--border)',
                    background: 'rgba(255,255,255,0.03)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong>{lib.name}</strong>
                      <span className="pill-badge">{lib.kind}</span>
                      {lib.isDefaultLocal && <span className="pill-badge synced">默认本地落盘库</span>}
                      <span className={`pill-badge ${lib.status?.online ? 'local' : ''}`}>
                        {lib.status?.online ? `在线 · ${lib.status.gamesCount} 项` : lib.status?.message || '离线'}
                      </span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4, wordBreak: 'break-all' }}>
                      {lib.path || lib.url}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {lib.kind === 'local' && !lib.isDefaultLocal && (
                      <button
                        className="btn-ghost btn-sm"
                        onClick={async () => {
                          await vitrineClient.setDefaultLocalLibrary(lib.id);
                          await refreshAll(false);
                          showToast('已更新默认本地落盘目标');
                        }}
                      >
                        设为默认本地库
                      </button>
                    )}
                    <button
                      className="btn-ghost btn-sm"
                      onClick={async () => {
                        const r = await vitrineClient.testLibrary({ id: lib.id });
                        showToast(r.message);
                      }}
                    >
                      测速/检测
                    </button>
                    <button
                      className="btn-danger btn-sm"
                      onClick={async () => {
                        if (!window.confirm(`确认移除库「${lib.name}」吗？（不会删除磁盘上的文件）`)) return;
                        await vitrineClient.deleteLibrary(lib.id);
                        await refreshAll(false);
                      }}
                    >
                      移除
                    </button>
                  </div>
                </div>
              ))}

              <h4 style={{ fontSize: 13.5, marginTop: 6 }}>➕ 添加本地路径 / Unraid NAS 路径</h4>
              <div className="form-grid-2">
                <label>
                  接入方式
                  <select
                    className="select-field"
                    value={newKind}
                    onChange={(e) => setNewKind(e.target.value as LibraryKind)}
                  >
                    <option value="local">本地路径 (Local Folder)</option>
                    <option value="nas_mount">NAS 挂载路径 (Windows UNC \\NAS\... / 盘符)</option>
                    <option value="nas_webdav">WebDAV 直连 (兼容 Android)</option>
                    <option value="vitrine_server">Unraid VITRINE 服务端 (http://ip:8765)</option>
                  </select>
                </label>

                <label>
                  库显示名称
                  <input
                    className="input-field"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="如 Unraid 客厅全集 / 本地掌机精选"
                  />
                </label>

                {(newKind === 'local' || newKind === 'nas_mount') ? (
                  <label style={{ gridColumn: '1 / -1' }}>
                    文件夹路径
                    <input
                      className="input-field"
                      value={newPath}
                      onChange={(e) => setNewPath(e.target.value)}
                      placeholder={newKind === 'local' ? '如 D:\\RetroGames' : '如 \\\\192.168.1.10\\games\\roms'}
                    />
                  </label>
                ) : (
                  <>
                    <label style={{ gridColumn: '1 / -1' }}>
                      服务地址 URL
                      <input
                        className="input-field"
                        value={newUrl}
                        onChange={(e) => setNewUrl(e.target.value)}
                        placeholder={
                          newKind === 'nas_webdav'
                            ? '如 https://192.168.1.10:5006/roms'
                            : '如 http://192.168.1.10:8765'
                        }
                      />
                    </label>
                    {newKind === 'nas_webdav' && (
                      <label>
                        用户名
                        <input
                          className="input-field"
                          value={newUser}
                          onChange={(e) => setNewUser(e.target.value)}
                        />
                      </label>
                    )}
                    <label>
                      {newKind === 'nas_webdav' ? '密码（仅存本机）' : '访问 Token（可选）'}
                      <input
                        type="password"
                        className="input-field"
                        value={newPwd}
                        onChange={(e) => setNewPwd(e.target.value)}
                      />
                    </label>
                  </>
                )}
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={newWritable}
                    onChange={(e) => setNewWritable(e.target.checked)}
                  />
                  允许写入 `.vitrine/` 元数据
                </label>
                {newKind === 'local' && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={newDefaultLocal}
                      onChange={(e) => setNewDefaultLocal(e.target.checked)}
                    />
                    设为 NAS 拉取默认本地目标库
                  </label>
                )}
                <div style={{ flex: 1 }} />
                <button className="btn-secondary btn-sm" disabled={!backendOnline} onClick={handleTestNewLib}>
                  测试连通性
                </button>
                <button className="btn-primary btn-sm" disabled={!backendOnline} onClick={handleAddLibrary}>
                  保存并扫描
                </button>
              </div>
              {probeMsg && <div style={{ fontSize: 12.5, color: 'var(--accent)' }}>{probeMsg}</div>}

              <div className="cfg-row" style={{ marginTop: 8 }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>前端直连后端地址（可选，供 Android 浏览器直连 Unraid）</div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    留空表示使用同源 / Vite 代理；若从手机浏览器访问可填 `http://192.168.1.10:8765`
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="input-field"
                    style={{ width: 220 }}
                    value={apiBaseInput}
                    onChange={(e) => setApiBaseInput(e.target.value)}
                    placeholder="留空 = 本机默认"
                  />
                  <button
                    className="btn-secondary btn-sm"
                    onClick={() => {
                      setApiBase(apiBaseInput);
                      refreshAll(false);
                      showToast('后端地址已更新并重连');
                    }}
                  >
                    应用
                  </button>
                </div>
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
                      title: '4. PS5 × 无框 3D 展柜（默认）',
                      desc: '无框大背景 + 悬空 3D 盒卡模型 + 底部中号方块队列',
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
                <span>方块图标大小（居中时锁定，默认中号）</span>
                <select
                  className="select-field"
                  style={{ width: 210 }}
                  disabled={isCenter}
                  value={frontendState.global.iconSize}
                  onChange={(e) => updateGlobalSettings({ iconSize: e.target.value as 'large' | 'medium' | 'small' })}
                >
                  <option value="large">大 (NS 模式)</option>
                  <option value="medium">中 (第四套方案默认)</option>
                  <option value="small">小 (PS5 模式)</option>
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
                <span>背景元数据展示档位（默认档位 3）</span>
                <select
                  className="select-field"
                  style={{ width: 260 }}
                  value={frontendState.global.metaTier}
                  onChange={(e) => updateGlobalSettings({ metaTier: e.target.value as '1' | '2' | '3' })}
                >
                  <option value="1">1 · 仅背景图</option>
                  <option value="2">2 · 背景图 + 3D 封面卡带</option>
                  <option value="3">3 · 背景图 + 3D 盒卡 + 视频演示</option>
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
                <span>视频演示延迟（5 ~ 60 秒）</span>
                <input
                  type="number"
                  min={5}
                  max={60}
                  className="input-field"
                  style={{ width: 120 }}
                  value={frontendState.global.videoDelaySec}
                  onChange={(e) =>
                    updateGlobalSettings({ videoDelaySec: Math.max(5, Math.min(60, Number(e.target.value) || 5)) })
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
                  onClick={() => {
                    if (window.confirm('确认清空所有【未锁定】的独立配置吗？已锁定项将被保护保留。')) {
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

          {/* 5. ScreenScraper 账号（只填用户账号，开发者凭据在服务端保护） */}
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

              <div className="form-grid-2">
                <label>
                  ScreenScraper 用户名 (ssid)
                  <input
                    className="input-field"
                    value={ssid}
                    onChange={(e) => setSsid(e.target.value)}
                    placeholder={ssSource?.ssid || '输入你的 ScreenScraper 用户名'}
                  />
                </label>
                <label>
                  密码 (sspassword · 留空保持原值)
                  <input
                    type="password"
                    className="input-field"
                    value={sspwd}
                    onChange={(e) => setSspwd(e.target.value)}
                    placeholder={ssSource?.has_sspassword ? '•••••••• (已保存)' : '输入密码'}
                  />
                </label>
              </div>

              <details style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.03)' }}>
                <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>
                  高级：覆盖服务端开发者凭据 (devid / devpassword，永不回传浏览器)
                </summary>
                <div className="form-grid-2" style={{ marginTop: 10 }}>
                  <label>
                    devid
                    <input
                      className="input-field"
                      value={devid}
                      onChange={(e) => setDevid(e.target.value)}
                      placeholder={ssSource?.devid || '留空使用服务端内置'}
                    />
                  </label>
                  <label>
                    devpassword
                    <input
                      type="password"
                      className="input-field"
                      value={devpwd}
                      onChange={(e) => setDevpwd(e.target.value)}
                      placeholder="留空保持原值"
                    />
                  </label>
                </div>
              </details>

              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  className="btn-primary"
                  onClick={async () => {
                    await vitrineClient.saveScreenScraperSource({
                      ...(ssid ? { ssid } : {}),
                      ...(sspwd ? { sspassword: sspwd } : {}),
                      ...(devid ? { devid } : {}),
                      ...(devpwd ? { devpassword: devpwd } : {}),
                    });
                    await refreshScreenScraper();
                    setSsStatusMsg('✅ 账号凭据已安全保存至服务端');
                  }}
                >
                  保存凭据
                </button>
                <button
                  className="btn-secondary"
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
                  onClick={() => {
                    if (window.confirm('确认移除启动页中游玩时间 < 10 分钟的全部游戏吗？')) {
                      clearLauncherByRule('lt10');
                    }
                  }}
                >
                  执行清理
                </button>
              </div>
              <div className="cfg-row">
                <span>清理排序在第 50 位之后的历史记录</span>
                <button
                  className="btn-danger btn-sm"
                  onClick={() => {
                    if (window.confirm('确认移除排序在 50 位之后的启动页记录吗？')) {
                      clearLauncherByRule('after50');
                    }
                  }}
                >
                  执行清理
                </button>
              </div>
              <div className="cfg-row">
                <span>清空启动页全部队列（演示空状态）</span>
                <button
                  className="btn-danger btn-sm"
                  onClick={() => {
                    if (window.confirm('确认清空启动页全部游戏吗？')) {
                      clearLauncherByRule('all');
                    }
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
  );
};
