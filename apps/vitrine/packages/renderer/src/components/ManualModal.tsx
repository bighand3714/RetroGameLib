import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { LibraryGameItem } from '@vitrine/core';
import { authFetch, getApiBase } from '../api/vitrineClient';
import { sound } from '../utils/audioEngine';
import { type VitrineNavEventDetail, focusFirstInScope } from '../utils/spatialNav';
import { Icons } from './Icons';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

interface ManualModalProps {
  game: LibraryGameItem;
  initialPdfUrl?: string;
  onClose: () => void;
}

export const ManualModal: React.FC<ManualModalProps> = ({ game, initialPdfUrl, onClose }) => {
  const pdfUrl = initialPdfUrl || game.media?.manual || '';
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);

  const [numPages, setNumPages] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [scale, setScale] = useState(() =>
    typeof window !== 'undefined' && (window.innerHeight <= 600 || window.innerWidth <= 720) ? 0.9 : 1.25
  );
  const [loading, setLoading] = useState(true);
  const [errMsg, setErrMsg] = useState('');

  useEffect(() => {
    sound.playModalOpen();
    return () => {
      sound.playModalClose();
      pdfDocRef.current?.cleanup().catch(() => {});
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadPdf = async () => {
      if (!pdfUrl) {
        setLoading(false);
        setErrMsg('当前作品未包含 PDF 说明书。');
        return;
      }
      setLoading(true);
      setErrMsg('');
      try {
        const fullUrl = pdfUrl.startsWith('/') ? `${getApiBase()}${pdfUrl}` : pdfUrl;
        const resp = await authFetch(fullUrl);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = new Uint8Array(await resp.arrayBuffer());
        const doc = await pdfjsLib.getDocument({ data }).promise;
        if (cancelled) {
          doc.cleanup().catch(() => {});
          return;
        }
        pdfDocRef.current = doc;
        setNumPages(doc.numPages);
        setPageNum(1);
      } catch (err: unknown) {
        if (!cancelled) setErrMsg(`加载 PDF 失败: ${(err as Error).message}`);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    loadPdf();
    return () => {
      cancelled = true;
    };
  }, [pdfUrl]);

  useEffect(() => {
    let cancelled = false;
    const renderPage = async () => {
      const doc = pdfDocRef.current;
      const canvas = canvasRef.current;
      if (!doc || !canvas || pageNum < 1) return;
      try {
        const page = await doc.getPage(pageNum);
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        await page.render({ canvasContext: ctx, canvas, viewport }).promise;
      } catch (err: unknown) {
        if (!cancelled) setErrMsg(`渲染第 ${pageNum} 页失败: ${(err as Error).message}`);
      }
    };
    renderPage();
    return () => {
      cancelled = true;
    };
  }, [pageNum, scale, numPages]);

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
        return;
      }
      if (detail.kind === 'shoulder') {
        if (detail.shoulder === 'l1') {
          ev.preventDefault();
          sound.playPaperFlip();
          setPageNum((p) => Math.max(1, p - 1));
        } else if (detail.shoulder === 'r1') {
          ev.preventDefault();
          sound.playPaperFlip();
          setPageNum((p) => Math.min(numPages || 1, p + 1));
        } else if (detail.shoulder === 'l2') {
          ev.preventDefault();
          setScale((s) => Math.max(0.75, +(s - 0.25).toFixed(2)));
        } else if (detail.shoulder === 'r2') {
          ev.preventDefault();
          setScale((s) => Math.min(2.5, +(s + 0.25).toFixed(2)));
        }
        return;
      }
      if (detail.kind === 'dir' && (detail.dir === 'down' || detail.dir === 'up') && bodyRef.current) {
        if (detail.dir === 'down' && bodyRef.current.scrollTop + bodyRef.current.clientHeight < bodyRef.current.scrollHeight - 4) {
          ev.preventDefault();
          bodyRef.current.scrollTop += 140;
        } else if (detail.dir === 'up' && bodyRef.current.scrollTop > 4) {
          ev.preventDefault();
          bodyRef.current.scrollTop -= 140;
        }
      }
    };
    window.addEventListener('vitrine:nav', onNav);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('vitrine:nav', onNav);
    };
  }, [numPages, onClose]);

  return (
    <div className="modal-backdrop" data-nav-scope="manual" onClick={onClose}>
      <div
        ref={panelRef}
        className="modal-panel"
        style={{ maxWidth: 'min(960px, calc(100vw - 20px))', height: 'min(88dvh, calc(100dvh - 20px))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <div className="modal-head-kicker">Game Manual</div>
            <h3>{game.title}</h3>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            {numPages > 0 && (
              <>
                <button
                  className="btn-ghost btn-sm"
                  disabled={pageNum <= 1}
                  onClick={() => {
                    sound.playPaperFlip();
                    setPageNum((p) => Math.max(1, p - 1));
                  }}
                >
                  <Icons.ChevronLeft size={14} />
                  <span>上一页</span>
                </button>
                <span style={{ fontSize: 12, fontFamily: 'monospace' }}>
                  {pageNum} / {numPages}
                </span>
                <button
                  className="btn-ghost btn-sm"
                  disabled={pageNum >= numPages}
                  onClick={() => {
                    sound.playPaperFlip();
                    setPageNum((p) => Math.min(numPages, p + 1));
                  }}
                >
                  <span>下一页</span>
                  <Icons.ChevronRight size={14} />
                </button>
                <button className="btn-ghost btn-sm" onClick={() => setScale((s) => Math.max(0.75, +(s - 0.25).toFixed(2)))}>
                  −
                </button>
                <span style={{ fontSize: 11.5 }}>{Math.round(scale * 100)}%</span>
                <button className="btn-ghost btn-sm" onClick={() => setScale((s) => Math.min(2.5, +(s + 0.25).toFixed(2)))}>
                  +
                </button>
              </>
            )}
            {pdfUrl && (
              <a className="btn-secondary btn-sm" style={{ textDecoration: 'none' }} href={pdfUrl} target="_blank" rel="noopener noreferrer">
                <Icons.ExternalLink size={13} />
                <span>新窗口</span>
              </a>
            )}
            <button className="btn-ghost btn-sm" onClick={onClose} aria-label="关闭">
              <Icons.Close size={14} />
            </button>
          </div>
        </div>

        <div
          ref={bodyRef}
          className="modal-body"
          style={{
            flex: 1,
            alignItems: 'center',
            justifyContent: loading || errMsg ? 'center' : 'flex-start',
            background: '#090b0f',
          }}
        >
          {loading && <div style={{ color: 'var(--text-muted)' }}>正在加载并解析 PDF 说明书...</div>}
          {!loading && errMsg && <div style={{ color: '#fca5a5' }}>{errMsg}</div>}
          {!loading && !errMsg && <canvas ref={canvasRef} style={{ maxWidth: '100%', boxShadow: '0 12px 36px rgba(0,0,0,0.8)', borderRadius: 6 }} />}
        </div>
      </div>
    </div>
  );
};
