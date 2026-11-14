/**
 * VITRINE 核心类型定义 (基于 VITRINE 完整方案 v0.5)
 */

export type PlatformFamily = 'home' | 'handheld' | 'arcade' | 'computer';
export type BoxFormat = 'cart-cardboard' | 'cart-snes-jp' | 'cart-plastic' | 'jewel' | 'dvd' | 'umd' | 'ds' | 'gb' | 'bigbox' | 'arcade-flyer';
export type ViewMode = 'auto' | 'multi' | 'single';

export interface PlatformDef {
  id: string;             // 'famicom', 'gb', 'n64'
  name: string;           // 'Family Computer'
  manufacturer: string;   // 'Nintendo'
  releaseYear: number;
  family: PlatformFamily;
  extensions: string[];
  boxFormat: BoxFormat;
  boxArtworkRotatedCcw?: boolean; // 日版早期横盒逆时针 90° 标记
  accent: string;         // '#C83E37'
  modelGlb?: string;      // 3D 模型相对路径
  consoleImg?: string;    // 2D 透明立绘兜底相对路径
}

export interface Work {
  id: number;
  platformId: string;
  title: string;
  titleAlt?: string;
  sortTitle: string;
  pinyin?: string;
  year?: number;
  developer?: string;
  publisher?: string;
  players?: string;
  rating?: number;
  synopsis?: string;
  genres?: string;
  hasSave?: boolean;
  lastPlayedAt?: string;
  playSeconds?: number;
  isFavorite?: boolean;
  releaseCount?: number;
}

export interface Release {
  id: number;
  workId: number;
  region: string;         // 'JP', 'US', 'WORLD', 'CHS', 'iQue'
  language?: string;
  version?: string;
  isDefault: boolean;
  discCount: number;
  hasIndependentSupport: boolean;
}

export type AssetKind = 
  | 'cover'     // box2dfront
  | 'spine'     // box2dside
  | 'back'      // box2dback
  | 'box_tex'   // boxtexture
  | 'box_3d'    // box3d
  | 'cart'      // support
  | 'cart_tex'  // supporttexture
  | 'cart_back_tex'   // supportbacktexture（2:1 背标 UV）
  | 'cart_back_plate' // supportbackplate（108:69 整块背面预览）
  | 'fanart'    // fanart
  | 'wheel'     // wheel
  | 'sstitle'   // screenshottitle
  | 'ss'        // screenshot
  | 'video'     // videos
  | 'manual'    // manual/*.pdf
  | 'map';      // maps

export interface AssetRecord {
  id: number;
  workId: number;
  releaseId?: number;
  kind: AssetKind;
  sourceLocator: string;
  width?: number;
  height?: number;
}

// -------------------------------------------------------------
// 屏幕拓扑与多视口/双屏扩展定义 (§4.9 & §4.10)
// -------------------------------------------------------------

export enum DisplayTopologyMode {
  SINGLE_WINDOW      = 'single_window',     // 模式 1：Windows 单屏 16:9 窗口化
  SINGLE_FULLSCREEN  = 'single_fullscreen', // 模式 2：单屏全屏
  DUAL_HARDWARE      = 'dual_hardware',     // 模式 3：物理双屏（RP Duo / 双显示器）
  DUAL_SIMULATED     = 'dual_simulated'     // 模式 4：单屏虚拟双屏模拟器（开发/宽屏尝鲜）
}

export type ScreenRole = 'primary' | 'auxiliary';

export interface ScreenDescriptor {
  id: string;
  role: ScreenRole;
  bounds: { x: number; y: number; width: number; height: number };
  aspectRatio: number;
  dpiScale: number;
  isTouchSupported: boolean;
}

export interface CrossScreenSyncEvent {
  type: 
    | 'SYNC_FOCUS_WORK'
    | 'TRIGGER_ACTION'
    | 'PAGE_MANUAL'
    | 'TOGGLE_VIEW_MODE'
    | 'EMULATOR_LAUNCHING'
    | 'EMULATOR_EXITED';
  payload: any;
  timestamp: number;
}
