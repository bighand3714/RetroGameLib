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
  // 150% 档（桌面 1920×1080 放大 150% ≈ 1280×720；兼容 1366×768 / 140% 视口）：
  // 以 16:9 启动页横向排下 8 个中等图标为基准，把基准短边放大 18%。
  // 该条件与 responsive-handheld.css 的「150% 档」媒体查询保持同一口径。
  const isZoom150Viewport =
    !isCompactViewport &&
    viewportWidth > 1024 &&
    viewportWidth <= 1400 &&
    viewportHeight > 600 &&
    viewportHeight <= 800;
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
  let preferredShortEdge = isCompactViewport
    ? size === 'large'
      ? Math.min(140, Math.max(96, Math.round(viewportHeight * 0.2)))
      : size === 'small'
        ? Math.min(70, Math.max(46, Math.round(viewportHeight * 0.09)))
        : Math.min(104, Math.max(72, Math.round(viewportHeight * 0.155)))
    : size === 'large'
      ? Math.min(260, Math.max(120, Math.round(viewportHeight * 0.25)))
      : size === 'small'
        ? Math.min(92, Math.max(54, Math.round(viewportHeight * 0.095)))
        : Math.min(164, Math.max(92, Math.round(viewportHeight * 0.165)));
  if (isZoom150Viewport) preferredShortEdge = Math.round(preferredShortEdge * 1.18);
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
  const columns = Math.max(3, Math.round((innerWidth + gap) / (preferredShortEdge + gap)));
  const shortEdge = Math.max(
    isCompactViewport ? 44 : 52,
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
