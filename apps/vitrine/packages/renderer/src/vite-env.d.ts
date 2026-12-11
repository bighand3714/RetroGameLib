/// <reference types="vite/client" />

declare module '*.jpg' {
  const src: string;
  export default src;
}

declare module '*.png' {
  const src: string;
  export default src;
}

declare module '*.webp' {
  const src: string;
  export default src;
}

interface Window {
  vitrine?: {
    setWindowPreset: (preset: '720p' | '900p' | '1080p' | '1440p') => void;
    toggleFullscreen: () => void;
    launchGame: (releaseId: number) => Promise<any>;
    getPlatforms: () => Promise<any[]>;
    getWorks: (platformId?: string) => Promise<any[]>;
    toggleFavorite: (workId: number) => Promise<boolean>;
    searchWorks: (keyword: string) => Promise<any[]>;
    rescan: () => Promise<boolean>;
  };
}
