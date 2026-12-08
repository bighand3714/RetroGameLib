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

export function makeFallbackCover(title: string, subtitle: string, platformShort: string, accent = '#22d3ee'): string {
  const glyph = (title || platformShort || 'V').slice(0, 2).toUpperCase();
  const safeTitle = escapeXml(title).slice(0, 18);
  const safeSub = escapeXml(subtitle).slice(0, 26);
  const safePlat = escapeXml(platformShort).slice(0, 8);

  return svgToUri(`
    <svg xmlns="http://www.w3.org/2000/svg" width="320" height="400" viewBox="0 0 320 400">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#1b2234"/>
          <stop offset="100%" stop-color="#0d111a"/>
        </linearGradient>
        <radialGradient id="glow" cx="50%" cy="38%" r="55%">
          <stop offset="0%" stop-color="${accent}" stop-opacity="0.48"/>
          <stop offset="100%" stop-color="#0d111a" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <rect width="320" height="400" fill="url(#bg)"/>
      <rect width="320" height="400" fill="url(#glow)"/>
      <g opacity="0.12" stroke="#ffffff" stroke-width="1">
        <line x1="0" y1="80" x2="320" y2="80"/>
        <line x1="0" y1="160" x2="320" y2="160"/>
        <line x1="0" y1="240" x2="320" y2="240"/>
        <line x1="80" y1="0" x2="80" y2="400"/>
        <line x1="160" y1="0" x2="160" y2="400"/>
        <line x1="240" y1="0" x2="240" y2="400"/>
      </g>
      <circle cx="160" cy="152" r="72" fill="none" stroke="${accent}" stroke-width="2.5" opacity="0.72"/>
      <circle cx="160" cy="152" r="52" fill="${accent}" opacity="0.16"/>
      <text x="160" y="168" text-anchor="middle" font-family="sans-serif" font-size="44" font-weight="900" fill="#ffffff" opacity="0.92">${escapeXml(glyph)}</text>
      <rect x="20" y="20" width="84" height="24" rx="6" fill="rgba(0,0,0,0.58)" stroke="${accent}" stroke-width="1.2"/>
      <text x="62" y="36" text-anchor="middle" font-family="monospace" font-size="12" font-weight="700" fill="#ffffff">${safePlat}</text>
      <rect x="0" y="274" width="320" height="126" fill="rgba(6,9,15,0.78)"/>
      <rect x="20" y="288" width="44" height="3" fill="${accent}"/>
      <text x="20" y="320" font-family="sans-serif" font-size="20" font-weight="800" fill="#ffffff">${safeTitle}</text>
      <text x="20" y="346" font-family="sans-serif" font-size="12.5" fill="rgba(255,255,255,0.72)">${safeSub}</text>
      <text x="20" y="378" font-family="monospace" font-size="10" fill="${accent}">VITRINE ARCHIVE</text>
    </svg>
  `);
}

export function makeFallbackFanart(title: string, platformShort: string, accent = '#22d3ee'): string {
  const safeTitle = escapeXml(title).slice(0, 22);
  const safePlat = escapeXml(platformShort).slice(0, 8);
  return svgToUri(`
    <svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
      <defs>
        <linearGradient id="fbg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#172033"/>
          <stop offset="55%" stop-color="#111623"/>
          <stop offset="100%" stop-color="#080a10"/>
        </linearGradient>
        <radialGradient id="fglow" cx="72%" cy="34%" r="52%">
          <stop offset="0%" stop-color="${accent}" stop-opacity="0.34"/>
          <stop offset="100%" stop-color="transparent"/>
        </radialGradient>
      </defs>
      <rect width="1280" height="720" fill="url(#fbg)"/>
      <rect width="1280" height="720" fill="url(#fglow)"/>
      <g opacity="0.1" stroke="${accent}" stroke-width="1.5">
        <circle cx="920" cy="280" r="220" fill="none"/>
        <circle cx="920" cy="280" r="320" fill="none"/>
        <circle cx="920" cy="280" r="420" fill="none"/>
      </g>
      <text x="920" y="345" text-anchor="middle" font-family="monospace" font-size="180" font-weight="900" fill="#ffffff" opacity="0.06">${safePlat}</text>
      <text x="920" y="510" text-anchor="middle" font-family="sans-serif" font-size="42" font-weight="800" fill="#ffffff" opacity="0.08" letter-spacing="6">${safeTitle}</text>
    </svg>
  `);
}

export function makeFallbackScreenshot(title: string, platformShort: string, accent = '#38bdf8'): string {
  const safeTitle = escapeXml(title).slice(0, 18);
  const safePlat = escapeXml(platformShort).slice(0, 10);
  return svgToUri(`
    <svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#0b1328"/>
          <stop offset="65%" stop-color="#182747"/>
          <stop offset="100%" stop-color="#0a0e18"/>
        </linearGradient>
        <pattern id="scan" width="4" height="4" patternUnits="userSpaceOnUse">
          <rect width="4" height="2" fill="rgba(0,0,0,0.22)"/>
        </pattern>
      </defs>
      <rect width="640" height="480" fill="url(#sky)"/>
      <circle cx="500" cy="110" r="46" fill="${accent}" opacity="0.28"/>
      <path d="M0 320 L130 225 L265 295 L410 195 L640 310 L640 480 L0 480 Z" fill="#111a2e"/>
      <rect x="0" y="352" width="640" height="128" fill="#17233b"/>
      <rect x="0" y="352" width="640" height="4" fill="${accent}" opacity="0.8"/>
      <text x="320" y="185" text-anchor="middle" font-family="sans-serif" font-size="36" font-weight="900" fill="#ffffff">${safeTitle}</text>
      <text x="320" y="230" text-anchor="middle" font-family="monospace" font-size="16" font-weight="700" fill="${accent}">${safePlat} · PRESS START</text>
      <rect x="242" y="262" width="156" height="32" rx="16" fill="rgba(255,255,255,0.12)" stroke="${accent}" stroke-width="1.5"/>
      <text x="320" y="283" text-anchor="middle" font-family="monospace" font-size="13" font-weight="800" fill="#ffffff">1P GAME START</text>
      <rect width="640" height="480" fill="url(#scan)"/>
    </svg>
  `);
}

export function makeFallbackWheel(title: string, titleEn: string, platformShort: string, accent = '#38bdf8'): string {
  const safeTitle = escapeXml(title).slice(0, 14);
  const safeEn = escapeXml(titleEn).slice(0, 22);
  const safePlat = escapeXml(platformShort).slice(0, 8);
  const cjkLen = Array.from(safeTitle).reduce((n, ch) => n + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
  const titleFont = Math.max(26, Math.min(48, Math.floor(880 / Math.max(cjkLen, 10))));
  return svgToUri(`
    <svg xmlns="http://www.w3.org/2000/svg" width="520" height="220" viewBox="0 0 520 220">
      <defs>
        <linearGradient id="wg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#f8fafc"/>
          <stop offset="100%" stop-color="${accent}"/>
        </linearGradient>
        <filter id="sh" x="-10%" y="-10%" width="120%" height="130%">
          <feDropShadow dx="0" dy="6" stdDeviation="6" flood-color="#000000" flood-opacity="0.72"/>
        </filter>
      </defs>
      <g filter="url(#sh)">
        <rect x="20" y="26" width="96" height="28" rx="14" fill="${accent}"/>
        <text x="68" y="45" text-anchor="middle" font-family="monospace" font-size="14" font-weight="900" fill="#06101d">${safePlat}</text>
        <text x="24" y="114" font-family="sans-serif" font-size="${titleFont}" font-weight="900" fill="url(#wg)" stroke="#090d16" stroke-width="5" paint-order="stroke">${safeTitle}</text>
        <text x="26" y="152" font-family="sans-serif" font-size="20" font-weight="800" fill="#e2e8f0" stroke="#090d16" stroke-width="3" paint-order="stroke">${safeEn}</text>
      </g>
    </svg>
  `);
}
