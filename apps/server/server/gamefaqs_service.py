"""GameFAQs 数据管理、Crosswalk 映射与 Also Playing 封面解析服务。"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import re
import threading
import unicodedata
import urllib.parse
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
import requests

from server.config import ServerPaths
from server.fsutil import atomic_write_json, read_json, utc_now_iso

_AP_SS_CACHE_LOCK = threading.Lock()

AP_LIBRETRO_SPECS: Dict[str, Dict[str, Any]] = {
    "NES": {"local_dir": "famicom", "repos": ["Nintendo_-_Nintendo_Entertainment_System", "Nintendo_-_Family_Computer_Disk_System"]},
    "FC": {"local_dir": "famicom", "repos": ["Nintendo_-_Nintendo_Entertainment_System", "Nintendo_-_Family_Computer_Disk_System"]},
    "FAMICOM": {"local_dir": "famicom", "repos": ["Nintendo_-_Nintendo_Entertainment_System", "Nintendo_-_Family_Computer_Disk_System"]},
    "FDS": {"local_dir": "fds", "repos": ["Nintendo_-_Family_Computer_Disk_System", "Nintendo_-_Nintendo_Entertainment_System"]},
    "SNES": {"local_dir": "sfc", "repos": ["Nintendo_-_Super_Nintendo_Entertainment_System"]},
    "SFC": {"local_dir": "sfc", "repos": ["Nintendo_-_Super_Nintendo_Entertainment_System"]},
    "N64": {"local_dir": "n64", "repos": ["Nintendo_-_Nintendo_64"]},
    "GB": {"local_dir": "gb", "repos": ["Nintendo_-_Game_Boy"]},
    "GAMEBOY": {"local_dir": "gb", "repos": ["Nintendo_-_Game_Boy"]},
    "GBC": {"local_dir": "gbc", "repos": ["Nintendo_-_Game_Boy_Color"]},
    "GBA": {"local_dir": "gba", "repos": ["Nintendo_-_Game_Boy_Advance"]},
    "GC": {"local_dir": "gc", "repos": ["Nintendo_-_GameCube"]},
    "GAMECUBE": {"local_dir": "gc", "repos": ["Nintendo_-_GameCube"]},
    "WII": {"local_dir": "wii", "repos": ["Nintendo_-_Wii"]},
    "WIIU": {"local_dir": "wiiu", "repos": ["Nintendo_-_Wii_U"]},
    "WII-U": {"local_dir": "wiiu", "repos": ["Nintendo_-_Wii_U"]},
    "DS": {"local_dir": "nds", "repos": ["Nintendo_-_Nintendo_DS"]},
    "NDS": {"local_dir": "nds", "repos": ["Nintendo_-_Nintendo_DS"]},
    "3DS": {"local_dir": "n3ds", "repos": ["Nintendo_-_Nintendo_3DS"]},
    "N3DS": {"local_dir": "n3ds", "repos": ["Nintendo_-_Nintendo_3DS"]},
    "SWITCH": {"local_dir": "switch", "repos": ["Nintendo_-_Nintendo_Switch"]},
    "NS": {"local_dir": "switch", "repos": ["Nintendo_-_Nintendo_Switch"]},
    "GENESIS": {"local_dir": "megadrive", "repos": ["Sega_-_Mega_Drive_-_Genesis", "Sega_-_Mega-CD_-_Sega_CD"]},
    "MD": {"local_dir": "megadrive", "repos": ["Sega_-_Mega_Drive_-_Genesis", "Sega_-_Mega-CD_-_Sega_CD"]},
    "MEGADRIVE": {"local_dir": "megadrive", "repos": ["Sega_-_Mega_Drive_-_Genesis"]},
    "SMS": {"local_dir": "mastersystem", "repos": ["Sega_-_Master_System_-_Mark_III"]},
    "GG": {"local_dir": "gamegear", "repos": ["Sega_-_Game_Gear"]},
    "SATURN": {"local_dir": "saturn", "repos": ["Sega_-_Saturn"]},
    "SAT": {"local_dir": "saturn", "repos": ["Sega_-_Saturn"]},
    "DC": {"local_dir": "dreamcast", "repos": ["Sega_-_Dreamcast"]},
    "DREAMCAST": {"local_dir": "dreamcast", "repos": ["Sega_-_Dreamcast"]},
    "PS": {"local_dir": "psx", "repos": ["Sony_-_PlayStation"]},
    "PS1": {"local_dir": "psx", "repos": ["Sony_-_PlayStation"]},
    "PSX": {"local_dir": "psx", "repos": ["Sony_-_PlayStation"]},
    "PS2": {"local_dir": "ps2", "repos": ["Sony_-_PlayStation_2"]},
    "PS3": {"local_dir": "ps3", "repos": ["Sony_-_PlayStation_3"]},
    "PSP": {"local_dir": "psp", "repos": ["Sony_-_PlayStation_Portable"]},
    "VITA": {"local_dir": "psvita", "repos": ["Sony_-_PlayStation_Vita"]},
    "PSVITA": {"local_dir": "psvita", "repos": ["Sony_-_PlayStation_Vita"]},
    "PCE": {"local_dir": "pcengine", "repos": ["NEC_-_PC_Engine_-_TurboGrafx_16", "NEC_-_PC_Engine_CD_-_TurboGrafx-CD"]},
    "TG16": {"local_dir": "pcengine", "repos": ["NEC_-_PC_Engine_-_TurboGrafx_16", "NEC_-_PC_Engine_CD_-_TurboGrafx-CD"]},
    "NGPC": {"local_dir": "ngpc", "repos": ["SNK_-_Neo_Geo_Pocket_Color"]},
    "WS": {"local_dir": "wonderswan", "repos": ["Bandai_-_WonderSwan"]},
    "WSC": {"local_dir": "wonderswancolor", "repos": ["Bandai_-_WonderSwan_Color"]},
    "PCECD": {"local_dir": "pcenginecd", "repos": ["NEC_-_PC_Engine_CD_-_TurboGrafx-CD", "NEC_-_PC_Engine_-_TurboGrafx_16"]},
    "PC-ENGINE CD": {"local_dir": "pcenginecd", "repos": ["NEC_-_PC_Engine_CD_-_TurboGrafx-CD", "NEC_-_PC_Engine_-_TurboGrafx_16"]},
    "SEGACD": {"local_dir": "segacd", "repos": ["Sega_-_Mega-CD_-_Sega_CD", "Sega_-_Mega_Drive_-_Genesis"]},
    "SEGA CD": {"local_dir": "segacd", "repos": ["Sega_-_Mega-CD_-_Sega_CD", "Sega_-_Mega_Drive_-_Genesis"]},
    "NEOGEO": {"local_dir": "neogeo", "repos": ["SNK_-_Neo_Geo"]},
    "ARCADE": {"local_dir": "arcade", "repos": ["MAME"]},
    "MAME": {"local_dir": "arcade", "repos": ["MAME"]},
    "FBNEO": {"local_dir": "fbneo", "repos": ["FBNeo_-_Arcade_Games", "MAME"]},
    "XBOX": {"local_dir": "xbox", "repos": ["Microsoft_-_Xbox"]},
    "XB": {"local_dir": "xbox", "repos": ["Microsoft_-_Xbox"]},
    "X360": {"local_dir": "xbox360", "repos": ["Microsoft_-_Xbox_360"]},
    "XBOX 360": {"local_dir": "xbox360", "repos": ["Microsoft_-_Xbox_360"]},
    "DOS": {"local_dir": "dos", "repos": ["DOS"]},
    "PC": {"local_dir": "dos", "repos": ["DOS"]},
}

# 统一将外部平台别名映射到 PLATFORM_CATALOG 标准 platform_id
PLATFORM_ALIASES: Dict[str, str] = {
    "fc": "famicom",
    "nes": "famicom",
    "famicom": "famicom",
    "fds": "fds",
    "sfc": "sfc",
    "snes": "sfc",
    "super-nintendo": "sfc",
    "super nintendo": "sfc",
    "gb": "gb",
    "gameboy": "gb",
    "game boy": "gb",
    "gbc": "gbc",
    "game boy color": "gbc",
    "gba": "gba",
    "game boy advance": "gba",
    "n64": "n64",
    "nintendo 64": "n64",
    "nds": "nds",
    "ds": "nds",
    "nintendo ds": "nds",
    "3ds": "n3ds",
    "n3ds": "n3ds",
    "nintendo 3ds": "n3ds",
    "gc": "gc",
    "gamecube": "gc",
    "wii": "wii",
    "wiiu": "wiiu",
    "switch": "switch",
    "vb": "virtualboy",
    "virtualboy": "virtualboy",
    "md": "megadrive",
    "genesis": "megadrive",
    "megadrive": "megadrive",
    "mega drive": "megadrive",
    "segacd": "segacd",
    "sega-cd": "segacd",
    "sega cd": "segacd",
    "sega32x": "sega32x",
    "32x": "sega32x",
    "sms": "mastersystem",
    "mastersystem": "mastersystem",
    "master system": "mastersystem",
    "gg": "gamegear",
    "gamegear": "gamegear",
    "game gear": "gamegear",
    "ss": "saturn",
    "saturn": "saturn",
    "dc": "dreamcast",
    "dreamcast": "dreamcast",
    "ps": "psx",
    "ps1": "psx",
    "psx": "psx",
    "playstation": "psx",
    "ps2": "ps2",
    "playstation 2": "ps2",
    "ps3": "ps3",
    "psp": "psp",
    "psvita": "psvita",
    "vita": "psvita",
    "pce": "pcengine",
    "tg16": "pcengine",
    "turbografx-16": "pcengine",
    "pcengine": "pcengine",
    "pcecd": "pcenginecd",
    "tgcd": "pcenginecd",
    "pcenginecd": "pcenginecd",
    "ngp": "ngp",
    "ngpc": "ngpc",
    "ws": "wonderswan",
    "wonderswan": "wonderswan",
    "wsc": "wonderswancolor",
    "wonderswan color": "wonderswancolor",
    "wonderswancolor": "wonderswancolor",
    "neogeo": "neogeo",
    "neocd": "neocd",
    "3do": "3do",
    "arcade": "arcade",
    "mame": "arcade",
    "fba": "arcade",
    "fbneo": "arcade",
}

PLATFORM_COMPAT: Dict[str, set[str]] = {
    "famicom": {"famicom", "nes", "fds"},
    "fds": {"fds", "famicom", "nes"},
    "sfc": {"sfc", "snes"},
    "gb": {"gb", "gbc"},
    "gbc": {"gbc", "gb"},
    "gba": {"gba"},
    "n64": {"n64"},
    "nds": {"nds", "ds"},
    "n3ds": {"n3ds", "3ds"},
    "gc": {"gc"},
    "wii": {"wii"},
    "wiiu": {"wiiu"},
    "switch": {"switch"},
    "megadrive": {"megadrive", "md", "genesis"},
    "segacd": {"segacd"},
    "sega32x": {"sega32x"},
    "mastersystem": {"mastersystem", "sms"},
    "gamegear": {"gamegear", "gg"},
    "saturn": {"saturn"},
    "dreamcast": {"dreamcast", "dc"},
    "psx": {"psx", "ps", "ps1"},
    "ps2": {"ps2"},
    "ps3": {"ps3"},
    "psp": {"psp"},
    "psvita": {"psvita", "vita"},
    "pcengine": {"pcengine", "pce", "tg16"},
    "pcenginecd": {"pcenginecd", "pcecd", "tgcd"},
    "ngp": {"ngp", "ngpc"},
    "ngpc": {"ngpc", "ngp"},
    "wonderswan": {"wonderswan", "ws"},
    "wonderswancolor": {"wonderswancolor", "wsc", "ws"},
    "arcade": {"arcade", "neogeo", "mame", "fba", "fbneo"},
}

GF_PLATFORM_SLUGS: Dict[str, List[str]] = {
    "famicom": ["nes", "famicom", "fds"],
    "fds": ["fds", "nes", "famicom"],
    "sfc": ["snes", "super-nintendo"],
    "gb": ["gb", "gameboy"],
    "gbc": ["gbc", "gb"],
    "gba": ["gba"],
    "n64": ["n64"],
    "nds": ["ds", "nds"],
    "n3ds": ["3ds"],
    "gc": ["gamecube", "gc"],
    "wii": ["wii"],
    "wiiu": ["wii-u", "wiiu"],
    "switch": ["switch"],
    "virtualboy": ["virtualboy"],
    "megadrive": ["genesis", "megadrive"],
    "segacd": ["sega-cd", "segacd"],
    "sega32x": ["32x", "sega32x"],
    "mastersystem": ["sms", "mastersystem"],
    "gamegear": ["gamegear", "gg"],
    "saturn": ["saturn"],
    "dreamcast": ["dreamcast", "dc"],
    "psx": ["ps", "playstation", "psx"],
    "ps2": ["ps2"],
    "ps3": ["ps3"],
    "psp": ["psp"],
    "psvita": ["vita", "psvita"],
    "pcengine": ["tg16", "turbografx-16", "pcengine"],
    "pcenginecd": ["turbocd", "turbografx-cd", "pcenginecd"],
    "ngp": ["ngp"],
    "ngpc": ["ngpc"],
    "wonderswan": ["wonderswan", "ws"],
    "wonderswancolor": ["wsc", "wonderswancolor"],
    "neogeo": ["neogeo", "arcade"],
    "arcade": ["arcade", "mame", "neogeo"],
    "xbox": ["xbox"],
    "xbox360": ["xbox360"],
    "3do": ["3do"],
}


def normalize_gf_platform(raw: Optional[str]) -> str:
    s = str(raw or "").strip().lower()
    if not s:
        return "unknown"
    return PLATFORM_ALIASES.get(s, re.sub(r"[^a-z0-9]+", "", s) or "unknown")


def platforms_compatible(ss_platform: str, gf_platform: str) -> bool:
    p1 = normalize_gf_platform(ss_platform)
    p2 = normalize_gf_platform(gf_platform)
    if p1 == p2 or p1 == "unknown" or p2 == "unknown":
        return True
    return (p2 in PLATFORM_COMPAT.get(p1, {p1})) or (p1 in PLATFORM_COMPAT.get(p2, {p2}))


def extract_gamefaqs_id(gf_data: Dict[str, Any]) -> Optional[str]:
    direct = str(gf_data.get("gamefaqs_id") or "").strip()
    if direct.isdigit():
        return direct
    game_url = str((gf_data.get("header") or {}).get("game_url") or gf_data.get("url") or "")
    m = re.search(r"/(\d+)(?:-|$|\?)", game_url)
    return m.group(1) if m else None


def _extract_gf_platform_from_data(gf_data: Dict[str, Any], filename: str = "") -> str:
    game_url = str((gf_data.get("header") or {}).get("game_url") or "")
    m = re.search(r"gamefaqs\.gamespot\.com/([^/]+)/\d+", game_url)
    if m:
        return normalize_gf_platform(m.group(1))
    plat = (gf_data.get("game") or {}).get("platform")
    if plat:
        return normalize_gf_platform(str(plat))
    if filename and "_" in filename:
        return normalize_gf_platform(filename.split("_", 1)[0])
    return "unknown"


def _safe_slug(text: str, max_len: int = 48) -> str:
    s = re.sub(r"[^a-z0-9]+", "_", str(text or "").lower()).strip("_")
    return (s[:max_len] or "game").strip("_")


def load_crosswalk(paths: ServerPaths) -> Dict[str, Any]:
    data = read_json(paths.crosswalk_file, None)
    if isinstance(data, dict) and isinstance(data.get("mappings"), list):
        return data
    # 兼容旧 dict 结构（若有）
    if isinstance(data, dict) and isinstance(data.get("mappings"), dict):
        mappings: List[Dict[str, Any]] = []
        for ss_id, val in data["mappings"].items():
            if isinstance(val, dict):
                mappings.append({"ss_id": str(ss_id), **val})
        return {"version": 1, "updated_at": data.get("updated_at") or "", "mappings": mappings}
    return {"version": 1, "updated_at": "", "mappings": []}


def save_crosswalk(paths: ServerPaths, data: Dict[str, Any]) -> None:
    data["version"] = 1
    data["updated_at"] = utc_now_iso()
    atomic_write_json(paths.crosswalk_file, data)


def upsert_mapping(
    paths: ServerPaths,
    *,
    ss_id: str,
    ss_platform: str,
    ss_title: str,
    gamefaqs_id: Optional[str],
    gamefaqs_key: str,
    gamefaqs_title: str,
    gamefaqs_platform: str,
    method: str = "manual",
    confidence: float = 1.0,
) -> Dict[str, Any]:
    cw = load_crosswalk(paths)
    norm_plat = normalize_gf_platform(ss_platform)
    mappings = [
        m
        for m in cw["mappings"]
        if not (str(m.get("ss_id")) == str(ss_id) and normalize_gf_platform(m.get("ss_platform")) == norm_plat)
        and str(m.get("gamefaqs_key")) != str(gamefaqs_key)
    ]
    entry = {
        "ss_id": str(ss_id),
        "ss_platform": norm_plat,
        "ss_title": ss_title,
        "gamefaqs_id": str(gamefaqs_id) if gamefaqs_id else None,
        "gamefaqs_key": str(gamefaqs_key),
        "gamefaqs_title": gamefaqs_title,
        "gamefaqs_platform": normalize_gf_platform(gamefaqs_platform),
        "confidence": float(confidence),
        "method": method,
        "bound_at": utc_now_iso(),
    }
    mappings.append(entry)
    cw["mappings"] = mappings
    save_crosswalk(paths, cw)
    return entry


def remove_mapping(
    paths: ServerPaths,
    *,
    ss_id: Optional[str] = None,
    ss_platform: Optional[str] = None,
    gamefaqs_key: Optional[str] = None,
) -> int:
    cw = load_crosswalk(paths)
    before = len(cw["mappings"])
    filtered: List[Dict[str, Any]] = []
    for m in cw["mappings"]:
        hit_ss = (
            ss_id is not None
            and str(m.get("ss_id")) == str(ss_id)
            and (ss_platform is None or normalize_gf_platform(m.get("ss_platform")) == normalize_gf_platform(ss_platform))
        )
        hit_gf = gamefaqs_key is not None and str(m.get("gamefaqs_key")) == str(gamefaqs_key)
        if hit_ss or hit_gf:
            continue
        filtered.append(m)
    cw["mappings"] = filtered
    removed = before - len(filtered)
    if removed > 0:
        save_crosswalk(paths, cw)
    return removed


def _resolve_gf_file(paths: ServerPaths, key_or_filename: str) -> Optional[Path]:
    token = Path(str(key_or_filename or "").strip()).name
    if not token:
        return None
    direct = paths.gamefaqs_dir / (token if token.endswith(".json") else f"{token}.json")
    if direct.exists() and direct.is_file():
        return direct
    stem_target = token[:-5] if token.endswith(".json") else token
    for fp in paths.gamefaqs_dir.glob("*.json"):
        if fp.stem == stem_target:
            return fp
    # 也按 gamefaqs_id 前缀兜底匹配 `<plat>_<gf_id>_*.json`
    if stem_target.isdigit():
        for fp in paths.gamefaqs_dir.glob(f"*_{stem_target}_*.json"):
            return fp
    return None


def get_gamefaqs_cover_path(paths: ServerPaths, filename: str) -> Optional[Path]:
    safe = Path(str(filename or "").strip()).name
    if not safe:
        return None
    for base in (paths.gamefaqs_dir / "covers", paths.gamefaqs_dir):
        candidate = (base / safe).resolve()
        try:
            candidate.relative_to(paths.gamefaqs_dir.resolve())
        except ValueError:
            continue
        if candidate.exists() and candidate.is_file() and candidate.stat().st_size > 0:
            return candidate
    return None


def _guess_image_ext(filename: str, content_type: str = "") -> str:
    ext = Path(filename or "").suffix.lower()
    if ext in {".jpg", ".jpeg", ".png", ".webp", ".gif"}:
        return ".jpg" if ext == ".jpeg" else ext
    ct = (content_type or "").lower()
    if "png" in ct:
        return ".png"
    if "webp" in ct:
        return ".webp"
    return ".jpg"


def _norm_compare_title(text: str) -> str:
    s = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", str(text or "").lower())
    s = s.replace("&", " and ")
    s = re.sub(r"^(?:the|a|an)\s+", "", s.strip())
    return re.sub(r"[^a-z0-9\u4e00-\u9fff\u3040-\u30ff]+", "", s)


def _try_auto_bind_imported_gf(
    paths: ServerPaths,
    db: Any,
    *,
    gf_key: str,
    gf_plat: str,
    payload: Dict[str, Any],
) -> Dict[str, Any]:
    if db is None:
        return {"auto_bound": False}
    game_obj = payload.get("game") or {}
    summary = game_obj.get("summary") if isinstance(game_obj.get("summary"), dict) else {}
    gf_titles: List[str] = [str(game_obj.get("title") or "")]
    aka = summary.get("also_known_as")
    if isinstance(aka, dict):
        for v in aka.values():
            if isinstance(v, list):
                gf_titles.extend(str(x) for x in v if x)
            elif v:
                gf_titles.append(str(v))
    for rel in game_obj.get("release_data") or []:
        if isinstance(rel, dict) and rel.get("title"):
            gf_titles.append(str(rel["title"]))
    gf_norms = {_norm_compare_title(t) for t in gf_titles if _norm_compare_title(t)}
    if not gf_norms:
        return {"auto_bound": False}

    with db._lock, db._connect() as conn:
        rows = conn.execute(
            "SELECT work_key, platform_id, ss_game_id, gamefaqs_key, title_en, title_jp, title_zh "
            "FROM works WHERE ss_game_id != '' AND (gamefaqs_key = '' OR gamefaqs_key IS NULL OR gamefaqs_key = ?)",
            (gf_key,),
        ).fetchall()

    matched_works: List[Any] = []
    for row in rows:
        if not platforms_compatible(row["platform_id"], gf_plat):
            continue
        cand_norms = {
            _norm_compare_title(row["title_en"]),
            _norm_compare_title(row["title_jp"]),
            _norm_compare_title(row["title_zh"]),
        } - {""}
        if cand_norms & gf_norms:
            matched_works.append(row)

    if len(matched_works) == 1:
        hit = matched_works[0]
        bind_gamefaqs_to_work(paths, db, work_key=hit["work_key"], gf_key=gf_key)
        return {
            "auto_bound": True,
            "work_key": hit["work_key"],
            "platform": hit["platform_id"],
            "ss_id": hit["ss_game_id"],
        }
    return {"auto_bound": False}


def _pick_non_cf_cover_url(game_obj: Dict[str, Any], header_obj: Optional[Dict[str, Any]] = None) -> str:
    """优先提取非 Cloudflare 图床封面链接（Libretro CDN / LaunchBox），避开 gamefaqs.gamespot.com 直链。"""
    covers = game_obj.get("covers") if isinstance(game_obj.get("covers"), dict) else {}
    candidates = [
        covers.get("jp"),
        covers.get("us"),
        covers.get("eu"),
        game_obj.get("cover_url"),
        game_obj.get("cover_thumb_url"),
        (header_obj or {}).get("box_art_url"),
    ]
    for c in candidates:
        s = str(c or "").strip()
        if s.startswith("http") and "gamefaqs.gamespot.com" not in s.lower():
            return s
    return ""


_NON_PLATFORM_SLUGS = {
    "boards", "wiki", "deals", "trivia", "critic", "reviews", "guides", "cheats",
    "saves", "answers", "media", "images", "boxes", "videos", "data", "credit",
    "stats", "prices", "search", "games", "user", "features", "contribute",
    "help", "about", "community", "top", "poll", "news", "mygames",
}
_PRE_ONLINE_CONSOLES = {
    "famicom", "fds", "sfc", "n64", "gb", "gbc", "gba", "megadrive",
    "mastersystem", "gamegear", "saturn", "pcengine", "pcenginecd", "neogeo", "arcade",
}


def _infer_release_row_platform(rel: Dict[str, Any], default_plat: str = "", default_canon: str = "") -> Tuple[str, str]:
    """推断一条 GameFAQs release_data 记录所属平台 -> (canon_platform_id, display_label)。"""
    dist = str(rel.get("distribution") or "").strip()
    title = str(rel.get("title") or "").strip()
    pid = str(rel.get("product_id") or "").strip()
    pub = str(rel.get("publisher") or "").strip()

    if dist:
        dl = dist.lower()
        if "virtual console wii u" in dl or "wii u" in dl:
            return "wiiu", "Wii U"
        if "virtual console" in dl and "3ds" in dl:
            return "n3ds", "3DS"
        if "virtual console" in dl or "wii" in dl:
            return "wii", "Wii (Virtual Console)"
        if "switch" in dl:
            return "switch", "Switch"
        if dl == "online" and default_canon in _PRE_ONLINE_CONSOLES:
            return "mobile", "Mobile"

    title_l = title.lower()
    if "(msx2)" in title_l or "(msx)" in title_l:
        return "msx", "MSX"
    if "(arcade)" in title_l or pub.lower() in {"williams", "romstar"}:
        return "arcade", "Arcade"
    if "mobile" in title_l or re.match(r"^(?:jp|com)\.[a-z0-9_.]+$", pid.lower()) or (pid.isdigit() and len(pid) >= 9):
        return "mobile", "Mobile"
    if any(k in title_l for k in ("(c64)", "(commodore 64)")):
        return "c64", "C64"

    pid_u = pid.upper()
    prefix_map = [
        ("CGB-", "gbc", "GBC"),
        ("DMG-", "gb", "GB"),
        ("AGB-", "gba", "GBA"),
        ("SNS-", "sfc", "SNES"),
        ("SNSP-", "sfc", "SNES"),
        ("SHVC-", "sfc", "SNES"),
        ("NUS-", "n64", "N64"),
        ("NTR-", "nds", "NDS"),
        ("CTR-", "n3ds", "3DS"),
        ("DOL-", "gc", "GameCube"),
        ("RVL-", "wii", "Wii"),
        ("NES-", "famicom", "NES"),
        ("HVC-", "famicom", "NES"),
        ("CAP-", "famicom", "NES"),
        ("FCD-", "fds", "FDS"),
        ("SLUS-", "psx", "PS1"),
        ("SCUS-", "psx", "PS1"),
        ("SLPS-", "psx", "PS1"),
        ("SLES-", "psx", "PS1"),
    ]
    for pref, canon, disp in prefix_map:
        if pid_u.startswith(pref):
            return canon, disp

    explicit = str(rel.get("platform") or "").strip()
    if explicit and explicit != default_plat:
        return normalize_gf_platform(explicit), explicit
    return "", ""


def normalize_gamefaqs_payload_releases(payload: Dict[str, Any]) -> Dict[str, Any]:
    """保留全量 release_data 并为每条标注对应平台，同时提取 other_platforms 列表。"""
    if not isinstance(payload, dict):
        return payload
    game_obj = payload.get("game")
    if not isinstance(game_obj, dict):
        return payload

    cur_raw = str(game_obj.get("platform") or "").strip()
    cur_canon = _extract_gf_platform_from_data(payload)

    other_map: Dict[str, str] = {}

    def _add_other(label: str) -> None:
        lbl = str(label or "").strip()
        if not lbl or lbl.lower() in _NON_PLATFORM_SLUGS:
            return
        canon = normalize_gf_platform(lbl)
        if canon in _NON_PLATFORM_SLUGS or canon == cur_canon or platforms_compatible(canon, cur_canon):
            return
        key = canon or lbl.lower()
        if key not in other_map:
            other_map[key] = lbl

    for p in game_obj.get("other_platforms") or []:
        _add_other(str(p))

    credits_obj = game_obj.get("game_credits")
    if isinstance(credits_obj, dict):
        for plat_lbl in credits_obj.keys():
            _add_other(str(plat_lbl))

    raw_releases = game_obj.get("release_data") or []
    enriched_releases: List[Dict[str, Any]] = []
    if isinstance(raw_releases, list):
        for rel in raw_releases:
            if not isinstance(rel, dict):
                continue
            inferred_canon, inferred_lbl = _infer_release_row_platform(rel, default_plat=cur_raw, default_canon=cur_canon)
            row = dict(rel)
            if inferred_canon and cur_canon and not platforms_compatible(inferred_canon, cur_canon):
                _add_other(inferred_lbl or inferred_canon.upper())
                row["platform"] = str(inferred_lbl or rel.get("platform") or inferred_canon.upper()).strip()
                row["canon_platform"] = inferred_canon
            else:
                row["platform"] = str(rel.get("platform") or inferred_lbl or cur_raw).strip()
                row["canon_platform"] = inferred_canon or cur_canon or normalize_gf_platform(row["platform"])
            enriched_releases.append(row)

    out = dict(payload)
    out_game = dict(game_obj)
    out_game["release_data"] = enriched_releases
    out_game["other_platforms"] = sorted(other_map.values(), key=lambda x: x.lower())
    out["game"] = out_game
    return out


def import_gamefaqs_json(paths: ServerPaths, payload: Dict[str, Any], *, db: Any = None) -> Dict[str, Any]:
    """导入并校验 GameFAQs 导出 JSON，同 gamefaqs_id 自动覆盖升级并尝试自动匹配绑定。"""
    if not isinstance(payload, dict):
        raise ValueError("GameFAQs JSON 必须是对象")
    payload = normalize_gamefaqs_payload_releases(payload)
    game_obj = payload.get("game")
    if not isinstance(game_obj, dict) or not str(game_obj.get("title") or "").strip():
        raise ValueError("缺少 game.title 字段，无法识别为有效的 GameFAQs 导出 JSON")

    paths.gamefaqs_dir.mkdir(parents=True, exist_ok=True)
    gf_id = extract_gamefaqs_id(payload)
    gf_plat = _extract_gf_platform_from_data(payload)
    title = str(game_obj.get("title") or "").strip()

    target_path: Optional[Path] = None
    if gf_id:
        for existing in paths.gamefaqs_dir.glob(f"*_{gf_id}_*.json"):
            target_path = existing
            break
    if target_path is None:
        slug = _safe_slug(title)
        fname = f"{gf_plat}_{gf_id}_{slug}.json" if gf_id else f"{gf_plat}_{slug}.json"
        target_path = paths.gamefaqs_dir / fname

    atomic_write_json(target_path, payload)
    key = target_path.stem

    # 仅保留免 Cloudflare 外链 URL（Libretro/LaunchBox 等；不主动下载图片到本地硬盘）
    remote_cover = _pick_non_cf_cover_url(game_obj, payload.get("header") if isinstance(payload.get("header"), dict) else None)
    cover_file = None
    existing_cov = _find_cover_for_key(paths, key, gf_id)
    if existing_cov:
        cover_file = existing_cov.name

    match_info = _try_auto_bind_imported_gf(paths, db, gf_key=key, gf_plat=gf_plat, payload=payload)
    stats = game_obj.get("community_stats") or {}
    item_summary = {
        "key": key,
        "filename": target_path.name,
        "gamefaqs_id": gf_id,
        "platform": gf_plat,
        "title": title,
        "rating": (stats.get("rating") or {}).get("score"),
        "cover_file": cover_file,
        "cover_url": f"/gamefaqs-cover/{cover_file}" if cover_file else (remote_cover or None),
    }
    return {
        "ok": True,
        **item_summary,
        "item": item_summary,
        "match": match_info,
    }


def _find_cover_for_key(paths: ServerPaths, gf_key: str, gf_id: Optional[str] = None) -> Optional[Path]:
    for ext in (".jpg", ".jpeg", ".png", ".webp"):
        for candidate in (paths.gamefaqs_dir / "covers" / f"{gf_key}{ext}", paths.gamefaqs_dir / f"{gf_key}{ext}"):
            if candidate.exists() and candidate.is_file() and candidate.stat().st_size > 0:
                return candidate
    if gf_id:
        for base in (paths.gamefaqs_dir / "covers", paths.gamefaqs_dir):
            if base.exists():
                for p in base.glob(f"*_{gf_id}_*"):
                    if p.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"} and p.stat().st_size > 0:
                        return p
    return None


def save_gamefaqs_cover(
    paths: ServerPaths,
    *,
    filename: str = "",
    gf_key: str = "",
    content: bytes,
) -> Dict[str, Any]:
    if not content:
        raise ValueError("封面文件内容为空")
    covers_dir = paths.gamefaqs_dir / "covers"
    covers_dir.mkdir(parents=True, exist_ok=True)
    ext = _guess_image_ext(filename)
    stem = _safe_slug(gf_key, max_len=96) if gf_key else _safe_slug(Path(filename).stem, max_len=96)
    out_name = f"{stem}{ext}"
    dst = covers_dir / out_name
    dst.write_bytes(content)
    return {
        "ok": True,
        "filename": out_name,
        "url": f"/gamefaqs-cover/{out_name}",
        "size": dst.stat().st_size,
    }


LATEST_GF_SCRIPT_VERSION = "0.1.6"


def _parse_semver_tuple(ver: Any) -> Tuple[int, ...]:
    s = str(ver or "").strip().lstrip("vV")
    if not s:
        return ()
    parts: List[int] = []
    for tok in re.split(r"[.\-_]", s):
        m = re.match(r"^(\d+)", tok)
        if not m:
            break
        parts.append(int(m.group(1)))
    return tuple(parts)


def _extract_gf_script_version(data: Dict[str, Any]) -> str:
    hdr = data.get("header") if isinstance(data.get("header"), dict) else {}
    return str(hdr.get("script_version") or hdr.get("version") or data.get("script_version") or "").strip()


def _is_gf_version_outdated(ver_str: str) -> bool:
    if not ver_str:
        return True
    if ver_str == "9.0":
        return False
    cur = _parse_semver_tuple(ver_str)
    latest = _parse_semver_tuple(LATEST_GF_SCRIPT_VERSION)
    if not cur or not latest:
        return True
    max_len = max(len(cur), len(latest))
    cur_p = cur + (0,) * (max_len - len(cur))
    lat_p = latest + (0,) * (max_len - len(latest))
    return cur_p < lat_p


def list_gamefaqs_entries(
    paths: ServerPaths,
    *,
    platform_filter: str = "",
    status_filter: str = "",
) -> List[Dict[str, Any]]:
    if not paths.gamefaqs_dir.exists():
        return []
    cw = load_crosswalk(paths)
    by_gf_key: Dict[str, Dict[str, Any]] = {}
    by_gf_id: Dict[str, Dict[str, Any]] = {}
    for m in cw.get("mappings") or []:
        if m.get("gamefaqs_key"):
            by_gf_key[str(m["gamefaqs_key"])] = m
        if m.get("gamefaqs_id"):
            by_gf_id[str(m["gamefaqs_id"])] = m

    plat_norm = normalize_gf_platform(platform_filter) if platform_filter else ""
    items: List[Dict[str, Any]] = []
    for fp in sorted(paths.gamefaqs_dir.glob("*.json")):
        data = read_json(fp, None)
        if not isinstance(data, dict):
            continue
        game = data.get("game") or {}
        gf_id = extract_gamefaqs_id(data)
        gf_plat = _extract_gf_platform_from_data(data, fp.name)
        if plat_norm and plat_norm != "unknown" and not platforms_compatible(plat_norm, gf_plat):
            continue
        key = fp.stem
        mapping = by_gf_key.get(key) or (by_gf_id.get(gf_id) if gf_id else None)
        is_bound = mapping is not None
        if status_filter == "bound" and not is_bound:
            continue
        if status_filter == "unbound" and is_bound:
            continue

        stats = game.get("community_stats") or {}
        cov = _find_cover_for_key(paths, key, gf_id)
        remote_cov = _pick_non_cf_cover_url(game, data.get("header") if isinstance(data.get("header"), dict) else None)
        also_playing = game.get("also_playing") or stats.get("also_playing") or []
        hdr = data.get("header") if isinstance(data.get("header"), dict) else {}
        ver_str = _extract_gf_script_version(data)
        items.append({
            "key": key,
            "filename": fp.name,
            "gamefaqs_id": gf_id,
            "platform": gf_plat,
            "platform_label": str(game.get("platform") or gf_plat),
            "title": str(game.get("title") or key),
            "release_date": str(game.get("release_date") or ""),
            "rating": (stats.get("rating") or {}).get("score"),
            "difficulty": (stats.get("difficulty") or {}).get("level"),
            "length": (stats.get("length") or {}).get("hours"),
            "also_playing_count": len(also_playing) if isinstance(also_playing, list) else 0,
            "cover_url": f"/gamefaqs-cover/{cov.name}" if cov else (remote_cov or None),
            "bound": is_bound,
            "mapping": mapping,
            "script_version": ver_str,
            "is_outdated": _is_gf_version_outdated(ver_str),
            "scraped_at": str(hdr.get("scraped_at") or "").strip(),
            "game_url": str(hdr.get("game_url") or ""),
        })
    return items


_CJK_RE = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]")


def _clean_search_title(raw: str) -> str:
    s = str(raw or "").strip()
    if not s:
        return ""
    s = re.sub(r"^Z+\s*\([^)]*\)\s*:?\s*", "", s, flags=re.IGNORECASE).strip()
    if re.match(r"^\[bios\]", s, flags=re.IGNORECASE):
        return ""
    s = re.sub(r"\s+:\s+", ": ", s).strip()
    return s


def list_pending_works_for_gamefaqs(
    paths: ServerPaths,
    db: Any,
    *,
    platform_filter: str = "",
    include_outdated: bool = True,
    limit: int = 300,
) -> Dict[str, Any]:
    """返回本地已刮削 SS 但尚未绑定/或旧版待升级 GameFAQs 的作品队列（优先英文查询名，供油猴脚本直连拉取/自动绑定）。"""
    if db is None:
        return {"ok": True, "total_local_games": 0, "missing_count": 0, "outdated_count": 0, "items": []}

    with db._lock, db._connect() as conn:
        if platform_filter:
            rows = conn.execute(
                "SELECT work_key, platform_id, ss_game_id, gamefaqs_key, gamefaqs_id, title_en, title_jp, title_zh "
                "FROM works WHERE ss_game_id != '' AND platform_id = ? ORDER BY sort_title",
                (platform_filter,),
            ).fetchall()
            rel_rows = conn.execute(
                "SELECT work_key, title_en FROM releases WHERE platform_id = ?",
                (platform_filter,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT work_key, platform_id, ss_game_id, gamefaqs_key, gamefaqs_id, title_en, title_jp, title_zh "
                "FROM works WHERE ss_game_id != '' ORDER BY platform_id, sort_title",
            ).fetchall()
            rel_rows = conn.execute("SELECT work_key, title_en FROM releases").fetchall()

    rom_en_by_work: Dict[str, List[str]] = {}
    for rr in rel_rows:
        wk = str(rr["work_key"] or "")
        ren = str(rr["title_en"] or "").strip()
        if wk and ren:
            rom_en_by_work.setdefault(wk, []).append(ren)

    total_local = len(rows)
    missing_count = 0
    outdated_count = 0
    items: List[Dict[str, Any]] = []

    for r in rows:
        pid = str(r["platform_id"])
        ss_id = str(r["ss_game_id"])
        gf_key = str(r["gamefaqs_key"] or "").strip()
        existing_url = ""
        status = ""

        if not gf_key:
            status = "missing"
            missing_count += 1
        else:
            fp = _resolve_gf_file(paths, gf_key)
            gf_data = read_json(fp, None) if fp else None
            if not isinstance(gf_data, dict):
                status = "missing"
                missing_count += 1
            elif include_outdated:
                ver = _extract_gf_script_version(gf_data)
                if _is_gf_version_outdated(ver):
                    status = "outdated"
                    outdated_count += 1
                    existing_url = str((gf_data.get("header") or {}).get("game_url") or "")

        if not status:
            continue
        if len(items) < max(1, int(limit or 300)):
            wk = str(r["work_key"])
            raw_en = str(r["title_en"] or "").strip()
            raw_jp = str(r["title_jp"] or "").strip()
            raw_zh = str(r["title_zh"] or "").strip()

            cands_raw = [raw_en, *rom_en_by_work.get(wk, []), raw_jp]
            search_titles: List[str] = []
            for cand in cands_raw:
                cleaned = _clean_search_title(cand)
                cleaned = re.sub(r"\s*\([^)]*\)\s*", " ", cleaned).strip()
                cleaned = re.sub(r"\s+", " ", cleaned)
                if not cleaned or _CJK_RE.search(cleaned):
                    continue
                if cleaned not in search_titles:
                    search_titles.append(cleaned)

            primary_en = search_titles[0] if search_titles else _clean_search_title(raw_en)
            items.append({
                "work_key": wk,
                "platform": pid,
                "screenscraper_id": ss_id,
                "title": primary_en or raw_zh or raw_jp or ss_id,
                "title_en": primary_en,
                "title_zh": raw_zh,
                "search_titles": search_titles,
                "gf_platforms": GF_PLATFORM_SLUGS.get(pid, [pid]),
                "status": status,
                "direct_url": existing_url,
                "existing_game_url": existing_url,
                "existing_gamefaqs_key": gf_key,
            })

    return {
        "ok": True,
        "total_local_games": total_local,
        "missing_count": missing_count,
        "outdated_count": outdated_count,
        "items": items,
    }


def delete_gamefaqs_entry(paths: ServerPaths, key_or_filename: str) -> Dict[str, Any]:
    fp = _resolve_gf_file(paths, key_or_filename)
    if not fp:
        raise FileNotFoundError(f"未找到 GameFAQs 条目: {key_or_filename}")
    key = fp.stem
    fp.unlink()
    removed_mappings = remove_mapping(paths, gamefaqs_key=key)
    return {
        "ok": True,
        "deleted": fp.name,
        "key": key,
        "removed_mappings": removed_mappings,
    }


def _extract_gf_scores(gf_data: Dict[str, Any]) -> Tuple[Optional[float], Optional[str], Optional[float]]:
    stats = (gf_data.get("game") or {}).get("community_stats") or {}
    rating = None
    try:
        raw_r = (stats.get("rating") or {}).get("score")
        if raw_r is not None:
            rating = round(float(raw_r), 2)
    except (TypeError, ValueError):
        pass
    difficulty = (stats.get("difficulty") or {}).get("level")
    difficulty_str = str(difficulty) if difficulty else None
    length = None
    try:
        raw_l = (stats.get("length") or {}).get("hours")
        if raw_l is not None:
            length = round(float(raw_l), 1)
    except (TypeError, ValueError):
        pass
    return rating, difficulty_str, length


def bind_gamefaqs_to_work(
    paths: ServerPaths,
    db: Any,
    *,
    work_key: str,
    gf_key: str,
) -> Dict[str, Any]:
    """将指定 GameFAQs 条目手动绑定到目标作品，并更新 crosswalk、metadata.json 与 DB。"""
    fp = _resolve_gf_file(paths, gf_key)
    if not fp:
        raise FileNotFoundError(f"未找到 GameFAQs JSON: {gf_key}")
    gf_data = read_json(fp, None)
    if not isinstance(gf_data, dict):
        raise ValueError(f"无法读取 GameFAQs JSON: {fp.name}")

    work = db.get_work(work_key) if db else None
    if not work:
        raise FileNotFoundError(f"未找到作品: {work_key}")

    ss_platform = str(work.get("platform_id") or "")
    ss_id = str(work.get("ss_game_id") or "").strip()
    if not ss_id:
        raise ValueError("该作品尚未关联 ScreenScraper ID，请先刮削或手动绑定 SSID")

    gf_id = extract_gamefaqs_id(gf_data)
    gf_plat = _extract_gf_platform_from_data(gf_data, fp.name)
    gf_title = str((gf_data.get("game") or {}).get("title") or fp.stem)
    ss_title = str(work.get("title_en") or work.get("title_zh") or work.get("title_jp") or work_key)

    mapping = upsert_mapping(
        paths,
        ss_id=ss_id,
        ss_platform=ss_platform,
        ss_title=ss_title,
        gamefaqs_id=gf_id,
        gamefaqs_key=fp.stem,
        gamefaqs_title=gf_title,
        gamefaqs_platform=gf_plat,
        method="manual",
        confidence=1.0,
    )

    meta_dir = paths.media_dir / ss_platform / ss_id
    meta_dir.mkdir(parents=True, exist_ok=True)
    meta_path = meta_dir / "metadata.json"
    meta = read_json(meta_path, None)
    if not isinstance(meta, dict):
        meta = {
            "ss_game_id": ss_id,
            "platform_id": ss_platform,
            "titles": {},
            "descriptions": {},
            "regions_available": [],
            "media_inventory": [],
        }
    meta["gamefaqs_key"] = fp.stem
    if gf_id:
        meta["gamefaqs_id"] = gf_id
    atomic_write_json(meta_path, meta)

    gf_rating, gf_diff, gf_len = _extract_gf_scores(gf_data)
    if db is not None:
        with db._lock, db._connect() as conn:
            conn.execute(
                """
                UPDATE works
                SET gamefaqs_key = ?,
                    gamefaqs_id = ?,
                    rating_gf = ?,
                    updated_at = ?
                WHERE work_key = ?
                """,
                (fp.stem, str(gf_id or ""), gf_rating, utc_now_iso(), work_key),
            )
            conn.commit()

    return {
        "ok": True,
        "work_key": work_key,
        "mapping": mapping,
        "gf_rating": gf_rating,
        "gf_difficulty": gf_diff,
        "gf_length": gf_len,
    }


def unbind_gamefaqs_from_work(paths: ServerPaths, db: Any, *, work_key: str) -> Dict[str, Any]:
    work = db.get_work(work_key) if db else None
    if not work:
        raise FileNotFoundError(f"未找到作品: {work_key}")
    ss_platform = str(work.get("platform_id") or "")
    ss_id = str(work.get("ss_game_id") or "").strip()
    old_key = str(work.get("gamefaqs_key") or "").strip()

    removed = remove_mapping(
        paths,
        ss_id=ss_id or None,
        ss_platform=ss_platform or None,
        gamefaqs_key=old_key or None,
    )
    if ss_id and ss_platform:
        meta_path = paths.media_dir / ss_platform / ss_id / "metadata.json"
        meta = read_json(meta_path, None)
        if isinstance(meta, dict):
            meta.pop("gamefaqs_key", None)
            meta.pop("gamefaqs_id", None)
            atomic_write_json(meta_path, meta)

    if db is not None:
        with db._lock, db._connect() as conn:
            conn.execute(
                """
                UPDATE works
                SET gamefaqs_key = '',
                    gamefaqs_id = '',
                    rating_gf = NULL,
                    updated_at = ?
                WHERE work_key = ?
                """,
                (utc_now_iso(), work_key),
            )
            conn.commit()

    return {"ok": True, "work_key": work_key, "removed_mappings": removed}


def _also_playing_cache_filename(item: Dict[str, Any]) -> str:
    url = str(item.get("url") or "")
    m = re.search(r"/([^/]+)/(\d+)(?:-([^/?#]+))?", url)
    if m:
        plat = normalize_gf_platform(m.group(1))
        gid = m.group(2)
        slug = _safe_slug(m.group(3) or item.get("title") or gid, max_len=40)
        return f"{plat}_{gid}_{slug}.jpg"
    return f"ap_{_safe_slug(item.get('title') or 'game', max_len=56)}.jpg"


def get_also_playing_cover_path(paths: ServerPaths, filename: str) -> Optional[Path]:
    safe = Path(str(filename or "").strip()).name
    if not safe:
        return None
    p = (paths.also_playing_covers_dir / safe).resolve()
    try:
        p.relative_to(paths.also_playing_covers_dir.resolve())
    except ValueError:
        return None
    if p.exists() and p.is_file() and p.stat().st_size > 0:
        return p
    return None


def _ap_strip_accents(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", str(text or ""))
    return "".join(ch for ch in nfkd if not unicodedata.combining(ch))


def _ap_norm_title(text: str) -> str:
    s = _ap_strip_accents(text).lower()
    s = re.sub(r"\(.*?\)|\[.*?\]", " ", s)
    for rom, num in [("viii", "8"), ("vii", "7"), ("vi", "6"), ("ix", "9"), ("iv", "4"), ("iii", "3"), ("ii", "2"), ("x", "10")]:
        s = re.sub(rf"\b{rom}\b", num, s)
    s = s.replace("&", " and ")
    s = re.sub(r"^(?:the|a|an)\s+", "", s.strip())
    s = re.sub(r",\s*(?:the|a|an)$", "", s.strip())
    return re.sub(r"[^a-z0-9\u4e00-\u9fff\u3040-\u30ff]+", "", s).strip()


def _ap_build_title_variants(raw_title: str) -> List[str]:
    base = str(raw_title or "").strip()
    if not base:
        return []
    stripped = re.sub(r"\s*\([^)]*\)\s*$", "", base).strip()
    inputs = [stripped, base] if stripped and stripped != base else [base]
    variants: List[str] = []
    seen = set()

    def push(v: str) -> None:
        v = v.strip()
        if v and v not in seen:
            seen.add(v)
            variants.append(v)

    for item in inputs:
        ascii_t = _ap_strip_accents(item)
        cands = [item, ascii_t] if ascii_t != item else [item]
        for cand in cands:
            hyphen = re.sub(r"\s*:\s*", " - ", cand).strip()
            if hyphen.startswith("The "):
                parts = hyphen.split(" - ")
                push(" - ".join([parts[0][4:].strip() + ", The", *parts[1:]]))
            elif hyphen.startswith("A "):
                parts = hyphen.split(" - ")
                push(" - ".join([parts[0][2:].strip() + ", A", *parts[1:]]))
            m_inv = re.match(r"^(.*?),\s*(The|A|An)(\s+-\s+.*)?$", hyphen, re.I)
            if m_inv:
                push(f"{m_inv.group(2)} {m_inv.group(1)}{m_inv.group(3) or ''}".strip())
            push(hyphen)
            if hyphen != cand:
                push(cand)
            camel_split = re.sub(r"([a-z])([A-Z])", r"\1 \2", hyphen)
            if camel_split != hyphen:
                push(camel_split)
    return variants


def _ap_build_libretro_candidates(plat_code: str, titles: List[str], region: str = "jp", limit: int = 18) -> List[str]:
    spec = AP_LIBRETRO_SPECS.get(str(plat_code or "").upper().strip())
    if not spec:
        return []
    repos = spec.get("repos") or []
    reg = str(region or "jp").lower()
    if reg == "jp":
        tags = ["(Japan)", "(Japan, USA) (En,Ja)", "(Japan, USA)", "(World) (Ja)", "(World)", ""]
    elif reg == "eu":
        tags = ["(Europe)", "(USA, Europe)", "(World)", ""]
    else:
        tags = ["(USA)", "(USA, Europe)", "(Japan, USA)", "(World)", ""]

    urls: List[str] = []
    seen = set()
    for raw in titles:
        for v in _ap_build_title_variants(raw):
            clean = re.sub(r'[/\\:*?"<>|]', "_", v.replace("&", "_"))
            clean = re.sub(r"\s+", " ", clean).strip()
            for repo in repos:
                for tag in tags:
                    name_part = f"{clean} {tag}" if tag else clean
                    fn = urllib.parse.quote(f"{name_part}.png", safe="")
                    u = f"https://cdn.jsdelivr.net/gh/libretro-thumbnails/{repo}@master/Named_Boxarts/{fn}"
                    if u not in seen:
                        seen.add(u)
                        urls.append(u)
                        if len(urls) >= limit:
                            return urls
    return urls


def _ap_check_url_exists(url: str, timeout: float = 3.5) -> bool:
    if not url or not str(url).startswith(("http://", "https://")):
        return False
    headers = {"User-Agent": "Mozilla/5.0 RetroGameLib/1.0"}
    try:
        r = requests.head(url, headers=headers, timeout=timeout, allow_redirects=True)
        if r.status_code == 405:
            r = requests.get(url, headers={**headers, "Range": "bytes=0-0"}, timeout=timeout, allow_redirects=True, stream=True)
            r.close()
        if 200 <= r.status_code < 300:
            ct = (r.headers.get("Content-Type") or "").lower()
            if "text/html" in ct:
                return False
            return True
    except Exception:
        pass
    return False


def _ap_verify_first_valid_url(urls: List[str], batch_size: int = 4) -> Optional[str]:
    if not urls:
        return None
    for idx in range(0, len(urls), batch_size):
        chunk = urls[idx : idx + batch_size]
        with ThreadPoolExecutor(max_workers=len(chunk)) as pool:
            flags = list(pool.map(_ap_check_url_exists, chunk))
        for u, ok in zip(chunk, flags):
            if ok:
                return u
    return None


def _ap_search_local_media(paths: ServerPaths, plat_code: str, target_norm: str) -> Optional[Dict[str, Any]]:
    spec = AP_LIBRETRO_SPECS.get(str(plat_code or "").upper().strip())
    local_dir = spec["local_dir"] if spec else normalize_gf_platform(plat_code)
    plat_dir = paths.media_dir / local_dir
    if not plat_dir.exists() or not target_norm:
        return None
    for gdir in plat_dir.iterdir():
        if not gdir.is_dir():
            continue
        meta = read_json(gdir / "metadata.json", None)
        if not isinstance(meta, dict):
            continue
        titles_map = dict(meta.get("titles") or {}) if isinstance(meta.get("titles"), dict) else {}
        if meta.get("title_jp") and "jp" not in titles_map:
            titles_map["jp"] = str(meta["title_jp"])
        if meta.get("title_en") and "us" not in titles_map:
            titles_map["us"] = str(meta["title_en"])
        cands = [
            meta.get("title"),
            meta.get("title_en"),
            meta.get("title_jp"),
            meta.get("title_zh"),
            *titles_map.values(),
        ]
        if not any(_ap_norm_title(t) == target_norm for t in cands if t):
            continue
        inv = meta.get("media_inventory") or []
        local_covers: Dict[str, str] = {}
        for reg in ("jp", "us", "eu", "wor"):
            for mtype in ("box2dfront", "box3d", "screenshot"):
                hit = next(
                    (it for it in inv if it.get("type") == mtype and it.get("region") == reg and it.get("filename") and (gdir / it["filename"]).exists()),
                    None,
                )
                if hit:
                    local_covers[reg] = f"/media/{local_dir}/{gdir.name}/{hit['filename']}"
                    break
                found_file = next(
                    (gdir / f"{mtype}_{reg}.{ext}" for ext in ("png", "jpg", "webp") if (gdir / f"{mtype}_{reg}.{ext}").exists() and (gdir / f"{mtype}_{reg}.{ext}").stat().st_size > 0),
                    None,
                )
                if found_file:
                    local_covers[reg] = f"/media/{local_dir}/{gdir.name}/{found_file.name}"
                    break
        if local_covers or titles_map:
            return {"titles": titles_map, "local_covers": local_covers}
    return None


def _ap_pick_best_ss_jeu(jeux: List[Dict[str, Any]], title: str) -> Optional[Dict[str, Any]]:
    """按标题相似度挑选最匹配的 ScreenScraper 候选游戏，跳过明显 hack/bootleg 错配并提取 box-2D 封面。"""
    t_norm = _ap_norm_title(title)
    if not jeux or not t_norm:
        return None
    title_l = str(title or "").lower()
    noise_re = re.compile(r"\b(?:hack|homebrew|proto|beta|demo|bootleg|pirate|translation)\b", re.IGNORECASE)
    title_has_noise = bool(noise_re.search(title_l))

    best_item: Optional[Dict[str, Any]] = None
    best_score = -1
    for jeu in jeux:
        if not isinstance(jeu, dict):
            continue
        noms = jeu.get("noms") or []
        nom_texts = [str(n.get("text") or "") for n in noms if isinstance(n, dict) and n.get("text")]
        if jeu.get("nom"):
            nom_texts.append(str(jeu["nom"]))

        item_score = -1
        for nt in nom_texts:
            nn = _ap_norm_title(nt)
            if not nn:
                continue
            if nn == t_norm:
                item_score = max(item_score, 120)
            elif nn in t_norm or t_norm in nn:
                diff = abs(len(nn) - len(t_norm))
                item_score = max(item_score, 75 - min(55, diff))
        if item_score > 0 and not title_has_noise:
            if noise_re.search(" ".join(nom_texts)):
                item_score -= 55
        if item_score > best_score:
            best_score = item_score
            best_item = jeu

    if not best_item or best_score < 60:
        return None

    title_map: Dict[str, str] = {}
    for nom in best_item.get("noms") or []:
        if isinstance(nom, dict) and nom.get("region") and nom.get("text"):
            reg = str(nom["region"]).lower().strip()
            title_map[reg] = str(nom["text"]).strip()

    ss_medias: Dict[str, Dict[str, str]] = {}
    for m in best_item.get("medias") or []:
        if not isinstance(m, dict) or m.get("type") != "box-2D" or not m.get("url"):
            continue
        reg = str(m.get("region") or "wor").lower().strip()
        if reg not in ss_medias:
            ss_medias[reg] = {
                "url": str(m["url"]),
                "format": str(m.get("format") or "png").lower(),
            }

    return {
        "ss_id": str(best_item.get("id") or ""),
        "titles": title_map,
        "ss_medias": ss_medias,
    }


def _ap_cache_ss_cover_locally(paths: ServerPaths, cache_key: str, region: str, ss_media: Optional[Dict[str, Any]]) -> Optional[str]:
    """将 SS 提供的 box-2D 下载到本地 also_playing_covers/，避免 JSON 暴露带凭据 URL。"""
    if not ss_media or not ss_media.get("url"):
        return None
    ext = str(ss_media.get("format") or "png").lower()
    if ext not in ("png", "jpg", "jpeg", "webp"):
        ext = "png"
    safe_key = re.sub(r"[^a-zA-Z0-9_-]+", "_", cache_key)[:80] or "ap"
    paths.also_playing_covers_dir.mkdir(parents=True, exist_ok=True)
    for try_ext in ("png", "jpg", "jpeg", "webp"):
        existing = paths.also_playing_covers_dir / f"{safe_key}_{region}.{try_ext}"
        if existing.exists() and existing.stat().st_size > 256:
            return f"/also-playing-covers/{existing.name}"
    try:
        resp = requests.get(str(ss_media["url"]), headers={"User-Agent": "Mozilla/5.0 RetroGameLib/1.0"}, timeout=12)
        if resp.status_code == 200 and len(resp.content) > 256:
            ct = (resp.headers.get("Content-Type") or "").lower()
            is_img = "image" in ct or resp.content[:4] in (b"\x89PNG", b"\xff\xd8\xff", b"RIFF")
            if is_img:
                if resp.content[:3] == b"\xff\xd8\xff":
                    ext = "jpg"
                elif resp.content[:4] == b"\x89PNG":
                    ext = "png"
                elif resp.content[:4] == b"RIFF":
                    ext = "webp"
                dest = paths.also_playing_covers_dir / f"{safe_key}_{region}.{ext}"
                dest.write_bytes(resp.content)
                return f"/also-playing-covers/{dest.name}"
    except Exception:
        pass
    return None


def resolve_also_playing_covers(
    paths: ServerPaths,
    *,
    gf_key: Optional[str] = None,
    items: Optional[List[Dict[str, Any]]] = None,
    download_remote: bool = False,
    persist: bool = True,
    verify_cdn: bool = True,
    force: bool = False,
    db: Any = None,
    ss_service: Any = None,
) -> Dict[str, Any]:
    """按工作台机制解析 GameFAQs `also_playing` 封面（本地库 -> 本地 GF -> SS 多区译名 + Libretro CDN 外链核验），不主动下载图片。"""
    resolved: List[Dict[str, Any]] = []
    target_gf_file: Optional[Path] = None
    target_gf_data: Optional[Dict[str, Any]] = None
    files_to_scan: List[Path] = []

    if gf_key:
        fp = _resolve_gf_file(paths, gf_key)
        if fp:
            target_gf_file = fp
            files_to_scan.append(fp)
    elif items is None and paths.gamefaqs_dir.exists():
        files_to_scan = sorted(paths.gamefaqs_dir.glob("*.json"))

    target_items: List[Dict[str, Any]] = list(items or [])
    for fp in files_to_scan:
        data = read_json(fp, None)
        if not isinstance(data, dict):
            continue
        if target_gf_file and fp == target_gf_file:
            target_gf_data = data
        game_obj = data.get("game") or {}
        ap_list = game_obj.get("also_playing") or (game_obj.get("community_stats") or {}).get("also_playing") or []
        if isinstance(ap_list, list):
            for entry in ap_list:
                if isinstance(entry, dict):
                    target_items.append(entry)

    # 构建本地已上传或已导入 GameFAQs 封面索引
    local_gf_by_id: Dict[str, Path] = {}
    local_gf_covers_by_norm: Dict[Tuple[str, str], Dict[str, Any]] = {}
    if paths.gamefaqs_dir.exists():
        for fp in paths.gamefaqs_dir.glob("*.json"):
            data = read_json(fp, None)
            if not isinstance(data, dict):
                continue
            gid = extract_gamefaqs_id(data)
            cov = _find_cover_for_key(paths, fp.stem, gid)
            if gid and cov:
                local_gf_by_id[gid] = cov
            g_obj = data.get("game") or {}
            g_title = str(g_obj.get("title") or "")
            g_plat = normalize_gf_platform(str(g_obj.get("platform") or ""))
            if g_title:
                local_gf_covers_by_norm[(g_plat, _ap_norm_title(g_title))] = {
                    "covers": g_obj.get("covers") if isinstance(g_obj.get("covers"), dict) else {},
                    "cover_url": _pick_non_cf_cover_url(g_obj, data.get("header") if isinstance(data.get("header"), dict) else None),
                }

    ss_cache_file = paths.server_dir / "ss_title_cache.json"
    with _AP_SS_CACHE_LOCK:
        ss_cache = read_json(ss_cache_file, {}) or {}
    cache_dirty = False
    ss_rate_limited = False

    def _process_one(item: Dict[str, Any]) -> Tuple[Dict[str, Any], str]:
        nonlocal cache_dirty, ss_rate_limited
        title = str(item.get("title") or "").strip()
        if not title:
            return dict(item), "skip"

        fname = _also_playing_cache_filename(item)
        cache_path = paths.also_playing_covers_dir / fname

        # 1. 本地 also_playing_covers 已存在时直接返回
        if cache_path.exists() and cache_path.stat().st_size > 0 and not force:
            u = f"/also-playing-covers/{fname}"
            return {**item, "local_cover_url": u, "cover_url": u, "source": "cache"}, "cache"

        # 2. 本地已上传的 GameFAQs 封面复用
        url = str(item.get("url") or "")
        m = re.search(r"/(\d+)(?:-|$|\?)", url)
        gid = m.group(1) if m else None
        if gid and gid in local_gf_by_id and not force:
            u = f"/gamefaqs-cover/{local_gf_by_id[gid].name}"
            return {**item, "local_cover_url": u, "cover_url": u, "source": "local_gamefaqs"}, "cache"

        # 3. 检查 JSON 自身是否已携带免 Cloudflare 外部封面链接
        ap_covers = dict(item.get("covers") or {}) if isinstance(item.get("covers"), dict) else {}
        direct_img = ""
        for cand in (
            ap_covers.get("jp"),
            ap_covers.get("us"),
            ap_covers.get("eu"),
            item.get("cover_url"),
            item.get("cover_url_fallback"),
            item.get("image_url"),
        ):
            s = str(cand or "").strip()
            if s.startswith("http") and "gamefaqs.gamespot.com" not in s.lower():
                direct_img = s
                break

        if direct_img and download_remote:
            try:
                paths.also_playing_covers_dir.mkdir(parents=True, exist_ok=True)
                r = requests.get(direct_img, timeout=10, headers={"User-Agent": "Mozilla/5.0 RetroGameLib/1.0"})
                if r.ok and r.content and len(r.content) > 256:
                    cache_path.write_bytes(r.content)
                    u = f"/also-playing-covers/{fname}"
                    return {**item, "local_cover_url": u, "source": "downloaded"}, "downloaded"
            except Exception:
                pass

        if direct_img and not force:
            return {**item, "local_cover_url": direct_img, "cover_url": direct_img, "source": "external_link"}, "external"

        # 4. 本地 ScreenScraper 媒体库 + 本地已导入 GameFAQs 库（零外网请求）
        plat = str(item.get("platform") or "").upper().strip()
        t_norm = _ap_norm_title(title)
        titles_map = {} if force else (dict(item.get("titles") or {}) if isinstance(item.get("titles"), dict) else {})
        local_hit = _ap_search_local_media(paths, plat, t_norm)
        local_covers: Dict[str, str] = {}
        if local_hit:
            titles_map.update({k: v for k, v in (local_hit.get("titles") or {}).items() if v})
            local_covers.update(local_hit.get("local_covers") or {})

        gf_norm_hit = local_gf_covers_by_norm.get((normalize_gf_platform(plat), t_norm))
        if gf_norm_hit:
            for rk in ("jp", "us", "eu"):
                if not local_covers.get(rk) and (gf_norm_hit.get("covers") or {}).get(rk):
                    u = str(gf_norm_hit["covers"][rk])
                    if "gamefaqs.gamespot.com" not in u.lower():
                        local_covers[rk] = u

        # 5. 查询译名缓存 / ScreenScraper 在线补充多区译名与 box-2D 封面兜底来源
        cache_key = f"{plat.lower()}_{t_norm[:48]}"
        cached = ss_cache.get(cache_key)
        ss_medias: Dict[str, Dict[str, str]] = {}
        ss_id = ""
        if not force and isinstance(cached, dict) and int(cached.get("v") or 1) >= 2:
            for rk, rv in (cached.get("titles") or {}).items():
                if rv and rk not in titles_map:
                    titles_map[rk] = rv
            ss_id = str(cached.get("ss_id") or "")
        elif not local_hit and not ss_rate_limited and ss_service is not None and ss_service.is_configured() and verify_cdn:
            spec = AP_LIBRETRO_SPECS.get(plat)
            pid = spec["local_dir"] if spec else normalize_gf_platform(plat)
            try:
                jeux = ss_service.search_by_name(pid, title)
                picked = _ap_pick_best_ss_jeu(jeux, title)
                if not picked and re.search(r"[:\-–]", title):
                    sub_title = re.split(r"[:\-–]", title, maxsplit=1)[1].strip()
                    if len(sub_title) >= 6:
                        jeux2 = ss_service.search_by_name(pid, sub_title)
                        picked = _ap_pick_best_ss_jeu(jeux2, title)
                if picked:
                    for rk, rv in (picked.get("titles") or {}).items():
                        if rv and (force or rk not in titles_map):
                            titles_map[rk] = rv
                    ss_medias = picked.get("ss_medias") or {}
                    ss_id = str(picked.get("ss_id") or "")
                with _AP_SS_CACHE_LOCK:
                    ss_cache[cache_key] = {
                        "v": 2,
                        "titles": {k: v for k, v in titles_map.items() if k in ("jp", "us", "eu", "wor", "ss")},
                        "ss_id": ss_id,
                        "updated_at": utc_now_iso(),
                    }
                    cache_dirty = True
            except Exception as exc:
                if "429" in str(exc) or "quota" in str(exc).lower():
                    ss_rate_limited = True

        def _dedup(lst: List[Any]) -> List[str]:
            out: List[str] = []
            for x in lst:
                xs = str(x or "").strip()
                if xs and xs not in out:
                    out.append(xs)
            return out

        jp_url = local_covers.get("jp")
        us_url = local_covers.get("us")
        eu_url = local_covers.get("eu")

        if verify_cdn:
            if not jp_url:
                jp_titles = _dedup([titles_map.get("jp"), titles_map.get("ss"), titles_map.get("wor"), title])
                jp_url = _ap_verify_first_valid_url(_ap_build_libretro_candidates(plat, jp_titles, "jp"))
            if not jp_url and ss_medias.get("jp"):
                jp_url = _ap_cache_ss_cover_locally(paths, f"{plat}_{ss_id or t_norm[:24]}", "jp", ss_medias["jp"])
            if not us_url:
                us_titles = _dedup([titles_map.get("us"), titles_map.get("wor"), title])
                us_url = _ap_verify_first_valid_url(_ap_build_libretro_candidates(plat, us_titles, "us"))
            if not us_url and (ss_medias.get("us") or ss_medias.get("wor")):
                us_url = _ap_cache_ss_cover_locally(paths, f"{plat}_{ss_id or t_norm[:24]}", "us", ss_medias.get("us") or ss_medias.get("wor"))
            if not eu_url:
                eu_titles = _dedup([titles_map.get("eu"), titles_map.get("wor"), title])
                eu_url = _ap_verify_first_valid_url(_ap_build_libretro_candidates(plat, eu_titles, "eu"))
            if not eu_url and ss_medias.get("eu"):
                eu_url = _ap_cache_ss_cover_locally(paths, f"{plat}_{ss_id or t_norm[:24]}", "eu", ss_medias["eu"])

        primary = jp_url or us_url or eu_url or local_covers.get("wor") or None
        fallback = next((u for u in (us_url, eu_url) if u and u != primary), None)
        cov_reg = "jp" if primary == jp_url and jp_url else ("us" if primary == us_url and us_url else ("eu" if primary == eu_url and eu_url else None))

        is_local = bool(primary and str(primary).startswith("/"))
        updated = {
            **item,
            "covers": {"jp": jp_url, "us": us_url, "eu": eu_url},
            "cover_url": primary,
            "cover_url_fallback": fallback,
            "cover_region": cov_reg,
            "local_cover_url": primary if is_local else None,
            "ss_resolved": True,
            "source": "local_media" if (primary and str(primary).startswith("/media/")) else ("local_ss_cache" if is_local else ("libretro_cdn" if primary else "unresolved")),
        }
        if titles_map:
            updated["titles"] = {k: v for k, v in titles_map.items() if k in ("jp", "us", "eu", "wor") and v}
        elif force:
            updated.pop("titles", None)

        if primary and str(primary).startswith("/"):
            return updated, "cache"
        if primary:
            return updated, "external"
        return updated, "unresolved"

    cached_count = 0
    downloaded_count = 0
    linked_count = 0
    results_with_kind: List[Tuple[Dict[str, Any], str]] = []
    if len(target_items) > 1 and verify_cdn:
        with ThreadPoolExecutor(max_workers=4) as pool:
            results_with_kind = list(pool.map(_process_one, target_items))
    else:
        results_with_kind = [_process_one(it) for it in target_items]

    for upd, kind in results_with_kind:
        if kind == "skip" and not upd.get("title"):
            continue
        resolved.append(upd)
        if kind == "cache":
            cached_count += 1
        elif kind == "downloaded":
            downloaded_count += 1
        elif kind == "external":
            linked_count += 1

    if cache_dirty:
        with _AP_SS_CACHE_LOCK:
            atomic_write_json(ss_cache_file, ss_cache)

    if persist and target_gf_file and isinstance(target_gf_data, dict):
        g_obj = target_gf_data.get("game")
        if isinstance(g_obj, dict):
            g_obj["also_playing"] = resolved
            atomic_write_json(target_gf_file, target_gf_data)

    jp_found_count = sum(1 for x in resolved if (x.get("covers") or {}).get("jp"))
    return {
        "ok": True,
        "success": True,
        "total": len(resolved),
        "cached_count": cached_count,
        "linked_count": linked_count,
        "downloaded_count": downloaded_count,
        "jp_found_count": jp_found_count,
        "items": resolved,
        "also_playing": resolved,
    }
