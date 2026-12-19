import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVitrine } from '../store/VitrineContext';
import { makeFallbackCover, makeFallbackFanart } from '../utils/coverArt';
import { Icons } from './Icons';
import '../styles/launcher-editor.css';

export type EditorZoomKey = '100' | '150' | '200';
export type AlignX = 'left' | 'center' | 'right';
export type AlignY = 'top' | 'center' | 'bottom';
type LayerKey = 'logo' | 'info' | 'queue' | 'global';

export interface LauncherLayoutProfile {
  topNav: {
    height: number;
    padX: number;
    fontSize: number;
    iconSize: number;
    showBrand: boolean;
  };
  logo: {
    x: number;
    y: number;
    width: number;
    height: number;
    alignX: AlignX;
    alignY: AlignY;
    fit: 'contain' | 'cover';
    opacity: number;
  };
  info: {
    x: number;
    bottom: number;
    width: number;
    align: AlignX;
    gap: number;
    titleSize: number;
    metaSize: number;
    synopsisSize: number;
    synopsisLines: number;
    ctaScale: number;
    showTitleWithLogo: boolean;
    showKicker: boolean;
    showSynopsis: boolean;
  };
  queue: {
    padLeft: number;
    bottom: number;
    tileSize: number;
    gap: number;
    focusScale: number;
    focusedLift: number;
    radius: number;
    showText: boolean;
    titleSize: number;
    rightBleed: boolean;
  };
  backdrop: {
    bgOpacity: number;
    scrimOpacity: number;
  };
}

export type LauncherLayoutProfiles = Record<EditorZoomKey, LauncherLayoutProfile>;

const STORAGE_KEY = 'vitrine_launcher_layout_editor_v1';

const ZOOM_SPECS: Record<
  EditorZoomKey,
  { label: string; fullW: number; fullH: number; chromeH: number; desc: string }
> = {
  '100': { label: '100%', fullW: 1920, fullH: 1080, chromeH: 100, desc: '桌面 1080p 基准' },
  '150': { label: '150%', fullW: 1280, fullH: 720, chromeH: 84, desc: '桌面 150% 放大' },
  '200': { label: '200%', fullW: 960, fullH: 540, chromeH: 68, desc: 'RP Duo 5.5" 1080p@200%' },
};

export function getDefaultLauncherLayoutProfiles(): LauncherLayoutProfiles {
  return {
    '100': {
      topNav: { height: 58, padX: 36, fontSize: 15, iconSize: 36, showBrand: true },
      logo: { x: 48, y: 310, width: 520, height: 148, alignX: 'left', alignY: 'bottom', fit: 'contain', opacity: 100 },
      info: {
        x: 48,
        bottom: 280,
        width: 560,
        align: 'left',
        gap: 8,
        titleSize: 18,
        metaSize: 12.5,
        synopsisSize: 13.5,
        synopsisLines: 2,
        ctaScale: 1,
        showTitleWithLogo: true,
        showKicker: true,
        showSynopsis: true,
      },
      queue: {
        padLeft: 48,
        bottom: 24,
        tileSize: 156,
        gap: 14,
        focusScale: 1.24,
        focusedLift: 36,
        radius: 12,
        showText: true,
        titleSize: 12,
        rightBleed: true,
      },
      backdrop: { bgOpacity: 100, scrimOpacity: 90 },
    },
    '150': {
      topNav: { height: 50, padX: 24, fontSize: 14, iconSize: 34, showBrand: true },
      logo: { x: 28, y: 128, width: 420, height: 124, alignX: 'left', alignY: 'bottom', fit: 'contain', opacity: 100 },
      info: {
        x: 28,
        bottom: 196,
        width: 460,
        align: 'left',
        gap: 6,
        titleSize: 16,
        metaSize: 12,
        synopsisSize: 12.5,
        synopsisLines: 2,
        ctaScale: 0.94,
        showTitleWithLogo: true,
        showKicker: true,
        showSynopsis: true,
      },
      queue: {
        padLeft: 28,
        bottom: 18,
        tileSize: 112,
        gap: 12,
        focusScale: 1.2,
        focusedLift: 24,
        radius: 10,
        showText: true,
        titleSize: 11.5,
        rightBleed: true,
      },
      backdrop: { bgOpacity: 100, scrimOpacity: 92 },
    },
    '200': {
      topNav: { height: 44, padX: 16, fontSize: 13.5, iconSize: 32, showBrand: false },
      logo: { x: 20, y: 52, width: 320, height: 112, alignX: 'left', alignY: 'bottom', fit: 'contain', opacity: 100 },
      info: {
        x: 20,
        bottom: 144,
        width: 420,
        align: 'left',
        gap: 5,
        titleSize: 14.5,
        metaSize: 11.5,
        synopsisSize: 12,
        synopsisLines: 2,
        ctaScale: 0.88,
        showTitleWithLogo: true,
        showKicker: true,
        showSynopsis: true,
      },
      queue: {
        padLeft: 20,
        bottom: 14,
        tileSize: 82,
        gap: 10,
        focusScale: 1.18,
        focusedLift: 16,
        radius: 9,
        showText: true,
        titleSize: 11,
        rightBleed: true,
      },
      backdrop: { bgOpacity: 100, scrimOpacity: 92 },
    },
  };
}

function loadSavedProfiles(): LauncherLayoutProfiles {
  const defaults = getDefaultLauncherLayoutProfiles();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<LauncherLayoutProfiles>;
    (['100', '150', '200'] as EditorZoomKey[]).forEach((k) => {
      if (parsed[k]) {
        defaults[k] = {
          topNav: { ...defaults[k].topNav, ...(parsed[k]?.topNav || {}) },
          logo: { ...defaults[k].logo, ...(parsed[k]?.logo || {}) },
          info: { ...defaults[k].info, ...(parsed[k]?.info || {}) },
          queue: { ...defaults[k].queue, ...(parsed[k]?.queue || {}) },
          backdrop: { ...defaults[k].backdrop, ...(parsed[k]?.backdrop || {}) },
        };
      }
    });
  } catch {
    // ignore corrupt storage
  }
  return defaults;
}

const SliderRow: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (val: number) => void;
}> = ({ label, value, min, max, step = 1, unit = '', onChange }) => (
  <div className="lle-ctrl">
    <div className="lle-ctrl-head">
      <span>{label}</span>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <input
          type="number"
          className="lle-ctrl-num"
          value={value}
          min={min}
          max={max}
          step={step}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n)) onChange(n);
          }}
        />
        {unit && <span style={{ fontSize: 10.5, color: 'rgba(248,250,252,0.5)' }}>{unit}</span>}
      </span>
    </div>
    <input
      type="range"
      className="lle-ctrl-range"
      value={value}
      min={min}
      max={max}
      step={step}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  </div>
);

interface LauncherLayoutEditorProps {
  open: boolean;
  onClose: () => void;
}

export const LauncherLayoutEditor: React.FC<LauncherLayoutEditorProps> = ({ open, onClose }) => {
  const { launcherGames, games, selectedGameId, getMergedGameDisplay, showToast } = useVitrine();
  const [profiles, setProfiles] = useState<LauncherLayoutProfiles>(() => loadSavedProfiles());
  const [zoomKey, setZoomKey] = useState<EditorZoomKey>('200');
  const [layer, setLayer] = useState<LayerKey>('logo');
  const [showGuides, setShowGuides] = useState(true);
  const [showGrid, setShowGrid] = useState(false);
  const [deductChrome, setDeductChrome] = useState(false);
  const [focusedIdx, setFocusedIdx] = useState(0);
  const [previewGameIdx, setPreviewGameIdx] = useState(0);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');

  const stageViewportRef = useRef<HTMLDivElement>(null);
  const [canvasScale, setCanvasScale] = useState(0.7);
  const dragRef = useRef<{
    kind: 'move-logo' | 'resize-logo' | 'move-info' | 'move-queue';
    startX: number;
    startY: number;
    orig: LauncherLayoutProfile;
  } | null>(null);

  const previewList = useMemo(() => {
    const src = launcherGames.length > 0 ? launcherGames : games;
    return src.slice(0, 14).map((g) => getMergedGameDisplay(g));
  }, [launcherGames, games, getMergedGameDisplay]);

  useEffect(() => {
    if (!open || previewList.length === 0) return;
    const hit = previewList.findIndex((g) => g.id === selectedGameId);
    if (hit >= 0) {
      setPreviewGameIdx(hit);
      setFocusedIdx(hit);
    }
  }, [open, selectedGameId, previewList.length]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(profiles));
    } catch {
      // ignore quota error
    }
  }, [profiles]);

  const spec = ZOOM_SPECS[zoomKey];
  const canvasW = spec.fullW;
  const canvasH = deductChrome ? spec.fullH - spec.chromeH : spec.fullH;
  const profile = profiles[zoomKey];

  useEffect(() => {
    if (!open) return;
    const el = stageViewportRef.current;
    if (!el) return;
    const measure = () => {
      const availW = Math.max(200, el.clientWidth - 36);
      const availH = Math.max(160, el.clientHeight - 36);
      setCanvasScale(Math.min(1.15, availW / canvasW, availH / canvasH));
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [open, canvasW, canvasH]);

  const patchProfile = useCallback(
    <K extends keyof LauncherLayoutProfile>(section: K, patch: Partial<LauncherLayoutProfile[K]>) => {
      setProfiles((prev) => ({
        ...prev,
        [zoomKey]: {
          ...prev[zoomKey],
          [section]: {
            ...prev[zoomKey][section],
            ...patch,
          },
        },
      }));
    },
    [zoomKey]
  );

  // 舞台拖拽与缩放手势
  useEffect(() => {
    if (!open) return;
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = Math.round((e.clientX - d.startX) / Math.max(0.1, canvasScale));
      const dy = Math.round((e.clientY - d.startY) / Math.max(0.1, canvasScale));
      if (d.kind === 'move-logo') {
        patchProfile('logo', {
          x: Math.max(0, Math.min(canvasW - 40, d.orig.logo.x + dx)),
          y: Math.max(0, Math.min(canvasH - 40, d.orig.logo.y + dy)),
        });
      } else if (d.kind === 'resize-logo') {
        patchProfile('logo', {
          width: Math.max(60, Math.min(canvasW, d.orig.logo.width + dx)),
          height: Math.max(36, Math.min(canvasH, d.orig.logo.height + dy)),
        });
      } else if (d.kind === 'move-info') {
        patchProfile('info', {
          x: Math.max(0, Math.min(canvasW - 120, d.orig.info.x + dx)),
          bottom: Math.max(0, Math.min(canvasH - 60, d.orig.info.bottom - dy)),
        });
      } else if (d.kind === 'move-queue') {
        patchProfile('queue', {
          padLeft: Math.max(0, Math.min(200, d.orig.queue.padLeft + dx)),
          bottom: Math.max(0, Math.min(Math.round(canvasH * 0.6), d.orig.queue.bottom - dy)),
        });
      }
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [open, canvasScale, canvasW, canvasH, patchProfile]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (importOpen) setImportOpen(false);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, importOpen, onClose]);

  if (!open) return null;

  const game = previewList[previewGameIdx] || previewList[0];
  const bgUrl = game
    ? game.media?.fanart || game.media?.screenshot || game.media?.miximage || makeFallbackFanart(game.title, game.platformShort, game.accent)
    : '';
  const wheelUrl = game?.media?.wheel;
  const q = profile.queue;
  const railAvailW = canvasW - q.padLeft;
  const extraShift = ((q.focusScale - 1) * q.tileSize) / 2;
  const fullIconsFit = Math.max(1, Math.floor((railAvailW - extraShift * 2 + q.gap) / (q.tileSize + q.gap)));
  const exactIconsFit = (railAvailW - extraShift * 2 + q.gap) / (q.tileSize + q.gap);

  const logoJustify =
    profile.logo.alignX === 'left' ? 'flex-start' : profile.logo.alignX === 'right' ? 'flex-end' : 'center';
  const logoItems =
    profile.logo.alignY === 'top' ? 'flex-start' : profile.logo.alignY === 'bottom' ? 'flex-end' : 'center';
  const logoObjPos = `${profile.logo.alignX} ${profile.logo.alignY}`;

  const infoAlignItems =
    profile.info.align === 'left' ? 'flex-start' : profile.info.align === 'right' ? 'flex-end' : 'center';

  const startDrag = (
    e: React.PointerEvent,
    kind: 'move-logo' | 'resize-logo' | 'move-info' | 'move-queue',
    targetLayer: LayerKey
  ) => {
    e.stopPropagation();
    setLayer(targetLayer);
    dragRef.current = {
      kind,
      startX: e.clientX,
      startY: e.clientY,
      orig: profile,
    };
  };

  const buildExportPayload = () => ({
    version: 1,
    exportedAt: new Date().toISOString(),
    previewCanvasMode: deductChrome ? 'browser_chrome_deducted' : 'fullscreen_native',
    profiles,
  });

  const handleCopyForAI = async () => {
    const payload = buildExportPayload();
    const summary = [
      '以下是我在「启动页布局编辑器」中调整好的 100% / 150% / 200% 三档参数，请按此数值应用到启动页：',
      '```json',
      JSON.stringify(payload, null, 2),
      '```',
    ].join('\n');
    try {
      await navigator.clipboard.writeText(summary);
      showToast('已复制 3 档布局参数（可直接粘贴给 AI）');
    } catch {
      setImportText(JSON.stringify(payload, null, 2));
      setImportOpen(true);
      showToast('浏览器限制剪贴板，已展开文本框供手动复制');
    }
  };

  const handleExportFile = () => {
    const blob = new Blob([JSON.stringify(buildExportPayload(), null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vitrine-launcher-layout-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出 launcher-layout JSON');
  };

  const handleImportApply = () => {
    try {
      const cleaned = importText.trim().replace(/^```json\s*/i, '').replace(/```$/, '');
      const parsed = JSON.parse(cleaned);
      const src = parsed.profiles || parsed;
      const defaults = getDefaultLauncherLayoutProfiles();
      (['100', '150', '200'] as EditorZoomKey[]).forEach((k) => {
        if (src[k]) {
          defaults[k] = {
            topNav: { ...defaults[k].topNav, ...(src[k].topNav || {}) },
            logo: { ...defaults[k].logo, ...(src[k].logo || {}) },
            info: { ...defaults[k].info, ...(src[k].info || {}) },
            queue: { ...defaults[k].queue, ...(src[k].queue || {}) },
            backdrop: { ...defaults[k].backdrop, ...(src[k].backdrop || {}) },
          };
        }
      });
      setProfiles(defaults);
      setImportOpen(false);
      showToast('已导入并应用布局参数');
    } catch (err) {
      showToast(`JSON 解析失败: ${(err as Error).message}`);
    }
  };

  const handleCopyFrom100 = () => {
    const ratio = zoomKey === '200' ? 0.5 : zoomKey === '150' ? 2 / 3 : 1;
    const base = profiles['100'];
    setProfiles((prev) => ({
      ...prev,
      [zoomKey]: {
        topNav: {
          ...base.topNav,
          height: Math.round(base.topNav.height * (ratio === 0.5 ? 0.76 : 0.86)),
          padX: Math.round(base.topNav.padX * ratio),
        },
        logo: {
          ...base.logo,
          x: Math.round(base.logo.x * ratio),
          y: Math.round(base.logo.y * ratio),
          width: Math.round(base.logo.width * ratio),
          height: Math.round(base.logo.height * ratio),
        },
        info: {
          ...base.info,
          x: Math.round(base.info.x * ratio),
          bottom: Math.round(base.info.bottom * ratio),
          width: Math.round(base.info.width * ratio),
        },
        queue: {
          ...base.queue,
          padLeft: Math.round(base.queue.padLeft * ratio),
          bottom: Math.round(base.queue.bottom * ratio),
          tileSize: Math.round(base.queue.tileSize * (ratio === 0.5 ? 0.6 : 0.75)),
          gap: Math.round(base.queue.gap * (ratio === 0.5 ? 0.72 : 0.85)),
          focusedLift: Math.round(base.queue.focusedLift * ratio),
        },
        backdrop: { ...base.backdrop },
      },
    }));
    showToast(`已按比例从 100% 复制到 ${zoomKey}%`);
  };

  const alignOptions: Array<{ ax: AlignX; ay: AlignY; glyph: string; title: string }> = [
    { ax: 'left', ay: 'top', glyph: '↖', title: '左上' },
    { ax: 'center', ay: 'top', glyph: '↑', title: '中上' },
    { ax: 'right', ay: 'top', glyph: '↗', title: '右上' },
    { ax: 'left', ay: 'center', glyph: '←', title: '左中' },
    { ax: 'center', ay: 'center', glyph: '·', title: '居中' },
    { ax: 'right', ay: 'center', glyph: '→', title: '右中' },
    { ax: 'left', ay: 'bottom', glyph: '↙', title: '左下' },
    { ax: 'center', ay: 'bottom', glyph: '↓', title: '中下' },
    { ax: 'right', ay: 'bottom', glyph: '↘', title: '右下' },
  ];

  return (
    <div className="lle-backdrop" onClick={onClose}>
      <div className="lle-shell" onClick={(e) => e.stopPropagation()}>
        {/* 顶栏 */}
        <header className="lle-head">
          <div className="lle-head-left">
            <div>
              <div className="lle-kicker">VITRINE · LAUNCHER STUDIO (F9)</div>
              <div className="lle-title">启动页布局编辑器</div>
            </div>
          </div>

          <div className="lle-head-mid">
            <div className="lle-seg" role="tablist" aria-label="缩放档位">
              {(['100', '150', '200'] as EditorZoomKey[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={zoomKey === k}
                  className={`lle-seg-btn ${zoomKey === k ? 'is-active' : ''}`}
                  onClick={() => setZoomKey(k)}
                >
                  {ZOOM_SPECS[k].label} · {ZOOM_SPECS[k].fullW}×
                  {deductChrome ? ZOOM_SPECS[k].fullH - ZOOM_SPECS[k].chromeH : ZOOM_SPECS[k].fullH}
                </button>
              ))}
            </div>
          </div>

          <div className="lle-head-right">
            <button type="button" className="btn-primary btn-sm" onClick={handleCopyForAI}>
              复制参数给 AI
            </button>
            <button type="button" className="btn-ghost btn-sm" onClick={onClose}>
              <Icons.Close size={14} />
              <span>关闭</span>
            </button>
          </div>
        </header>

        {/* 主体：左实时画布 + 右检查器 */}
        <div className="lle-body">
          <div className="lle-stage-col">
            <div className="lle-stage-bar">
              <div className="lle-stage-group">
                <button
                  type="button"
                  className={`lle-chip-toggle ${showGuides ? 'is-active' : ''}`}
                  onClick={() => setShowGuides((v) => !v)}
                >
                  区域框
                </button>
                <button
                  type="button"
                  className={`lle-chip-toggle ${showGrid ? 'is-active' : ''}`}
                  onClick={() => setShowGrid((v) => !v)}
                >
                  三分网格
                </button>
                <button
                  type="button"
                  className={`lle-chip-toggle ${deductChrome ? 'is-active' : ''}`}
                  onClick={() => setDeductChrome((v) => !v)}
                  title="模拟浏览器地址栏占用后的实际可视高度"
                >
                  扣浏览器栏 ({deductChrome ? `-${spec.chromeH}px` : '全屏'})
                </button>
              </div>

              <div className="lle-stage-group">
                <span>预览游戏：</span>
                <button
                  type="button"
                  className="lle-chip-toggle"
                  onClick={() => setPreviewGameIdx((i) => (i - 1 + previewList.length) % Math.max(1, previewList.length))}
                >
                  ‹
                </button>
                <select
                  className="select-field"
                  style={{ width: 170, padding: '3px 8px', fontSize: 11.5 }}
                  value={previewGameIdx}
                  onChange={(e) => {
                    const idx = Number(e.target.value);
                    setPreviewGameIdx(idx);
                    setFocusedIdx(idx);
                  }}
                >
                  {previewList.map((g, i) => (
                    <option key={g.id} value={i}>
                      {g.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="lle-chip-toggle"
                  onClick={() => setPreviewGameIdx((i) => (i + 1) % Math.max(1, previewList.length))}
                >
                  ›
                </button>
              </div>
            </div>

            <div className="lle-stage-viewport" ref={stageViewportRef}>
              <div
                className="lle-canvas-holder"
                style={{
                  width: Math.round(canvasW * canvasScale),
                  height: Math.round(canvasH * canvasScale),
                }}
              >
                <div
                  className="lle-canvas"
                  style={{
                    width: canvasW,
                    height: canvasH,
                    transform: `scale(${canvasScale})`,
                  }}
                >
                  {/* 背景图与遮罩 */}
                  {bgUrl && (
                    <div
                      className="lle-canvas-bg"
                      style={{
                        backgroundImage: `url("${bgUrl}")`,
                        opacity: profile.backdrop.bgOpacity / 100,
                      }}
                    />
                  )}
                  <div
                    className="lle-canvas-scrim"
                    style={{ opacity: profile.backdrop.scrimOpacity / 100 }}
                  />
                  {showGrid && <div className="lle-canvas-grid" />}

                  {/* 顶栏 */}
                  <div
                    className="lle-canvas-topnav"
                    style={{
                      height: profile.topNav.height,
                      paddingLeft: profile.topNav.padX,
                      paddingRight: profile.topNav.padX,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                      {profile.topNav.showBrand && (
                        <span style={{ fontWeight: 800, fontSize: Math.max(11, profile.topNav.fontSize - 2), letterSpacing: '0.18em' }}>
                          VITRINE
                        </span>
                      )}
                      <span style={{ fontWeight: 800, fontSize: profile.topNav.fontSize, color: '#fff', borderBottom: '2px solid #fff', paddingBottom: 2 }}>
                        游戏
                      </span>
                      <span style={{ fontWeight: 600, fontSize: profile.topNav.fontSize, color: 'rgba(248,250,252,0.58)' }}>
                        应用
                      </span>
                      <span style={{ fontWeight: 600, fontSize: profile.topNav.fontSize, color: 'rgba(248,250,252,0.58)' }}>
                        游戏库
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      {[Icons.Search, Icons.Settings, Icons.User].map((Ico, i) => (
                        <span
                          key={i}
                          style={{
                            width: profile.topNav.iconSize,
                            height: profile.topNav.iconSize,
                            borderRadius: '50%',
                            background: i === 2 ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.06)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <Ico size={Math.round(profile.topNav.iconSize * 0.45)} />
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* 可拖拽层 1：LOGO 图片显示区域 */}
                  <div
                    className={`lle-layer-box is-logo ${showGuides ? 'has-outline' : ''} ${layer === 'logo' ? 'is-selected' : ''}`}
                    style={{
                      left: profile.logo.x,
                      top: profile.logo.y,
                      width: profile.logo.width,
                      height: profile.logo.height,
                      display: 'flex',
                      alignItems: logoItems,
                      justifyContent: logoJustify,
                      zIndex: 18,
                    }}
                    onPointerDown={(e) => startDrag(e, 'move-logo', 'logo')}
                  >
                    {showGuides && (
                      <span className="lle-layer-tag">
                        LOGO · {profile.logo.width}×{profile.logo.height} ({profile.logo.x},{profile.logo.y})
                      </span>
                    )}
                    {wheelUrl ? (
                      <img
                        src={wheelUrl}
                        alt={game?.title}
                        draggable={false}
                        style={{
                          width: profile.logo.fit === 'cover' ? '100%' : 'auto',
                          height: profile.logo.fit === 'cover' ? '100%' : 'auto',
                          maxWidth: '100%',
                          maxHeight: '100%',
                          objectFit: profile.logo.fit,
                          objectPosition: logoObjPos,
                          opacity: profile.logo.opacity / 100,
                          filter: 'drop-shadow(0 8px 20px rgba(0,0,0,0.68))',
                          pointerEvents: 'none',
                        }}
                      />
                    ) : (
                      <div
                        style={{
                          fontSize: Math.max(20, Math.round(profile.logo.height * 0.36)),
                          fontWeight: 900,
                          textAlign: profile.logo.alignX,
                          width: '100%',
                          opacity: profile.logo.opacity / 100,
                        }}
                      >
                        {game?.title || '游戏 LOGO 占位'}
                      </div>
                    )}
                    {showGuides && (
                      <div
                        className="lle-resize-handle"
                        onPointerDown={(e) => startDrag(e, 'resize-logo', 'logo')}
                        title="拖拽调整 LOGO 显示区域大小"
                      />
                    )}
                  </div>

                  {/* 可拖拽层 2：上屏信息 */}
                  <div
                    className={`lle-layer-box is-info ${showGuides ? 'has-outline' : ''} ${layer === 'info' ? 'is-selected' : ''}`}
                    style={{
                      left: profile.info.x,
                      bottom: profile.info.bottom,
                      width: profile.info.width,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: infoAlignItems,
                      textAlign: profile.info.align,
                      gap: profile.info.gap,
                      zIndex: 17,
                    }}
                    onPointerDown={(e) => startDrag(e, 'move-info', 'info')}
                  >
                    {showGuides && (
                      <span className="lle-layer-tag">
                        上屏信息 · 宽{profile.info.width} · 底距{profile.info.bottom}
                      </span>
                    )}
                    {(profile.info.showTitleWithLogo || !wheelUrl) && (
                      <div style={{ fontSize: profile.info.titleSize, fontWeight: 800, lineHeight: 1.15 }}>
                        {game?.title || '游戏标题'}
                      </div>
                    )}
                    {profile.info.showKicker && (
                      <div
                        style={{
                          fontSize: profile.info.metaSize,
                          fontWeight: 700,
                          color: 'rgba(248,250,252,0.7)',
                        }}
                      >
                        {(game?.platformName || 'PLATFORM').toUpperCase()} · {game?.releaseDate || '—'}
                        {game?.developer ? ` · ${game.developer}` : ''}
                      </div>
                    )}
                    {profile.info.showSynopsis && profile.info.synopsisLines > 0 && (
                      <div
                        style={{
                          fontSize: profile.info.synopsisSize,
                          lineHeight: 1.45,
                          color: 'rgba(248,250,252,0.78)',
                          display: '-webkit-box',
                          WebkitLineClamp: profile.info.synopsisLines,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                        }}
                      >
                        {game?.synopsis || '游戏简介预览文字，用于测试不同缩放倍率下的换行与高度占用。'}
                      </div>
                    )}
                    <div
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 8,
                        marginTop: 4,
                        transform: `scale(${profile.info.ctaScale})`,
                        transformOrigin:
                          profile.info.align === 'right'
                            ? 'right center'
                            : profile.info.align === 'center'
                              ? 'center center'
                              : 'left center',
                      }}
                    >
                      <span
                        style={{
                          padding: '8px 18px',
                          borderRadius: 999,
                          background: '#ffffff',
                          color: '#090b0f',
                          fontWeight: 800,
                          fontSize: 13.5,
                        }}
                      >
                        ▶ 开始游玩
                      </span>
                      <span
                        style={{
                          width: 34,
                          height: 34,
                          borderRadius: '50%',
                          border: '1px solid rgba(255,255,255,0.28)',
                          background: 'rgba(255,255,255,0.08)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontWeight: 800,
                        }}
                      >
                        ···
                      </span>
                    </div>
                  </div>

                  {/* 可拖拽层 3：游戏队列 */}
                  <div
                    className={`lle-layer-box is-queue ${showGuides ? 'has-outline' : ''} ${layer === 'queue' ? 'is-selected' : ''}`}
                    style={{
                      left: 0,
                      right: 0,
                      bottom: q.bottom,
                      paddingLeft: q.padLeft,
                      paddingRight: q.rightBleed ? 0 : q.padLeft,
                      paddingTop: Math.max(8, Math.round((q.focusScale - 1) * q.tileSize + q.focusedLift)),
                      overflow: 'hidden',
                      zIndex: 16,
                    }}
                    onPointerDown={(e) => startDrag(e, 'move-queue', 'queue')}
                  >
                    {showGuides && (
                      <span className="lle-layer-tag" style={{ left: q.padLeft }}>
                        游戏队列 · {q.tileSize}px · 距{q.gap}px · 底距{q.bottom}px
                      </span>
                    )}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'flex-end',
                        gap: q.gap,
                        width: 'max-content',
                      }}
                    >
                      {previewList.map((item, idx) => {
                        const isFocus = idx === focusedIdx;
                        const cover =
                          item.media?.cover || makeFallbackCover(item.title, item.titleEn, item.platformShort, item.accent);
                        const edge = isFocus ? Math.round(q.tileSize * q.focusScale) : q.tileSize;
                        return (
                          <div
                            key={item.id}
                            style={{
                              width: edge,
                              flex: '0 0 auto',
                              display: 'flex',
                              flexDirection: 'column',
                              alignItems: 'center',
                              gap: 5,
                              transform: isFocus ? `translateY(-${q.focusedLift}px)` : undefined,
                            }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setFocusedIdx(idx);
                              setPreviewGameIdx(idx);
                            }}
                          >
                            <div
                              style={{
                                width: edge,
                                height: edge,
                                borderRadius: q.radius,
                                overflow: 'hidden',
                                border: isFocus ? '2px solid #ffffff' : '1px solid rgba(255,255,255,0.16)',
                                boxShadow: isFocus ? '0 10px 26px rgba(0,0,0,0.65)' : undefined,
                                background: '#12151d',
                              }}
                            >
                              <img
                                src={cover}
                                alt={item.title}
                                draggable={false}
                                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                              />
                            </div>
                            {q.showText && (
                              <div
                                style={{
                                  width: '100%',
                                  fontSize: q.titleSize,
                                  fontWeight: isFocus ? 700 : 500,
                                  color: isFocus ? '#fff' : 'rgba(248,250,252,0.72)',
                                  whiteSpace: 'nowrap',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  textAlign: 'center',
                                }}
                              >
                                {item.title}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="lle-stage-status">
              <span>
                画布 {canvasW}×{canvasH} CSS px（预览缩放 {Math.round(canvasScale * 100)}%）· 直接在画布上拖拽各区域框可移动，拖 LOGO 右下角橙色方块可缩放
              </span>
              <span>
                队列当前约容纳 <strong>{fullIconsFit}</strong> 张完整（含右端露出 ≈ {exactIconsFit.toFixed(1)} 张）
              </span>
            </div>
          </div>

          {/* 右侧参数检查器 */}
          <aside className="lle-inspector">
            <div className="lle-layer-tabs" role="tablist">
              {(
                [
                  { id: 'logo', label: 'LOGO' },
                  { id: 'info', label: '上屏信息' },
                  { id: 'queue', label: '游戏队列' },
                  { id: 'global', label: '顶栏/背景' },
                ] as Array<{ id: LayerKey; label: string }>
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={layer === t.id}
                  className={`lle-layer-tab ${layer === t.id ? 'is-active' : ''}`}
                  onClick={() => setLayer(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="lle-inspector-scroll vitrine-scroll">
              {layer === 'logo' && (
                <>
                  <div className="lle-section">
                    <div className="lle-section-title">
                      <span>LOGO 对齐（九宫格）</span>
                      <span>{profile.logo.alignX} / {profile.logo.alignY}</span>
                    </div>
                    <div className="lle-align-wrap">
                      <div className="lle-anchor-grid">
                        {alignOptions.map((opt) => {
                          const active =
                            profile.logo.alignX === opt.ax && profile.logo.alignY === opt.ay;
                          return (
                            <button
                              key={`${opt.ax}-${opt.ay}`}
                              type="button"
                              title={opt.title}
                              className={`lle-anchor-btn ${active ? 'is-active' : ''}`}
                              onClick={() => patchProfile('logo', { alignX: opt.ax, alignY: opt.ay })}
                            >
                              {opt.glyph}
                            </button>
                          );
                        })}
                      </div>
                      <div className="lle-quick-row">
                        <button
                          type="button"
                          className="lle-chip-toggle"
                          onClick={() => patchProfile('logo', { y: profile.topNav.height + 6 })}
                        >
                          贴顶栏下缘
                        </button>
                        <button
                          type="button"
                          className="lle-chip-toggle"
                          onClick={() => patchProfile('logo', { x: profile.info.x })}
                        >
                          左对齐信息
                        </button>
                        <button
                          type="button"
                          className="lle-chip-toggle"
                          onClick={() => {
                            const infoTopEst = canvasH - profile.info.bottom - 120;
                            const topY = profile.topNav.height + 6;
                            patchProfile('logo', {
                              x: profile.info.x,
                              y: topY,
                              width: Math.min(profile.info.width, canvasW - profile.info.x - 20),
                              height: Math.max(48, Math.round(infoTopEst - topY)),
                            });
                          }}
                        >
                          撑满上方空区
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="lle-section">
                    <div className="lle-section-title">显示区域坐标与大小</div>
                    <div className="lle-ctrl-grid2">
                      <SliderRow label="左距 X" value={profile.logo.x} min={0} max={canvasW - 40} unit="px" onChange={(v) => patchProfile('logo', { x: v })} />
                      <SliderRow label="顶距 Y" value={profile.logo.y} min={0} max={canvasH - 40} unit="px" onChange={(v) => patchProfile('logo', { y: v })} />
                    </div>
                    <div className="lle-ctrl-grid2">
                      <SliderRow label="宽度 W" value={profile.logo.width} min={60} max={canvasW} unit="px" onChange={(v) => patchProfile('logo', { width: v })} />
                      <SliderRow label="高度 H" value={profile.logo.height} min={36} max={Math.round(canvasH * 0.7)} unit="px" onChange={(v) => patchProfile('logo', { height: v })} />
                    </div>
                    <div className="lle-toggle-row">
                      <span>填充模式</span>
                      <div className="lle-seg">
                        {(['contain', 'cover'] as const).map((m) => (
                          <button
                            key={m}
                            type="button"
                            className={`lle-seg-btn ${profile.logo.fit === m ? 'is-active' : ''}`}
                            onClick={() => patchProfile('logo', { fit: m })}
                          >
                            {m === 'contain' ? '完整' : '铺满'}
                          </button>
                        ))}
                      </div>
                    </div>
                    <SliderRow label="不透明度" value={profile.logo.opacity} min={20} max={100} unit="%" onChange={(v) => patchProfile('logo', { opacity: v })} />
                  </div>
                </>
              )}

              {layer === 'info' && (
                <>
                  <div className="lle-section">
                    <div className="lle-section-title">位置与对齐</div>
                    <div className="lle-ctrl-grid2">
                      <SliderRow label="左距 X" value={profile.info.x} min={0} max={canvasW - 120} unit="px" onChange={(v) => patchProfile('info', { x: v })} />
                      <SliderRow label="底距" value={profile.info.bottom} min={0} max={canvasH - 80} unit="px" onChange={(v) => patchProfile('info', { bottom: v })} />
                    </div>
                    <SliderRow label="区域宽度" value={profile.info.width} min={180} max={Math.min(1100, canvasW)} unit="px" onChange={(v) => patchProfile('info', { width: v })} />
                    <div className="lle-toggle-row">
                      <span>文字对齐</span>
                      <div className="lle-seg">
                        {(['left', 'center', 'right'] as AlignX[]).map((a) => (
                          <button
                            key={a}
                            type="button"
                            className={`lle-seg-btn ${profile.info.align === a ? 'is-active' : ''}`}
                            onClick={() => patchProfile('info', { align: a })}
                          >
                            {a === 'left' ? '左' : a === 'center' ? '中' : '右'}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="lle-section">
                    <div className="lle-section-title">字号 / 行数 / 按钮</div>
                    <div className="lle-ctrl-grid2">
                      <SliderRow label="标题字号" value={profile.info.titleSize} min={12} max={36} step={0.5} unit="px" onChange={(v) => patchProfile('info', { titleSize: v })} />
                      <SliderRow label="信息字号" value={profile.info.metaSize} min={9} max={20} step={0.5} unit="px" onChange={(v) => patchProfile('info', { metaSize: v })} />
                    </div>
                    <div className="lle-ctrl-grid2">
                      <SliderRow label="简介字号" value={profile.info.synopsisSize} min={10} max={20} step={0.5} unit="px" onChange={(v) => patchProfile('info', { synopsisSize: v })} />
                      <SliderRow label="简介行数" value={profile.info.synopsisLines} min={0} max={4} unit="行" onChange={(v) => patchProfile('info', { synopsisLines: v })} />
                    </div>
                    <div className="lle-ctrl-grid2">
                      <SliderRow label="行间距" value={profile.info.gap} min={0} max={20} unit="px" onChange={(v) => patchProfile('info', { gap: v })} />
                      <SliderRow label="按钮缩放" value={profile.info.ctaScale} min={0.7} max={1.3} step={0.02} unit="×" onChange={(v) => patchProfile('info', { ctaScale: v })} />
                    </div>
                    <label className="lle-toggle-row">
                      <span>有 LOGO 时仍显示标题</span>
                      <input type="checkbox" checked={profile.info.showTitleWithLogo} onChange={(e) => patchProfile('info', { showTitleWithLogo: e.target.checked })} />
                    </label>
                    <label className="lle-toggle-row">
                      <span>显示平台/日期/厂商</span>
                      <input type="checkbox" checked={profile.info.showKicker} onChange={(e) => patchProfile('info', { showKicker: e.target.checked })} />
                    </label>
                    <label className="lle-toggle-row">
                      <span>显示简介</span>
                      <input type="checkbox" checked={profile.info.showSynopsis} onChange={(e) => patchProfile('info', { showSynopsis: e.target.checked })} />
                    </label>
                  </div>
                </>
              )}

              {layer === 'queue' && (
                <>
                  <div className="lle-metric-pill">
                    当前 <strong>{zoomKey}%</strong> 画布下约显示 <strong>{fullIconsFit}</strong> 张完整图标（右端含半图 ≈ <strong>{exactIconsFit.toFixed(1)}</strong> 张）
                  </div>
                  <div className="lle-section">
                    <div className="lle-section-title">位置与尺寸</div>
                    <div className="lle-ctrl-grid2">
                      <SliderRow label="左距" value={q.padLeft} min={0} max={140} unit="px" onChange={(v) => patchProfile('queue', { padLeft: v })} />
                      <SliderRow label="底距" value={q.bottom} min={0} max={260} unit="px" onChange={(v) => patchProfile('queue', { bottom: v })} />
                    </div>
                    <SliderRow label="图标边长" value={q.tileSize} min={44} max={240} unit="px" onChange={(v) => patchProfile('queue', { tileSize: v })} />
                    <div className="lle-ctrl-grid2">
                      <SliderRow label="间隔" value={q.gap} min={4} max={32} unit="px" onChange={(v) => patchProfile('queue', { gap: v })} />
                      <SliderRow label="圆角" value={q.radius} min={0} max={28} unit="px" onChange={(v) => patchProfile('queue', { radius: v })} />
                    </div>
                    <div className="lle-ctrl-grid2">
                      <SliderRow label="聚焦放大" value={q.focusScale} min={1} max={1.45} step={0.02} unit="×" onChange={(v) => patchProfile('queue', { focusScale: v })} />
                      <SliderRow label="聚焦上浮" value={q.focusedLift} min={0} max={60} unit="px" onChange={(v) => patchProfile('queue', { focusedLift: v })} />
                    </div>
                    <SliderRow label="标题字号" value={q.titleSize} min={9} max={18} step={0.5} unit="px" onChange={(v) => patchProfile('queue', { titleSize: v })} />
                    <label className="lle-toggle-row">
                      <span>显示图标下方名称</span>
                      <input type="checkbox" checked={q.showText} onChange={(e) => patchProfile('queue', { showText: e.target.checked })} />
                    </label>
                    <label className="lle-toggle-row">
                      <span>右端贴边露出半图</span>
                      <input type="checkbox" checked={q.rightBleed} onChange={(e) => patchProfile('queue', { rightBleed: e.target.checked })} />
                    </label>
                  </div>
                </>
              )}

              {layer === 'global' && (
                <>
                  <div className="lle-section">
                    <div className="lle-section-title">顶栏（当前 {zoomKey}% 档）</div>
                    <div className="lle-ctrl-grid2">
                      <SliderRow label="顶栏高度" value={profile.topNav.height} min={32} max={84} unit="px" onChange={(v) => patchProfile('topNav', { height: v })} />
                      <SliderRow label="左右边距" value={profile.topNav.padX} min={6} max={72} unit="px" onChange={(v) => patchProfile('topNav', { padX: v })} />
                    </div>
                    <div className="lle-ctrl-grid2">
                      <SliderRow label="文字字号" value={profile.topNav.fontSize} min={11} max={20} step={0.5} unit="px" onChange={(v) => patchProfile('topNav', { fontSize: v })} />
                      <SliderRow label="图标按钮" value={profile.topNav.iconSize} min={24} max={46} unit="px" onChange={(v) => patchProfile('topNav', { iconSize: v })} />
                    </div>
                    <label className="lle-toggle-row">
                      <span>显示 VITRINE 品牌字</span>
                      <input type="checkbox" checked={profile.topNav.showBrand} onChange={(e) => patchProfile('topNav', { showBrand: e.target.checked })} />
                    </label>
                  </div>
                  <div className="lle-section">
                    <div className="lle-section-title">背景与遮罩</div>
                    <SliderRow label="背景图透明度" value={profile.backdrop.bgOpacity} min={0} max={100} unit="%" onChange={(v) => patchProfile('backdrop', { bgOpacity: v })} />
                    <SliderRow label="暗色遮罩强度" value={profile.backdrop.scrimOpacity} min={0} max={100} unit="%" onChange={(v) => patchProfile('backdrop', { scrimOpacity: v })} />
                  </div>
                </>
              )}

              {importOpen && (
                <div className="lle-section">
                  <div className="lle-section-title">
                    <span>导入 / 手动复制 JSON</span>
                    <button type="button" className="lle-chip-toggle" onClick={() => setImportOpen(false)}>
                      收起
                    </button>
                  </div>
                  <textarea
                    className="textarea-field"
                    style={{ height: 120, fontFamily: 'monospace', fontSize: 11 }}
                    value={importText}
                    onChange={(e) => setImportText(e.target.value)}
                    placeholder="粘贴之前导出的 JSON..."
                  />
                  <button type="button" className="btn-primary btn-sm" onClick={handleImportApply}>
                    应用 JSON
                  </button>
                </div>
              )}
            </div>

            <div className="lle-foot">
              <div className="lle-foot-row">
                {zoomKey !== '100' && (
                  <button type="button" className="btn-ghost btn-sm" onClick={handleCopyFrom100}>
                    按比例从 100% 同步
                  </button>
                )}
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  onClick={() => {
                    const def = getDefaultLauncherLayoutProfiles()[zoomKey];
                    setProfiles((prev) => ({ ...prev, [zoomKey]: def }));
                    showToast(`已重置 ${zoomKey}% 档为默认`);
                  }}
                >
                  重置当前档
                </button>
              </div>
              <div className="lle-foot-row">
                <button type="button" className="btn-secondary btn-sm" style={{ flex: 1 }} onClick={handleExportFile}>
                  导出 JSON
                </button>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  style={{ flex: 1 }}
                  onClick={() => {
                    setImportText(JSON.stringify(buildExportPayload(), null, 2));
                    setImportOpen((v) => !v);
                  }}
                >
                  导入/查看
                </button>
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
};
