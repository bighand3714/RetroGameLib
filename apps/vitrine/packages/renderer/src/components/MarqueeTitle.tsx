import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

interface MarqueeTitleProps {
  text: string;
  className?: string;
  active?: boolean;
  delayMs?: number;
}

/**
 * 单行标题展示：默认省略号截断；鼠标悬停或焦点停留超过 delayMs 且文本溢出时，平滑往返滚动展示完整名称。
 */
export const MarqueeTitle: React.FC<MarqueeTitleProps> = ({
  text,
  className = '',
  active = false,
  delayMs = 1100,
}) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [hovered, setHovered] = useState(false);
  const [overflowPx, setOverflowPx] = useState(0);
  const [scrolling, setScrolling] = useState(false);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const span = textRef.current;
    if (!wrap || !span) return;

    const measure = () => {
      const diff = Math.ceil(span.scrollWidth - wrap.clientWidth);
      setOverflowPx(diff > 2 ? diff : 0);
    };

    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(wrap);
    return () => ro?.disconnect();
  }, [text]);

  useEffect(() => {
    if ((!hovered && !active) || overflowPx <= 0) {
      setScrolling(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setScrolling(true);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [hovered, active, overflowPx, delayMs, text]);

  const durationSec = Math.max(3.6, Number(((overflowPx + 24) / 26).toFixed(2)));

  return (
    <div
      ref={wrapRef}
      className={`marquee-title-wrap ${scrolling ? 'is-scrolling' : ''} ${className}`}
      title={text}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={
        scrolling
          ? ({
              '--marquee-dist': `-${overflowPx + 10}px`,
              '--marquee-dur': `${durationSec}s`,
            } as React.CSSProperties)
          : undefined
      }
    >
      <span ref={textRef} className="marquee-title-inner">
        {text}
      </span>
    </div>
  );
};
