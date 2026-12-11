import { contextBridge, ipcRenderer } from 'electron';

// 暴露语义化、最小权限的白名单 API (§2.8)
contextBridge.exposeInMainWorld('vitrine', {
  setWindowPreset: (preset: '720p' | '900p' | '1080p' | '1440p') => {
    ipcRenderer.send('window:set-preset', preset);
  },
  toggleFullscreen: () => {
    ipcRenderer.send('window:toggle-fullscreen');
  },
  launchGame: (releaseId: number) => {
    return ipcRenderer.invoke('launcher:launch', releaseId);
  },
  onTopologyChanged: (callback: (topology: any) => void) => {
    const handler = (_: any, data: any) => callback(data);
    ipcRenderer.on('display:topology-changed', handler);
    return () => ipcRenderer.removeListener('display:topology-changed', handler);
  },
  // 阶段 1：SQLite 真实数据与扫描检索 IPC 接口
  getPlatforms: () => ipcRenderer.invoke('db:get-platforms'),
  getWorks: (platformId?: string) => ipcRenderer.invoke('db:get-works', platformId),
  toggleFavorite: (workId: number) => ipcRenderer.invoke('db:toggle-favorite', workId),
  searchWorks: (keyword: string) => ipcRenderer.invoke('db:search-works', keyword),
  rescan: () => ipcRenderer.invoke('db:rescan'),
});
