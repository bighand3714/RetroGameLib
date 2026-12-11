import * as path from 'node:path';
import * as fs from 'node:fs';
import { app, BrowserWindow, ipcMain, screen } from 'electron';
import { VitrineDatabase } from './database.js';

// 启用 Windows Per-Monitor V2 DPI 支持 (§4.9.1)
app.commandLine.appendSwitch('high-dpi-support', '1');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.retrogamelib.vitrine');
}

function resolveAppIcon(): string | undefined {
  const filename = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  const candidates = [
    path.resolve(__dirname, '../../resources', filename),
    path.resolve(process.resourcesPath || '', filename),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

let mainWindow: BrowserWindow | null = null;
let isFullscreen = false;
let db: VitrineDatabase | null = null;

// 16:9 标准尺寸预设表 (§4.9.1)
const SCALE_PRESETS = {
  '720p': { width: 1280, height: 720 },
  '900p': { width: 1600, height: 900 },   // 默认黄金比例
  '1080p': { width: 1920, height: 1080 },
  '1440p': { width: 2560, height: 1440 }
};

function findProjectRoot(startDir: string): string {
  let cur = startDir;
  for (let i = 0; i < 7; i++) {
    if (fs.existsSync(path.join(cur, 'roms'))) {
      return cur;
    }
    cur = path.dirname(cur);
  }
  return path.resolve(startDir, '../../../../..');
}

function createMainWindow() {
  const primaryDisplay = screen.getPrimaryDisplay();
  const defaultScale = SCALE_PRESETS['900p'];

  mainWindow = new BrowserWindow({
    width: defaultScale.width,
    height: defaultScale.height,
    center: true,
    minWidth: 1280,
    minHeight: 720,
    icon: resolveAppIcon(),
    backgroundColor: '#0A0807', // 纯暗场底色，启动防白闪
    show: false,
    frame: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // 允许 preload 安全通信
    }
  });

  // 1. 核心铁律：锁定 16:9 宽高比，拖拽窗口四角永不变形 (§4.9.1)
  mainWindow.setAspectRatio(16 / 9);

  // 2. 加载渲染器
  // 开发期加载 Vite 服务端口，生产期加载 dist 静态资源
  const devUrl = 'http://localhost:5173';
  let retries = 0;
  const loadContent = () => {
    mainWindow?.loadURL(devUrl).catch(() => {
      retries++;
      if (retries < 15) {
        setTimeout(loadContent, 400);
      } else {
        const prodFile = path.join(__dirname, '../../../packages/renderer/dist/index.html');
        mainWindow?.loadFile(prodFile);
      }
    });
  };
  loadContent();

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  registerShortcuts();
}

function registerShortcuts() {
  if (!mainWindow) return;

  // F11 / Alt+Enter: 16:9 窗口化 ↔ 无边框全屏切换 (§4.9.1)
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;

    if (input.key === 'F11' || (input.alt && input.key === 'Enter')) {
      event.preventDefault();
      toggleFullscreen();
    }

    if (input.key === 'F12') {
      event.preventDefault();
      mainWindow?.webContents.toggleDevTools();
    }

    // Ctrl+1 ~ Ctrl+4 快速切换 16:9 窗口尺寸档位
    if (input.control) {
      if (input.key === '1') applyPreset('720p');
      if (input.key === '2') applyPreset('900p');
      if (input.key === '3') applyPreset('1080p');
      if (input.key === '4') applyPreset('1440p');
    }
  });
}

function toggleFullscreen() {
  if (!mainWindow) return;
  isFullscreen = !isFullscreen;
  mainWindow.setFullScreen(isFullscreen);
}

function applyPreset(presetKey: keyof typeof SCALE_PRESETS) {
  if (!mainWindow || isFullscreen) return;
  const target = SCALE_PRESETS[presetKey];
  mainWindow.setSize(target.width, target.height);
  mainWindow.center();
}

app.whenReady().then(() => {
  // 1. 初始化 SQLite 数据库与执行首次扫描
  try {
    const rootDir = findProjectRoot(__dirname);
    const romsDir = path.join(rootDir, 'roms');
    const dbPath = path.join(rootDir, 'vitrine.db');

    db = new VitrineDatabase(dbPath, romsDir);
    db.scanAll();
  } catch (err) {
    console.error('[Vitrine DB] Initialization error:', err);
  }

  createMainWindow();

  // 2. 注册 IPC 数据库与扫描指令
  ipcMain.handle('db:get-platforms', () => {
    return db?.getPlatforms() || [];
  });

  ipcMain.handle('db:get-works', (_, platformId?: string) => {
    return db?.getWorks(platformId) || [];
  });

  ipcMain.handle('db:toggle-favorite', (_, workId: number) => {
    return db?.toggleFavorite(workId) || false;
  });

  ipcMain.handle('db:search-works', (_, keyword: string) => {
    return db?.searchWorks(keyword) || [];
  });

  ipcMain.handle('db:rescan', () => {
    db?.scanAll();
    return true;
  });

  // 3. 注册窗口与模拟器指令
  ipcMain.on('window:set-preset', (_, preset) => {
    if (preset in SCALE_PRESETS) {
      applyPreset(preset as keyof typeof SCALE_PRESETS);
    }
  });

  ipcMain.on('window:toggle-fullscreen', () => {
    toggleFullscreen();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
