import React, { useEffect, useState } from 'react';
import {
  type HotkeyModifier,
  type RetroInputProfile,
  formatKeyCodeLabel,
} from '../utils/retroarchPreset';

interface RetroInputConfigModalProps {
  profile: RetroInputProfile;
  onChange: (next: RetroInputProfile) => void;
  onReset: () => void;
  onClose: () => void;
  isWasmCore?: boolean;
}

type BindTarget =
  | { group: 'p1'; key: keyof RetroInputProfile['p1']; label: string }
  | { group: 'hotkeys'; key: keyof RetroInputProfile['hotkeys']; label: string };

const P1_FIELDS: Array<{ key: keyof RetroInputProfile['p1']; label: string }> = [
  { key: 'up', label: '上 (Up)' },
  { key: 'down', label: '下 (Down)' },
  { key: 'left', label: '左 (Left)' },
  { key: 'right', label: '右 (Right)' },
  { key: 'a', label: 'A 键' },
  { key: 'b', label: 'B 键' },
  { key: 'select', label: 'Select' },
  { key: 'start', label: 'Start' },
  { key: 'turboA', label: 'A 连发 (X 映射)' },
  { key: 'turboB', label: 'B 连发 (Y 映射)' },
];

const HOTKEY_FIELDS: Array<{ key: keyof RetroInputProfile['hotkeys']; label: string }> = [
  { key: 'exit', label: '退出模拟器' },
  { key: 'pause', label: '暂停 / 继续' },
  { key: 'reset', label: '重置游戏' },
  { key: 'saveState', label: '保存即时存档' },
  { key: 'loadState', label: '读取即时存档' },
  { key: 'slotDec', label: '存档槽位 -1' },
  { key: 'slotInc', label: '存档槽位 +1' },
  { key: 'fastForward', label: '快进切换' },
  { key: 'fullscreen', label: '全屏切换' },
  { key: 'mute', label: '静音切换' },
  { key: 'menuToggle', label: '显示 / 隐藏顶栏' },
  { key: 'frameAdvance', label: '单帧步进 (暂停时)' },
];

const MODIFIER_OPTIONS: Array<{ value: HotkeyModifier; label: string }> = [
  { value: 'ctrl', label: 'Ctrl (默认)' },
  { value: 'alt', label: 'Alt' },
  { value: 'shift', label: 'Shift' },
  { value: 'none', label: '无修饰键 (直按)' },
];

const MODIFIER_ONLY_CODES = new Set([
  'ControlLeft',
  'ControlRight',
  'ShiftLeft',
  'ShiftRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
]);

export const RetroInputConfigModal: React.FC<RetroInputConfigModalProps> = ({
  profile,
  onChange,
  onReset,
  onClose,
  isWasmCore,
}) => {
  const [listening, setListening] = useState<BindTarget | null>(null);

  useEffect(() => {
    if (!listening) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (MODIFIER_ONLY_CODES.has(e.code)) return;

      if (listening.group === 'p1') {
        onChange({
          ...profile,
          p1: { ...profile.p1, [listening.key]: e.code },
        });
      } else {
        onChange({
          ...profile,
          hotkeys: { ...profile.hotkeys, [listening.key]: e.code },
        });
      }
      setListening(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [listening, onChange, profile]);

  const modPrefix =
    profile.hotkeyModifier === 'none'
      ? ''
      : `${profile.hotkeyModifier.toUpperCase()} + `;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 200,
        background: 'rgba(2, 6, 23, 0.78)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="detail-card"
        style={{
          width: '100%',
          maxWidth: 760,
          maxHeight: '88vh',
          overflowY: 'auto',
          gap: 14,
          background: 'rgba(15, 23, 42, 0.96)',
          border: '1px solid rgba(148, 163, 184, 0.28)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <div>
            <h3 style={{ fontSize: 16, margin: 0 }}>键位与热键设置 (RetroArch 同步)</h3>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '4px 0 0' }}>
              默认预设与 retroarch.cfg 一致；点击任意按钮后按键盘新键即可修改，自动保存到本地。
              {isWasmCore ? '（Wasm 核心修改 P1 键位需重启/重进核心生效，热键实时生效）' : ''}
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn-secondary btn-sm" onClick={onReset}>
              恢复 retroarch.cfg 默认
            </button>
            <button className="btn-primary btn-sm" onClick={onClose}>
              完成
            </button>
          </div>
        </div>

        {/* 视频与连发选项 */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
            gap: 10,
            padding: 10,
            borderRadius: 10,
            background: 'rgba(255,255,255,0.03)',
            border: '1px solid rgba(255,255,255,0.08)',
          }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            <span style={{ color: 'var(--text-muted)' }}>热键启用键 (enable_hotkey)</span>
            <select
              className="btn-secondary btn-sm"
              style={{ textAlign: 'left' }}
              value={profile.hotkeyModifier}
              onChange={(e) =>
                onChange({ ...profile, hotkeyModifier: e.target.value as HotkeyModifier })
              }
            >
              {MODIFIER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            <span style={{ color: 'var(--text-muted)' }}>画面比例 (4:3 默认)</span>
            <select
              className="btn-secondary btn-sm"
              style={{ textAlign: 'left' }}
              value={profile.aspectRatio}
              onChange={(e) =>
                onChange({ ...profile, aspectRatio: e.target.value as '4:3' | '16:9' })
              }
            >
              <option value="4:3">4:3 (retroarch 1.3333)</option>
              <option value="16:9">16:9 宽屏拉伸</option>
            </select>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            <span style={{ color: 'var(--text-muted)' }}>双线性平滑 (video_smooth)</span>
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() => onChange({ ...profile, videoSmooth: !profile.videoSmooth })}
            >
              {profile.videoSmooth ? '开启 (平滑)' : '关闭 (像素锐利)'}
            </button>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            <span style={{ color: 'var(--text-muted)' }}>连发周期 (帧数, 默认 6)</span>
            <input
              type="number"
              min={2}
              max={30}
              className="btn-secondary btn-sm"
              value={profile.turboPeriod}
              onChange={(e) =>
                onChange({
                  ...profile,
                  turboPeriod: Math.max(2, Math.min(30, Number(e.target.value) || 6)),
                })
              }
            />
          </label>
        </div>

        {/* P1 键位 + 热键 */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 14 }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>P1 控制按键</div>
            <div style={{ display: 'grid', gap: 6 }}>
              {P1_FIELDS.map((f) => {
                const active = listening?.group === 'p1' && listening.key === f.key;
                return (
                  <div
                    key={f.key}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '5px 10px',
                      borderRadius: 8,
                      background: 'rgba(255,255,255,0.03)',
                    }}
                  >
                    <span style={{ fontSize: 12.5 }}>{f.label}</span>
                    <button
                      type="button"
                      className={active ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
                      style={{ minWidth: 96 }}
                      onClick={() =>
                        setListening(active ? null : { group: 'p1', key: f.key, label: f.label })
                      }
                    >
                      {active ? '请按键盘...' : formatKeyCodeLabel(profile.p1[f.key])}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
              功能热键（按住 {profile.hotkeyModifier === 'none' ? '无需修饰键' : profile.hotkeyModifier.toUpperCase()}）
            </div>
            <div style={{ display: 'grid', gap: 6 }}>
              {HOTKEY_FIELDS.map((f) => {
                const active = listening?.group === 'hotkeys' && listening.key === f.key;
                return (
                  <div
                    key={f.key}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '5px 10px',
                      borderRadius: 8,
                      background: 'rgba(255,255,255,0.03)',
                    }}
                  >
                    <span style={{ fontSize: 12.5 }}>{f.label}</span>
                    <button
                      type="button"
                      className={active ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
                      style={{ minWidth: 124 }}
                      onClick={() =>
                        setListening(active ? null : { group: 'hotkeys', key: f.key, label: f.label })
                      }
                    >
                      {active
                        ? '请按键盘...'
                        : `${modPrefix}${formatKeyCodeLabel(profile.hotkeys[f.key])}`}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
          手柄热键（与 retroarch.cfg 一致）：按住 <strong>Start</strong> 再按{' '}
          <strong>Select</strong>=退出 · <strong>X</strong>=存档 · <strong>A</strong>=读档 ·{' '}
          <strong>Y</strong>=菜单栏切换 · <strong>RB</strong>=截图。
        </div>
      </div>
    </div>
  );
};
