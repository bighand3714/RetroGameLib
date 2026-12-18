import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Nostalgist } from 'nostalgist';
import { unzipSync } from 'fflate';
import type { LibraryGameItem, LibraryReleaseItem } from '@vitrine/core';
import { vitrineClient } from '../api/vitrineClient';
import { getCachedRom, putCachedRom } from '../utils/opfsCache';
import { triggerBlobDownload } from '../utils/download';
import {
  type RetroInputProfile,
  buildRetroArchCoreConfig,
  formatKeyCodeLabel,
  isHotkeyModifierActive,
  loadRetroInputProfile,
  resetRetroInputProfile,
  saveRetroInputProfile,
} from '../utils/retroarchPreset';
import { RetroInputConfigModal } from './RetroInputConfigModal';

export const RETRO_WASM_CORES: Record<string, { core: string; label: string }> = {
  famicom: { core: 'fceumm', label: 'FCEUmm (NES/FC)' },
  sfc: { core: 'snes9x', label: 'Snes9x (SFC/SNES)' },
  gb: { core: 'gambatte', label: 'Gambatte (Game Boy)' },
  gbc: { core: 'gambatte', label: 'Gambatte (GBC)' },
  gba: { core: 'mgba', label: 'mGBA (GBA)' },
  megadrive: { core: 'genesis_plus_gx', label: 'Genesis Plus GX (MD)' },
  mastersystem: { core: 'genesis_plus_gx', label: 'Genesis Plus GX (SMS)' },
  gamegear: { core: 'genesis_plus_gx', label: 'Genesis Plus GX (GG)' },
  pcengine: { core: 'mednafen_pce_fast', label: 'Beetle PCE Fast' },
  atari2600: { core: 'stella2014', label: 'Stella 2014 (2600)' },
  wonderswancolor: { core: 'mednafen_wswan', label: 'Beetle WonderSwan' },
  ngp: { core: 'mednafen_ngp', label: 'Beetle NeoPop' },
  arcade: { core: 'fbneo', label: 'FinalBurn Neo (街机)' },
  cps1: { core: 'fbneo', label: 'FinalBurn Neo (CPS1)' },
  cps2: { core: 'fbneo', label: 'FinalBurn Neo (CPS2)' },
  cps3: { core: 'fbneo', label: 'FinalBurn Neo (CPS3)' },
  neogeo: { core: 'fbneo', label: 'FinalBurn Neo (NeoGeo)' },
  psx: { core: 'pcsx_rearmed', label: 'PCSX ReARMed (PS1)' },
  n64: { core: 'mupen64plus_next', label: 'Mupen64Plus (N64)' },
};

interface WebRetroPlayerProps {
  game: LibraryGameItem;
  release?: LibraryReleaseItem;
  backendOnline: boolean;
  initialRomBytes?: Uint8Array;
  initialRomFilename?: string;
  onCached?: (releaseId: string) => void;
  onExit: (playedSeconds: number) => void;
}

export const WebRetroPlayer: React.FC<WebRetroPlayerProps> = ({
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
  const nostalgistRef = useRef<Nostalgist | null>(null);
  const launchAbortRef = useRef<AbortController | null>(null);
  const launchSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const startedAtRef = useRef<number>(Date.now());
  const savedStatesRef = useRef<Record<number, Blob>>({});

  const [profile, setProfile] = useState<RetroInputProfile>(() => loadRetroInputProfile());
  const profileRef = useRef<RetroInputProfile>(profile);
  const [stateSlot, setStateSlot] = useState(0);
  const stateSlotRef = useRef(0);
  const [toolbarVisible, setToolbarVisible] = useState(true);
  const [hotkeyModalOpen, setHotkeyModalOpen] = useState(false);
  const hotkeyModalOpenRef = useRef(false);

  const coreSpec = RETRO_WASM_CORES[game.platformId];
  const [status, setStatus] = useState<'loading' | 'running' | 'error'>('loading');
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [notice, setNotice] = useState('');
  const [romLabel, setRomLabel] = useState(initialRomFilename || release?.filename || 'ROM');

  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  useEffect(() => {
    stateSlotRef.current = stateSlot;
  }, [stateSlot]);

  useEffect(() => {
    hotkeyModalOpenRef.current = hotkeyModalOpen;
  }, [hotkeyModalOpen]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const abortPendingLaunch = useCallback(() => {
    const controller = launchAbortRef.current;
    launchAbortRef.current = null;
    controller?.abort();
  }, []);

  const exitEmulatorInstance = useCallback(
    (inst: Nostalgist | null, orphanCanvas?: HTMLCanvasElement | null) => {
      if (inst) {
        try {
          // 先暂停再退出：即使底层退出流程异常，也不会留下继续出声的旧实例
          inst.pause();
        } catch {
          // ignore
        }
        try {
          inst.exit({ removeCanvas: false });
        } catch {
          // ignore
        }
      }
      // 若组件在核心加载期间已卸载，Nostalgist 会把画布挂到 document.body；
      // 迟到的实例退出后需要把这个孤立画布一并清掉
      if (orphanCanvas && orphanCanvas.isConnected && orphanCanvas.parentElement === document.body) {
        orphanCanvas.remove();
      }
    },
    []
  );

  const cleanupEmulator = useCallback(() => {
    abortPendingLaunch();
    const inst = nostalgistRef.current;
    nostalgistRef.current = null;
    exitEmulatorInstance(inst);
  }, [abortPendingLaunch, exitEmulatorInstance]);

  const launchCoreWithBytes = useCallback(
    async (bytes: Uint8Array, filename: string) => {
      if (!coreSpec) {
        setStatus('error');
        setErrorMsg(`当前平台 ${game.platformShort} 暂无浏览器 Wasm 核心。`);
        return;
      }
      if (bytes.byteLength === 0) {
        setStatus('error');
        setErrorMsg('ROM 为 0 字节测试夹具，请在下方选择本机真实 ROM 文件运行。');
        return;
      }
      if (!mountedRef.current) return;
      cleanupEmulator();
      const controller = new AbortController();
      launchAbortRef.current = controller;
      const launchToken = ++launchSeqRef.current;
      setStatus('loading');
      setErrorMsg('');
      setRomLabel(filename);

      try {
        // 尝试从云存档拉取 SRAM
        let sramBlob: Blob | undefined;
        if (backendOnline && release) {
          try {
            const resSave = await vitrineClient.resolveSave(
              game.platformId,
              release.relPath || '',
              release.crc32 || ''
            );
            if (resSave.save?.has_archive) {
              const archiveBlob = await vitrineClient.downloadSaveArchive(resSave.save.save_key);
              if (archiveBlob.size > 0) {
                const zBytes = new Uint8Array(await archiveBlob.arrayBuffer());
                const files = unzipSync(zBytes);
                const srmEntry = Object.entries(files).find(([n]) => /\.(srm|sav|eep|mcr)$/i.test(n));
                if (srmEntry) {
                  const copy = new Uint8Array(srmEntry[1].byteLength);
                  copy.set(srmEntry[1]);
                  sramBlob = new Blob([copy.buffer]);
                  setNotice('已自动加载服务端云存档 SRAM');
                }
              }
            }
          } catch {
            // ignore optional cloud save prefetch errors
          }
        }

        if (!mountedRef.current || controller.signal.aborted || launchSeqRef.current !== launchToken) return;

        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const romFile = new File([copy.buffer], filename);
        const launchCanvas = canvasRef.current || undefined;
        const instance = await Nostalgist.launch({
          core: coreSpec.core,
          rom: romFile,
          sram: sramBlob,
          element: launchCanvas,
          signal: controller.signal,
          retroarchConfig: buildRetroArchCoreConfig(profileRef.current) as Record<
            string,
            string | number | boolean
          >,
          style: {
            width: '100%',
            height: '100%',
            maxHeight: '78vh',
            objectFit: 'contain',
          },
        });
        if (!mountedRef.current || controller.signal.aborted || launchSeqRef.current !== launchToken) {
          exitEmulatorInstance(instance, launchCanvas);
          return;
        }
        if (launchAbortRef.current === controller) launchAbortRef.current = null;
        nostalgistRef.current = instance;
        startedAtRef.current = Date.now();
        pausedRef.current = false;
        setPaused(false);
        setStatus('running');
      } catch (err: unknown) {
        if (!mountedRef.current || controller.signal.aborted || launchSeqRef.current !== launchToken) return;
        if (launchAbortRef.current === controller) launchAbortRef.current = null;
        setStatus('error');
        setErrorMsg(
          `启动 ${coreSpec.label} 失败：${(err as Error).message || '核心加载异常（请检查网络是否可拉取 Wasm 核心或尝试下载 ROM 本地运行）'}`
        );
      }
    },
    [backendOnline, cleanupEmulator, coreSpec, exitEmulatorInstance, game.platformId, game.platformShort, release]
  );

  useEffect(() => {
    let cancelled = false;
    const boot = async () => {
      try {
        if (initialRomBytes) {
          await launchCoreWithBytes(initialRomBytes, initialRomFilename || `${game.titleEn}.rom`);
          return;
        }
        if (!release) {
          setStatus('error');
          setErrorMsg('未找到可运行版本，请选择本地 ROM 文件运行。');
          return;
        }
        const cached = await getCachedRom(release.id);
        if (cached && cached.byteLength > 0) {
          if (!cancelled) await launchCoreWithBytes(cached, release.filename);
          return;
        }
        if (!backendOnline) {
          setStatus('error');
          setErrorMsg('当前处于离线模式且浏览器本地未缓存该 ROM，请选择本机 ROM 文件直接试玩。');
          return;
        }
        if (release.sizeBytes === 0) {
          setStatus('error');
          setErrorMsg(`服务端「${release.filename}」为 0 字节测试夹具，请选择本机 ROM 文件运行。`);
          return;
        }
        const bytes = await vitrineClient.fetchRomBytes(release.id);
        if (cancelled) return;
        await putCachedRom(release.id, release.filename, bytes);
        onCached?.(release.id);
        // OPFS 写入期间若玩家已关闭启动层，不能再继续创建模拟器实例
        if (cancelled) return;
        await launchCoreWithBytes(bytes, release.filename);
      } catch (err: unknown) {
        if (!cancelled) {
          setStatus('error');
          setErrorMsg((err as Error).message || '加载 ROM 失败');
        }
      }
    };
    boot();
    return () => {
      cancelled = true;
      cleanupEmulator();
    };
  }, [backendOnline, cleanupEmulator, game.titleEn, initialRomBytes, initialRomFilename, launchCoreWithBytes, onCached, release]);

  const handleTogglePause = () => {
    const inst = nostalgistRef.current;
    if (!inst) return;
    if (pausedRef.current) {
      inst.resume();
      pausedRef.current = false;
      setPaused(false);
      setNotice('已继续运行');
    } else {
      inst.pause();
      pausedRef.current = true;
      setPaused(true);
      setNotice('已暂停');
    }
  };

  const handleSaveState = async () => {
    const inst = nostalgistRef.current;
    if (!inst) return;
    const slot = stateSlotRef.current;
    try {
      const { state } = await inst.saveState();
      savedStatesRef.current[slot] = state;
      setNotice(`已保存即时存档至槽位 #${slot}（本次会话）`);
    } catch (err: unknown) {
      setNotice(`存档失败: ${(err as Error).message}`);
    }
  };

  const handleLoadState = async () => {
    const inst = nostalgistRef.current;
    const slot = stateSlotRef.current;
    const blob = savedStatesRef.current[slot];
    if (!inst || !blob) {
      setNotice(`槽位 #${slot} 暂无已保存的即时状态`);
      return;
    }
    try {
      await inst.loadState(blob);
      setNotice(`已恢复槽位 #${slot} 即时存档`);
    } catch (err: unknown) {
      setNotice(`读档失败: ${(err as Error).message}`);
    }
  };

  const stepSlot = (delta: number) => {
    const next = (stateSlotRef.current + delta + 10) % 10;
    stateSlotRef.current = next;
    setStateSlot(next);
    setNotice(`即时存档槽位切换为 #${next}`);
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

  const updateProfile = (next: RetroInputProfile) => {
    setProfile(next);
    saveRetroInputProfile(next);
  };

  const handleResetProfile = () => {
    const def = resetRetroInputProfile();
    setProfile(def);
    setNotice('已恢复 retroarch.cfg 默认配置（新启动核心时应用新按键）');
  };

  const handleUploadCloudSave = async () => {
    const inst = nostalgistRef.current;
    if (!inst || !backendOnline || !release) {
      setNotice('需连接服务端才可上传云存档');
      return;
    }
    try {
      const sramBlob = await inst.saveSRAM();
      const sramBytes = new Uint8Array(await sramBlob.arrayBuffer());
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
        files: { 'save.srm': sramBytes },
        playSeconds: elapsed,
        force: baseVer === 0,
      });
      setNotice(`✅ 已上传云存档 (v${baseVer + 1})`);
    } catch (err: unknown) {
      setNotice(`上传云存档失败: ${(err as Error).message}`);
    }
  };

  const handleDownloadRom = async () => {
    if (!release) return;
    const archive = Boolean(release.companionFiles?.length);
    try {
      setNotice('正在准备 ROM 下载...');
      const blob = await vitrineClient.downloadRomArchive(release.id, archive);
      const baseName = release.filename || release.label || release.id;
      triggerBlobDownload(blob, archive ? `${baseName.replace(/\.[^.]+$/, '')}.zip` : baseName);
      setNotice('ROM 已下载到本机');
    } catch (err: unknown) {
      setNotice(`下载 ROM 失败: ${(err as Error).message}`);
    }
  };

  const handleExit = () => {
    cleanupEmulator();
    const sec = Math.max(0, Math.round((Date.now() - startedAtRef.current) / 1000));
    onExit(sec);
  };

  const actionsRef = useRef({
    exit: handleExit,
    togglePause: handleTogglePause,
    reset: () => {
      nostalgistRef.current?.restart();
      setNotice('已重置核心');
    },
    saveState: handleSaveState,
    loadState: handleLoadState,
    stepSlot,
    toggleFullscreen,
    toggleToolbar: () => setToolbarVisible((v) => !v),
  });
  actionsRef.current = {
    exit: handleExit,
    togglePause: handleTogglePause,
    reset: () => {
      nostalgistRef.current?.restart();
      setNotice('已重置核心');
    },
    saveState: handleSaveState,
    loadState: handleLoadState,
    stepSlot,
    toggleFullscreen,
    toggleToolbar: () => setToolbarVisible((v) => !v),
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (hotkeyModalOpenRef.current) return;
      const p = profileRef.current;
      if (!isHotkeyModifierActive(e, p.hotkeyModifier)) return;
      const hk = p.hotkeys;
      const code = e.code;

      if (code === hk.exit) {
        e.preventDefault();
        e.stopPropagation();
        actionsRef.current.exit();
      } else if (code === hk.pause) {
        e.preventDefault();
        e.stopPropagation();
        actionsRef.current.togglePause();
      } else if (code === hk.reset) {
        e.preventDefault();
        e.stopPropagation();
        actionsRef.current.reset();
      } else if (code === hk.saveState) {
        e.preventDefault();
        e.stopPropagation();
        actionsRef.current.saveState();
      } else if (code === hk.loadState) {
        e.preventDefault();
        e.stopPropagation();
        actionsRef.current.loadState();
      } else if (code === hk.slotDec) {
        e.preventDefault();
        e.stopPropagation();
        actionsRef.current.stepSlot(-1);
      } else if (code === hk.slotInc) {
        e.preventDefault();
        e.stopPropagation();
        actionsRef.current.stepSlot(1);
      } else if (code === hk.fullscreen) {
        e.preventDefault();
        e.stopPropagation();
        actionsRef.current.toggleFullscreen();
      } else if (code === hk.menuToggle) {
        e.preventDefault();
        e.stopPropagation();
        actionsRef.current.toggleToolbar();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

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
      {toolbarVisible ? (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '10px 20px',
            background: 'rgba(15, 23, 42, 0.92)',
            borderBottom: '1px solid rgba(255,255,255,0.12)',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="pill-badge synced">
              {coreSpec ? `${coreSpec.label} (retroarch.cfg)` : game.platformShort}
            </span>
            <strong>{game.title}</strong>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{romLabel}</span>
          </div>

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {status === 'running' && (
              <>
                <button className="btn-secondary btn-sm" onClick={handleTogglePause}>
                  {paused ? '▶ 继续' : '⏸ 暂停'}
                </button>
                <button className="btn-secondary btn-sm" onClick={() => nostalgistRef.current?.restart()}>
                  ↻ 重置
                </button>
                <button className="btn-secondary btn-sm" onClick={() => stepSlot(-1)}>
                  -
                </button>
                <span style={{ fontSize: 11.5, color: '#93c5fd', minWidth: 42, textAlign: 'center' }}>
                  槽#{stateSlot}
                </span>
                <button className="btn-secondary btn-sm" onClick={() => stepSlot(1)}>
                  +
                </button>
                <button className="btn-secondary btn-sm" onClick={handleSaveState}>
                  💾 存状态
                </button>
                <button className="btn-secondary btn-sm" onClick={handleLoadState}>
                  📂 读状态
                </button>
                {backendOnline && (
                  <button className="btn-secondary btn-sm" onClick={handleUploadCloudSave}>
                    ☁ 上传云存档
                  </button>
                )}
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
          style={{ position: 'fixed', top: 12, right: 16, zIndex: 130, opacity: 0.78 }}
        >
          显示工具栏 ({profile.hotkeyModifier === 'none' ? '' : `${profile.hotkeyModifier.toUpperCase()}+`}
          {formatKeyCodeLabel(profile.hotkeys.menuToggle)})
        </button>
      )}

      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
          gap: 12,
        }}
      >
        <canvas
          ref={canvasRef}
          style={{
            display: status === 'running' ? 'block' : 'none',
            maxWidth: '100%',
            maxHeight: '78vh',
            aspectRatio: profile.aspectRatio === '4:3' ? '4 / 3' : '16 / 9',
            imageRendering: profile.videoSmooth ? 'auto' : 'pixelated',
            borderRadius: 10,
            background: '#000',
            boxShadow: '0 24px 70px rgba(0,0,0,0.75)',
          }}
        />

        {status === 'loading' && (
          <div style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
            正在初始化 {coreSpec?.label || 'RetroArch Wasm'} 核心并加载 ROM...
          </div>
        )}

        {status === 'error' && (
          <div className="detail-card" style={{ maxWidth: 560, width: '100%', textAlign: 'center', alignItems: 'center' }}>
            <h3 style={{ fontSize: 17 }}>网页端 RetroArch 核心暂未启动</h3>
            <p style={{ fontSize: 13, color: '#fca5a5', lineHeight: 1.55 }}>{errorMsg}</p>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
              <label className="btn-primary" style={{ cursor: 'pointer' }}>
                📁 选择本地 ROM 文件运行
                <input
                  type="file"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      const buf = new Uint8Array(await f.arrayBuffer());
                      launchCoreWithBytes(buf, f.name);
                    }
                  }}
                />
              </label>
              {backendOnline && release && (
                <button
                  className="btn-secondary"
                  onClick={handleDownloadRom}
                >
                  ⬇ 下载 ROM 到本机
                </button>
              )}
            </div>
          </div>
        )}

        {notice && <div style={{ fontSize: 12, color: '#67e8f9' }}>{notice}</div>}
      </div>

      {hotkeyModalOpen && (
        <RetroInputConfigModal
          profile={profile}
          onChange={updateProfile}
          onReset={handleResetProfile}
          onClose={() => setHotkeyModalOpen(false)}
          isWasmCore
        />
      )}
    </div>
  );
};
