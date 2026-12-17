import React from 'react';
import type { SyncState } from '@vitrine/core';

export const SyncBadge: React.FC<{ state: SyncState; compact?: boolean }> = ({ state, compact = false }) => {
  if (state === 'synced') {
    return (
      <span className="pill-badge synced" title="浏览器本地与服务端均已缓存，支持离线打开">
        {compact ? '✅ 已缓存' : '✅ 已缓存 (本地+服务端)'}
      </span>
    );
  }
  if (state === 'nas_only') {
    return (
      <span className="pill-badge nas" title="存储于 RetroGameLib 服务端，点击下载或在线游玩">
        {compact ? '☁️ 服务端' : '☁️ 服务端库'}
      </span>
    );
  }
  return (
    <span className="pill-badge local" title="本地样本或已加载到本地">
      {compact ? '💻 本地' : '💻 仅本地'}
    </span>
  );
};
