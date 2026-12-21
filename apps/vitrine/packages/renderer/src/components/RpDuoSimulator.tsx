import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FrontendTheme } from '@vitrine/core';
import { useVitrine } from '../store/VitrineContext';
import type { VitrineNavEventDetail } from '../utils/spatialNav';
import { Icons } from './Icons';

interface RpDuoSimulatorProps {
  onExit: () => void;
}

type SimZoom = 200 | 150 | 100;
type AuxResPreset = '980' | '960';

const THEME_OPTIONS: Array<{ id: FrontendTheme; label: string }> = [
  { id: 'ps5-3d', label: 'Obsidian' },
  { id: 'artbook', label: 'Artbook' },
  { id: 'ns', label: 'NS' },
  { id: 'ps5', label: 'PS5' },
  { id: 'ps4', label: 'PS4' },
];

export const RpDuoSimulator: React.FC<RpDuoSimulatorProps> = ({ onExit }) => {
  const { frontendState, updateGlobalSettings } = useVitrine();

  const [zoom, setZoom] = useState<SimZoom>(200);
  const [auxPreset, setAuxPreset] = useState<AuxResPreset>('980');
  const [fitMode, setFitMode] = useState<'fit' | 'native'>('fit');
  const [showHitboxes, setShowHitboxes] = useState(false);
  const [simIme, setSimIme] = useState(false);
  const [imeTarget, setImeTarget] = useState<'primary' | 'auxiliary'>('auxiliary');

  const stageRef = useRef<HTMLDivElement>(null);
  const topIframeRef = useRef<HTMLIFrameElement>(null);
  const auxIframeRef = useRef<HTMLIFrameElement>(null);
  const [stageSize, setStageSize] = useState({ w: 1280, h: 720 });

  const busId = useMemo(() => `sim-${Math.random().toString(36).slice(2, 8)}`, []);

  const factor = zoom / 100;
  const topW = Math.round(1920 / factor);
  const topH = Math.round(1080 / factor);
  const auxPhysW = auxPreset === '980' ? 1306 : 1280;
  const auxPhysH = auxPreset === '980' ? 980 : 960;
  const botW = Math.round(auxPhysW / factor);
  const botH = Math.round(auxPhysH / factor);

  // 真机物理比例：5.5" 16:9 上屏与 4.5" 4:3 下屏高度几乎一致 (~68.5mm)，下屏宽度约为上屏的 75%
  const botPhysicalScale = topH / botH;
  const botDisplayW = Math.round(botW * botPhysicalScale);
  const botDisplayH = topH;

  // 掌机外壳基准逻辑尺寸（基于 topW 统一尺度，保证全机比例固定）
  const bezelPadX = Math.round(topW * 0.045);
  const bezelPadY = Math.round(topW * 0.028);
  const hingeH = Math.round(topW * 0.052);
  const controlSideMin = Math.round((topW - botDisplayW) / 2);
  const deckExtraW = Math.max(0, Math.round(topW * 0.22) - controlSideMin) * 2;
  const chassisW = topW + bezelPadX * 2 + deckExtraW;
  const chassisH = topH + botDisplayH + hingeH + bezelPadY * 4;

  const chassisScale = useMemo(() => {
    if (fitMode === 'native') return 1;
    const availW = Math.max(320, stageSize.w - 28);
    const availH = Math.max(320, stageSize.h - 20);
    return Math.min(1, availW / chassisW, availH / chassisH);
  }, [fitMode, stageSize.w, stageSize.h, chassisW, chassisH]);

  const primaryUrl = useMemo(() => {
    const u = new URL(window.location.href);
    u.searchParams.set('screen', 'primary');
    u.searchParams.set('sim', '1');
    u.searchParams.set('bus', busId);
    u.searchParams.delete('layoutEditor');
    return u.toString();
  }, [busId]);

  const auxUrl = useMemo(() => {
    const u = new URL(window.location.href);
    u.searchParams.set('screen', 'auxiliary');
    u.searchParams.set('sim', '1');
    u.searchParams.set('bus', busId);
    u.searchParams.delete('layoutEditor');
    return u.toString();
  }, [busId]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      setStageSize({ w: el.clientWidth || window.innerWidth, h: el.clientHeight || window.innerHeight });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 监听来自任意 iframe 的退出快捷键 (F10) 或焦点屏幕切换
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin || !ev.data || typeof ev.data !== 'object') return;
      const msg = ev.data as { type?: string; role?: 'primary' | 'auxiliary' };
      if (msg.type === 'vitrine:exit-sim') {
        onExit();
      } else if (msg.type === 'vitrine:sim-focus' && msg.role) {
        setImeTarget(msg.role);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F10') {
        e.preventDefault();
        onExit();
        return;
      }
      // 把父页快捷键透传给上屏 iframe
      const activeTag = (document.activeElement as HTMLElement | null)?.tagName;
      if (activeTag === 'SELECT' || activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
      if (
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Escape', 'Backspace', '/', '1', '2', 'i', 'I', 'm', 'M', 'p', 'P', '[', ']'].includes(
          e.key
        )
      ) {
        e.preventDefault();
        topIframeRef.current?.contentWindow?.postMessage(
          { type: 'vitrine:sim-keydown', key: e.key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey },
          window.location.origin
        );
      }
    };
    window.addEventListener('message', onMessage);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onExit]);

  const syncDebugFlags = useCallback(() => {
    const applyTo = (win: Window | null | undefined, role: 'primary' | 'auxiliary', screenH: number) => {
      if (!win) return;
      const imeActive = simIme && imeTarget === role;
      const imeHeight = Math.round(screenH * 0.48);
      win.postMessage(
        {
          type: 'vitrine:sim-debug',
          showHitboxes,
          imeActive,
          vvh: imeActive ? Math.max(180, screenH - imeHeight) : null,
        },
        window.location.origin
      );
    };
    applyTo(topIframeRef.current?.contentWindow, 'primary', topH);
    applyTo(auxIframeRef.current?.contentWindow, 'auxiliary', botH);
  }, [showHitboxes, simIme, imeTarget, topH, botH]);

  useEffect(() => {
    syncDebugFlags();
  }, [syncDebugFlags]);

  const syncThemeAndPerf = useCallback(() => {
    const msg = {
      type: 'vitrine:sim-settings',
      theme: frontendState.theme,
      handheldPerfMode: Boolean(frontendState.global.handheldPerfMode),
    };
    topIframeRef.current?.contentWindow?.postMessage(msg, window.location.origin);
    auxIframeRef.current?.contentWindow?.postMessage(msg, window.location.origin);
  }, [frontendState.theme, frontendState.global.handheldPerfMode]);

  useEffect(() => {
    syncThemeAndPerf();
  }, [syncThemeAndPerf]);

  const sendVirtualPad = useCallback((detail: Omit<VitrineNavEventDetail, 'source'>) => {
    topIframeRef.current?.contentWindow?.postMessage(
      {
        type: 'vitrine:sim-nav',
        detail: { ...detail, source: 'gamepad' },
      },
      window.location.origin
    );
  }, []);

  const reloadScreens = useCallback(() => {
    topIframeRef.current?.contentWindow?.location.reload();
    auxIframeRef.current?.contentWindow?.location.reload();
  }, []);

  const isHandheldPerf = Boolean(frontendState.global.handheldPerfMode);

  return (
    <div className="rpduo-sim-workbench">
      <header className="rpduo-sim-hud">
        <div className="rpduo-sim-hud-left">
          <span className="rpduo-sim-badge">RP DUO SIM</span>
          <span className="rpduo-sim-metrics">
            上屏 <b>{topW}×{topH}</b> (16:9) · 下屏 <b>{botW}×{botH}</b> (4:3)
          </span>
        </div>

        <div className="rpduo-sim-hud-controls">
          <div className="rpduo-sim-seg" role="group" aria-label="缩放倍率">
            {([200, 150, 100] as SimZoom[]).map((z) => (
              <button
                key={z}
                type="button"
                className={`rpduo-sim-seg-btn ${zoom === z ? 'is-active' : ''}`}
                onClick={() => setZoom(z)}
              >
                {z}%
              </button>
            ))}
          </div>

          <div className="rpduo-sim-seg" role="group" aria-label="下屏规格">
            <button
              type="button"
              className={`rpduo-sim-seg-btn ${auxPreset === '980' ? 'is-active' : ''}`}
              onClick={() => setAuxPreset('980')}
              title="980p 4:3 下屏 (1306×980)"
            >
              980p
            </button>
            <button
              type="button"
              className={`rpduo-sim-seg-btn ${auxPreset === '960' ? 'is-active' : ''}`}
              onClick={() => setAuxPreset('960')}
              title="960p 4:3 下屏 (1280×960)"
            >
              960p
            </button>
          </div>

          <div className="rpduo-sim-seg" role="group" aria-label="主题预设">
            {THEME_OPTIONS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`rpduo-sim-seg-btn ${frontendState.theme === t.id ? 'is-active' : ''}`}
                onClick={() => updateGlobalSettings({}, t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={`rpduo-sim-tool-btn ${fitMode === 'native' ? 'is-active' : ''}`}
            onClick={() => setFitMode((m) => (m === 'fit' ? 'native' : 'fit'))}
            title="切换 1:1 逻辑像素大小与自适应窗口缩放"
          >
            {fitMode === 'fit' ? '适应窗口' : '1:1 像素'}
          </button>

          <button
            type="button"
            className={`rpduo-sim-tool-btn ${isHandheldPerf ? 'is-active' : ''}`}
            onClick={() => updateGlobalSettings({ handheldPerfMode: !isHandheldPerf })}
            title="切换掌机轻量渲染模式（关闭高斯模糊与动态 Canvas）"
          >
            性能模式
          </button>

          <button
            type="button"
            className={`rpduo-sim-tool-btn ${showHitboxes ? 'is-active' : ''}`}
            onClick={() => setShowHitboxes((v) => !v)}
            title="高亮显示触控按钮热区（红框表示宽或高小于 32px）"
          >
            热区检测
          </button>

          <button
            type="button"
            className={`rpduo-sim-tool-btn ${simIme ? 'is-active' : ''}`}
            onClick={() => setSimIme((v) => !v)}
            title="模拟 Android 软键盘弹出遮挡测试"
          >
            软键盘
          </button>

          {simIme && (
            <button
              type="button"
              className="rpduo-sim-tool-btn"
              onClick={() => setImeTarget((t) => (t === 'auxiliary' ? 'primary' : 'auxiliary'))}
              title="切换软键盘模拟目标屏幕"
            >
              键盘@{imeTarget === 'auxiliary' ? '下屏' : '上屏'}
            </button>
          )}

          <button
            type="button"
            className="rpduo-sim-tool-btn"
            onClick={reloadScreens}
            title="重载双屏"
          >
            <Icons.Refresh size={13} />
          </button>

          <button type="button" className="rpduo-sim-exit-btn" onClick={onExit}>
            退出 (F10)
          </button>
        </div>
      </header>

      <div ref={stageRef} className={`rpduo-sim-stage ${fitMode === 'native' ? 'is-native-scroll' : ''}`}>
        <div
          className="rpduo-chassis-wrap"
          style={{
            width: Math.round(chassisW * chassisScale),
            height: Math.round(chassisH * chassisScale),
          }}
        >
          <div
            className="rpduo-chassis"
            style={{
              width: chassisW,
              height: chassisH,
              transform: `scale(${chassisScale})`,
              transformOrigin: 'top left',
              ['--sim-pad-x' as string]: `${bezelPadX}px`,
              ['--sim-pad-y' as string]: `${bezelPadY}px`,
              ['--sim-hinge-h' as string]: `${hingeH}px`,
            }}
          >
            {/* 上盖：肩键提示 + 5.5" 16:9 屏 */}
            <div className="rpduo-lid">
              <div className="rpduo-shoulder-row">
                <div className="rpduo-shoulder-group">
                  <button
                    type="button"
                    className="rpduo-shoulder-btn"
                    onClick={() => sendVirtualPad({ kind: 'shoulder', shoulder: 'l2' })}
                    title="L2 · 切换游戏库"
                  >
                    L2
                  </button>
                  <button
                    type="button"
                    className="rpduo-shoulder-btn"
                    onClick={() => sendVirtualPad({ kind: 'shoulder', shoulder: 'l1' })}
                    title="L1 · 切换游戏/应用"
                  >
                    L1
                  </button>
                </div>
                <span className="rpduo-lid-speaker-dots" aria-hidden="true">
                  5.5&quot; AMOLED · 16:9 · {topW}×{topH}
                </span>
                <div className="rpduo-shoulder-group">
                  <button
                    type="button"
                    className="rpduo-shoulder-btn"
                    onClick={() => sendVirtualPad({ kind: 'shoulder', shoulder: 'r1' })}
                    title="R1 · 下一页签/平台"
                  >
                    R1
                  </button>
                  <button
                    type="button"
                    className="rpduo-shoulder-btn"
                    onClick={() => sendVirtualPad({ kind: 'shoulder', shoulder: 'r2' })}
                    title="R2 · 上一页签/平台"
                  >
                    R2
                  </button>
                </div>
              </div>

              <div className="rpduo-screen-bezel is-top" style={{ width: topW, height: topH }}>
                <iframe
                  ref={topIframeRef}
                  title="RP Duo Upper Screen"
                  src={primaryUrl}
                  className="rpduo-screen-iframe"
                  style={{ width: topW, height: topH }}
                  onLoad={() => {
                    syncDebugFlags();
                    syncThemeAndPerf();
                  }}
                />
                {simIme && imeTarget === 'primary' && (
                  <div className="rpduo-sim-ime-overlay" aria-hidden="true">
                    <span>模拟 Android 软键盘（上屏可用高度减半）</span>
                  </div>
                )}
              </div>
            </div>

            {/* 翻盖转轴 */}
            <div className="rpduo-hinge">
              <span className="rpduo-hinge-bar" />
              <span className="rpduo-hinge-led" />
              <span className="rpduo-hinge-brand">RETROID POCKET DUO · VIRTUAL HARDWARE</span>
              <span className="rpduo-hinge-bar" />
            </div>

            {/* 下底座：左侧手柄 + 中央 4.5" 4:3 触控屏 + 右侧 ABXY 手柄 */}
            <div className="rpduo-deck">
              <div className="rpduo-deck-controls is-left">
                <div className="rpduo-dpad" aria-label="虚拟十字键">
                  <button
                    type="button"
                    className="rpduo-dpad-btn is-up"
                    onClick={() => sendVirtualPad({ kind: 'dir', dir: 'up' })}
                    aria-label="上"
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    className="rpduo-dpad-btn is-left"
                    onClick={() => sendVirtualPad({ kind: 'dir', dir: 'left' })}
                    aria-label="左"
                  >
                    ◀
                  </button>
                  <span className="rpduo-dpad-center" />
                  <button
                    type="button"
                    className="rpduo-dpad-btn is-right"
                    onClick={() => sendVirtualPad({ kind: 'dir', dir: 'right' })}
                    aria-label="右"
                  >
                    ▶
                  </button>
                  <button
                    type="button"
                    className="rpduo-dpad-btn is-down"
                    onClick={() => sendVirtualPad({ kind: 'dir', dir: 'down' })}
                    aria-label="下"
                  >
                    ▼
                  </button>
                </div>

                <div className="rpduo-stick" aria-hidden="true">
                  <div className="rpduo-stick-cap" />
                </div>

                <button
                  type="button"
                  className="rpduo-sys-btn"
                  onClick={() => sendVirtualPad({ kind: 'search' })}
                  title="Select · 全局搜索"
                >
                  SELECT
                </button>
              </div>

              <div className="rpduo-screen-bezel is-bottom" style={{ width: botDisplayW, height: botDisplayH }}>
                <div
                  className="rpduo-aux-scaler"
                  style={{
                    width: botW,
                    height: botH,
                    transform: `scale(${botPhysicalScale})`,
                    transformOrigin: 'top left',
                  }}
                >
                  <iframe
                    ref={auxIframeRef}
                    title="RP Duo Lower Screen"
                    src={auxUrl}
                    className="rpduo-screen-iframe"
                    style={{ width: botW, height: botH }}
                    onLoad={() => {
                      syncDebugFlags();
                      syncThemeAndPerf();
                    }}
                  />
                </div>
                {simIme && imeTarget === 'auxiliary' && (
                  <div className="rpduo-sim-ime-overlay" aria-hidden="true">
                    <span>模拟 Android 软键盘（下屏可用高度减半）</span>
                  </div>
                )}
              </div>

              <div className="rpduo-deck-controls is-right">
                <div className="rpduo-abxy" aria-label="虚拟功能键">
                  <button
                    type="button"
                    className="rpduo-face-btn is-y"
                    onClick={() => sendVirtualPad({ kind: 'detail' })}
                    title="Y · 详情"
                  >
                    Y
                  </button>
                  <button
                    type="button"
                    className="rpduo-face-btn is-x"
                    onClick={() => sendVirtualPad({ kind: 'more' })}
                    title="X · 更多 / 切换视图"
                  >
                    X
                  </button>
                  <button
                    type="button"
                    className="rpduo-face-btn is-b"
                    onClick={() => sendVirtualPad({ kind: 'back' })}
                    title="B · 返回"
                  >
                    B
                  </button>
                  <button
                    type="button"
                    className="rpduo-face-btn is-a"
                    onClick={() => sendVirtualPad({ kind: 'confirm' })}
                    title="A · 确认 / 启动"
                  >
                    A
                  </button>
                </div>

                <div className="rpduo-stick" aria-hidden="true">
                  <div className="rpduo-stick-cap" />
                </div>

                <button
                  type="button"
                  className="rpduo-sys-btn"
                  onClick={() => sendVirtualPad({ kind: 'menu' })}
                  title="Start · 游戏菜单 / 设置"
                >
                  START
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
