import React, { useEffect, useRef } from 'react';
import { useVitrine } from '../store/VitrineContext';
import { setNavFocus } from '../utils/spatialNav';
import { Icons } from './Icons';

/**
 * 替代原生 window.confirm 的主机级确认弹窗：
 * 键盘方向键 / Enter / Esc 与 手柄十字键 / A / B 均可完整控制。
 */
export const ConfirmModal: React.FC = () => {
  const { confirmState, resolveConfirm } = useVitrine();
  const confirmBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!confirmState) return;
    const raf = requestAnimationFrame(() => {
      if (confirmBtnRef.current) {
        setNavFocus(confirmBtnRef.current, { playSound: false });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [confirmState]);

  if (!confirmState) return null;

  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 180 }}
      data-nav-scope="confirm"
      onClick={() => resolveConfirm(false)}
    >
      <div
        className="modal-panel"
        style={{ maxWidth: 440 }}
        role="alertdialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <div className="modal-head-kicker">操作确认</div>
            <h3>{confirmState.title || '操作确认'}</h3>
          </div>
          <button type="button" className="btn-ghost btn-sm" onClick={() => resolveConfirm(false)} aria-label="关闭">
            <Icons.Close size={14} />
          </button>
        </div>

        <div className="modal-body">
          <p style={{ fontSize: 13.5, lineHeight: 1.65, color: 'var(--text)' }}>{confirmState.message}</p>
        </div>

        <div className="modal-foot">
          <button type="button" className="btn-ghost" onClick={() => resolveConfirm(false)}>
            取消 (Esc / B)
          </button>
          <button
            ref={confirmBtnRef}
            type="button"
            data-nav-default="true"
            className="btn-danger"
            onClick={() => resolveConfirm(true)}
          >
            {confirmState.confirmLabel || '确认执行'}
          </button>
        </div>
      </div>
    </div>
  );
};
