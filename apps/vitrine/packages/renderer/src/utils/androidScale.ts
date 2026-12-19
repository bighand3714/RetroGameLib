// 这些存储键与 index.html 启动脚本中的键名保持一致。
export const ANDROID_ZOOM_PERCENT_STORAGE_KEY = 'vitrine_android_zoom_percent';
/** 旧版「放大 150%」开关键，仅用于迁移已保存的设置。 */
export const ANDROID_ZOOM_LEGACY_KEY = 'vitrine_android_zoom_150';

export type AndroidZoomPercent = 100 | 150 | 200;

/** Android 界面放大默认 200%；兼容旧版 150% 开关中明确关闭（100%）的状态。 */
export function getAndroidZoomPercent(): AndroidZoomPercent {
  try {
    const stored = localStorage.getItem(ANDROID_ZOOM_PERCENT_STORAGE_KEY);
    if (stored === '100' || stored === '150' || stored === '200') {
      return Number(stored) as AndroidZoomPercent;
    }
    return localStorage.getItem(ANDROID_ZOOM_LEGACY_KEY) === '0' ? 100 : 200;
  } catch {
    return 200;
  }
}

export function setAndroidZoomPercent(percent: AndroidZoomPercent): void {
  try {
    localStorage.setItem(ANDROID_ZOOM_PERCENT_STORAGE_KEY, String(percent));
  } catch {
    // localStorage 不可用时保持默认值
  }
}

/**
 * Android WebView 在同一地址 reload 时会沿用旧页面缩放；
 * 通过一个新的查询参数触发真正的新导航，才能按新倍率重新适配。
 */
export function navigateWithFreshViewport(): void {
  const url = new URL(window.location.href);
  url.searchParams.set('_vitrine_zoom', String(Date.now()));
  window.location.replace(url.toString());
}

/**
 * Android 主屏（1920 逻辑宽）与副屏（屏幕物理分辨率）共用此缩放设置；
 * 普通 web 端不受影响。
 */
export function isAndroidPrimaryScreen(): boolean {
  try {
    return (
      location.hostname === 'appassets.vitrine.local' &&
      new URLSearchParams(location.search).get('screen') !== 'auxiliary'
    );
  } catch {
    return false;
  }
}
