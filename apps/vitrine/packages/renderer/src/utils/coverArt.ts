function svgToUri(svg: string): string {
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.trim());
}

function escapeXml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function makeFallbackCover(title: string, subtitle: string, platformShort: string, _accent = '#ffffff'): string {
  const glyph = (title || platformShort || 'V').slice(0, 2).toUpperCase();
  const safeTitle = escapeXml(title).slice(0, 18);
  const safeSub = escapeXml(subtitle).slice(0, 26);
  const safePlat = escapeXml(platformShort).slice(0, 8);

  return svgToUri(`
    <svg xmlns="http://www.w3.org/2000/svg" width="320" height="400" viewBox="0 0 320 400">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#171b24"/>
          <stop offset="100%" stop-color="#090b0f"/>
        </linearGradient>
        <radialGradient id="glow" cx="50%" cy="34%" r="58%">
          <stop offset="0%" stop-color="#ffffff" stop-opacity="0.08"/>
          <stop offset="100%" stop-color="#090b0f" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <rect width="320" height="400" fill="url(#bg)"/>
      <rect width="320" height="400" fill="url(#glow)"/>
      <rect x="14" y="14" width="292" height="372" rx="10" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>
      <rect x="24" y="24" width="76" height="22" rx="4" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.14)" stroke-width="1"/>
      <text x="62" y="39" text-anchor="middle" font-family="ui-monospace, monospace" font-size="11" font-weight="700" fill="rgba(248,250,252,0.78)">${safePlat}</text>
      <text x="160" y="182" text-anchor="middle" font-family="system-ui, sans-serif" font-size="56" font-weight="800" letter-spacing="2" fill="rgba(255,255,255,0.14)">${escapeXml(glyph)}</text>
      <line x1="24" y1="286" x2="296" y2="286" stroke="rgba(255,255,255,0.09)" stroke-width="1"/>
      <text x="24" y="318" font-family="system-ui, sans-serif" font-size="19" font-weight="700" fill="#f8fafc">${safeTitle}</text>
      <text x="24" y="344" font-family="system-ui, sans-serif" font-size="12" fill="rgba(248,250,252,0.52)">${safeSub}</text>
      <text x="24" y="372" font-family="ui-monospace, monospace" font-size="9.5" letter-spacing="1.5" fill="rgba(248,250,252,0.36)">VITRINE</text>
    </svg>
  `);
}

export function makeFallbackFanart(title: string, platformShort: string, _accent = '#ffffff'): string {
  const safeTitle = escapeXml(title).slice(0, 22);
  const safePlat = escapeXml(platformShort).slice(0, 8);
  return svgToUri(`
    <svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
      <defs>
        <linearGradient id="fbg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#141821"/>
          <stop offset="55%" stop-color="#0d1017"/>
          <stop offset="100%" stop-color="#090b0f"/>
        </linearGradient>
        <radialGradient id="fglow" cx="76%" cy="32%" r="54%">
          <stop offset="0%" stop-color="#ffffff" stop-opacity="0.08"/>
          <stop offset="100%" stop-color="transparent"/>
        </radialGradient>
      </defs>
      <rect width="1280" height="720" fill="url(#fbg)"/>
      <rect width="1280" height="720" fill="url(#fglow)"/>
      <text x="930" y="365" text-anchor="middle" font-family="ui-monospace, monospace" font-size="172" font-weight="900" fill="#ffffff" opacity="0.035">${safePlat}</text>
      <text x="930" y="455" text-anchor="middle" font-family="system-ui, sans-serif" font-size="36" font-weight="700" fill="#ffffff" opacity="0.045" letter-spacing="6">${safeTitle}</text>
    </svg>
  `);
}

export function makeFallbackScreenshot(title: string, platformShort: string, _accent = '#ffffff'): string {
  const safeTitle = escapeXml(title).slice(0, 18);
  const safePlat = escapeXml(platformShort).slice(0, 10);
  return svgToUri(`
    <svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#141821"/>
          <stop offset="100%" stop-color="#090b0f"/>
        </linearGradient>
      </defs>
      <rect width="640" height="480" fill="url(#sky)"/>
      <rect x="28" y="28" width="584" height="424" rx="12" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>
      <text x="320" y="220" text-anchor="middle" font-family="system-ui, sans-serif" font-size="30" font-weight="800" fill="#f8fafc">${safeTitle}</text>
      <text x="320" y="258" text-anchor="middle" font-family="ui-monospace, monospace" font-size="13" font-weight="600" letter-spacing="2" fill="rgba(248,250,252,0.52)">${safePlat} · NO PREVIEW</text>
    </svg>
  `);
}

export function makeFallbackWheel(title: string, titleEn: string, platformShort: string, _accent = '#ffffff'): string {
  const safeTitle = escapeXml(title).slice(0, 14);
  const safeEn = escapeXml(titleEn).slice(0, 22);
  const safePlat = escapeXml(platformShort).slice(0, 8);
  const cjkLen = Array.from(safeTitle).reduce((n, ch) => n + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
  const titleFont = Math.max(26, Math.min(48, Math.floor(880 / Math.max(cjkLen, 10))));
  return svgToUri(`
    <svg xmlns="http://www.w3.org/2000/svg" width="520" height="220" viewBox="0 0 520 220">
      <defs>
        <filter id="sh" x="-10%" y="-10%" width="120%" height="130%">
          <feDropShadow dx="0" dy="6" stdDeviation="8" flood-color="#000000" flood-opacity="0.72"/>
        </filter>
      </defs>
      <g filter="url(#sh)">
        <rect x="20" y="26" width="84" height="24" rx="4" fill="rgba(255,255,255,0.12)" stroke="rgba(255,255,255,0.22)" stroke-width="1"/>
        <text x="62" y="42" text-anchor="middle" font-family="ui-monospace, monospace" font-size="12" font-weight="700" fill="#f8fafc">${safePlat}</text>
        <text x="20" y="114" font-family="system-ui, sans-serif" font-size="${titleFont}" font-weight="900" fill="#ffffff">${safeTitle}</text>
        <text x="22" y="148" font-family="system-ui, sans-serif" font-size="17" font-weight="600" fill="rgba(248,250,252,0.68)">${safeEn}</text>
      </g>
    </svg>
  `);
}
