/**
 * 智能复古典藏贴图生成器 (Procedural Cover Generator)
 * 当某些 ROM 尚未刮削封面时，使用 Canvas 动态生成具有年代印记、机种烫印的典藏纸盒正面与书脊贴图
 */

interface GenerateCoverOptions {
  titleZh: string;
  titleOriginal: string;
  platformId: string;
  platformName: string;
  year?: number;
  accentColor: string;
  isSpine?: boolean;
}

export function generateProceduralCoverUrl({
  titleZh,
  titleOriginal,
  platformId,
  platformName,
  year = 1990,
  accentColor,
  isSpine = false,
}: GenerateCoverOptions): string {
  const canvas = document.createElement('canvas');
  const width = isSpine ? 120 : 512;
  const height = isSpine ? 640 : 640;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // 1. 底板渐变背景（带复古纸浆颗粒感底色）
  const bgGrad = ctx.createLinearGradient(0, 0, width, height);
  bgGrad.addColorStop(0, '#1E1712');
  bgGrad.addColorStop(0.5, '#2A1F18');
  bgGrad.addColorStop(1, '#17110C');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  if (isSpine) {
    // ---------------- 书脊排版 ----------------
    // 顶部机种色块条
    ctx.fillStyle = accentColor;
    ctx.fillRect(0, 0, width, 24);

    // 顶部机种缩写
    ctx.fillStyle = '#FAF4EC';
    ctx.font = 'bold 13px -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(platformId.toUpperCase(), width / 2, 17);

    // 书脊竖向文字（中文标题）
    ctx.fillStyle = '#F5ECE1';
    ctx.font = 'bold 16px "Noto Serif SC", serif';
    ctx.textAlign = 'center';

    const chars = titleZh.slice(0, 10).split('');
    const startY = 90;
    const charSpacing = 28;
    chars.forEach((c, i) => {
      ctx.fillText(c, width / 2, startY + i * charSpacing);
    });

    // 底部年代与任天堂商标标
    ctx.fillStyle = 'rgba(235,225,212,0.5)';
    ctx.font = '11px monospace';
    ctx.fillText(`${year}`, width / 2, height - 20);
  } else {
    // ---------------- 正面盒封排版 ----------------
    // 顶部复古横幅与机种烫金 Logo
    ctx.fillStyle = accentColor;
    ctx.fillRect(0, 0, width, 52);

    ctx.fillStyle = '#FAF4EC';
    ctx.font = '900 20px -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(platformName.toUpperCase(), 24, 34);

    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.font = 'bold 12px monospace';
    ctx.textAlign = 'right';
    ctx.fillText(`ARCHIVE · ${year}`, width - 24, 34);

    // 经典复古双线边框
    ctx.strokeStyle = 'rgba(232,167,93,0.35)';
    ctx.lineWidth = 2;
    ctx.strokeRect(18, 70, width - 36, height - 90);

    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.lineWidth = 1;
    ctx.strokeRect(24, 76, width - 48, height - 102);

    // 中央烫印游戏大字
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 36px "Noto Serif SC", STZhongsong, serif';
    ctx.textAlign = 'center';
    ctx.shadowColor = 'rgba(0,0,0,0.8)';
    ctx.shadowBlur = 12;

    // 多行处理
    if (titleZh.length > 8) {
      const line1 = titleZh.slice(0, 7);
      const line2 = titleZh.slice(7);
      ctx.fillText(line1, width / 2, height / 2 - 20);
      ctx.fillText(line2, width / 2, height / 2 + 26);
    } else {
      ctx.fillText(titleZh, width / 2, height / 2);
    }

    ctx.shadowBlur = 0;

    // 英文副标题
    ctx.fillStyle = 'rgba(232,167,93,0.9)';
    ctx.font = 'italic 16px serif';
    ctx.fillText(titleOriginal.slice(0, 28), width / 2, height / 2 + 70);

    // 底部复古防伪封签印章
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(40, height - 76, width - 80, 36);

    ctx.fillStyle = 'rgba(240,230,220,0.6)';
    ctx.font = '11px -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('NINTENDO CLASSIC ARCHIVE COLLECTION · 典藏正版卡带', width / 2, height - 54);
  }

  return canvas.toDataURL('image/png');
}
