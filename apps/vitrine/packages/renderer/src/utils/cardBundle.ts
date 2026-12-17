import { unzipSync, zipSync } from 'fflate';
import type { LibraryGameItem, LibraryReleaseItem } from '@vitrine/core';

export interface ParsedCardBundle {
  metadata: {
    schema: number;
    platformId: string;
    platformShort: string;
    workKey: string;
    title: string;
    titleEn: string;
    region: string;
    developer?: string;
    releaseDate?: string;
    synopsis?: string;
    romFilename?: string;
    romCrc32?: string;
    exportedAt: string;
  };
  coverDataUrl: string;
  romFilename?: string;
  romBytes?: Uint8Array;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export async function renderCardJpeg(
  game: LibraryGameItem,
  release?: LibraryReleaseItem
): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = 1000;
  canvas.height = 1400;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, 1000, 1400);
  grad.addColorStop(0, '#0f172a');
  grad.addColorStop(0.55, '#1e293b');
  grad.addColorStop(1, '#090d16');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1000, 1400);

  // 外框与主题光晕
  ctx.strokeStyle = game.accent || '#38bdf8';
  ctx.lineWidth = 14;
  drawRoundedRect(ctx, 32, 32, 936, 1336, 42);
  ctx.stroke();

  // 顶部栏
  ctx.fillStyle = game.accent || '#38bdf8';
  drawRoundedRect(ctx, 68, 68, 170, 56, 28);
  ctx.fill();
  ctx.fillStyle = '#06101d';
  ctx.font = '900 28px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(game.platformShort, 153, 106);

  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(248,250,252,0.75)';
  ctx.font = '700 24px monospace';
  ctx.fillText(`${(release?.region || game.defaultRegion || 'WOR').toUpperCase()} · VITRINE CARD`, 928, 105);

  // 封面框
  ctx.save();
  drawRoundedRect(ctx, 72, 156, 856, 740, 26);
  ctx.clip();
  ctx.fillStyle = '#090d16';
  ctx.fillRect(72, 156, 856, 740);
  const coverSrc = game.media?.cover || game.media?.miximage || game.media?.screenshot;
  if (coverSrc) {
    const img = await loadImage(coverSrc);
    if (img) {
      const scale = Math.min(820 / img.width, 700 / img.height);
      const dw = img.width * scale;
      const dh = img.height * scale;
      ctx.drawImage(img, 72 + (856 - dw) / 2, 156 + (740 - dh) / 2, dw, dh);
    }
  }
  ctx.restore();

  // 标题与档案信息
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 50px sans-serif';
  ctx.fillText((game.title || '').slice(0, 16), 72, 976);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '600 28px sans-serif';
  ctx.fillText((game.titleEn || '').slice(0, 34), 72, 1026);

  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  drawRoundedRect(ctx, 72, 1064, 856, 210, 22);
  ctx.fill();

  ctx.fillStyle = '#e2e8f0';
  ctx.font = '600 24px sans-serif';
  ctx.fillText(`开发商: ${game.developer || '—'}    发行: ${game.releaseDate || '—'}`, 102, 1118);
  ctx.fillText(`文件: ${(release?.filename || '未附带 ROM').slice(0, 42)}`, 102, 1164);
  ctx.fillStyle = '#7dd3fc';
  ctx.font = '600 21px monospace';
  ctx.fillText(
    `WORK: ${game.id.slice(0, 28)}   CRC32: ${release?.crc32 || 'N/A'}`,
    102,
    1214
  );

  ctx.fillStyle = 'rgba(248,250,252,0.5)';
  ctx.font = '600 20px monospace';
  ctx.fillText('VITRINE ARCHIVE BUNDLE · 拖拽回 VITRINE 网页端即可导入识别', 72, 1326);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('生成卡面 JPEG 失败'))),
      'image/jpeg',
      0.9
    );
  });
  return new Uint8Array(await blob.arrayBuffer());
}

export async function buildVitrineCardBundle(
  game: LibraryGameItem,
  release?: LibraryReleaseItem,
  romBytes?: Uint8Array
): Promise<{ filename: string; bytes: Uint8Array }> {
  const jpegBytes = await renderCardJpeg(game, release);
  const meta = {
    schema: 1,
    platformId: game.platformId,
    platformShort: game.platformShort,
    workKey: game.id,
    title: game.title,
    titleEn: game.titleEn,
    region: (release?.region || game.defaultRegion || 'WOR').toUpperCase(),
    developer: game.developer,
    releaseDate: game.releaseDate,
    synopsis: game.synopsis,
    romFilename: release?.filename || `${game.titleEn || game.id}.rom`,
    romCrc32: release?.crc32 || '',
    exportedAt: new Date().toISOString(),
  };

  const encoder = new TextEncoder();
  const entries: Record<string, Uint8Array> = {
    'vitrine_card.json': encoder.encode(JSON.stringify(meta, null, 2)),
  };
  if (romBytes && romBytes.byteLength > 0) {
    const safeName = (release?.filename || `${game.titleEn || game.id}.rom`).replace(/[\\/]/g, '_');
    entries[`rom/${safeName}`] = romBytes;
  }
  const zipBytes = zipSync(entries, { level: 6 });

  const combined = new Uint8Array(jpegBytes.byteLength + zipBytes.byteLength);
  combined.set(jpegBytes, 0);
  combined.set(zipBytes, jpegBytes.byteLength);

  const safeTitle = (game.title || game.titleEn || 'game').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
  const filename = `${safeTitle} [${meta.region}].vitrine.jpg`;
  return { filename, bytes: combined };
}

export function parseVitrineCardBundle(fileBytes: Uint8Array): ParsedCardBundle {
  // 寻找嵌入式 ZIP 的本地文件头 PK\x03\x04（跳过开头 JPEG 数据）
  let zipStart = -1;
  for (let i = 0; i <= fileBytes.byteLength - 4; i++) {
    if (
      fileBytes[i] === 0x50 &&
      fileBytes[i + 1] === 0x4b &&
      fileBytes[i + 2] === 0x03 &&
      fileBytes[i + 3] === 0x04
    ) {
      zipStart = i;
      break;
    }
  }
  if (zipStart < 0) {
    throw new Error('未在文件中检测到 VITRINE 卡包 ZIP 载荷（仅支持 .vitrine.jpg / .zip）');
  }

  const jpegSlice = zipStart > 0 ? fileBytes.subarray(0, zipStart) : new Uint8Array(0);
  const zipSlice = fileBytes.subarray(zipStart);
  const files = unzipSync(zipSlice);
  const metaEntry = files['vitrine_card.json'];
  if (!metaEntry) {
    throw new Error('卡包内缺少 vitrine_card.json 元数据清单');
  }
  const metadata = JSON.parse(new TextDecoder().decode(metaEntry)) as ParsedCardBundle['metadata'];

  const romEntry = Object.entries(files).find(([name]) => name.startsWith('rom/') && files[name].byteLength > 0);
  let coverDataUrl = '';
  if (jpegSlice.byteLength > 0) {
    const copy = new Uint8Array(jpegSlice.byteLength);
    copy.set(jpegSlice);
    coverDataUrl = URL.createObjectURL(new Blob([copy.buffer], { type: 'image/jpeg' }));
  }

  return {
    metadata,
    coverDataUrl,
    romFilename: romEntry ? romEntry[0].replace(/^rom\//, '') : metadata.romFilename,
    romBytes: romEntry ? romEntry[1] : undefined,
  };
}
