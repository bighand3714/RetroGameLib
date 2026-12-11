import React from 'react';

interface DualScreenSimulatorProps {
  primaryContent: React.ReactNode;
  auxiliaryContent: React.ReactNode;
}

/**
 * 虚拟双屏模拟器 (开发与宽屏体验 · 按 F10 开启 §4.10)
 * 上半部 58%: 16:9 主屏 (Primary 3D 沉浸展陈)
 * 下半部 42%: 4:3 触控副屏 (Auxiliary 触控目录与原版说明书翻阅台)
 */
export const DualScreenSimulator: React.FC<DualScreenSimulatorProps> = ({
  primaryContent,
  auxiliaryContent,
}) => {
  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: '#050403' }}>
      {/* 上屏：Primary Display (16:9 沉浸大幕) */}
      <div style={{ flex: '0 0 58%', position: 'relative', overflow: 'hidden', borderBottom: '3px solid #1f1a16' }}>
        {primaryContent}
        <div
          className="mono"
          style={{
            position: 'absolute',
            top: 10,
            right: 14,
            padding: '3px 8px',
            borderRadius: 6,
            background: 'rgba(0,0,0,0.6)',
            fontSize: 10,
            color: '#E8A75D',
            zIndex: 100,
          }}
        >
          [RP Duo 上屏 · 16:9 纯净 3D 展陈大幕]
        </div>
      </div>

      {/* 铰链分割线 */}
      <div
        style={{
          height: 12,
          background: 'linear-gradient(180deg, #181411 0%, #2b231d 50%, #15110e 100%)',
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.1)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <div style={{ width: 60, height: 2, background: 'rgba(232,167,93,0.3)', borderRadius: 1 }} />
      </div>

      {/* 下屏：Auxiliary Display (4:3 触控查阅台) */}
      <div style={{ flex: 1, position: 'relative', overflow: 'hidden', background: '#0e0b09' }}>
        {auxiliaryContent}
        <div
          className="mono"
          style={{
            position: 'absolute',
            top: 10,
            right: 14,
            padding: '3px 8px',
            borderRadius: 6,
            background: 'rgba(0,0,0,0.6)',
            fontSize: 10,
            color: '#7CE0C6',
            zIndex: 100,
          }}
        >
          [RP Duo 下屏 · 4:3 触控目录与原版说明书阅读台]
        </div>
      </div>
    </div>
  );
};
