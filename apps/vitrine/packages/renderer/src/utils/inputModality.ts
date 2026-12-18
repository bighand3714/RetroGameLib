import { useEffect, useSyncExternalStore } from 'react';

/**
 * 最近一次使用的输入来源：
 * - keyboard：显示键盘按键提示（1 / 2 / Enter / I / P / F10）
 * - gamepad：显示手柄按键提示（L1 / L2 / A / Y / +）
 *
 * 页面任意键盘按键、手柄连接或手柄按键/摇杆/十字键的新触发都会自动切换提示，
 * 不需要用户在设置里手动选择。
 */
export type InputModality = 'keyboard' | 'gamepad';

export interface InputHints {
  /** 游戏 ↔ 应用（启动页顶部胶囊）：键盘 1，手柄 L1 */
  switchLauncherTab: string;
  /** 启动页 ↔ 游戏库 */
  toggleLibrary: string;
  /** 启动 / 确认选中项 */
  launch: string;
  /** 返回 / 关闭 */
  back: string;
  /** 打开详情页 */
  detail: string;
  /** 快捷菜单 ⋯ / 列表图块切换 */
  more: string;
  /** 打开独立设置 / 游戏菜单 */
  menu: string;
  /** 平台/页签左右切换 */
  pageCycle: string;
  /** 全局搜索 */
  search: string;
  /** 方向移动 */
  dpad: string;
  /** 双屏模式（仅键盘支持） */
  dualScreen: string | null;
}

export const INPUT_HINTS: Record<InputModality, InputHints> = {
  keyboard: {
    switchLauncherTab: '1',
    toggleLibrary: '2',
    launch: 'Enter',
    back: 'Esc',
    detail: 'I',
    more: 'M',
    menu: 'P',
    pageCycle: '[ / ]',
    search: '/',
    dpad: '方向键',
    dualScreen: 'F10',
  },
  gamepad: {
    switchLauncherTab: 'L1',
    toggleLibrary: 'L2',
    launch: 'A',
    back: 'B',
    detail: 'Y',
    more: 'X',
    menu: '+',
    pageCycle: 'R1 / R2',
    search: 'Select',
    dpad: '十字键/摇杆',
    dualScreen: null,
  },
};

const listeners = new Set<() => void>();
let modality: InputModality = 'keyboard';

function setModality(next: InputModality): void {
  if (modality === next) return;
  modality = next;
  listeners.forEach((listener) => listener());
}

/** 键盘按键触发，切换到键盘提示 */
export function markKeyboardInput(): void {
  setModality('keyboard');
}

/** 手柄输入触发，切换到游戏手柄提示 */
export function markGamepadInput(): void {
  setModality('gamepad');
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): InputModality {
  return modality;
}

function getServerSnapshot(): InputModality {
  return 'keyboard';
}

/** 订阅当前输入来源（组件内使用） */
export function useInputModality(): InputModality {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/** 订阅当前输入来源对应的按键提示 */
export function useInputHints(): InputHints {
  return INPUT_HINTS[useInputModality()];
}

const AXIS_ACTIVE_THRESHOLD = 0.65;
const BUTTON_ACTIVE = (button: GamepadButton) => button.pressed || button.value > 0.5;

interface PadActivitySnapshot {
  id: string;
  buttons: boolean[];
  axes: boolean[];
}

/**
 * 全局输入来源检测器，在应用根部挂载一次即可。
 *
 * - 键盘：任意 keydown 立即切回键盘提示。
 * - 手柄：gamepadconnected 或任一按键从松开变为按下、任一摇杆/扳机越过阈值的新动作
 *   立即切到手柄提示；用「新触发」而不是「当前有输入」判断，避免摇杆停留在死区外时
 *   持续把提示抢回手柄。
 */
export function useInputModalityDetector(): void {
  useEffect(() => {
    let frame = 0;
    let disposed = false;
    const padStates = new Map<number, PadActivitySnapshot>();

    const onKeyDown = () => markKeyboardInput();
    const onGamepadConnected = () => markGamepadInput();

    const poll = () => {
      if (disposed) return;
      const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
      const present = new Set<number>();

      for (const pad of pads) {
        if (!pad) continue;
        present.add(pad.index);
        const nextButtons = pad.buttons.map(BUTTON_ACTIVE);
        const nextAxes = (pad.axes || []).map((axis) => Math.abs(axis) > AXIS_ACTIVE_THRESHOLD);
        const previous = padStates.get(pad.index);

        if (!previous || previous.id !== pad.id) {
          padStates.set(pad.index, { id: pad.id, buttons: nextButtons, axes: nextAxes });
          // 首次发现连接时若已有输入（如为了唤醒手柄而按住按键），也视为手柄输入
          if (nextButtons.some(Boolean) || nextAxes.some(Boolean)) markGamepadInput();
          continue;
        }

        const buttonTriggered = nextButtons.some((active, i) => active && !previous.buttons[i]);
        const axisTriggered = nextAxes.some((active, i) => active && !previous.axes[i]);
        padStates.set(pad.index, { id: pad.id, buttons: nextButtons, axes: nextAxes });
        if (buttonTriggered || axisTriggered) markGamepadInput();
      }

      for (const index of Array.from(padStates.keys())) {
        if (!present.has(index)) padStates.delete(index);
      }

      frame = requestAnimationFrame(poll);
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('gamepadconnected', onGamepadConnected);
    frame = requestAnimationFrame(poll);

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('gamepadconnected', onGamepadConnected);
    };
  }, []);
}
