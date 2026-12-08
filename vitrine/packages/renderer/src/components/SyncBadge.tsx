import React from 'react';
import type { SyncState } from '@vitrine/core';

export const SyncBadge: React.FC<{ state: SyncState; compact?: boolean }> = ({ state, compact = false }) => {
  if (state === 'synced') {
    return (
      <span className="pill-badge synced" title="本地与 NAS 均已有副本，优先本地秒开">
        {compact ? '✅ 同步' : '✅ 已离线同步 (本地+NAS)'}
      </span>
    );
  }
  if (state === 'nas_only') {
    return (
      <span className="pill-badge nas" title="仅存储在 NAS，可直启或拉取到本地">
        {compact ? '🗄️ NAS' : '🗄️ 仅在 NAS'}
      </span>
    );
  }
  return (
    <span className="pill-badge local" title="已存储在本机">
      {compact ? '💻 本地' : '💻 仅本地'}
    </span>
  );
};
