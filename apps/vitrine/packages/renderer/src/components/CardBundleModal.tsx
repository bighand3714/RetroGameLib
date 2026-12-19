import React, { useEffect, useRef, useState } from 'react';
import type { LibraryGameItem, LibraryReleaseItem } from '@vitrine/core';
import { vitrineClient } from '../api/vitrineClient';
import {
  type ParsedCardBundle,
  buildVitrineCardBundle,
  parseVitrineCardBundle,
} from '../utils/cardBundle';
import { getCachedRom } from '../utils/opfsCache';
import { makeFallbackCover } from '../utils/coverArt';
import { type VitrineNavEventDetail, focusFirstInScope } from '../utils/spatialNav';
import { Icons } from './Icons';

interface CardBundleModalProps {
  game?: LibraryGameItem;
  release?: LibraryReleaseItem;
  backendOnline: boolean;
  onPlayParsedRom?: (bundle: ParsedCardBundle) => void;
  onClose: () => void;
}

export const CardBundleModal: React.FC<CardBundleModalProps> = ({
  game,
  release,
  backendOnline,
  onPlayParsedRom,
  onClose,
}) => {
  const [tilt, setTilt] = useState({ rx: 0, ry: 0, gx: 50, gy: 50 });
  const [flipped, setFlipped] = useState(false);
  const [includeRom, setIncludeRom] = useState(true);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [imported, setImported] = useState<ParsedCardBundle | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      if (panelRef.current) focusFirstInScope(panelRef.current);
    });
    const onNav = (ev: Event) => {
      const detail = (ev as CustomEvent<VitrineNavEventDetail>).detail;
      if (!detail) return;
      if (detail.kind === 'back') {
        ev.preventDefault();
        onClose();
      } else if (detail.kind === 'more') {
        ev.preventDefault();
        setFlipped((f) => !f);
      }
    };
    window.addEventListener('vitrine:nav', onNav);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('vitrine:nav', onNav);
    };
  }, [onClose]);

  const displayTitle = imported ? imported.metadata.title : game?.title || 'VITRINE 卡牌包';
  const displayEn = imported ? imported.metadata.titleEn : game?.titleEn || '';
  const displayPlat = imported ? imported.metadata.platformShort : game?.platformShort || 'CARD';
  const displayDev = imported ? imported.metadata.developer : game?.developer;
  const displayDate = imported ? imported.metadata.releaseDate : game?.releaseDate;
  const displaySyn = imported ? imported.metadata.synopsis : game?.synopsis;
  const coverSrc =
    imported?.coverDataUrl ||
    game?.media?.cover ||
    (game ? makeFallbackCover(game.title, game.titleEn, game.platformShort, game.accent) : '');

  const handleExport = async () => {
    if (!game) return;
    setBusy(true);
    setStatusMsg('正在绘制 1000×1400 卡牌并封装 .vitrine.jpg ...');
    try {
      let romBytes: Uint8Array | undefined;
      if (includeRom && release) {
        romBytes = (await getCachedRom(release.id)) || undefined;
        if (!romBytes && backendOnline && release.sizeBytes > 0) {
          romBytes = await vitrineClient.fetchRomBytes(release.id);
        }
      }
      const { filename, bytes } = await buildVitrineCardBundle(game, release, romBytes);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy.buffer], { type: 'image/jpeg' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      setStatusMsg(
        `已导出 ${filename} (${(bytes.byteLength / 1024).toFixed(1)} KB${romBytes ? '，含 ROM 本体' : '，纯档案卡'})`
      );
    } catch (err: unknown) {
      setStatusMsg(`导出失败: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const parsed = parseVitrineCardBundle(buf);
      setImported(parsed);
      setFlipped(false);
      setStatusMsg(
        `已解析卡牌包：${parsed.metadata.title} (${parsed.romBytes ? `含 ROM ${(parsed.romBytes.byteLength / 1024).toFixed(1)} KB` : '纯档案卡'})`
      );
    } catch (err: unknown) {
      setStatusMsg(`解析失败: ${(err as Error).message}`);
    }
  };

  return (
    <div className="modal-backdrop" data-nav-scope="card-bundle" onClick={onClose}>
      <div ref={panelRef} className="modal-panel" style={{ maxWidth: 820 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="modal-head-kicker">Vitrine Card Bundle</div>
            <h3>{displayTitle}</h3>
          </div>
          <button className="btn-ghost btn-sm" onClick={onClose} aria-label="关闭">
            <Icons.Close size={14} />
          </button>
        </div>

        <div className="modal-body">
          <div style={{ display: 'grid', gridTemplateColumns: '280px minmax(0, 1fr)', gap: 24, alignItems: 'center' }}>
            {/* 3D 倾斜全息卡片 */}
            <div
              data-nav-item="true"
              tabIndex={0}
              onMouseMove={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                const nx = (e.clientX - r.left) / r.width;
                const ny = (e.clientY - r.top) / r.height;
                setTilt({
                  rx: (0.5 - ny) * 18,
                  ry: (nx - 0.5) * 22,
                  gx: Math.round(nx * 100),
                  gy: Math.round(ny * 100),
                });
              }}
              onMouseLeave={() => setTilt({ rx: 0, ry: 0, gx: 50, gy: 50 })}
              onClick={() => setFlipped((f) => !f)}
              title="移动鼠标查看全息高光 · 点击翻面"
              style={{
                width: 260,
                height: 'min(364px, 46dvh)',
                margin: '0 auto',
                cursor: 'pointer',
                borderRadius: 18,
                position: 'relative',
                transform: `perspective(900px) rotateX(${tilt.rx}deg) rotateY(${tilt.ry + (flipped ? 180 : 0)}deg)`,
                transition: 'transform 0.28s cubic-bezier(0.22, 1, 0.36, 1)',
                transformStyle: 'preserve-3d',
                boxShadow: '0 24px 60px rgba(0,0,0,0.75)',
                border: '1.5px solid rgba(255,255,255,0.28)',
                background: 'linear-gradient(145deg, #161b26, #090b0f)',
                overflow: 'hidden',
              }}
            >
              {!flipped ? (
                <>
                  {coverSrc && (
                    <img
                      src={coverSrc}
                      alt={displayTitle}
                      style={{ width: '100%', height: '72%', objectFit: 'cover', padding: 0, display: 'block', background: '#090d16' }}
                    />
                  )}
                  <div style={{ padding: '10px 14px' }}>
                    <span className="pill-badge synced">{displayPlat}</span>
                    <div style={{ fontWeight: 800, fontSize: 15, marginTop: 6 }}>{displayTitle}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{displayEn}</div>
                  </div>
                </>
              ) : (
                <div
                  style={{
                    padding: 18,
                    height: '100%',
                    transform: 'rotateY(180deg)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    fontSize: 12,
                  }}
                >
                  <strong style={{ color: 'var(--accent)' }}>档案背面 · 点击翻回</strong>
                  <div>开发商：{displayDev || '—'}</div>
                  <div>发售日：{displayDate || '—'}</div>
                  <div>CRC32：{imported?.metadata.romCrc32 || release?.crc32 || '—'}</div>
                  <p style={{ color: 'var(--text-muted)', lineHeight: 1.5, overflow: 'hidden' }}>
                    {displaySyn || '无简介'}
                  </p>
                </div>
              )}

              {/* 全息反光层 */}
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  pointerEvents: 'none',
                  background: `radial-gradient(circle at ${tilt.gx}% ${tilt.gy}%, rgba(255,255,255,0.28), transparent 55%)`,
                  mixBlendMode: 'overlay',
                }}
              />
            </div>

            {/* 导出与导入操作 */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {game && (
                <>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={includeRom}
                      onChange={(e) => setIncludeRom(e.target.checked)}
                    />
                    <span>导出时封装 ROM 本体（{release?.filename || '当前版本'}）</span>
                  </label>
                  <button className="btn-primary" disabled={busy} onClick={handleExport}>
                    <Icons.Card size={14} />
                    <span>{busy ? '正在生成卡包...' : '导出 .vitrine.jpg 卡牌包'}</span>
                  </button>
                </>
              )}

              <label data-nav-item="true" tabIndex={0} className="btn-secondary" style={{ cursor: 'pointer' }}>
                <Icons.Upload size={14} />
                <span>导入本地卡牌包预览</span>
                <input
                  type="file"
                  accept=".jpg,.jpeg,.zip"
                  style={{ display: 'none' }}
                  onChange={(e) => handleImportFile(e.target.files?.[0])}
                />
              </label>

              {imported?.romBytes && onPlayParsedRom && (
                <button
                  className="btn-primary"
                  onClick={() => onPlayParsedRom(imported)}
                >
                  <Icons.Play size={14} fill="currentColor" />
                  <span>立即试玩 ({imported.romFilename})</span>
                </button>
              )}

              {statusMsg && (
                <div style={{ fontSize: 12.5, color: 'var(--text)', lineHeight: 1.5 }}>{statusMsg}</div>
              )}
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.55 }}>
                格式说明：图片头部为 1000×1400 标准 JPEG（系统文件管理器可直接显示卡面缩略图），尾部拼接 ZIP 存档载荷，可跨设备分享并在 VITRINE 中重新解包识别。
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
