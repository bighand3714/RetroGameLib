import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { LibraryGameItem } from '@vitrine/core';
import { getApiBase, getApiToken } from '../api/vitrineClient';
import { sound } from '../utils/audioEngine';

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
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);

  const [numPages, setNumPages] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [scale, setScale] = useState(1.25);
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
        const token = getApiToken();
        const fullUrl = pdfUrl.startsWith('/') ? `${getApiBase()}${pdfUrl}` : pdfUrl;
        const resp = await fetch(fullUrl, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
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
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowLeft') {
        setPageNum((p) => Math.max(1, p - 1));
      } else if (e.key === 'ArrowRight') {
        setPageNum((p) => Math.min(numPages || 1, p + 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [numPages, onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel"
        style={{ maxWidth: 960, height: '88dvh' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <div style={{ fontSize: 11.5, color: 'var(--accent)', fontWeight: 700 }}>
              PDF.JS 原版说明书阅读器
            </div>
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
                  ← 上一页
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
                  下一页 →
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
                新窗口 ↗
              </a>
            )}
            <button className="btn-ghost btn-sm" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>

        <div
          className="modal-body"
          style={{
            flex: 1,
            alignItems: 'center',
            justifyContent: loading || errMsg ? 'center' : 'flex-start',
            background: '#090d16',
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
