import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useVitrine } from '../store/VitrineContext';
import { Icons } from './Icons';

interface ScreenSelectProps extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'onChange' | 'value'> {
  value?: string | number;
  onChange?: React.ChangeEventHandler<HTMLSelectElement>;
}

interface SelectOption {
  value: string;
  label: React.ReactNode;
  disabled?: boolean;
}

function collectOptions(children: React.ReactNode): SelectOption[] {
  const result: SelectOption[] = [];
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return;
    if (child.type === 'option') {
      const props = child.props as { value?: string | number; children?: React.ReactNode; disabled?: boolean };
      result.push({
        value: props.value === undefined ? String(props.children ?? '') : String(props.value),
        label: props.children,
        disabled: props.disabled,
      });
      return;
    }
    const nested = (child.props as { children?: React.ReactNode }).children;
    if (nested) result.push(...collectOptions(nested));
  });
  return result;
}

/**
 * 副屏 Presentation 的 WebView 在 Android 14+ 上打开原生 <select> 弹出框时，
 * Chromium SelectPopup 会因窗口类型 2037(TYPE_PRESENTATION) 与 Popup 的 2(TYPE_APPLICATION)
 * 不匹配而让整个 App 崩溃。主屏仍使用原生 select；副屏改用 DOM 自绘的下拉菜单
 * （Portal + 固定定位），既不受窗口类型限制，也保留原来的 value/onChange 用法。
 */
const AuxiliarySelect: React.FC<ScreenSelectProps> = ({
  children,
  value,
  onChange,
  className,
  style,
  disabled,
  id,
  title,
}) => {
  const options = collectOptions(children);
  const currentValue = value === undefined || value === null ? '' : String(value);
  const selected = options.find((option) => option.value === currentValue) || options[0];
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const close = () => setOpen(false);
  const openMenu = () => {
    const trigger = triggerRef.current;
    if (!trigger || disabled) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.max(rect.width, 170);
    const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const openAbove = spaceBelow < 170 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(280, openAbove ? spaceAbove : spaceBelow));
    setMenuStyle(
      openAbove
        ? { left, width, bottom: window.innerHeight - rect.top + 4, maxHeight }
        : { left, width, top: rect.bottom + 4, maxHeight }
    );
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (menuRef.current?.contains(target) || triggerRef.current?.contains(target))) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const onViewportChange = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onViewportChange, true);
    window.addEventListener('resize', onViewportChange);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onViewportChange, true);
      window.removeEventListener('resize', onViewportChange);
    };
  }, [open]);

  const choose = (next: string) => {
    setOpen(false);
    if (next === currentValue) return;
    onChange?.({ target: { value: next } } as unknown as React.ChangeEvent<HTMLSelectElement>);
  };

  return (
    <span
      className="screen-select"
      style={{ position: 'relative', display: 'inline-block', width: style?.width ?? '100%', maxWidth: '100%' }}
    >
      <button
        ref={triggerRef}
        id={id}
        type="button"
        title={title}
        disabled={disabled}
        className={`${className ?? 'select-field'} screen-select-trigger`}
        style={{ ...style, width: '100%' }}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? close() : openMenu())}
      >
        <span className="screen-select-value">{selected?.label ?? ''}</span>
        <Icons.ChevronDown size={13} />
      </button>
      {open &&
        menuStyle &&
        createPortal(
          <div
            ref={menuRef}
            className="screen-select-menu"
            role="listbox"
            style={menuStyle}
            onClick={(event) => event.stopPropagation()}
          >
            {options.map((option) => {
              const active = option.value === currentValue;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={active}
                  disabled={option.disabled}
                  className={`screen-select-option ${active ? 'is-selected' : ''}`}
                  onClick={() => choose(option.value)}
                >
                  <span>{option.label}</span>
                  {active && <Icons.Check size={13} />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </span>
  );
};

export const ScreenSelect: React.FC<ScreenSelectProps> = (props) => {
  const { dualRole } = useVitrine();
  if (dualRole !== 'auxiliary') {
    return <select {...props} />;
  }
  return <AuxiliarySelect {...props} />;
};
