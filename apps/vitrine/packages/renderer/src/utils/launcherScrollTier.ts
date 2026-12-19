export interface DetailTierScrollThresholds {
  /** Tier 1 → Tier 2（队列缩小为极小栏）的滚动阈值。 */
  enterMiniY: number;
  /** Tier 2 → Tier 1（队列恢复放大）的滚动阈值，必须明显低于进入阈值。 */
  exitMiniY: number;
}

/**
 * 启动页内嵌详情滚动时，队列在「正常大小」与「极小栏」之间切换的阈值。
 * 进入阈值高于退出阈值，形成一段滞回缓冲带：滚动停在临界位置时
 * 不会在两个层级之间反复切换，从而避免游戏队列抖动。
 */
export function resolveDetailTierThresholds(tier2SnapY: number): DetailTierScrollThresholds {
  const enterMiniY = Math.max(48, Math.round(tier2SnapY * 0.6));
  const exitMiniY = Math.min(32, Math.round(enterMiniY * 0.35));
  return { enterMiniY, exitMiniY };
}
