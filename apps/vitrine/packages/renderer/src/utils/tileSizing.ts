import type { IconSizeTier } from '@vitrine/core';

export interface TileMetrics {
  /** 未聚焦格子的短边（px）：启动页队列未选中方块的边长 / 网格格子的短边。 */
  shortEdge: number;
  /** 相邻格子的间距（px）。 */
  gap: number;
  /** 聚焦时相对基础短边的放大倍数（仅启动页队列使用）。 */
  focusScale: number;
  /** 一行（横向队列）大致可容纳的格子数。 */
  columns: number;
}

/**
 * 「方块图标大小」三档对应的格子尺寸口径。
 * 启动页队列、启动页全部页与游戏库图标模式统一从这里取值，
 * 保证同一档位下所有游戏格子的短边长度一致，并随窗口尺寸自适应。
 */
export function resolveTileMetrics(
  size: IconSizeTier,
  innerWidth: number,
  viewportHeight: number,
  viewportWidth = innerWidth
): TileMetrics {
  // 仅矮屏 + 窄宽同时满足时进入紧凑档；1280×720 及以上桌面返回原公式结果，逐像素不变。
  const isCompactViewport = viewportHeight <= 600 && innerWidth <= 1160;
  // 以 100% (1920×1080) 下的实测短边为基准（大 241 / 中 165 / 小 89），
  // 随缩放温和放大：100% → 150% → 200% 物理尺寸约 1.00× → 1.044× → 1.087×。
  // 大图标在 200% (960×540) 一行约可见 6.5 个；其余两档用同一放大比例。
  const zoom = Math.max(1, Math.min(2.2, 1920 / Math.max(320, viewportWidth)));
  const focusScale = isCompactViewport
    ? size === 'large'
      ? 1.1
      : size === 'small'
        ? 1.28
        : 1.18
    : size === 'large'
      ? 1.12
      : size === 'small'
        ? 1.38
        : 1.24;
  const gap = isCompactViewport
    ? size === 'small'
      ? 8
      : size === 'large'
        ? 12
        : 10
    : size === 'small'
      ? 10
      : size === 'large'
        ? 18
        : 14;

  if (zoom > 1.02) {
    const b100 = size === 'large' ? 241 : size === 'small' ? 89 : 165;
    const physMul = 1 + (zoom - 1) * 0.1; // 线性放大：100% 1.00× | 150% 1.05× | 200% 1.10×
    const shortEdge = Math.max(48, Math.round((b100 * physMul) / zoom));
    const columns = Math.max(2, Math.floor((innerWidth + gap) / (shortEdge + gap)));
    return { shortEdge, gap, focusScale, columns };
  }

  const preferredShortEdge =
    size === 'large'
      ? Math.min(260, Math.max(120, Math.round(viewportHeight * 0.25)))
      : size === 'small'
        ? Math.min(92, Math.max(54, Math.round(viewportHeight * 0.095)))
        : Math.min(164, Math.max(92, Math.round(viewportHeight * 0.165)));
  const columns = Math.max(3, Math.round((innerWidth + gap) / (preferredShortEdge + gap)));
  const shortEdge = Math.max(
    52,
    Math.floor((innerWidth - (columns - 1) * gap) / (columns + (focusScale - 1)))
  );
  return { shortEdge, gap, focusScale, columns };
}

/** 在给定可用宽度下，按「短边 + 间距」计算一行可容纳的列数（铺满网格用）。 */
export function fitTileColumns(
  availWidth: number,
  metrics: Pick<TileMetrics, 'shortEdge' | 'gap'>
): number {
  return Math.max(1, Math.floor((availWidth + metrics.gap) / (metrics.shortEdge + metrics.gap)));
}
