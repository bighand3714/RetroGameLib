import React from 'react';
import type { SyncState } from '@vitrine/core';
import { Icons } from './Icons';

export const SyncBadge: React.FC<{ state: SyncState; compact?: boolean }> = ({ state, compact = false }) => {
  if (state === 'synced') {
    return (
      <span className="pill-badge synced" title="浏览器本地与服务端均已缓存，支持离线打开">
        <Icons.Check size={11} strokeWidth={2.3} />
        <span>{compact ? '已缓存' : '已缓存 · 离线可用'}</span>
      </span>
    );
  }
  if (state === 'nas_only') {
    return (
      <span className="pill-badge nas" title="存储于服务端游戏库，支持在线直玩或缓存到本地">
        <Icons.Cloud size={11} />
        <span>{compact ? '云端库' : '服务端库'}</span>
      </span>
    );
  }
  return (
    <span className="pill-badge local" title="本地资源">
      <Icons.HardDrive size={11} />
      <span>{compact ? '本地' : '仅本地'}</span>
    </span>
  );
};
