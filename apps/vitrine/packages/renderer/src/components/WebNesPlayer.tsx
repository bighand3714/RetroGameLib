import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Controller, NES, type EmulatorData } from 'jsnes';
import { unzipSync } from 'fflate';
import type { LibraryGameItem, LibraryReleaseItem } from '@vitrine/core';
import { vitrineClient } from '../api/vitrineClient';
import { getActiveProfile } from '../api/authStorage';
import { getCachedRom, putCachedRom } from '../utils/opfsCache';
import {
  type RetroInputProfile,
  formatKeyCodeLabel,
  isHotkeyModifierActive,
  loadRetroInputProfile,
  resetRetroInputProfile,
  saveRetroInputProfile,
} from '../utils/retroarchPreset';
import { RetroInputConfigModal } from './RetroInputConfigModal';

interface WebNesPlayerProps {
  game: LibraryGameItem;
  release?: LibraryReleaseItem;
  backendOnline: boolean;
  initialRomBytes?: Uint8Array;
  initialRomFilename?: string;
  onCached?: (releaseId: string) => void;
  onExit: (playedSeconds: number) => void;
}

const NES_WIDTH = 256;
const NES_HEIGHT = 240;
const AUDIO_BUFFER_SIZE = 8192;

function isInesHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 16 &&
    bytes[0] === 0x4e && // N
    bytes[1] === 0x45 && // E
    bytes[2] === 0x53 && // S
    bytes[3] === 0x1a
  );
}

function extractNesRomBytes(raw: Uint8Array): Uint8Array {
  if (raw.length === 0) {
    throw new Error('ROM 文件为 0 字节（测试夹具占位文件），请在下方选择本地 .nes 或 .zip 文件运行。');
  }
  // ZIP archive (PK\x03\x04)
  if (raw.length >= 4 && raw[0] === 0x50 && raw[1] === 0x4b) {
    const files = unzipSync(raw);
    const entries = Object.entries(files);
    const nesEntry =
      entries.find(([name]) => name.toLowerCase().endsWith('.nes')) ||
      entries.find(([, data]) => isInesHeader(data));
    if (!nesEntry) {
      throw new Error('ZIP 压缩包内未找到有效的 .nes 文件（需包含 NES\\x1a 文件头）。');
    }
    if (!isInesHeader(nesEntry[1])) {
      throw new Error(`压缩包内文件 ${nesEntry[0]} 不是有效 iNES ROM。`);
    }
    return nesEntry[1];
  }

  if (!isInesHeader(raw)) {
    throw new Error('不是有效的 iNES (.nes) ROM 文件（缺少 NES\\x1a 文件头）。');
  }
  return raw;
}

export const WebNesPlayer: React.FC<WebNesPlayerProps> = ({
  game,
  release,
  backendOnline,
  initialRomBytes,
  initialRomFilename,
  onCached,
  onExit,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const nesRef = useRef<NES | null>(null);
  const rafRef = useRef<number>(0);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioNodeRef = useRef<ScriptProcessorNode | null>(null);
  const audioRingL = useRef<Float32Array>(new Float32Array(AUDIO_BUFFER_SIZE));
  const audioRingR = useRef<Float32Array>(new Float32Array(AUDIO_BUFFER_SIZE));
  const audioWriteIdx = useRef(0);
  const audioReadIdx = useRef(0);
  const startedAtRef = useRef<number>(Date.now());
  const pausedRef = useRef(false);
  const mutedRef = useRef(false);
  const fastForwardRef = useRef(false);
  const padButtonsRef = useRef<Record<number, boolean>>({});
  const padHotkeyPrevRef = useRef<Record<string, boolean>>({});
  const turboHeldRef = useRef<{ a: boolean; b: boolean }>({ a: false, b: false });
  const manualHeldRef = useRef<{ a: boolean; b: boolean }>({ a: false, b: false });
  const turboPulseRef = useRef<{ a: boolean; b: boolean }>({ a: false, b: false });
  const turboTickRef = useRef(0);

  const [profile, setProfile] = useState<RetroInputProfile>(() => loadRetroInputProfile());
  const profileRef = useRef<RetroInputProfile>(profile);
  const [stateSlot, setStateSlot] = useState(0);
  const stateSlotRef = useRef(0);
  const [fastForward, setFastForward] = useState(false);
  const [toolbarVisible, setToolbarVisible] = useState(true);
  const [hotkeyModalOpen, setHotkeyModalOpen] = useState(false);
  const hotkeyModalOpenRef = useRef(false);

  const [status, setStatus] = useState<'loading' | 'ready' | 'running' | 'error'>('loading');
  const [errorMsg, setErrorMsg] = useState('');
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  const [showTouchPad, setShowTouchPad] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 900 || 'ontouchstart' in window : false
  );
  const [romSourceLabel, setRomSourceLabel] = useState(release?.filename || '未加载 ROM');
  const [stateNotice, setStateNotice] = useState('');

  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  useEffect(() => {
    stateSlotRef.current = stateSlot;
  }, [stateSlot]);

  useEffect(() => {
    hotkeyModalOpenRef.current = hotkeyModalOpen;
  }, [hotkeyModalOpen]);

  const localProfileId = getActiveProfile()?.id || 'legacy';
  const getStateStorageKey = useCallback(
    (slot = stateSlotRef.current) => `vitrine_fc_state_${localProfileId}_${game.id}_slot_${slot}`,
    [game.id, localProfileId]
  );

  const stopEmulation = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    if (audioNodeRef.current) {
      try {
        audioNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      audioNodeRef.current = null;
    }
    if (audioCtxRef.current) {
      try {
        audioCtxRef.current.close();
      } catch {
        // ignore
      }
      audioCtxRef.current = null;
    }
  }, []);

  const initAudio = useCallback(() => {
    if (audioCtxRef.current) {
      if (audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume().catch(() => {});
      }
      return audioCtxRef.current.sampleRate;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return 44100;
    const ctx = new AudioCtx();
    const proc = ctx.createScriptProcessor(1024, 0, 2);
    proc.onaudioprocess = (ev) => {
      const outL = ev.outputBuffer.getChannelData(0);
      const outR = ev.outputBuffer.getChannelData(1);
      const len = outL.length;
      if (pausedRef.current || mutedRef.current) {
        outL.fill(0);
        outR.fill(0);
        return;
      }
      for (let i = 0; i < len; i++) {
        if (audioReadIdx.current !== audioWriteIdx.current) {
          outL[i] = audioRingL.current[audioReadIdx.current];
          outR[i] = audioRingR.current[audioReadIdx.current];
          audioReadIdx.current = (audioReadIdx.current + 1) % AUDIO_BUFFER_SIZE;
        } else {
          outL[i] = 0;
          outR[i] = 0;
        }
      }
    };
    proc.connect(ctx.destination);
    audioCtxRef.current = ctx;
    audioNodeRef.current = proc;
    return ctx.sampleRate;
  }, []);

  const startNesWithBytes = useCallback(
    (rawBytes: Uint8Array, sourceLabel: string) => {
      stopEmulation();
      const romBytes = extractNesRomBytes(rawBytes);
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx2d = canvas.getContext('2d');
      if (!ctx2d) return;

      const imageData = ctx2d.createImageData(NES_WIDTH, NES_HEIGHT);
      const buf32 = new Uint32Array(imageData.data.buffer);
      const sampleRate = initAudio();

      const nes = new NES({
        emulateSound: true,
        sampleRate,
        onFrame: (frameBuffer) => {
          for (let i = 0; i < NES_WIDTH * NES_HEIGHT; i++) {
            buf32[i] = 0xff000000 | frameBuffer[i];
          }
          ctx2d.putImageData(imageData, 0, 0);
        },
        onAudioSample: (left, right) => {
          const nextWrite = (audioWriteIdx.current + 1) % AUDIO_BUFFER_SIZE;
          if (nextWrite !== audioReadIdx.current) {
            audioRingL.current[audioWriteIdx.current] = left;
            audioRingR.current[audioWriteIdx.current] = right;
            audioWriteIdx.current = nextWrite;
          }
        },
      });

      nes.loadROM(romBytes);
      nesRef.current = nes;
      startedAtRef.current = Date.now();
      pausedRef.current = false;
      setPaused(false);
      setRomSourceLabel(sourceLabel);
      setErrorMsg('');
      setStatus('running');

      const syncGamepadToNes = () => {
        const pad = navigator.getGamepads ? navigator.getGamepads()[0] : null;
        if (!pad) return;
        const isStandard = pad.mapping === 'standard';
        const selectPressed = isStandard
          ? Boolean(pad.buttons?.[8]?.pressed)
          : Boolean(pad.buttons?.[8]?.pressed || pad.buttons?.[6]?.pressed);
        const startPressed = isStandard
          ? Boolean(pad.buttons?.[9]?.pressed)
          : Boolean(pad.buttons?.[9]?.pressed || pad.buttons?.[7]?.pressed);

        // 与 retroarch.cfg 手柄热键同步：按住 Start + Select/A/X/Y/RB
        const checkPadHotkey = (id: string, active: boolean, fn: () => void) => {
          const was = Boolean(padHotkeyPrevRef.current[id]);
          padHotkeyPrevRef.current[id] = active;
          if (active && !was) fn();
        };

        if (startPressed) {
          checkPadHotkey('exit', selectPressed, () => actionsRef.current.exit());
          checkPadHotkey('load', Boolean(pad.buttons?.[0]?.pressed), () =>
            actionsRef.current.loadState()
          );
          checkPadHotkey('save', Boolean(pad.buttons?.[2]?.pressed), () =>
            actionsRef.current.saveState()
          );
          checkPadHotkey('menu', Boolean(pad.buttons?.[3]?.pressed), () =>
            actionsRef.current.toggleToolbar()
          );
          checkPadHotkey('shot', Boolean(pad.buttons?.[5]?.pressed), () =>
            actionsRef.current.captureScreenshot()
          );
          return;
        }
        padHotkeyPrevRef.current = {};

        const axisX = pad.axes?.[0] ?? 0;
        const axisY = pad.axes?.[1] ?? 0;
        const mapping: Array<[number, boolean]> = [
          [Controller.BUTTON_A, Boolean(pad.buttons?.[0]?.pressed)],
          [Controller.BUTTON_B, Boolean(pad.buttons?.[2]?.pressed || pad.buttons?.[1]?.pressed)],
          [Controller.BUTTON_SELECT, selectPressed],
          [Controller.BUTTON_START, startPressed],
          [Controller.BUTTON_UP, Boolean(pad.buttons?.[12]?.pressed || axisY < -0.5)],
          [Controller.BUTTON_DOWN, Boolean(pad.buttons?.[13]?.pressed || axisY > 0.5)],
          [Controller.BUTTON_LEFT, Boolean(pad.buttons?.[14]?.pressed || axisX < -0.5)],
          [Controller.BUTTON_RIGHT, Boolean(pad.buttons?.[15]?.pressed || axisX > 0.5)],
        ];
        for (const [btn, isDown] of mapping) {
          const prev = Boolean(padButtonsRef.current[btn]);
          if (isDown !== prev) {
            padButtonsRef.current[btn] = isDown;
            if (isDown) nes.buttonDown(1, btn as 0);
            else nes.buttonUp(1, btn as 0);
          }
        }
      };

      const applyTurboTick = () => {
        turboTickRef.current += 1;
        const period = Math.max(2, profileRef.current.turboPeriod || 6);
        const half = Math.max(1, Math.floor(period / 2));
        const pulse = turboTickRef.current % period < half;

        const nextA = turboHeldRef.current.a && pulse;
        if (nextA !== turboPulseRef.current.a) {
          turboPulseRef.current.a = nextA;
          if (!manualHeldRef.current.a) {
            if (nextA) nes.buttonDown(1, Controller.BUTTON_A);
            else nes.buttonUp(1, Controller.BUTTON_A);
          }
        }

        const nextB = turboHeldRef.current.b && pulse;
        if (nextB !== turboPulseRef.current.b) {
          turboPulseRef.current.b = nextB;
          if (!manualHeldRef.current.b) {
            if (nextB) nes.buttonDown(1, Controller.BUTTON_B);
            else nes.buttonUp(1, Controller.BUTTON_B);
          }
        }
      };

      const frameIntervalMs = 1000 / 60;
      let lastTick = performance.now();
      let accumulator = 0;

      const loop = (now: number) => {
        rafRef.current = requestAnimationFrame(loop);
        if (pausedRef.current || document.visibilityState !== 'visible') {
          lastTick = now;
          return;
        }
        const dt = Math.min(64, now - lastTick);
        lastTick = now;
        accumulator += dt;
        const steps = fastForwardRef.current ? 3 : 1;
        while (accumulator >= frameIntervalMs) {
          syncGamepadToNes();
          for (let s = 0; s < steps; s++) {
            applyTurboTick();
            nes.frame();
          }
          accumulator -= frameIntervalMs;
        }
      };
      rafRef.current = requestAnimationFrame(loop);
    },
    [initAudio, stopEmulation]
  );

  // 自动从 OPFS 缓存或服务端拉取 FC ROM
  useEffect(() => {
    let cancelled = false;
    const boot = async () => {
      if (initialRomBytes) {
        try {
          startNesWithBytes(initialRomBytes, initialRomFilename || `${game.titleEn}.nes`);
        } catch (err: unknown) {
          setStatus('error');
          setErrorMsg((err as Error).message || '加载卡包 ROM 失败');
        }
        return;
      }
      if (release) {
        const cached = await getCachedRom(release.id);
        if (cached && cached.byteLength > 0) {
          try {
            if (!cancelled) startNesWithBytes(cached, release.filename);
            return;
          } catch {
            // fallback to network
          }
        }
      }
      if (!backendOnline || !release) {
        setStatus('error');
        setErrorMsg('当前处于离线/演示模式，请在下方选择本地 .nes 或 .zip 文件直接试玩 FC 游戏。');
        return;
      }
      if (release.sizeBytes === 0) {
        setStatus('error');
        setErrorMsg(`服务端「${release.filename}」为 0 字节测试夹具文件，请在下方选择本地真实 .nes / .zip 文件运行。`);
        return;
      }
      try {
        setStatus('loading');
        const bytes = await vitrineClient.fetchRomBytes(release.id);
        if (cancelled) return;
        await putCachedRom(release.id, release.filename, bytes);
        onCached?.(release.id);
        // OPFS 写入期间若已关闭启动层，不再启动已卸载组件的游戏循环与音频
        if (cancelled) return;
        startNesWithBytes(bytes, release.filename);
      } catch (err: unknown) {
        if (cancelled) return;
        setStatus('error');
        setErrorMsg((err as Error).message || '加载服务端 ROM 失败');
      }
    };
    boot();
    return () => {
      cancelled = true;
      stopEmulation();
    };
  }, [backendOnline, game.titleEn, initialRomBytes, initialRomFilename, onCached, release, startNesWithBytes, stopEmulation]);

  // 键盘按键映射 + RetroArch 热键（完全匹配 retroarch.cfg）
  useEffect(() => {
    const resolveP1Control = (
      code: string,
      p: RetroInputProfile
    ): { type: 'btn'; btn: number } | { type: 'turbo'; target: 'a' | 'b' } | null => {
      if (code === p.p1.up || code === 'ArrowUp') return { type: 'btn', btn: Controller.BUTTON_UP };
      if (code === p.p1.down || code === 'ArrowDown') return { type: 'btn', btn: Controller.BUTTON_DOWN };
      if (code === p.p1.left || code === 'ArrowLeft') return { type: 'btn', btn: Controller.BUTTON_LEFT };
      if (code === p.p1.right || code === 'ArrowRight') return { type: 'btn', btn: Controller.BUTTON_RIGHT };
      if (code === p.p1.a) return { type: 'btn', btn: Controller.BUTTON_A };
      if (code === p.p1.b) return { type: 'btn', btn: Controller.BUTTON_B };
      if (code === p.p1.select) return { type: 'btn', btn: Controller.BUTTON_SELECT };
      if (code === p.p1.start) return { type: 'btn', btn: Controller.BUTTON_START };
      if (code === p.p1.turboA) return { type: 'turbo', target: 'a' };
      if (code === p.p1.turboB) return { type: 'turbo', target: 'b' };
      return null;
    };

    const runHotkeyIfMatched = (e: KeyboardEvent, p: RetroInputProfile): boolean => {
      if (!isHotkeyModifierActive(e, p.hotkeyModifier)) return false;
      const hk = p.hotkeys;
      const code = e.code;

      if (code === hk.exit) {
        actionsRef.current.exit();
        return true;
      }
      if (code === hk.pause) {
        actionsRef.current.togglePause();
        return true;
      }
      if (code === hk.reset) {
        actionsRef.current.resetNes();
        return true;
      }
      if (code === hk.saveState) {
        actionsRef.current.saveState();
        return true;
      }
      if (code === hk.loadState) {
        actionsRef.current.loadState();
        return true;
      }
      if (code === hk.slotDec) {
        actionsRef.current.stepSlot(-1);
        return true;
      }
      if (code === hk.slotInc) {
        actionsRef.current.stepSlot(1);
        return true;
      }
      if (code === hk.fastForward) {
        actionsRef.current.toggleFastForward();
        return true;
      }
      if (code === hk.fullscreen) {
        actionsRef.current.toggleFullscreen();
        return true;
      }
      if (code === hk.mute) {
        actionsRef.current.toggleMute();
        return true;
      }
      if (code === hk.menuToggle) {
        actionsRef.current.toggleToolbar();
        return true;
      }
      if (code === hk.frameAdvance) {
        actionsRef.current.frameAdvance();
        return true;
      }
      if (p.hotkeyModifier !== 'none' && code === 'KeyZ') {
        setStateNotice('已按 retroarch.cfg 关闭倒带 (rewind_enable = false)');
        return true;
      }
      return false;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (hotkeyModalOpenRef.current) return;
      const p = profileRef.current;

      if (runHotkeyIfMatched(e, p)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      // 若按住了修饰键（如 Ctrl+W / Ctrl+S / Ctrl+A），不误触发 P1 控制键
      if (
        p.hotkeyModifier !== 'none' &&
        isHotkeyModifierActive(e, p.hotkeyModifier)
      ) {
        return;
      }

      const mapped = resolveP1Control(e.code, p);
      if (mapped && nesRef.current && !pausedRef.current) {
        e.preventDefault();
        e.stopPropagation();
        initAudio();
        if (mapped.type === 'turbo') {
          turboHeldRef.current[mapped.target] = true;
        } else {
          if (mapped.btn === Controller.BUTTON_A) manualHeldRef.current.a = true;
          if (mapped.btn === Controller.BUTTON_B) manualHeldRef.current.b = true;
          nesRef.current.buttonDown(1, mapped.btn as 0);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (hotkeyModalOpenRef.current) return;
      const mapped = resolveP1Control(e.code, profileRef.current);
      if (mapped && nesRef.current) {
        e.preventDefault();
        e.stopPropagation();
        if (mapped.type === 'turbo') {
          turboHeldRef.current[mapped.target] = false;
          turboPulseRef.current[mapped.target] = false;
          const btn = mapped.target === 'a' ? Controller.BUTTON_A : Controller.BUTTON_B;
          if (!manualHeldRef.current[mapped.target]) {
            nesRef.current.buttonUp(1, btn);
          }
        } else {
          if (mapped.btn === Controller.BUTTON_A) manualHeldRef.current.a = false;
          if (mapped.btn === Controller.BUTTON_B) manualHeldRef.current.b = false;
          nesRef.current.buttonUp(1, mapped.btn as 0);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [initAudio]);

  const handleLocalRomFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      startNesWithBytes(buf, file.name);
    } catch (err: unknown) {
      setStatus('error');
      setErrorMsg((err as Error).message || '读取本地 ROM 失败');
    }
  };

  const handleSaveQuickState = () => {
    if (!nesRef.current) return;
    const slot = stateSlotRef.current;
    try {
      const data = nesRef.current.toJSON();
      localStorage.setItem(getStateStorageKey(slot), JSON.stringify(data));
      setStateNotice(`已保存即时存档至槽位 #${slot}`);
    } catch (err: unknown) {
      setStateNotice(`保存失败: ${(err as Error).message}`);
    }
  };

  const handleLoadQuickState = () => {
    if (!nesRef.current) return;
    const slot = stateSlotRef.current;
    try {
      let raw = localStorage.getItem(getStateStorageKey(slot));
      if (!raw && slot === 0 && localProfileId === 'legacy') {
        raw = localStorage.getItem(`vitrine_fc_state_${game.id}`);
      }
      if (!raw) {
        setStateNotice(`槽位 #${slot} 暂无即时存档`);
        return;
      }
      nesRef.current.fromJSON(JSON.parse(raw) as EmulatorData);
      setStateNotice(`已从槽位 #${slot} 读取即时存档`);
    } catch (err: unknown) {
      setStateNotice(`读档失败: ${(err as Error).message}`);
    }
  };

  const handleUploadCloudSave = async () => {
    if (!nesRef.current || !backendOnline || !release) {
      setStateNotice('需连接服务端才可上传云存档');
      return;
    }
    try {
      const stateBytes = new TextEncoder().encode(JSON.stringify(nesRef.current.toJSON()));
      const resolved = await vitrineClient.resolveSave(
        game.platformId,
        release.relPath || '',
        release.crc32 || ''
      );
      const baseVer = Number(resolved.save?.meta?.version || 0);
      const elapsed = Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000));
      await vitrineClient.uploadSave({
        platformId: game.platformId,
        workKey: game.id,
        releaseKey: release.id,
        romRelPath: release.relPath || release.filename,
        romCrc32: release.crc32 || '',
        baseVersion: baseVer,
        files: { 'nes_state.json': stateBytes },
        playSeconds: elapsed,
        force: baseVer === 0,
      });
      setStateNotice(`✅ 已同步云存档到服务端 (v${baseVer + 1})`);
    } catch (err: unknown) {
      setStateNotice(`上传云存档失败: ${(err as Error).message}`);
    }
  };

  const handlePullCloudSave = async () => {
    if (!nesRef.current || !backendOnline || !release) {
      setStateNotice('需连接服务端才可拉取云存档');
      return;
    }
    try {
      const resolved = await vitrineClient.resolveSave(
        game.platformId,
        release.relPath || '',
        release.crc32 || ''
      );
      if (!resolved.save?.has_archive) {
        setStateNotice('服务端暂无此版本的云存档');
        return;
      }
      const archiveBlob = await vitrineClient.downloadSaveArchive(resolved.save.save_key);
      const zBytes = new Uint8Array(await archiveBlob.arrayBuffer());
      const files = unzipSync(zBytes);
      const jsonFile = files['nes_state.json'];
      if (!jsonFile) {
        setStateNotice('服务端存档包内未包含网页端即时状态文件 (nes_state.json)');
        return;
      }
      const parsed = JSON.parse(new TextDecoder().decode(jsonFile)) as EmulatorData;
      nesRef.current.fromJSON(parsed);
      setStateNotice(`✅ 已恢复服务端云存档 v${resolved.save.meta?.version ?? 1}`);
    } catch (err: unknown) {
      setStateNotice(`拉取云存档失败: ${(err as Error).message}`);
    }
  };

  const togglePause = () => {
    const next = !pausedRef.current;
    pausedRef.current = next;
    setPaused(next);
    setStateNotice(next ? '已暂停（Ctrl+K 单帧步进）' : '已继续运行');
  };

  const toggleMute = () => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    if (!next) initAudio();
    setStateNotice(next ? '已静音' : '已取消静音');
  };

  const toggleFastForward = () => {
    const next = !fastForwardRef.current;
    fastForwardRef.current = next;
    setFastForward(next);
    setStateNotice(next ? '快进 3x 开启' : '快进已关闭');
  };

  const stepSlot = (delta: number) => {
    const next = (stateSlotRef.current + delta + 10) % 10;
    stateSlotRef.current = next;
    setStateSlot(next);
    setStateNotice(`即时存档槽位切换为 #${next}`);
  };

  const captureScreenshot = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const link = document.createElement('a');
      link.download = `${game.titleEn || game.id}-fc.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
      setStateNotice('已保存游戏截图');
    } catch {
      setStateNotice('截图导出失败');
    }
  };

  const updateProfile = (next: RetroInputProfile) => {
    setProfile(next);
    saveRetroInputProfile(next);
  };

  const handleResetProfile = () => {
    const def = resetRetroInputProfile();
    setProfile(def);
    setStateNotice('已恢复 retroarch.cfg 默认键位与热键');
  };

  const toggleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      el.requestFullscreen?.().catch(() => {});
    }
  };

  const pressVirtualButton = (btn: number, down: boolean) => {
    if (!nesRef.current) return;
    initAudio();
    if (down) nesRef.current.buttonDown(1, btn as 0);
    else nesRef.current.buttonUp(1, btn as 0);
  };

  const handleExit = () => {
    stopEmulation();
    const elapsedSec = Math.max(0, Math.round((Date.now() - startedAtRef.current) / 1000));
    onExit(elapsedSec);
  };

  const actionsRef = useRef({
    exit: handleExit,
    togglePause,
    resetNes: () => {
      nesRef.current?.reset();
      setStateNotice('游戏已重置');
    },
    saveState: handleSaveQuickState,
    loadState: handleLoadQuickState,
    stepSlot,
    toggleFastForward,
    toggleFullscreen,
    toggleMute,
    toggleToolbar: () => setToolbarVisible((v) => !v),
    frameAdvance: () => {
      if (pausedRef.current && nesRef.current) {
        nesRef.current.frame();
        setStateNotice('单帧步进');
      } else {
        setStateNotice('请先暂停 (Ctrl+P) 再使用单帧步进');
      }
    },
    captureScreenshot,
  });
  actionsRef.current = {
    exit: handleExit,
    togglePause,
    resetNes: () => {
      nesRef.current?.reset();
      setStateNotice('游戏已重置');
    },
    saveState: handleSaveQuickState,
    loadState: handleLoadQuickState,
    stepSlot,
    toggleFastForward,
    toggleFullscreen,
    toggleMute,
    toggleToolbar: () => setToolbarVisible((v) => !v),
    frameAdvance: () => {
      if (pausedRef.current && nesRef.current) {
        nesRef.current.frame();
        setStateNotice('单帧步进');
      } else {
        setStateNotice('请先暂停 (Ctrl+P) 再使用单帧步进');
      }
    },
    captureScreenshot,
  };

  return (
    <div
      ref={containerRef}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 120,
        background: '#05070d',
        display: 'flex',
        flexDirection: 'column',
        color: '#f8fafc',
      }}
    >
      {/* 顶部控制条 */}
      {toolbarVisible ? (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '10px 20px',
            background: 'rgba(15, 23, 42, 0.92)',
            borderBottom: '1px solid rgba(255,255,255,0.12)',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="pill-badge" style={{ background: 'rgba(224,79,68,0.22)', color: '#fca5a5', borderColor: 'rgba(224,79,68,0.5)' }}>
              FC / NES 网页直玩 (jsnes · retroarch.cfg)
            </span>
            <strong>{game.title}</strong>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{romSourceLabel}</span>
          </div>

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {status === 'running' && (
              <>
                <button className="btn-secondary btn-sm" onClick={togglePause}>
                  {paused ? '▶ 继续' : '⏸ 暂停'}
                </button>
                <button
                  className="btn-secondary btn-sm"
                  onClick={() => {
                    nesRef.current?.reset();
                    setStateNotice('游戏已重置');
                  }}
                >
                  ↻ 重置
                </button>
                <button
                  className={fastForward ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
                  onClick={toggleFastForward}
                >
                  {fastForward ? '⏩ 3x' : '⏩ 快进'}
                </button>
                <button className="btn-secondary btn-sm" onClick={toggleMute}>
                  {muted ? '🔇 静音' : '🔊 声音'}
                </button>
                <button
                  className="btn-secondary btn-sm"
                  onClick={() =>
                    updateProfile({
                      ...profile,
                      aspectRatio: profile.aspectRatio === '4:3' ? '16:9' : '4:3',
                    })
                  }
                >
                  比例 {profile.aspectRatio}
                </button>
                <button className="btn-secondary btn-sm" onClick={() => stepSlot(-1)} title="存档槽位 -1">
                  -
                </button>
                <span style={{ fontSize: 11.5, color: '#93c5fd', minWidth: 44, textAlign: 'center' }}>
                  槽#{stateSlot}
                </span>
                <button className="btn-secondary btn-sm" onClick={() => stepSlot(1)} title="存档槽位 +1">
                  +
                </button>
                <button className="btn-secondary btn-sm" onClick={handleSaveQuickState}>
                  💾 存状态
                </button>
                <button className="btn-secondary btn-sm" onClick={handleLoadQuickState}>
                  📂 读状态
                </button>
                {backendOnline && (
                  <>
                    <button className="btn-secondary btn-sm" onClick={handleUploadCloudSave}>
                      ☁ 上传云存档
                    </button>
                    <button className="btn-secondary btn-sm" onClick={handlePullCloudSave}>
                      ⬇ 读云存档
                    </button>
                  </>
                )}
                <button className="btn-secondary btn-sm" onClick={captureScreenshot}>
                  📷 截图
                </button>
                <button className="btn-ghost btn-sm" onClick={() => setShowTouchPad((v) => !v)}>
                  {showTouchPad ? '隐藏虚拟手柄' : '虚拟手柄'}
                </button>
                <button className="btn-ghost btn-sm" onClick={toggleFullscreen}>
                  ⛶ 全屏
                </button>
              </>
            )}
            <button className="btn-secondary btn-sm" onClick={() => setHotkeyModalOpen(true)}>
              ⌨ 键位与热键
            </button>
            <button className="btn-danger btn-sm" onClick={handleExit}>
              ✕ 退出
            </button>
          </div>
        </div>
      ) : (
        <button
          className="btn-secondary btn-sm"
          onClick={() => setToolbarVisible(true)}
          style={{
            position: 'fixed',
            top: 12,
            right: 16,
            zIndex: 130,
            opacity: 0.78,
          }}
        >
          显示工具栏 ({profile.hotkeyModifier === 'none' ? '' : `${profile.hotkeyModifier.toUpperCase()}+`}
          {formatKeyCodeLabel(profile.hotkeys.menuToggle)})
        </button>
      )}

      {/* 主游戏画布区域 */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
          position: 'relative',
          gap: 10,
        }}
      >
        <canvas
          ref={canvasRef}
          width={NES_WIDTH}
          height={NES_HEIGHT}
          onClick={() => initAudio()}
          style={{
            display: status === 'running' ? 'block' : 'none',
            height: '100%',
            maxHeight: showTouchPad ? '62vh' : '78vh',
            width: 'auto',
            aspectRatio: profile.aspectRatio === '4:3' ? '4 / 3' : '16 / 9',
            imageRendering: profile.videoSmooth ? 'auto' : 'pixelated',
            background: '#000',
            borderRadius: 10,
            border: '2px solid rgba(255,255,255,0.16)',
            boxShadow: '0 24px 70px rgba(0,0,0,0.75)',
          }}
        />

        {status === 'loading' && (
          <div style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
            正在拉取并解压 FC ROM...
          </div>
        )}

        {status === 'error' && (
          <div
            className="detail-card"
            style={{ maxWidth: 540, width: '100%', textAlign: 'center', alignItems: 'center' }}
          >
            <h3 style={{ fontSize: 17 }}>FC 网页模拟器已就绪 · 等待有效 ROM</h3>
            <p style={{ fontSize: 13, color: '#fca5a5', lineHeight: 1.5 }}>{errorMsg}</p>
            <label
              className="btn-primary"
              style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 8 }}
            >
              📁 选择本机 .nes / .zip 文件立即运行
              <input
                type="file"
                accept=".nes,.zip"
                style={{ display: 'none' }}
                onChange={(e) => handleLocalRomFile(e.target.files?.[0])}
              />
            </label>
            <p style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
              键盘（同步 retroarch.cfg）：WASD 方向 · {formatKeyCodeLabel(profile.p1.a)}=A ·{' '}
              {formatKeyCodeLabel(profile.p1.b)}=B · {formatKeyCodeLabel(profile.p1.turboA)}=连发A ·{' '}
              {formatKeyCodeLabel(profile.p1.turboB)}=连发B · {formatKeyCodeLabel(profile.p1.select)}=Select ·{' '}
              {formatKeyCodeLabel(profile.p1.start)}=Start。
            </p>
          </div>
        )}

        {stateNotice && (
          <div style={{ fontSize: 12, color: '#67e8f9' }}>{stateNotice}</div>
        )}

        {/* 触屏虚拟手柄 */}
        {status === 'running' && showTouchPad && (
          <div
            style={{
              width: '100%',
              maxWidth: 740,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '6px 12px',
              userSelect: 'none',
            }}
          >
            <div style={{ display: 'grid', gridTemplateColumns: '44px 44px 44px', gridTemplateRows: '44px 44px 44px', gap: 4 }}>
              <div />
              <button
                className="btn-secondary btn-sm"
                onPointerDown={() => pressVirtualButton(Controller.BUTTON_UP, true)}
                onPointerUp={() => pressVirtualButton(Controller.BUTTON_UP, false)}
                onPointerLeave={() => pressVirtualButton(Controller.BUTTON_UP, false)}
              >▲</button>
              <div />
              <button
                className="btn-secondary btn-sm"
                onPointerDown={() => pressVirtualButton(Controller.BUTTON_LEFT, true)}
                onPointerUp={() => pressVirtualButton(Controller.BUTTON_LEFT, false)}
                onPointerLeave={() => pressVirtualButton(Controller.BUTTON_LEFT, false)}
              >◀</button>
              <div />
              <button
                className="btn-secondary btn-sm"
                onPointerDown={() => pressVirtualButton(Controller.BUTTON_RIGHT, true)}
                onPointerUp={() => pressVirtualButton(Controller.BUTTON_RIGHT, false)}
                onPointerLeave={() => pressVirtualButton(Controller.BUTTON_RIGHT, false)}
              >▶</button>
              <div />
              <button
                className="btn-secondary btn-sm"
                onPointerDown={() => pressVirtualButton(Controller.BUTTON_DOWN, true)}
                onPointerUp={() => pressVirtualButton(Controller.BUTTON_DOWN, false)}
                onPointerLeave={() => pressVirtualButton(Controller.BUTTON_DOWN, false)}
              >▼</button>
              <div />
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                className="btn-ghost btn-sm"
                onPointerDown={() => pressVirtualButton(Controller.BUTTON_SELECT, true)}
                onPointerUp={() => pressVirtualButton(Controller.BUTTON_SELECT, false)}
                onPointerLeave={() => pressVirtualButton(Controller.BUTTON_SELECT, false)}
              >SELECT</button>
              <button
                className="btn-ghost btn-sm"
                onPointerDown={() => pressVirtualButton(Controller.BUTTON_START, true)}
                onPointerUp={() => pressVirtualButton(Controller.BUTTON_START, false)}
                onPointerLeave={() => pressVirtualButton(Controller.BUTTON_START, false)}
              >START</button>
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <button
                className="btn-danger"
                style={{ width: 54, height: 54, borderRadius: '50%' }}
                onPointerDown={() => pressVirtualButton(Controller.BUTTON_B, true)}
                onPointerUp={() => pressVirtualButton(Controller.BUTTON_B, false)}
                onPointerLeave={() => pressVirtualButton(Controller.BUTTON_B, false)}
              >B</button>
              <button
                className="btn-primary"
                style={{ width: 54, height: 54, borderRadius: '50%' }}
                onPointerDown={() => pressVirtualButton(Controller.BUTTON_A, true)}
                onPointerUp={() => pressVirtualButton(Controller.BUTTON_A, false)}
                onPointerLeave={() => pressVirtualButton(Controller.BUTTON_A, false)}
              >A</button>
            </div>
          </div>
        )}
      </div>

      {/* 底部提示栏 */}
      <div
        style={{
          padding: '6px 20px',
          fontSize: 11.5,
          color: 'var(--text-muted)',
          background: 'rgba(10, 14, 24, 0.9)',
          borderTop: '1px solid rgba(255,255,255,0.08)',
          display: 'flex',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 8,
        }}
      >
        <span>
          P1: {formatKeyCodeLabel(profile.p1.up)}/{formatKeyCodeLabel(profile.p1.left)}/
          {formatKeyCodeLabel(profile.p1.down)}/{formatKeyCodeLabel(profile.p1.right)} ·{' '}
          {formatKeyCodeLabel(profile.p1.a)}=A · {formatKeyCodeLabel(profile.p1.b)}=B ·{' '}
          {formatKeyCodeLabel(profile.p1.turboA)}/{formatKeyCodeLabel(profile.p1.turboB)}=连发 ·{' '}
          {formatKeyCodeLabel(profile.p1.select)}=Select · {formatKeyCodeLabel(profile.p1.start)}=Start
        </span>
        <span>
          热键({profile.hotkeyModifier.toUpperCase()}):{' '}
          {formatKeyCodeLabel(profile.hotkeys.pause)}=暂停 ·{' '}
          {formatKeyCodeLabel(profile.hotkeys.saveState)}/{formatKeyCodeLabel(profile.hotkeys.loadState)}=存取档(槽#{stateSlot}) ·{' '}
          {formatKeyCodeLabel(profile.hotkeys.fastForward)}=快进 ·{' '}
          {formatKeyCodeLabel(profile.hotkeys.reset)}=重置 ·{' '}
          {formatKeyCodeLabel(profile.hotkeys.exit)}=退出
        </span>
      </div>

      {hotkeyModalOpen && (
        <RetroInputConfigModal
          profile={profile}
          onChange={updateProfile}
          onReset={handleResetProfile}
          onClose={() => setHotkeyModalOpen(false)}
        />
      )}
    </div>
  );
};
