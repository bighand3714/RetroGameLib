import * as fs from 'node:fs';
import * as path from 'node:path';
import { PlatformDef, AssetKind } from '../types/index.js';

export interface ScannedRelease {
  fileName: string;
  filePath: string;
  baseName: string;
  titleOriginal: string;
  titleZh: string;
  region: string;
  fileSize: number;
  year?: number;
  developer?: string;
  publisher?: string;
  synopsis?: string;
  datGameName?: string;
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
  developer?: string;
  publisher?: string;
  synopsis?: string;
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

interface DatEntry {
  gameName: string;
  year?: number;
  manufacturer?: string;
  description?: string;
}

interface GamelistEntry {
  name?: string;
  description?: string;
  year?: number;
  developer?: string;
  publisher?: string;
  genre?: string;
  players?: string;
  rating?: string;
  thumbnail?: string;
  image?: string;
  marquee?: string;
  video?: string;
}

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

function decodeXml(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function tagValue(body: string, tag: string): string | undefined {
  const match = body.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i'));
  return match ? decodeXml(match[1].trim()) : undefined;
}

/**
 * 读取 Skraper / Logiqx DAT（如 Family Computer.dat），建立
 * 「ROM 文件名 → 游戏标准名 / 年份 / 厂商 / 简介」索引。
 * 这是本地真实元数据的低成本来源，避免 UI 再显示硬编码假数据。
 */
function loadDatIndex(platformDir: string): Map<string, DatEntry> {
  const index = new Map<string, DatEntry>();

  let datFiles: string[] = [];
  try {
    datFiles = fs.readdirSync(platformDir).filter((name) => name.toLowerCase().endsWith('.dat'));
  } catch {
    return index;
  }

  for (const datFile of datFiles) {
    let xml: string;
    try {
      xml = fs.readFileSync(path.join(platformDir, datFile), 'utf8');
    } catch {
      continue;
    }

    const gameRegex = /<game\b[^>]*\bname="([^"]*)"[^>]*>([\s\S]*?)<\/game>/gi;
    let gameMatch: RegExpExecArray | null;
    while ((gameMatch = gameRegex.exec(xml))) {
      const gameName = decodeXml(gameMatch[1]);
      const body = gameMatch[2];
      const yearText = tagValue(body, 'year');
      const year = yearText && /^\d{4}$/.test(yearText) ? Number.parseInt(yearText, 10) : undefined;

      const entry: DatEntry = {
        gameName,
        year,
        manufacturer: tagValue(body, 'manufacturer'),
        description: tagValue(body, 'description'),
      };

      const romRegex = /<rom\b([^>]*?)\/?>/gi;
      let romMatch: RegExpExecArray | null;
      while ((romMatch = romRegex.exec(body))) {
        const nameMatch = romMatch[1].match(/\bname="([^"]*)"/i);
        if (nameMatch) {
          index.set(decodeXml(nameMatch[1]), entry);
        }
      }
    }
  }

  return index;
}

function isValidDatGameName(name: string | undefined): name is string {
  if (!name) return false;
  const normalized = name.trim().toLowerCase();
  return normalized.length > 0 && !normalized.startsWith('zzz') && !normalized.includes('nongame');
}

/**
 * 读取 Skyscraper / ES-DE 的 gamelist.xml，建立
 * 「ROM 文件名 → 标题 / 年份 / 厂商 / 简介」索引。
 * 与 .dat 互补：Skyscraper 有更准确的 release date、developer、description。
 */
function loadGamelistIndex(platformDir: string): Map<string, GamelistEntry> {
  const index = new Map<string, GamelistEntry>();
  const gamelistPath = path.join(platformDir, 'gamelist.xml');
  if (!fs.existsSync(gamelistPath)) return index;

  let xml: string;
  try {
    xml = fs.readFileSync(gamelistPath, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return index;
  }

  const gameRegex = /<game>([\s\S]*?)<\/game>/gi;
  let gameMatch: RegExpExecArray | null;
  while ((gameMatch = gameRegex.exec(xml))) {
    const body = gameMatch[1];
    const romPathValue = tagValue(body, 'path');
    if (!romPathValue) continue;

    // Skyscraper 可能写绝对路径或 ./ 相对路径，只取文件名匹配 ROM。
    const fileName = path.basename(romPathValue.replace(/\\/g, '/'));
    const releaseDate = tagValue(body, 'releasedate');
    const year =
      releaseDate && /^\d{4}/.test(releaseDate) ? Number.parseInt(releaseDate.slice(0, 4), 10) : undefined;

    index.set(fileName, {
      name: tagValue(body, 'name'),
      description: tagValue(body, 'desc'),
      year,
      developer: tagValue(body, 'developer'),
      publisher: tagValue(body, 'publisher'),
      genre: tagValue(body, 'genre'),
      players: tagValue(body, 'players'),
      rating: tagValue(body, 'rating'),
      thumbnail: tagValue(body, 'thumbnail'),
      image: tagValue(body, 'image'),
      marquee: tagValue(body, 'marquee'),
      video: tagValue(body, 'video'),
    });
  }

  return index;
}

/**
 * 规范化 DAT 标准名，剥离 Shindou / Rumble / 修订号等尾缀，
 * 让「Super Mario 64」和「Super Mario 64 - Shindou Edition」落入同一组。
 */
function normalizeDatGameName(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\s*[-:]\s*(shindou edition|rumble pak version|international version|rev(?:ision)?\s*[a-z0-9.]+|v\d+(?:\.\d+)*)\s*$/i, '')
    .trim();
}

function pickDisplayTitle(releases: ScannedRelease[]): string {
  const regionPriority: Record<string, number> = {
    CHS: 0,
    CHT: 1,
    JP: 2,
    EN: 3,
    WORLD: 4,
    JU: 5,
    IQUE: 6,
  };
  const chinese = releases.filter((release) => /[\u4e00-\u9fff]/.test(release.titleZh));
  const candidates = chinese.length > 0 ? chinese : releases;
  return [...candidates].sort(
    (a, b) => (regionPriority[a.region] ?? 99) - (regionPriority[b.region] ?? 99)
  )[0]?.titleZh || releases[0]?.titleZh || '';
}

function summarize(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const oneLine = text.replace(/\s+/g, ' ').trim();
  if (!oneLine) return undefined;
  return oneLine.length > 280 ? `${oneLine.slice(0, 277)}…` : oneLine;
}

/**
 * 扫描指定平台的 ROM 与 media 媒体资源。
 *
 * 合并策略（对齐方案 §5.3 的本地可用部分）：
 * 1. 同一 DAT 标准名 → 同一作品（解决 N64 美/日/神游拆分、宝可梦跨译名拆分）；
 * 2. 同平台中文译名完全一致 → 同一作品（解决 Kirby / Zelda / SML2 跨区异名）；
 * 3. 无 DAT 的平台（如 SFC）保留原来的中文译名合并。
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
  const datIndex = loadDatIndex(platformDir);
  const gamelistIndex = loadGamelistIndex(platformDir);

  // 寻找所有可用媒体子目录
  const mediaFolders: { kind: AssetKind; subFolder: string; extFilter: string[] }[] = [
    { kind: 'cover', subFolder: 'box2dfront', extFilter: ['.png', '.jpg', '.webp'] },
    { kind: 'spine', subFolder: 'box2dside', extFilter: ['.png', '.jpg', '.webp'] },
    { kind: 'back', subFolder: 'box2dback', extFilter: ['.png', '.jpg', '.webp'] },
    { kind: 'cart', subFolder: 'support', extFilter: ['.png', '.jpg', '.webp'] },
    { kind: 'ss', subFolder: 'screenshot', extFilter: ['.png', '.jpg', '.webp'] },
    { kind: 'fanart', subFolder: 'fanart', extFilter: ['.jpg', '.png', '.webp'] },
    { kind: 'manual', subFolder: 'manual', extFilter: ['.pdf', '.png'] },
    // Skyscraper / ScreenScraper 扩展类型
    { kind: 'wheel', subFolder: 'wheel', extFilter: ['.png', '.jpg', '.webp'] },
    { kind: 'box_3d', subFolder: 'box3d', extFilter: ['.png', '.jpg', '.webp'] },
    { kind: 'box_tex', subFolder: 'boxtexture', extFilter: ['.png', '.jpg', '.webp'] },
    { kind: 'cart_tex', subFolder: 'supporttexture', extFilter: ['.png', '.jpg', '.webp'] },
    { kind: 'cart_back_tex', subFolder: 'supportbacktexture', extFilter: ['.png', '.jpg', '.webp'] },
    { kind: 'cart_back_plate', subFolder: 'supportbackplate', extFilter: ['.png', '.jpg', '.webp'] },
    { kind: 'sstitle', subFolder: 'screenshottitle', extFilter: ['.png', '.jpg', '.webp'] },
    { kind: 'video', subFolder: 'videos', extFilter: ['.mp4', '.webm'] },
    { kind: 'map', subFolder: 'maps', extFilter: ['.png', '.jpg', '.webp'] },
  ];

  // 扫描所有的 ROM 文件
  const entries = fs.readdirSync(platformDir, { withFileTypes: true });
  const romFiles = entries.filter((e: fs.Dirent) => {
    if (!e.isFile()) return false;
    const ext = path.extname(e.name).toLowerCase();
    return platformDef.extensions.includes(ext);
  });

  const releases: ScannedRelease[] = [];

  for (const rom of romFiles) {
    const romPath = path.join(platformDir, rom.name);
    const stat = fs.statSync(romPath);
    const parsed = parseRomFileName(rom.name);
    const dat = datIndex.get(rom.name);
    const gamelist = gamelistIndex.get(rom.name);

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

    const titleOriginal = isValidDatGameName(dat?.gameName) ? dat!.gameName : parsed.titleOriginal;
    let titleZh = parsed.titleZh;
    // 无中文方括号的美版/日版裸名，用 DAT 标准名代替文件名中的区域尾缀。
    if (!/[\u4e00-\u9fff]/.test(titleZh) && isValidDatGameName(dat?.gameName)) {
      titleZh = dat!.gameName;
    }

    const releaseItem: ScannedRelease = {
      fileName: rom.name,
      filePath: romPath,
      baseName: parsed.baseName,
      titleOriginal,
      titleZh,
      region: parsed.region,
      fileSize: stat.size,
      year: dat?.year ?? gamelist?.year,
      // Skyscraper 的 developer 往往比 DAT 的 manufacturer 更准确（后者常是发行商）
      developer: gamelist?.developer ?? dat?.manufacturer,
      publisher: dat?.manufacturer ?? gamelist?.publisher,
      synopsis: isValidDatGameName(dat?.gameName)
        ? summarize(dat?.description)
        : summarize(gamelist?.description),
      datGameName: isValidDatGameName(dat?.gameName) ? dat!.gameName : undefined,
      assets,
    };

    releases.push(releaseItem);
  }

  // 并查集：DAT 标准名、中文译名任一相同即合并。
  const parent = releases.map((_, index) => index);
  const find = (index: number): number => {
    let current = index;
    while (parent[current] !== current) {
      parent[current] = parent[parent[current]];
      current = parent[current];
    }
    return current;
  };
  const union = (a: number, b: number) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent[rootB] = rootA;
  };

  const datKeyToIndex = new Map<string, number>();
  const zhKeyToIndex = new Map<string, number>();

  releases.forEach((release, index) => {
    if (release.datGameName) {
      const key = normalizeDatGameName(release.datGameName);
      if (key) {
        const existing = datKeyToIndex.get(key);
        if (existing !== undefined) union(index, existing);
        else datKeyToIndex.set(key, index);
      }
    }
    if (release.titleZh) {
      const key = release.titleZh.trim();
      if (key.length >= 2) {
        const existing = zhKeyToIndex.get(key);
        if (existing !== undefined) union(index, existing);
        else zhKeyToIndex.set(key, index);
      }
    }
  });

  const groups = new Map<number, ScannedRelease[]>();
  releases.forEach((release, index) => {
    const root = find(index);
    const group = groups.get(root);
    if (group) group.push(release);
    else groups.set(root, [release]);
  });

  return Array.from(groups.values()).map((group) => {
    const displayTitle = pickDisplayTitle(group);
    const datNames = group.map((release) => release.datGameName).filter(isValidDatGameName);
    const titleOriginal = datNames[0] || group[0].titleOriginal;
    const years = group.map((release) => release.year).filter((year): year is number => typeof year === 'number');
    const publisher = group.find((release) => release.publisher)?.publisher;
    const developer = group.find((release) => release.developer)?.developer;
    const synopses = group.map((release) => release.synopsis).filter((text): text is string => Boolean(text));
    const synopsis = synopses.sort((a, b) => b.length - a.length)[0];

    return {
      platformId,
      titleZh: displayTitle,
      titleOriginal,
      sortTitle: displayTitle,
      year: years.length > 0 ? Math.min(...years) : undefined,
      developer: developer || publisher,
      publisher,
      synopsis,
      releases: group,
    };
  });
}
