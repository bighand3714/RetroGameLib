/**
 * 对齐用户上传的 retroarch.cfg 配置预设：
 * - 视频：4:3 (1.3333)、video_smooth = false (像素最近邻)
 * - P1 按键：W/S/A/D 方向，K=A，M=B，V=Select，B=Start，J=连发A，N=连发B
 * - 热键前导键：Ctrl (input_enable_hotkey = "ctrl")
 *   Ctrl+Esc 退出 · Ctrl+P 暂停 · Ctrl+H 重置 · Ctrl+C 存状态 · Ctrl+V 读状态
 *   Ctrl+F6/F7 槽位-/+ · Ctrl+X 快进 · Ctrl+F 全屏 · Ctrl+F9 静音 · Ctrl+F1 菜单 · Ctrl+K 单帧步进
 */

export type HotkeyModifier = 'ctrl' | 'alt' | 'shift' | 'none';

export interface RetroInputProfile {
  p1: {
    up: string;
    down: string;
    left: string;
    right: string;
    a: string;
    b: string;
    select: string;
    start: string;
    turboA: string;
    turboB: string;
  };
  hotkeyModifier: HotkeyModifier;
  hotkeys: {
    exit: string;
    pause: string;
    reset: string;
    saveState: string;
    loadState: string;
    slotDec: string;
    slotInc: string;
    fastForward: string;
    fullscreen: string;
    mute: string;
    menuToggle: string;
    frameAdvance: string;
  };
  videoSmooth: boolean;
  aspectRatio: '4:3' | '16:9';
  turboPeriod: number;
}

const STORAGE_KEY = 'vitrine_retroarch_input_v1';

export const DEFAULT_RETROARCH_PROFILE: RetroInputProfile = {
  p1: {
    up: 'KeyW',
    down: 'KeyS',
    left: 'KeyA',
    right: 'KeyD',
    a: 'KeyK',
    b: 'KeyM',
    select: 'KeyV',
    start: 'KeyB',
    turboA: 'KeyJ',
    turboB: 'KeyN',
  },
  hotkeyModifier: 'ctrl',
  hotkeys: {
    exit: 'Escape',
    pause: 'KeyP',
    reset: 'KeyH',
    saveState: 'KeyC',
    loadState: 'KeyV',
    slotDec: 'F6',
    slotInc: 'F7',
    fastForward: 'KeyX',
    fullscreen: 'KeyF',
    mute: 'F9',
    menuToggle: 'F1',
    frameAdvance: 'KeyK',
  },
  videoSmooth: false,
  aspectRatio: '4:3',
  turboPeriod: 6,
};

export function loadRetroInputProfile(): RetroInputProfile {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_RETROARCH_PROFILE;
    const parsed = JSON.parse(raw) as Partial<RetroInputProfile>;
    return {
      ...DEFAULT_RETROARCH_PROFILE,
      ...parsed,
      p1: { ...DEFAULT_RETROARCH_PROFILE.p1, ...(parsed.p1 || {}) },
      hotkeys: { ...DEFAULT_RETROARCH_PROFILE.hotkeys, ...(parsed.hotkeys || {}) },
    };
  } catch {
    return DEFAULT_RETROARCH_PROFILE;
  }
}

export function saveRetroInputProfile(profile: RetroInputProfile): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // ignore
  }
}

export function resetRetroInputProfile(): RetroInputProfile {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  return DEFAULT_RETROARCH_PROFILE;
}

export function formatKeyCodeLabel(code: string): string {
  if (!code) return '无';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  const map: Record<string, string> = {
    Escape: 'Esc',
    Enter: 'Enter',
    Space: 'Space',
    ShiftLeft: 'L-Shift',
    ShiftRight: 'R-Shift',
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
    Slash: '/',
    Comma: ',',
  };
  return map[code] || code;
}

export function codeToRetroArchKey(code: string): string {
  if (!code) return 'nul';
  if (code.startsWith('Key')) return code.slice(3).toLowerCase();
  if (code.startsWith('Digit')) return `num${code.slice(5)}`;
  if (/^F\d{1,2}$/.test(code)) return code.toLowerCase();
  const map: Record<string, string> = {
    Escape: 'escape',
    Enter: 'enter',
    Space: 'space',
    ShiftLeft: 'lshift',
    ShiftRight: 'rshift',
    ArrowUp: 'up',
    ArrowDown: 'down',
    ArrowLeft: 'left',
    ArrowRight: 'right',
    Slash: 'slash',
    Comma: 'comma',
  };
  return map[code] || code.toLowerCase();
}

export function isHotkeyModifierActive(e: KeyboardEvent, mod: HotkeyModifier): boolean {
  if (mod === 'ctrl') return e.ctrlKey;
  if (mod === 'alt') return e.altKey;
  if (mod === 'shift') return e.shiftKey;
  return true;
}

export function buildRetroArchCoreConfig(profile: RetroInputProfile): Record<string, string | number | boolean> {
  return {
    aspect_ratio_index: profile.aspectRatio === '4:3' ? 22 : 1,
    video_aspect_ratio: profile.aspectRatio === '4:3' ? 1.3333 : 1.7778,
    video_aspect_ratio_auto: false,
    video_smooth: profile.videoSmooth,
    audio_mute_enable: false,
    rewind_enable: false,
    savestate_auto_index: false,
    savestate_auto_load: false,
    savestate_auto_save: false,
    input_turbo_enable: true,
    input_turbo_period: profile.turboPeriod,
    input_enable_hotkey: profile.hotkeyModifier === 'none' ? 'nul' : profile.hotkeyModifier,
    input_player1_up: codeToRetroArchKey(profile.p1.up),
    input_player1_down: codeToRetroArchKey(profile.p1.down),
    input_player1_left: codeToRetroArchKey(profile.p1.left),
    input_player1_right: codeToRetroArchKey(profile.p1.right),
    input_player1_a: codeToRetroArchKey(profile.p1.a),
    input_player1_b: codeToRetroArchKey(profile.p1.b),
    input_player1_select: codeToRetroArchKey(profile.p1.select),
    input_player1_start: codeToRetroArchKey(profile.p1.start),
    input_player1_x: codeToRetroArchKey(profile.p1.turboA),
    input_player1_y: codeToRetroArchKey(profile.p1.turboB),
    input_exit_emulator: codeToRetroArchKey(profile.hotkeys.exit),
    input_pause_toggle: codeToRetroArchKey(profile.hotkeys.pause),
    input_reset: codeToRetroArchKey(profile.hotkeys.reset),
    input_save_state: codeToRetroArchKey(profile.hotkeys.saveState),
    input_load_state: codeToRetroArchKey(profile.hotkeys.loadState),
    input_state_slot_decrease: codeToRetroArchKey(profile.hotkeys.slotDec),
    input_state_slot_increase: codeToRetroArchKey(profile.hotkeys.slotInc),
    input_toggle_fast_forward: codeToRetroArchKey(profile.hotkeys.fastForward),
    input_toggle_fullscreen: codeToRetroArchKey(profile.hotkeys.fullscreen),
    input_audio_mute: codeToRetroArchKey(profile.hotkeys.mute),
    input_menu_toggle: codeToRetroArchKey(profile.hotkeys.menuToggle),
    input_frame_advance: codeToRetroArchKey(profile.hotkeys.frameAdvance),
  };
}
