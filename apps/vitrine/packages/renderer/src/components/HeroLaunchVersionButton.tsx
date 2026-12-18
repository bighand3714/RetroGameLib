import React, { useEffect, useRef, useState } from 'react';
import type { GameConfigEntry, LibraryGameItem, LibraryReleaseItem } from '@vitrine/core';
import { useVitrine } from '../store/VitrineContext';
import {
  type VitrineNavEventDetail,
  clearNavFocus,
  focusFirstInScope,
} from '../utils/spatialNav';
import { Icons } from './Icons';

interface HeroLaunchVersionButtonProps {
  game: LibraryGameItem;
  dropdownPlacement?: 'up' | 'down';
  compact?: boolean;
  gameConfigOverride?: GameConfigEntry;
  onLaunchOverride?: (gameId: string, releaseId?: string) => void;
  onSelectReleaseOverride?: (gameId: string, releaseId: string) => void;
}

function formatSizeShort(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatReleaseSubtitle(rel?: LibraryReleaseItem): string {
  if (!rel) return '默认版本';
  const tags = rel.editionTags?.length ? ` · ${rel.editionTags.join(' ')}` : '';
  const name = rel.filename || rel.label || rel.id;
  return `${rel.region} · ${name}${tags}`;
}

/**
 * 融合「开始游玩」与「版本挑选」的分体按钮：
 * - 左侧点击按当前默认版本直接启动，最多显示两行（主操作 + 当前版本摘要）。
 * - 右侧下拉按钮可展开挑选多版本并切换默认启动项。
 */
export const HeroLaunchVersionButton: React.FC<HeroLaunchVersionButtonProps> = ({
  game,
  dropdownPlacement = 'up',
  compact = false,
  gameConfigOverride,
  onLaunchOverride,
  onSelectReleaseOverride,
}) => {
  const { getGameConfig, launchGame, selectGameRelease } = useVitrine();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const gcfg = gameConfigOverride || getGameConfig(game.id);
  const currentRel = game.releases.find((r) => r.id === gcfg.selectedReleaseId) || game.releases[0];
  const releases = game.releases || [];

  const doLaunch = (gid: string, rid?: string) => {
    if (onLaunchOverride) onLaunchOverride(gid, rid);
    else launchGame(gid, rid);
  };

  const doSelectRelease = (gid: string, rid: string) => {
    if (onSelectReleaseOverride) onSelectReleaseOverride(gid, rid);
    else selectGameRelease(gid, rid, false);
  };

  useEffect(() => {
    setOpen(false);
  }, [game.id]);

  useEffect(() => {
    if (open && menuRef.current) {
      const raf = requestAnimationFrame(() => {
        if (menuRef.current) focusFirstInScope(menuRef.current);
      });
      return () => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(ev.target as Node)) {
        setOpen(false);
        clearNavFocus();
      }
    };
    const onNav = (ev: Event) => {
      const detail = (ev as CustomEvent<VitrineNavEventDetail>).detail;
      if (!detail) return;
      if (detail.kind === 'back') {
        ev.preventDefault();
        setOpen(false);
        clearNavFocus();
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('vitrine:nav', onNav);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('vitrine:nav', onNav);
    };
  }, [open]);

  return (
    <div className={`hero-launch-wrap ${compact ? 'is-compact' : ''}`} ref={wrapRef}>
      <div className="hero-launch-split">
        <button
          type="button"
          className="hero-launch-main"
          onClick={() => doLaunch(game.id, currentRel?.id)}
          title={currentRel ? `启动当前版本：${currentRel.label}` : '开始游玩'}
        >
          <span className="hero-launch-line1">
            <Icons.Play size={13} fill="currentColor" />
            <span>开始游玩</span>
          </span>
          <span className="hero-launch-line2">{formatReleaseSubtitle(currentRel)}</span>
        </button>

        <button
          type="button"
          className={`hero-launch-dd ${open ? 'is-open' : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            setOpen((v) => !v);
          }}
          aria-label={`选择游戏版本（共 ${releases.length} 个版本）`}
          aria-expanded={open}
          title={releases.length > 1 ? `选择多版本 (${releases.length})` : '查看版本信息'}
        >
          <Icons.ChevronDown size={15} />
        </button>
      </div>

      {open && (
        <div
          ref={menuRef}
          className={`hero-version-menu ${dropdownPlacement === 'down' ? 'is-down' : 'is-up'}`}
          role="menu"
          data-nav-scope="popover"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="hero-version-head">
            <span>选择默认版本 ({releases.length})</span>
            {releases.length <= 1 && <span className="hero-more-meta">单版本</span>}
          </div>
          <div className="hero-version-list vitrine-scroll">
            {releases.map((rel) => {
              const selected = currentRel?.id === rel.id;
              const sizeLabel = formatSizeShort(rel.sizeBytes);
              return (
                <div key={rel.id} className={`hero-version-item ${selected ? 'is-selected' : ''}`}>
                  <button
                    type="button"
                    className="hero-version-pick"
                    data-nav-default={selected ? 'true' : undefined}
                    onClick={() => {
                      doSelectRelease(game.id, rel.id);
                      setOpen(false);
                      clearNavFocus();
                    }}
                  >
                    <div className="hero-version-pick-top">
                      <span className="hero-version-region">{rel.region}</span>
                      <span className="hero-version-name">{rel.filename || rel.label}</span>
                      {selected && <Icons.Check size={13} />}
                    </div>
                    <div className="hero-version-pick-sub">
                      {sizeLabel && <span>{sizeLabel}</span>}
                      {rel.crc32 && <span>CRC {rel.crc32}</span>}
                      {rel.editionTags && rel.editionTags.length > 0 && (
                        <span>{rel.editionTags.join(' / ')}</span>
                      )}
                      {rel.isLocal && <span className="is-ok">已缓存</span>}
                    </div>
                  </button>
                  <button
                    type="button"
                    className="hero-version-play"
                    title="以此版本直接启动"
                    aria-label={`以 ${rel.filename || rel.label} 启动`}
                    onClick={() => {
                      setOpen(false);
                      clearNavFocus();
                      doLaunch(game.id, rel.id);
                    }}
                  >
                    <Icons.Play size={11} fill="currentColor" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
