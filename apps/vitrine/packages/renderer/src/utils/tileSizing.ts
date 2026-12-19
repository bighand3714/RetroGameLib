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
  viewportHeight: number
): TileMetrics {
  const focusScale = size === 'large' ? 1.12 : size === 'small' ? 1.38 : 1.24;
  const preferredShortEdge =
    size === 'large'
      ? Math.min(260, Math.max(120, Math.round(viewportHeight * 0.25)))
      : size === 'small'
        ? Math.min(92, Math.max(54, Math.round(viewportHeight * 0.095)))
        : Math.min(164, Math.max(92, Math.round(viewportHeight * 0.165)));
  const gap = size === 'small' ? 10 : size === 'large' ? 18 : 14;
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
