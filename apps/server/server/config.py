"""服务端运行配置与 59 平台唯一真值表（与 fixtures/roms_example/ 完全对齐）。"""
from __future__ import annotations

import json
import os
import re
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple


def _detect_repo_root(start: Path) -> Path:
    """向上查找仓库根：优先 .git，避免子项目的 pyproject.toml 被误判为仓库根。

    兼容两种运行方式：仓库内 apps/server/server/config.py，以及容器内 /app/server/config.py。
    找不到标记时退化为传入目录本身。
    """
    for candidate in (start, *start.parents):
        if (candidate / ".git").exists():
            return candidate
    for candidate in (start, *start.parents):
        if (candidate / "pyproject.toml").is_file():
            return candidate
    return start


PROJECT_ROOT = _detect_repo_root(Path(__file__).resolve().parent)
ROMS_EXAMPLE_DIR = PROJECT_ROOT / "fixtures" / "roms_example"


def _load_dotenv_file(env_path: Path, *, override: bool = False) -> None:
    if not env_path.exists():
        return
    try:
        for raw_line in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip().strip("'\"")
            if key and (override or key not in os.environ):
                os.environ[key] = val
    except OSError:
        pass


def resolve_paths() -> Tuple[Path, Path]:
    """解析 ROMS_ROOT（只读）与 DATA_ROOT（读写数据中心）。

    优先级：环境变量 > DATA_ROOT/_server/.env > 本地项目默认路径（fixtures/roms_example + data/RetroGameLib）。
    """
    default_data = PROJECT_ROOT / "data" / "RetroGameLib"
    env_data = os.getenv("DATA_ROOT", "").strip()
    data_root = Path(env_data) if env_data else default_data
    if not data_root.is_absolute():
        data_root = (PROJECT_ROOT / data_root).resolve()

    _load_dotenv_file(data_root / "_server" / ".env")
    # 重新读取一次环境变量（.env 可能覆盖）
    env_data_after = os.getenv("DATA_ROOT", "").strip()
    if env_data_after and env_data_after != ".":
        candidate = Path(env_data_after)
        data_root = candidate if candidate.is_absolute() else (data_root / "_server" / candidate).resolve()

    env_roms = os.getenv("ROMS_ROOT", "").strip()
    if env_roms:
        p = Path(env_roms)
        if not p.is_absolute():
            # 若来自 _server/.env 的相对路径，优先相对 _server 解析；否则相对 PROJECT_ROOT
            rel_server = (data_root / "_server" / p).resolve()
            rel_proj = (PROJECT_ROOT / p).resolve()
            roms_root = rel_server if rel_server.exists() else rel_proj
        else:
            roms_root = p
    else:
        roms_root = ROMS_EXAMPLE_DIR.resolve()

    return roms_root, data_root


# ---------------------------------------------------------------------------
# 区域策略
# ---------------------------------------------------------------------------

DEFAULT_FETCH_REGIONS: Tuple[str, ...] = ("wor", "jp", "asi", "us")

REGION_PRIORITY: Tuple[str, ...] = (
    "jp", "asi", "asi2", "us", "eu", "wor", "ss", "cn", "chs", "cht", "kr", "tw", "hk",
    "br", "au", "ca", "de", "fr", "sp", "es", "it", "nl", "pt", "ru", "se", "pl", "eur",
)

# ROM 文件名里的语言/区域标签 -> 媒体检索区域映射（用于为 [CHS] 匹配参考封面区域）
ROM_REGION_TO_MEDIA_FALLBACK: Dict[str, Tuple[str, ...]] = {
    "chs": ("jp", "asi", "asi2", "us", "eu", "wor", "cn"),
    "cht": ("jp", "asi", "tw", "hk", "us", "wor"),
    "cn": ("cn", "jp", "asi", "us", "wor"),
    "jp": ("jp", "asi", "asi2", "wor", "us", "eu"),
    "us": ("us", "wor", "eu", "jp"),
    "eu": ("eu", "wor", "us", "jp"),
    "en": ("us", "eu", "wor", "jp"),
    "wor": ("wor", "jp", "asi", "asi2", "us", "eu"),
    "world": ("wor", "jp", "asi", "asi2", "us", "eu"),
    "ique": ("cn", "jp", "asi", "us", "wor"),
    "asi": ("asi", "asi2", "jp", "us", "eu", "wor"),
    "asi2": ("asi2", "asi", "jp", "us", "eu", "wor"),
}

REGION_LABELS: Dict[str, str] = {
    "jp": "JP 日本",
    "us": "US 美版",
    "eu": "EU 欧版",
    "wor": "WOR 世界版",
    "cn": "CN 国行/神游",
    "tw": "TW 港台",
    "hk": "HK 香港",
    "kr": "KR 韩版",
    "br": "BR 巴西",
    "de": "DE 德版",
    "fr": "FR 法版",
    "sp": "SP 西班牙",
    "es": "ES 西版",
    "it": "IT 意版",
    "ss": "SS 通用",
    "asi": "ASIA 亚洲版",
    "asi2": "ASIA2 第二封面",
}


def normalize_region(region: Optional[str]) -> str:
    if not region:
        return "wor"
    val = str(region).strip().lower()
    return re.sub(r"^asia(?=\d|$)", "asi", val)


def region_base(region: Optional[str]) -> str:
    """去掉封面副本后缀（asi2 -> asi），用于优先级与目标区域判断。"""
    reg = normalize_region(region)
    return re.sub(r"\d+$", "", reg) or reg


def media_region_candidates(rom_region: Optional[str]) -> List[str]:
    r = normalize_region(rom_region)
    base = list(ROM_REGION_TO_MEDIA_FALLBACK.get(r, (r,)))
    for fallback in REGION_PRIORITY:
        if fallback not in base:
            base.append(fallback)
    return base


# ---------------------------------------------------------------------------
# 59 平台唯一真值表（完全对齐 fixtures/roms_example/ 与 PLATFORM_CATALOG）
# ---------------------------------------------------------------------------

PLATFORM_CATALOG: Dict[str, Dict[str, Any]] = {
    "famicom": {"name": "Family Computer", "short": "FC", "year": 1983, "manufacturer": "Nintendo", "accent": "#E04F44", "ss_id": 3, "family": "console"},
    "sfc": {"name": "Super Famicom", "short": "SFC", "year": 1990, "manufacturer": "Nintendo", "accent": "#7B68EE", "ss_id": 4, "family": "console"},
    "n64": {"name": "Nintendo 64", "short": "N64", "year": 1996, "manufacturer": "Nintendo", "accent": "#F59E0B", "ss_id": 14, "family": "console"},
    "gc": {"name": "GameCube", "short": "GC", "year": 2001, "manufacturer": "Nintendo", "accent": "#8B5CF6", "ss_id": 13, "family": "console"},
    "wii": {"name": "Wii", "short": "Wii", "year": 2006, "manufacturer": "Nintendo", "accent": "#38BDF8", "ss_id": 16, "family": "console"},
    "wiiu": {"name": "Wii U", "short": "Wii U", "year": 2012, "manufacturer": "Nintendo", "accent": "#0EA5E9", "ss_id": 18, "family": "console"},
    "switch": {"name": "Nintendo Switch", "short": "NSW", "year": 2017, "manufacturer": "Nintendo", "accent": "#EF4444", "ss_id": 225, "family": "console"},
    "gb": {"name": "Game Boy", "short": "GB", "year": 1989, "manufacturer": "Nintendo", "accent": "#8FA84E", "ss_id": 9, "family": "handheld"},
    "gbc": {"name": "Game Boy Color", "short": "GBC", "year": 1998, "manufacturer": "Nintendo", "accent": "#A855F7", "ss_id": 10, "family": "handheld"},
    "gba": {"name": "Game Boy Advance", "short": "GBA", "year": 2001, "manufacturer": "Nintendo", "accent": "#5C7CFA", "ss_id": 12, "family": "handheld"},
    "nds": {"name": "Nintendo DS", "short": "NDS", "year": 2004, "manufacturer": "Nintendo", "accent": "#60A5FA", "ss_id": 15, "family": "handheld"},
    "n3ds": {"name": "Nintendo 3DS", "short": "3DS", "year": 2011, "manufacturer": "Nintendo", "accent": "#F43F5E", "ss_id": 17, "family": "handheld"},
    "virtualboy": {"name": "Virtual Boy", "short": "VB", "year": 1995, "manufacturer": "Nintendo", "accent": "#DC2626", "ss_id": 11, "family": "handheld"},
    "gameandwatch": {"name": "Game & Watch", "short": "G&W", "year": 1980, "manufacturer": "Nintendo", "accent": "#D97706", "ss_id": 52, "family": "handheld"},
    "pokemini": {"name": "Pokémon Mini", "short": "PKM", "year": 2001, "manufacturer": "Nintendo", "accent": "#FBBF24", "ss_id": 211, "family": "handheld"},
    "megadrive": {"name": "Mega Drive", "short": "MD", "year": 1988, "manufacturer": "SEGA", "accent": "#3B82F6", "ss_id": 1, "family": "console"},
    "mastersystem": {"name": "Master System", "short": "MS", "year": 1985, "manufacturer": "SEGA", "accent": "#2563EB", "ss_id": 2, "family": "console"},
    "gamegear": {"name": "Game Gear", "short": "GG", "year": 1990, "manufacturer": "SEGA", "accent": "#6366F1", "ss_id": 21, "family": "handheld"},
    "saturn": {"name": "SEGA Saturn", "short": "SS", "year": 1994, "manufacturer": "SEGA", "accent": "#0284C7", "ss_id": 22, "family": "console"},
    "dreamcast": {"name": "Dreamcast", "short": "DC", "year": 1998, "manufacturer": "SEGA", "accent": "#F97316", "ss_id": 23, "family": "console"},
    "psx": {"name": "PlayStation", "short": "PS1", "year": 1994, "manufacturer": "Sony", "accent": "#38BDF8", "ss_id": 57, "family": "console"},
    "ps2": {"name": "PlayStation 2", "short": "PS2", "year": 2000, "manufacturer": "Sony", "accent": "#2563EB", "ss_id": 58, "family": "console"},
    "ps3": {"name": "PlayStation 3", "short": "PS3", "year": 2006, "manufacturer": "Sony", "accent": "#475569", "ss_id": 59, "family": "console"},
    "ps4": {"name": "PlayStation 4", "short": "PS4", "year": 2013, "manufacturer": "Sony", "accent": "#1D4ED8", "ss_id": None, "family": "console"},
    "psp": {"name": "PlayStation Portable", "short": "PSP", "year": 2004, "manufacturer": "Sony", "accent": "#60A5FA", "ss_id": 61, "family": "handheld"},
    "psvita": {"name": "PlayStation Vita", "short": "PSV", "year": 2011, "manufacturer": "Sony", "accent": "#0EA5E9", "ss_id": 62, "family": "handheld"},
    "xbox": {"name": "Xbox", "short": "XBOX", "year": 2001, "manufacturer": "Microsoft", "accent": "#22C55E", "ss_id": 32, "family": "console"},
    "xbox360": {"name": "Xbox 360", "short": "X360", "year": 2005, "manufacturer": "Microsoft", "accent": "#16A34A", "ss_id": 33, "family": "console"},
    "xboxone": {"name": "Xbox One", "short": "XB1", "year": 2013, "manufacturer": "Microsoft", "accent": "#15803D", "ss_id": None, "family": "console"},
    "arcade": {"name": "Arcade", "short": "ARC", "year": 1980, "manufacturer": "Arcade", "accent": "#F59E0B", "ss_id": 75, "family": "arcade"},
    "cps1": {"name": "Capcom Play System I", "short": "CPS1", "year": 1988, "manufacturer": "Capcom", "accent": "#EAB308", "ss_id": 6, "family": "arcade"},
    "cps2": {"name": "Capcom Play System II", "short": "CPS2", "year": 1993, "manufacturer": "Capcom", "accent": "#CA8A04", "ss_id": 7, "family": "arcade"},
    "cps3": {"name": "Capcom Play System III", "short": "CPS3", "year": 1996, "manufacturer": "Capcom", "accent": "#F97316", "ss_id": 8, "family": "arcade"},
    "neogeo": {"name": "Neo Geo", "short": "NG", "year": 1990, "manufacturer": "SNK", "accent": "#FACC15", "ss_id": 142, "family": "arcade"},
    "naomi": {"name": "SEGA NAOMI", "short": "NAOMI", "year": 1998, "manufacturer": "SEGA", "accent": "#FB923C", "ss_id": 56, "family": "arcade"},
    "model2": {"name": "SEGA Model 2", "short": "M2", "year": 1993, "manufacturer": "SEGA", "accent": "#38BDF8", "ss_id": 55, "family": "arcade"},
    "pcengine": {"name": "PC Engine", "short": "PCE", "year": 1987, "manufacturer": "NEC", "accent": "#F43F5E", "ss_id": 31, "family": "console"},
    "pcenginecd": {"name": "PC Engine CD", "short": "PCE-CD", "year": 1988, "manufacturer": "NEC", "accent": "#FB7185", "ss_id": 114, "family": "console"},
    "wonderswancolor": {"name": "WonderSwan Color", "short": "WSC", "year": 2000, "manufacturer": "Bandai", "accent": "#06B6D4", "ss_id": 46, "family": "handheld"},
    "dos": {"name": "MS-DOS", "short": "DOS", "year": 1981, "manufacturer": "IBM PC", "accent": "#10B981", "ss_id": 135, "family": "computer"},
    "windows9x": {"name": "Windows 9x", "short": "WIN9X", "year": 1995, "manufacturer": "Microsoft", "accent": "#14B8A6", "ss_id": 136, "family": "computer"},
    "windows": {"name": "Windows", "short": "WIN", "year": 2001, "manufacturer": "Microsoft", "accent": "#0EA5E9", "ss_id": 138, "family": "computer"},
    "steam": {"name": "Steam", "short": "STEAM", "year": 2003, "manufacturer": "Valve", "accent": "#3B82F6", "ss_id": None, "family": "computer"},
    "pc88": {"name": "NEC PC-8801", "short": "PC88", "year": 1981, "manufacturer": "NEC", "accent": "#64748B", "ss_id": 221, "family": "computer"},
    "pc98": {"name": "NEC PC-9801", "short": "PC98", "year": 1982, "manufacturer": "NEC", "accent": "#475569", "ss_id": 222, "family": "computer"},
    "msx": {"name": "MSX", "short": "MSX", "year": 1983, "manufacturer": "ASCII", "accent": "#06B6D4", "ss_id": 113, "family": "computer"},
    "apple2": {"name": "Apple II", "short": "A2", "year": 1977, "manufacturer": "Apple", "accent": "#84CC16", "ss_id": 86, "family": "computer"},
    "c64": {"name": "Commodore 64", "short": "C64", "year": 1982, "manufacturer": "Commodore", "accent": "#A16207", "ss_id": 66, "family": "computer"},
    "atari2600": {"name": "Atari 2600", "short": "2600", "year": 1977, "manufacturer": "Atari", "accent": "#B45309", "ss_id": 26, "family": "console"},
    "pico8": {"name": "PICO-8", "short": "P8", "year": 2015, "manufacturer": "Lexaloffle", "accent": "#EC4899", "ss_id": 234, "family": "fantasy"},
    "scummvm": {"name": "ScummVM", "short": "SCUMM", "year": 2001, "manufacturer": "LucasArts", "accent": "#22C55E", "ss_id": 123, "family": "computer"},
    "easyrpg": {"name": "EasyRPG", "short": "RPG", "year": 2000, "manufacturer": "RPG Maker", "accent": "#6366F1", "ss_id": 231, "family": "engine"},
    "flash": {"name": "Adobe Flash", "short": "SWF", "year": 1996, "manufacturer": "Adobe", "accent": "#EF4444", "ss_id": None, "family": "engine"},
    "j2me": {"name": "Java ME", "short": "J2ME", "year": 1999, "manufacturer": "Sun", "accent": "#F97316", "ss_id": None, "family": "mobile"},
    "symbian": {"name": "Symbian", "short": "S60", "year": 1998, "manufacturer": "Nokia", "accent": "#3B82F6", "ss_id": None, "family": "mobile"},
    "androidapps": {"name": "Android Apps", "short": "APP", "year": 2008, "manufacturer": "Google", "accent": "#10B981", "ss_id": None, "family": "mobile"},
    "androidgames": {"name": "Android Games", "short": "AND", "year": 2008, "manufacturer": "Google", "accent": "#22C55E", "ss_id": None, "family": "mobile"},
    "ports": {"name": "Ports", "short": "PORT", "year": 2020, "manufacturer": "Community", "accent": "#A855F7", "ss_id": 135, "family": "engine"},
    "kodi": {"name": "Kodi Media", "short": "KODI", "year": 2002, "manufacturer": "XBMC", "accent": "#0EA5E9", "ss_id": None, "family": "engine"},
    "3do": {"name": "3DO Interactive Multiplayer", "short": "3DO", "year": 1993, "manufacturer": "Panasonic", "accent": "#64748B", "ss_id": None, "family": "console"},
    "atari5200": {"name": "Atari 5200", "short": "5200", "year": 1982, "manufacturer": "Atari", "accent": "#D97706", "ss_id": None, "family": "console"},
    "atari7800": {"name": "Atari 7800", "short": "7800", "year": 1986, "manufacturer": "Atari", "accent": "#EA580C", "ss_id": None, "family": "console"},
    "atarilynx": {"name": "Atari Lynx", "short": "LYNX", "year": 1989, "manufacturer": "Atari", "accent": "#F59E0B", "ss_id": None, "family": "handheld"},
    "fbneo": {"name": "FinalBurn Neo", "short": "FBNEO", "year": 2019, "manufacturer": "Arcade", "accent": "#F59E0B", "ss_id": 75, "family": "arcade"},
    "mame": {"name": "MAME", "short": "MAME", "year": 1997, "manufacturer": "Arcade", "accent": "#EAB308", "ss_id": 75, "family": "arcade"},
    "neocd": {"name": "Neo Geo CD", "short": "NGCD", "year": 1994, "manufacturer": "SNK", "accent": "#FACC15", "ss_id": None, "family": "console"},
    "ngpc": {"name": "Neo Geo Pocket Color", "short": "NGPC", "year": 1999, "manufacturer": "SNK", "accent": "#38BDF8", "ss_id": 82, "family": "handheld"},
    "openbor": {"name": "OpenBOR", "short": "OBOR", "year": 2004, "manufacturer": "Community", "accent": "#EF4444", "ss_id": None, "family": "engine"},
    "sega32x": {"name": "SEGA 32X", "short": "32X", "year": 1994, "manufacturer": "SEGA", "accent": "#3B82F6", "ss_id": None, "family": "console"},
    "segacd": {"name": "SEGA CD", "short": "SCD", "year": 1991, "manufacturer": "SEGA", "accent": "#2563EB", "ss_id": None, "family": "console"},
    "snesmsu1": {"name": "SNES MSU-1", "short": "MSU1", "year": 2010, "manufacturer": "Nintendo", "accent": "#8B5CF6", "ss_id": 4, "family": "console"},
    "wonderswan": {"name": "WonderSwan", "short": "WS", "year": 1999, "manufacturer": "Bandai", "accent": "#0EA5E9", "ss_id": None, "family": "handheld"},
}

ROM_EXTENSIONS = {
    ".zip", ".7z", ".rar",
    ".nes", ".fds", ".unf", ".nez",
    ".sfc", ".smc", ".fig", ".swc", ".bs", ".bml",
    ".z64", ".n64", ".v64", ".ndd",
    ".gb", ".gbc", ".sgb", ".gba",
    ".nds", ".dsi", ".ids", ".3ds", ".3dsx", ".app", ".axf", ".cci", ".cxi", ".elf",
    ".cia", ".zcci", ".zcxi", ".zcia", ".z3dsx",
    ".rvz", ".gcz", ".wia", ".wbfs", ".iso", ".cso", ".chd", ".cue", ".bin", ".gdi", ".cdi", ".pbp", ".m3u",
    ".ccd", ".img", ".mdf", ".mds", ".toc", ".ecm", ".cbn", ".psf", ".minipsf", ".psexe",
    ".wua", ".wud", ".wux", ".wuhb", ".rpx", ".tmd", ".nsp", ".xci", ".nro", ".nso", ".nca",
    ".vpk", ".pkg", ".psvita", ".ps3", ".ps3dir", ".xiso", ".xex", ".zar",
    ".md", ".gen", ".smd", ".32x", ".sms", ".gg", ".sg",
    ".pce", ".sgx", ".vb", ".vboy", ".min", ".ws", ".wsc", ".pc2", ".ngp", ".ngc", ".npc",
    ".a26", ".a52", ".a78", ".atr", ".atx", ".car", ".cas", ".dcm", ".xfd", ".lnx", ".lyx", ".j64",
    ".d64", ".d88", ".hdi", ".fdi", ".rom", ".mx1", ".mx2", ".dsk",
    ".dosz", ".conf", ".com", ".bat", ".cmd", ".desktop", ".lnk",
    ".img", ".exe", ".sh", ".url", ".scummvm", ".p8", ".pak", ".apk", ".jar", ".sis", ".swf",
}

# ES-DE es_systems.xml 对齐的各平台专属扫描扩展名规则
PLATFORM_EXTENSIONS: Dict[str, set[str]] = {
    "famicom": {".nes", ".fds", ".unf", ".nez", ".zip", ".7z"},
    "sfc": {".sfc", ".smc", ".fig", ".swc", ".bs", ".zip", ".7z"},
    "snesmsu1": {".sfc", ".smc", ".bs", ".bml", ".zip", ".7z"},
    "n64": {".z64", ".n64", ".v64", ".ndd", ".zip", ".7z"},
    "gc": {".rvz", ".gcz", ".wia", ".iso", ".cso", ".m3u", ".zip", ".7z"},
    "wii": {".rvz", ".gcz", ".wia", ".wbfs", ".iso", ".cso", ".m3u", ".zip", ".7z"},
    "wiiu": {".wua", ".wud", ".wux", ".wuhb", ".rpx", ".elf", ".tmd", ".zip", ".7z"},
    "switch": {".nsp", ".xci", ".nro", ".nso", ".nca", ".zip", ".7z"},
    "gb": {".gb", ".gbc", ".sgb", ".zip", ".7z"},
    "gbc": {".gbc", ".gb", ".sgb", ".zip", ".7z"},
    "gba": {".gba", ".agb", ".bin", ".zip", ".7z"},
    "nds": {".nds", ".dsi", ".ids", ".zip", ".7z", ".rar"},
    "n3ds": {".3ds", ".3dsx", ".app", ".axf", ".cci", ".cxi", ".elf", ".cia", ".zcci", ".zcxi", ".zcia", ".z3dsx", ".zip", ".7z"},
    "virtualboy": {".vb", ".vboy", ".bin", ".zip", ".7z"},
    "gameandwatch": {".mgw", ".zip", ".7z"},
    "pokemini": {".min", ".zip", ".7z"},
    "mastersystem": {".sms", ".bin", ".zip", ".7z"},
    "megadrive": {".md", ".gen", ".smd", ".bin", ".sgd", ".zip", ".7z"},
    "sega32x": {".32x", ".bin", ".md", ".smd", ".zip", ".7z"},
    "segacd": {".chd", ".cue", ".iso", ".ccd", ".bin", ".m3u", ".zip", ".7z"},
    "gamegear": {".gg", ".bin", ".zip", ".7z"},
    "saturn": {".chd", ".cue", ".iso", ".ccd", ".mdf", ".mds", ".toc", ".m3u", ".bin", ".zip", ".7z"},
    "dreamcast": {".chd", ".cdi", ".gdi", ".cue", ".iso", ".dat", ".elf", ".lst", ".m3u", ".zip", ".7z"},
    "psx": {".chd", ".cue", ".pbp", ".iso", ".img", ".ccd", ".mdf", ".mds", ".toc", ".cbn", ".ecm", ".exe", ".psexe", ".psf", ".minipsf", ".m3u", ".bin", ".zip", ".7z"},
    "ps2": {".chd", ".iso", ".cso", ".bin", ".mdf", ".mds", ".nrg", ".img", ".m3u", ".zip", ".7z"},
    "ps3": {".iso", ".ps3", ".ps3dir", ".zip", ".7z"},
    "ps4": {".pkg", ".iso", ".zip", ".7z"},
    "psp": {".iso", ".cso", ".pbp", ".chd", ".elf", ".prx", ".zip", ".7z"},
    "psvita": {".psvita", ".vpk", ".zip", ".7z"},
    "xbox": {".iso", ".xiso", ".zip", ".7z"},
    "xbox360": {".iso", ".xex", ".zar", ".zip", ".7z"},
    "xboxone": {".iso", ".zip", ".7z"},
    "arcade": {".zip", ".7z"},
    "cps1": {".zip", ".7z"},
    "cps2": {".zip", ".7z"},
    "cps3": {".zip", ".7z"},
    "fbneo": {".zip", ".7z"},
    "mame": {".zip", ".7z"},
    "neogeo": {".zip", ".7z"},
    "neocd": {".chd", ".cue", ".iso", ".m3u", ".zip", ".7z"},
    "naomi": {".zip", ".7z", ".chd", ".dat", ".lst"},
    "model2": {".zip", ".7z"},
    "3do": {".chd", ".cue", ".iso", ".bin", ".zip", ".7z"},
    "pcengine": {".pce", ".sgx", ".ccd", ".cue", ".zip", ".7z"},
    "pcenginecd": {".chd", ".cue", ".ccd", ".img", ".iso", ".m3u", ".pce", ".sgx", ".toc", ".zip", ".7z"},
    "wonderswan": {".ws", ".pc2", ".zip", ".7z"},
    "wonderswancolor": {".wsc", ".ws", ".pc2", ".zip", ".7z"},
    "ngpc": {".ngc", ".ngp", ".npc", ".zip", ".7z"},
    "atari2600": {".a26", ".bin", ".zip", ".7z"},
    "atari5200": {".a52", ".atr", ".atx", ".bin", ".car", ".cas", ".dcm", ".rom", ".xex", ".xfd", ".zip", ".7z"},
    "atari7800": {".a78", ".bin", ".zip", ".7z"},
    "atarilynx": {".lnx", ".lyx", ".o", ".zip", ".7z"},
    "dos": {".dosz", ".conf", ".exe", ".com", ".bat", ".iso", ".m3u", ".zip", ".7z"},
    "windows9x": {".exe", ".bat", ".cmd", ".lnk", ".iso", ".zip", ".7z"},
    "windows": {".exe", ".bat", ".cmd", ".desktop", ".lnk", ".sh", ".url", ".zip", ".7z"},
    "steam": {".url", ".desktop", ".sh", ".lnk", ".zip"},
    "pc88": {".d88", ".u88", ".m3u", ".zip", ".7z"},
    "pc98": {".hdi", ".fdi", ".nhd", ".thd", ".d88", ".m3u", ".zip", ".7z"},
    "msx": {".rom", ".mx1", ".mx2", ".dsk", ".cas", ".m3u", ".zip", ".7z"},
    "apple2": {".dsk", ".do", ".po", ".nib", ".woz", ".m3u", ".zip", ".7z"},
    "c64": {".d64", ".d71", ".d81", ".t64", ".tap", ".prg", ".crt", ".m3u", ".zip", ".7z"},
    "pico8": {".p8", ".p8.png", ".zip"},
    "scummvm": {".scummvm", ".zip", ".7z"},
    "easyrpg": {".easyrpg", ".zip", ".7z"},
    "openbor": {".pak", ".zip", ".7z"},
    "flash": {".swf", ".zip"},
    "j2me": {".jar", ".jad", ".zip"},
    "symbian": {".sis", ".sisx", ".zip"},
    "androidapps": {".apk", ".zip"},
    "androidgames": {".apk", ".zip"},
    "ports": {".sh", ".exe", ".zip"},
    "kodi": {".sh", ".url", ".zip"},
}


def allowed_extensions_for(platform_id: str) -> set[str]:
    return PLATFORM_EXTENSIONS.get(platform_id, ROM_EXTENSIONS)

# 不应作为独立游戏展示的街机 BIOS 压缩包名
ARCADE_BIOS_STEMS = {
    "neogeo", "pgm", "awbios", "naomi", "naomi2", "hikaru", "atomiswave",
    "cpzn1", "cpzn2", "skns", "konamigx", "stv", "taitofx1", "tps", "ym2608",
    "qsound", "qsound_hle", "decocass", "isgsm", "midssio", "nmk004",
}

# ScreenScraper API 目标字段映射
SS_MEDIA_KIND_PREFIX: Dict[str, str] = {
    "box-2D": "box2dfront",
    "box-2D-back": "box2dback",
    "box-2D-side": "box2dside",
    "box-3D": "box3d",
    "box-texture": "boxtexture",
    "support-2D": "support",
    "support-texture": "supporttexture",
    "support-back-texture": "supportbacktexture",
    "wheel": "wheel",
    "wheel-hd": "wheel",
    "steamgrid": "steamgrid",
    "ss": "screenshot",
    "sstitle": "screenshottitle",
    "fanart": "fanart",
    "manuel": "manual",
    "maps": "map",
    "video": "video",
}


@dataclass(frozen=True)
class ServerPaths:
    roms_root: Path
    data_root: Path

    @property
    def raw_dir(self) -> Path:
        return self.data_root / "raw"

    @property
    def gamefaqs_dir(self) -> Path:
        return self.data_root / "gamefaqs"

    @property
    def also_playing_covers_dir(self) -> Path:
        return self.data_root / "also_playing_covers"

    @property
    def crosswalk_file(self) -> Path:
        return self.data_root / "gamefaqs_crosswalk.json"

    @property
    def media_dir(self) -> Path:
        return self.data_root / "media"

    @property
    def docs_dir(self) -> Path:
        """ROM 说明文档库；不放在 ROM 根目录，保持 ROM 目录只有 ROM 文件。"""
        return self.data_root / "docs"

    @property
    def guides_dir(self) -> Path:
        """攻略库；与汉化说明分开存放。"""
        return self.data_root / "guides"

    @property
    def saves_dir(self) -> Path:
        return self.data_root / "saves"

    @property
    def bios_dir(self) -> Path:
        return self.data_root / "bios"

    @property
    def server_dir(self) -> Path:
        return self.data_root / "_server"

    @property
    def logs_dir(self) -> Path:
        return self.server_dir / "logs"

    @property
    def thumb_cache_dir(self) -> Path:
        return self.server_dir / "thumb_cache"

    @property
    def db_file(self) -> Path:
        return self.server_dir / "library.db"

    @property
    def accounts_db_file(self) -> Path:
        """账户、设备、会话与用户数据（不可由馆藏重建，需随数据中心备份）。"""
        return self.server_dir / "accounts.db"

    @property
    def bindings_file(self) -> Path:
        return self.server_dir / "bindings.json"

    @property
    def config_file(self) -> Path:
        return self.server_dir / "server_config.json"

    @property
    def env_file(self) -> Path:
        return self.server_dir / ".env"

    def ensure_data_dirs(self) -> None:
        for d in (
            self.raw_dir,
            self.gamefaqs_dir,
            self.also_playing_covers_dir,
            self.media_dir,
            self.docs_dir,
            self.guides_dir,
            self.saves_dir,
            self.bios_dir,
            self.server_dir,
        ):
            d.mkdir(parents=True, exist_ok=True)


def load_ss_credentials(paths: ServerPaths) -> Dict[str, str]:
    """加载 ScreenScraper 凭据（先读环境变量，再以 _server/.env 动态刷新，改完免重启）。"""
    _load_dotenv_file(paths.env_file, override=True)
    return {
        "devid": os.getenv("SS_DEV_ID", "").strip(),
        "devpassword": os.getenv("SS_DEV_PASSWORD", "").strip(),
        "softname": os.getenv("SS_SOFT_NAME", "VITRINE").strip() or "VITRINE",
        "ssid": os.getenv("SS_USER", "").strip(),
        "sspassword": os.getenv("SS_PASSWORD", "").strip(),
    }


def _mask_secret(value: str) -> str:
    if not value:
        return ""
    if len(value) <= 4:
        return "*" * len(value)
    return f"{value[:2]}{'*' * (len(value) - 4)}{value[-2:]}"


def public_ss_credentials(paths: ServerPaths) -> Dict[str, Any]:
    """返回脱敏后的 ScreenScraper 凭据状态（绝不返回明文密码）。"""
    creds = load_ss_credentials(paths)
    return {
        "devid": creds["devid"],
        "softname": creds["softname"],
        "ssid": creds["ssid"],
        "has_devpassword": bool(creds["devpassword"]),
        "devpassword_masked": _mask_secret(creds["devpassword"]),
        "has_sspassword": bool(creds["sspassword"]),
        "sspassword_masked": _mask_secret(creds["sspassword"]),
        "configured": bool(creds["devid"] and creds["devpassword"] and creds["ssid"] and creds["sspassword"]),
    }


def _parse_dotenv_dict(env_path: Path) -> Dict[str, str]:
    data: Dict[str, str] = {}
    if not env_path.exists():
        return data
    try:
        for raw_line in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip().strip("'\"")
            if key:
                data[key] = val
    except OSError:
        pass
    return data


def save_env_values(paths: ServerPaths, updates: Dict[str, Optional[str]]) -> None:
    """将指定环境变量原子合并写入 _server/.env，并同步刷新当前进程环境变量。"""
    paths.server_dir.mkdir(parents=True, exist_ok=True)
    env_map = _parse_dotenv_dict(paths.env_file)
    for k, v in updates.items():
        val = str(v).strip() if v is not None else ""
        if val:
            env_map[k] = val
            os.environ[k] = val
        else:
            env_map.pop(k, None)
            os.environ.pop(k, None)

    lines = [f'{k}="{v.replace(chr(34), "")}"' if (" " in v or "#" in v) else f"{k}={v}" for k, v in env_map.items()]
    content = "\n".join(lines) + ("\n" if lines else "")
    fd, tmp_name = tempfile.mkstemp(prefix=".env.", suffix=".tmp", dir=str(paths.server_dir))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(content)
        os.replace(tmp_name, paths.env_file)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def save_ss_credentials(paths: ServerPaths, payload: Dict[str, Any]) -> Dict[str, Any]:
    """将 ScreenScraper 凭据合并并原子写入 _server/.env，同步刷新进程环境变量。"""
    current = load_ss_credentials(paths)

    devid = str(payload.get("devid", current["devid"])).strip()
    softname = str(payload.get("softname", current["softname"]) or "VITRINE").strip() or "VITRINE"
    ssid = str(payload.get("ssid", current["ssid"])).strip()

    if payload.get("clear_devpassword"):
        devpassword = ""
    else:
        raw_devpw = payload.get("devpassword")
        devpassword = str(raw_devpw).strip() if raw_devpw is not None and str(raw_devpw).strip() else current["devpassword"]

    if payload.get("clear_sspassword"):
        sspassword = ""
    else:
        raw_sspw = payload.get("sspassword")
        sspassword = str(raw_sspw).strip() if raw_sspw is not None and str(raw_sspw).strip() else current["sspassword"]

    save_env_values(paths, {
        "SS_DEV_ID": devid,
        "SS_DEV_PASSWORD": devpassword,
        "SS_SOFT_NAME": softname,
        "SS_USER": ssid,
        "SS_PASSWORD": sspassword,
    })
    return public_ss_credentials(paths)


def load_server_config(paths: ServerPaths) -> Dict[str, Any]:
    """读取 _server/server_config.json，规范化默认抓图区域等运行配置。"""
    cfg: Dict[str, Any] = {}
    if paths.config_file.exists():
        try:
            loaded = json.loads(paths.config_file.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                cfg = loaded
        except Exception:
            cfg = {}

    raw_regions = cfg.get("fetch_regions")
    regions: List[str] = []
    if isinstance(raw_regions, list):
        for r in raw_regions:
            nr = normalize_region(r)
            if nr and nr not in regions:
                regions.append(nr)
    if not regions:
        regions = list(DEFAULT_FETCH_REGIONS)

    return {
        **cfg,
        "fetch_regions": regions,
        "region_labels": dict(REGION_LABELS),
    }


def save_server_config(paths: ServerPaths, patch: Dict[str, Any]) -> Dict[str, Any]:
    """合并并原子写入 _server/server_config.json。"""
    paths.server_dir.mkdir(parents=True, exist_ok=True)
    current = load_server_config(paths)
    current.pop("region_labels", None)
    if "fetch_regions" in patch:
        raw_regions = patch.get("fetch_regions") or []
        cleaned: List[str] = []
        if isinstance(raw_regions, list):
            for r in raw_regions:
                nr = normalize_region(r)
                if nr and nr not in cleaned:
                    cleaned.append(nr)
        if not cleaned:
            cleaned = list(DEFAULT_FETCH_REGIONS)
        current["fetch_regions"] = cleaned

    if "miximage_layout" in patch:
        raw_layout = patch.get("miximage_layout")
        if raw_layout is None:
            current.pop("miximage_layout", None)
        elif isinstance(raw_layout, dict):
            current["miximage_layout"] = raw_layout

    if "miximage_profiles" in patch:
        raw_profiles = patch.get("miximage_profiles")
        if raw_profiles is None:
            current.pop("miximage_profiles", None)
        elif isinstance(raw_profiles, dict):
            current["miximage_profiles"] = raw_profiles

    fd, tmp_name = tempfile.mkstemp(prefix=".server_config.", suffix=".tmp.json", dir=str(paths.server_dir))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(current, fh, ensure_ascii=False, indent=2)
        os.replace(tmp_name, paths.config_file)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    return load_server_config(paths)
