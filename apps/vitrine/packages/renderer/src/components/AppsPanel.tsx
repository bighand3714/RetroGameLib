import React, { useEffect, useRef, useState } from 'react';
import type { AppTileItem } from '@vitrine/core';
import {
  type VitrineNavEventDetail,
  clearNavFocus,
  focusFirstInScope,
} from '../utils/spatialNav';
import { Icons } from './Icons';

interface AppsPanelProps {
  apps: AppTileItem[];
  onLaunchApp: (app: AppTileItem) => void;
  onAddApp: (app: Omit<AppTileItem, 'id'>) => void;
  onRemoveApp: (id: string) => void;
  compact?: boolean;
  onClose?: () => void;
}

/**
 * 公共应用磁贴面板：供单屏「应用」页签与 RP Duo 双屏「下屏上滑应用抽屉」共享。
 */
export const AppsPanel: React.FC<AppsPanelProps> = ({
  apps,
  onLaunchApp,
  onAddApp,
  onRemoveApp,
  compact = false,
  onClose,
}) => {
  const [addAppOpen, setAddAppOpen] = useState(false);
  const [newAppName, setNewAppName] = useState('');
  const [newAppPkg, setNewAppPkg] = useState('');
  const [newAppColor, setNewAppColor] = useState('#0284c7');

  const addAppModalRef = useRef<HTMLDivElement>(null);
  const appsGridRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (addAppOpen && addAppModalRef.current) {
      const raf = requestAnimationFrame(() => {
        if (addAppModalRef.current) focusFirstInScope(addAppModalRef.current);
      });
      return () => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [addAppOpen]);

  useEffect(() => {
    if (!addAppOpen) return;
    const onNav = (ev: Event) => {
      const detail = (ev as CustomEvent<VitrineNavEventDetail>).detail;
      if (!detail) return;
      if (detail.kind === 'back') {
        ev.preventDefault();
        setAddAppOpen(false);
        clearNavFocus();
      }
    };
    window.addEventListener('vitrine:nav', onNav);
    return () => window.removeEventListener('vitrine:nav', onNav);
  }, [addAppOpen]);

  return (
    <div className={`apps-view ${compact ? 'is-compact' : ''}`}>
      <div className="page-toolbar">
        <div>
          <h2 style={{ fontSize: compact ? 18 : 22, fontWeight: 800 }}>应用与工具</h2>
          <p style={{ fontSize: compact ? 12 : 13, color: 'var(--text-muted)', marginTop: 3 }}>
            快捷启动网页应用、串流工具或本地 URL Scheme
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button type="button" className="btn-primary btn-sm" onClick={() => setAddAppOpen(true)}>
            <Icons.Plus size={14} />
            <span>添加应用</span>
          </button>
          {onClose && (
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={onClose}
              title="收起应用抽屉"
            >
              <Icons.ChevronDown size={14} />
              <span>收起</span>
            </button>
          )}
        </div>
      </div>

      <div className={`metro-grid ${compact ? 'is-compact' : ''}`} ref={appsGridRef}>
        {apps.map((app) => (
          <div
            key={app.id}
            data-nav-item="true"
            tabIndex={0}
            className="metro-tile"
            onClick={() => onLaunchApp(app)}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="metro-icon-wrap" style={{ borderColor: app.color || 'rgba(255,255,255,0.16)' }}>
                {app.glyph}
              </span>
              {!app.preset && (
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveApp(app.id);
                  }}
                >
                  移除
                </button>
              )}
            </div>
            <div>
              <div className="metro-name">{app.name}</div>
              <div className="metro-sub">{app.packageName}</div>
            </div>
          </div>
        ))}
      </div>

      {addAppOpen && (
        <div className="modal-backdrop" data-nav-scope="add-app" onClick={() => setAddAppOpen(false)}>
          <div ref={addAppModalRef} className="modal-panel" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <div className="modal-head-kicker">Applications</div>
                <h3>添加应用磁贴</h3>
              </div>
              <button type="button" className="btn-ghost btn-sm" onClick={() => setAddAppOpen(false)}>
                <Icons.Close size={14} />
              </button>
            </div>
            <div className="modal-body">
              <label>
                应用名称
                <input
                  className="input-field"
                  value={newAppName}
                  onChange={(e) => setNewAppName(e.target.value)}
                  placeholder="如 Moonlight / RetroArch"
                />
              </label>
              <label>
                网页链接 / URL Scheme 或包名
                <input
                  className="input-field"
                  value={newAppPkg}
                  onChange={(e) => setNewAppPkg(e.target.value)}
                  placeholder="如 https://... 或 kodi://"
                />
              </label>
              <label>
                标识色调
                <input
                  type="color"
                  value={newAppColor}
                  onChange={(e) => setNewAppColor(e.target.value)}
                  style={{ display: 'block', marginTop: 4, width: 56, height: 30, border: 'none', background: 'transparent' }}
                />
              </label>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn-ghost" onClick={() => setAddAppOpen(false)}>取消</button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  if (!newAppName.trim()) return;
                  onAddApp({
                    name: newAppName.trim(),
                    subtitle: '自定义应用',
                    packageName: newAppPkg.trim() || 'custom.app',
                    color: newAppColor,
                    glyph: newAppName.trim().slice(0, 4).toUpperCase(),
                  });
                  setNewAppName('');
                  setNewAppPkg('');
                  setAddAppOpen(false);
                }}
              >
                确认添加
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
