/**
 * RetroArch Wasm 核心映射。
 *
 * 单独放在轻量模块里：大量 UI 只需要判断“这个平台是否有 Web 核心”，不应该
 * 因此把整个 WebRetroPlayer（Nostalgist / fflate / 输入配置）拉进首屏 bundle。
 */
export const RETRO_WASM_CORES: Record<string, { core: string; label: string }> = {
  famicom: { core: 'fceumm', label: 'FCEUmm (NES/FC)' },
  sfc: { core: 'snes9x', label: 'Snes9x (SFC/SNES)' },
  gb: { core: 'gambatte', label: 'Gambatte (Game Boy)' },
  gbc: { core: 'gambatte', label: 'Gambatte (GBC)' },
  gba: { core: 'mgba', label: 'mGBA (GBA)' },
  megadrive: { core: 'genesis_plus_gx', label: 'Genesis Plus GX (MD)' },
  mastersystem: { core: 'genesis_plus_gx', label: 'Genesis Plus GX (SMS)' },
  gamegear: { core: 'genesis_plus_gx', label: 'Genesis Plus GX (GG)' },
  pcengine: { core: 'mednafen_pce_fast', label: 'Beetle PCE Fast' },
  atari2600: { core: 'stella2014', label: 'Stella 2014 (2600)' },
  wonderswancolor: { core: 'mednafen_wswan', label: 'Beetle WonderSwan' },
  ngp: { core: 'mednafen_ngp', label: 'Beetle NeoPop' },
  arcade: { core: 'fbneo', label: 'FinalBurn Neo (街机)' },
  cps1: { core: 'fbneo', label: 'FinalBurn Neo (CPS1)' },
  cps2: { core: 'fbneo', label: 'FinalBurn Neo (CPS2)' },
  cps3: { core: 'fbneo', label: 'FinalBurn Neo (CPS3)' },
  neogeo: { core: 'fbneo', label: 'FinalBurn Neo (NeoGeo)' },
  psx: { core: 'pcsx_rearmed', label: 'PCSX ReARMed (PS1)' },
  n64: { core: 'mupen64plus_next', label: 'Mupen64Plus (N64)' },
};
