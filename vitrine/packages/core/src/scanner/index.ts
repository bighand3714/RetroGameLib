import * as fs from 'node:fs';
import * as path from 'node:path';
import { PlatformDef, Work, Release, AssetRecord, AssetKind } from '../types/index.js';

export interface ScannedRelease {
  fileName: string;
  filePath: string;
  baseName: string;
  titleOriginal: string;
  titleZh: string;
  region: string;
  fileSize: number;
  assets: {
    kind: AssetKind;
    filePath: string;
    urlPath: string;
  }[];
}

export interface ScannedWork {
  platformId: string;
  titleZh: string;
  titleOriginal: string;
  sortTitle: string;
  year?: number;
  releases: ScannedRelease[];
}

export const SUPPORTED_PLATFORMS: Record<string, PlatformDef> = {
  gb: {
    id: 'gb',
    name: 'Game Boy',
    manufacturer: 'Nintendo',
    releaseYear: 1989,
    family: 'handheld',
    extensions: ['.gb', '.gbc', '.zip'],
    boxFormat: 'gb',
    accent: '#C83E37',
  },
  famicom: {
    id: 'famicom',
    name: 'Family Computer',
    manufacturer: 'Nintendo',
    releaseYear: 1983,
    family: 'home',
    extensions: ['.nes', '.fds', '.zip'],
    boxFormat: 'cart-cardboard',
    accent: '#9E2A2B',
  },
  gba: {
    id: 'gba',
    name: 'Game Boy Advance',
    manufacturer: 'Nintendo',
    releaseYear: 2001,
    family: 'handheld',
    extensions: ['.gba', '.zip'],
    boxFormat: 'cart-plastic',
    accent: '#3A86FF',
  },
  sfc: {
    id: 'sfc',
    name: 'Super Famicom',
    manufacturer: 'Nintendo',
    releaseYear: 1990,
    family: 'home',
    extensions: ['.sfc', '.smc', '.zip'],
    boxFormat: 'cart-snes-jp',
    accent: '#38B000',
  },
  n64: {
    id: 'n64',
    name: 'Nintendo 64',
    manufacturer: 'Nintendo',
    releaseYear: 1996,
    family: 'home',
    extensions: ['.z64', '.n64', '.v64', '.zip'],
    boxFormat: 'cart-plastic',
    accent: '#FFB703',
  },
};

/**
 * 解析 ROM 文件名提取双语标题与发行地区
 * 示例: "Kaeru no Tame ni Kane wa Naru [钟为蛙鸣][JP].gb"
 */
export function parseRomFileName(fileName: string): {
  baseName: string;
  titleOriginal: string;
  titleZh: string;
  region: string;
} {
  const ext = path.extname(fileName);
  const baseName = path.basename(fileName, ext);

  // 匹配格式: TitleOriginal [TitleZh][Region]
  const match = baseName.match(/^(.*?)(?:\s*\[(.*?)\])?(?:\s*\[(.*?)\])?$/);
  if (!match) {
    return {
      baseName,
      titleOriginal: baseName,
      titleZh: baseName,
      region: 'WORLD',
    };
  }

  const rawOriginal = match[1]?.trim() || baseName;
  const rawZh = match[2]?.trim();
  const rawRegion = match[3]?.trim() || 'WORLD';

  return {
    baseName,
    titleOriginal: rawOriginal,
    titleZh: rawZh || rawOriginal,
    region: rawRegion.toUpperCase(),
  };
}

/**
 * 扫描指定平台的 ROM 与 media 媒体资源
 */
export function scanPlatformDirectory(platformDir: string, platformId: string): ScannedWork[] {
  if (!fs.existsSync(platformDir)) {
    return [];
  }

  const platformDef = SUPPORTED_PLATFORMS[platformId] || {
    id: platformId,
    name: platformId.toUpperCase(),
    manufacturer: 'Unknown',
    releaseYear: 1990,
    family: 'home',
    extensions: ['.zip', '.bin'],
    boxFormat: 'cart-cardboard',
    accent: '#E8A75D',
  };

  const mediaDir = path.join(platformDir, 'media');
  const hasMedia = fs.existsSync(mediaDir);

  // 寻找所有可用媒体子目录
  const mediaFolders: { kind: AssetKind; subFolder: string; extFilter: string[] }[] = [
    { kind: 'cover', subFolder: 'box2dfront', extFilter: ['.png', '.jpg', '.webp'] },
    { kind: 'spine', subFolder: 'box2dside', extFilter: ['.png', '.jpg', '.webp'] },
    { kind: 'back', subFolder: 'box2dback', extFilter: ['.png', '.jpg', '.webp'] },
    { kind: 'cart', subFolder: 'support', extFilter: ['.png', '.jpg', '.webp'] },
    { kind: 'ss', subFolder: 'screenshot', extFilter: ['.png', '.jpg', '.webp'] },
    { kind: 'fanart', subFolder: 'fanart', extFilter: ['.jpg', '.png', '.webp'] },
    { kind: 'manual', subFolder: 'manual', extFilter: ['.pdf', '.png'] },
  ];

  // 扫描所有的 ROM 文件
  const entries = fs.readdirSync(platformDir, { withFileTypes: true });
  const romFiles = entries.filter((e: fs.Dirent) => {
    if (!e.isFile()) return false;
    const ext = path.extname(e.name).toLowerCase();
    return platformDef.extensions.includes(ext);
  });

  const worksMap = new Map<string, ScannedWork>();

  for (const rom of romFiles) {
    const romPath = path.join(platformDir, rom.name);
    const stat = fs.statSync(romPath);
    const parsed = parseRomFileName(rom.name);

    // 寻找匹配的媒体资产
    const assets: ScannedRelease['assets'] = [];

    if (hasMedia) {
      for (const mf of mediaFolders) {
        const folderPath = path.join(mediaDir, mf.subFolder);
        if (!fs.existsSync(folderPath)) continue;

        for (const ext of mf.extFilter) {
          const expectedFile = path.join(folderPath, `${parsed.baseName}${ext}`);
          if (fs.existsSync(expectedFile)) {
            assets.push({
              kind: mf.kind,
              filePath: expectedFile,
              urlPath: `/roms/${platformId}/media/${mf.subFolder}/${encodeURIComponent(parsed.baseName + ext)}`,
            });
            break;
          }
        }
      }
    }

    const releaseItem: ScannedRelease = {
      fileName: rom.name,
      filePath: romPath,
      baseName: parsed.baseName,
      titleOriginal: parsed.titleOriginal,
      titleZh: parsed.titleZh,
      region: parsed.region,
      fileSize: stat.size,
      assets,
    };

    // 以中文标题（或原标题）作为逻辑作品归一化键
    // 使得同一款游戏的多区发行版（如 [JP] 与 [EN]）自动合并至同一逻辑作品
    const workKey = `${platformId}::${parsed.titleZh}`;
    if (!worksMap.has(workKey)) {
      worksMap.set(workKey, {
        platformId,
        titleZh: parsed.titleZh,
        titleOriginal: parsed.titleOriginal,
        sortTitle: parsed.titleZh,
        releases: [],
      });
    }

    worksMap.get(workKey)!.releases.push(releaseItem);
  }

  return Array.from(worksMap.values());
}
