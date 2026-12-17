"""ScreenScraper API 客户端与工作台格式落盘器（raw JSON + 分区域 media + metadata.json）。"""
from __future__ import annotations

import io
import os
import re
import tempfile
import time
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple
from PIL import Image
import requests

from server.config import (
    DEFAULT_FETCH_REGIONS,
    PLATFORM_CATALOG,
    SS_MEDIA_KIND_PREFIX,
    ServerPaths,
    load_ss_credentials,
    normalize_region,
    region_base,
)
from server.fsutil import atomic_write_json, read_json, redact_secrets
from server.miximage import invalidate_miximages

API_BASE_URL = "https://api.screenscraper.fr/api2"
API_TIMEOUT = 30

PRIMARY_ROM_EXT: Dict[str, str] = {
    "famicom": ".nes",
    "fds": ".fds",
    "sfc": ".sfc",
    "snesmsu1": ".sfc",
    "n64": ".z64",
    "gc": ".iso",
    "wii": ".iso",
    "wiiu": ".wux",
    "switch": ".nsp",
    "gb": ".gb",
    "gbc": ".gbc",
    "gba": ".gba",
    "nds": ".nds",
    "n3ds": ".3ds",
    "virtualboy": ".vb",
    "gameandwatch": ".mgw",
    "pokemini": ".min",
    "mastersystem": ".sms",
    "megadrive": ".md",
    "sega32x": ".32x",
    "segacd": ".chd",
    "gamegear": ".gg",
    "saturn": ".chd",
    "dreamcast": ".chd",
    "psx": ".chd",
    "ps2": ".iso",
    "ps3": ".iso",
    "psp": ".iso",
    "psvita": ".vpk",
    "xbox": ".iso",
    "xbox360": ".iso",
    "pcengine": ".pce",
    "pcenginecd": ".chd",
    "wonderswan": ".ws",
    "wonderswancolor": ".wsc",
    "ngpc": ".ngc",
    "arcade": ".zip",
    "cps1": ".zip",
    "cps2": ".zip",
    "cps3": ".zip",
    "fbneo": ".zip",
    "mame": ".zip",
    "neogeo": ".zip",
    "neocd": ".chd",
    "naomi": ".zip",
    "model2": ".zip",
    "3do": ".chd",
    "pc88": ".d88",
    "pc98": ".hdi",
    "msx": ".rom",
    "apple2": ".dsk",
    "c64": ".d64",
    "atari2600": ".a26",
    "atari5200": ".a52",
    "atari7800": ".a78",
    "atarilynx": ".lnx",
}

from difflib import SequenceMatcher

ARCADE_SS_PLATFORMS = {"arcade", "cps1", "cps2", "cps3", "fbneo", "mame", "neogeo", "naomi", "model2"}
_CJK_CHAR_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]")
_ROMAN_SEQUEL_MAP = {
    "ii": "2",
    "iii": "3",
    "iv": "4",
    "v": "5",
    "vi": "6",
    "vii": "7",
    "viii": "8",
    "ix": "9",
}


def has_cjk(text: str) -> bool:
    return bool(_CJK_CHAR_RE.search(str(text or "")))


def is_valid_romnom_candidate(name: str, platform_id: str = "") -> bool:
    """校验 romnom 候选名，拦截含中日韩字符或仅剩数字/符号的噪音文件名。"""
    s = str(name or "").strip()
    if not s or has_cjk(s):
        return False
    stem = Path(s).stem.strip()
    if not stem:
        return False
    if platform_id in ARCADE_SS_PLATFORMS:
        return bool(re.search(r"[a-zA-Z0-9]{2,}", stem))
    return bool(re.search(r"[a-zA-Z]{2,}", stem))


def _strip_title_brackets(text: str) -> str:
    s = str(text or "")
    s = re.sub(r"\[[^\]]*\]", " ", s)
    s = re.sub(r"\([^)]*\)", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def extract_sequel_numbers(title: str) -> set[str]:
    """提取标题中的续作序号（如 2/II、3/III 等），忽略年份和版本标签。"""
    cleaned = _strip_title_brackets(title).lower()
    # 剔除年份如 1942/1995/2002 前先保留 1942 这类纯数字主标题？若整个标题去掉后为空就不剔除
    tokens = re.findall(r"[a-z0-9]+", cleaned)
    nums: set[str] = set()
    for idx, tok in enumerate(tokens):
        if tok in _ROMAN_SEQUEL_MAP:
            if tok == "v" and idx == 0:
                continue
            nums.add(_ROMAN_SEQUEL_MAP[tok])
        elif tok.isdigit():
            val = int(tok)
            if 2 <= val <= 15 and not (idx == 0 and len(tokens) == 1):
                nums.add(str(val))
    return nums


def _norm_alnum_title(text: str) -> str:
    cleaned = _strip_title_brackets(text).lower()
    cleaned = re.sub(r"^(?:the|a|an)\s+", "", cleaned)
    return re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", cleaned)


def sequel_numbers_compatible(target_title: str, cand_title: str) -> bool:
    t_nums = extract_sequel_numbers(target_title)
    c_nums = extract_sequel_numbers(cand_title)
    if t_nums and c_nums:
        return t_nums == c_nums
    # 一方显式带续作序号（>=2）而另一方没有时，视为不同代数（例如 Castlevania II vs Castlevania）
    return not (t_nums ^ c_nums)


def verify_fingerprint_match(jeu: Dict[str, Any], *, crc32: str = "", sha1: str = "") -> bool:
    """确认 ScreenScraper jeuInfos 返回的 jeu.rom/roms 确实包含本次查询的 CRC32 或 SHA1。"""
    crc_u = str(crc32 or "").strip().upper()
    sha_u = str(sha1 or "").strip().upper()
    if not (crc_u or sha_u):
        return True
    rom_entries: List[Dict[str, Any]] = []
    if isinstance(jeu.get("rom"), dict):
        rom_entries.append(jeu["rom"])
    for r in jeu.get("roms") or []:
        if isinstance(r, dict):
            rom_entries.append(r)
    for r in rom_entries:
        r_crc = str(r.get("romcrc") or "").strip().upper()
        r_sha = str(r.get("romsha1") or "").strip().upper()
        if crc_u and r_crc and r_crc == crc_u:
            return True
        if sha_u and r_sha and r_sha == sha_u:
            return True
    return False


def jeu_matches_expected_title(jeu: Dict[str, Any], expected_title: str, *, min_ratio: float = 0.62) -> bool:
    """校验 ScreenScraper 返回的游戏名列表与预期英文标题基本一致，拦截 romnom 撞库。"""
    raw_exp = str(expected_title or "").strip()
    if not raw_exp or has_cjk(raw_exp):
        return True
    norm_exp = _norm_alnum_title(raw_exp)
    if len(norm_exp) < 3:
        return True
    main_exp_raw = re.split(r"\s+(?:-|—|–|:|/)\s+|[:：]\s*", _strip_title_brackets(raw_exp), maxsplit=1)[0]
    norm_main_exp = _norm_alnum_title(main_exp_raw)

    noms = [
        str(n.get("text") or "").strip()
        for n in (jeu.get("noms") or [])
        if isinstance(n, dict) and str(n.get("text") or "").strip()
    ]
    if not noms:
        return True

    for cand_raw in noms:
        norm_cand = _norm_alnum_title(cand_raw)
        if not norm_cand:
            continue
        if not sequel_numbers_compatible(raw_exp, cand_raw):
            continue
        score = SequenceMatcher(None, norm_exp, norm_cand).ratio()
        if norm_main_exp and len(norm_main_exp) >= 4 and norm_main_exp != norm_exp:
            score = max(score, SequenceMatcher(None, norm_main_exp, norm_cand).ratio() * 0.96)
        # 处理常见前缀如 "Disney's DuckTales 2" vs "DuckTales 2"
        if len(norm_exp) >= 6 and len(norm_cand) >= 6 and (norm_exp in norm_cand or norm_cand in norm_exp):
            score = max(score, 0.85)
        if norm_main_exp and len(norm_main_exp) >= 6 and len(norm_cand) >= 6 and (
            norm_main_exp in norm_cand or norm_cand in norm_main_exp
        ):
            score = max(score, 0.82)
        if score >= min_ratio:
            return True
    return False


def build_romnom_candidates(
    platform_id: str,
    *,
    file_name: str = "",
    inner_name: str = "",
    clean_title_en: str = "",
) -> List[str]:
    """构造用于 ScreenScraper `jeuInfos.php?romnom=` 的纯英文文件名候选（不依赖哈希）。"""
    archive_exts = {".zip", ".7z", ".rar"}
    inner_ext = Path(inner_name).suffix.lower() if inner_name else ""
    outer_ext = Path(file_name).suffix.lower() if file_name else ""
    if inner_ext and inner_ext not in archive_exts:
        rom_ext = inner_ext
    elif outer_ext and outer_ext not in archive_exts:
        rom_ext = outer_ext
    else:
        rom_ext = PRIMARY_ROM_EXT.get(platform_id, ".zip")

    cands: List[str] = []
    seen = set()

    def push(name: str) -> None:
        s = str(name or "").strip()
        if s and s.lower() not in seen and is_valid_romnom_candidate(s, platform_id):
            seen.add(s.lower())
            cands.append(s)

    if clean_title_en:
        clean_stem = str(clean_title_en).strip()
        push(f"{clean_stem}{rom_ext}" if not clean_stem.lower().endswith(rom_ext) else clean_stem)
    if inner_name and Path(inner_name).suffix.lower() not in archive_exts:
        push(Path(inner_name).name)
    if file_name:
        outer_stem = Path(file_name).stem.strip()
        if outer_stem:
            push(f"{outer_stem}{rom_ext}")
    return cands[:3]

ALLOWED_CUSTOM_MEDIA_TYPES = {
    "box2dfront",
    "box2dback",
    "box2dside",
    "box3d",
    "boxtexture",
    "support",
    "supporttexture",
    "supportbacktexture",
    "wheel",
    "steamgrid",
    "screenshot",
    "screenshottitle",
    "fanart",
    "manual",
    "map",
    "video",
}


def _image_dimensions(path: Path) -> Tuple[Optional[int], Optional[int]]:
    if path.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}:
        return None, None
    try:
        with Image.open(path) as im:
            return int(im.width), int(im.height)
    except Exception:
        return None, None


def check_and_crop_gba_us_side(target_file: Path) -> bool:
    """自动识别并裁剪 GBA 美版/欧版/西版侧封顶部的黑底白框 GAME BOY ADVANCE 标识区。"""
    if not target_file.exists() or target_file.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp"}:
        return False
    try:
        with Image.open(target_file) as im:
            orig_format = im.format or "PNG"
            rgba = im.convert("RGBA")
            width, height = rgba.size
            if width < 8 or height < 40 or height <= int(width * 1.1):
                return False
            px = rgba.load()
            max_scan = min(height - 10, int(height * 0.58))

            def _row_stats(y: int) -> Tuple[float, float]:
                dark = 0
                white = 0
                for x in range(width):
                    r, g, b, a = px[x, y]
                    if a < 30:
                        continue
                    if r < 52 and g < 52 and b < 52:
                        dark += 1
                    elif r > 215 and g > 215 and b > 215:
                        white += 1
                return dark / width, white / width

            y = 0
            # 跳过顶部极薄白边（通常 1~6px）
            while y < min(10, max_scan):
                d_ratio, w_ratio = _row_stats(y)
                if w_ratio >= 0.72 and d_ratio < 0.2:
                    y += 1
                else:
                    break

            dark_rows = 0
            header_end = -1
            while y < max_scan:
                d_ratio, w_ratio = _row_stats(y)
                if d_ratio >= 0.48 or (d_ratio >= 0.30 and (d_ratio + w_ratio) >= 0.84):
                    dark_rows += 1
                    header_end = y + 1
                    y += 1
                elif dark_rows >= 4 and w_ratio >= 0.72:
                    # 底部白色分隔线
                    y += 1
                    header_end = y
                    break
                else:
                    break

            if dark_rows < max(8, int(height * 0.08)) or header_end <= 0:
                return False

            # 跳过紧随黑块之后最多 6px 白色边框
            extra = 0
            while header_end < max_scan and extra < 6:
                d_ratio, w_ratio = _row_stats(header_end)
                if w_ratio >= 0.72 and d_ratio < 0.2:
                    header_end += 1
                    extra += 1
                else:
                    break

            if header_end < int(height * 0.08) or (height - header_end) < int(height * 0.35):
                return False

            cropped = rgba.crop((0, header_end, width, height))
            if orig_format.upper() == "JPEG" or target_file.suffix.lower() in {".jpg", ".jpeg"}:
                save_img = cropped.convert("RGB")
                save_fmt = "JPEG"
            elif target_file.suffix.lower() == ".webp":
                save_img = cropped
                save_fmt = "WEBP"
            else:
                save_img = cropped
                save_fmt = "PNG"

            fd, tmp_name = tempfile.mkstemp(prefix=f".{target_file.name}.", suffix=target_file.suffix, dir=str(target_file.parent))
            os.close(fd)
            try:
                save_img.save(tmp_name, format=save_fmt)
                os.replace(tmp_name, target_file)
            except BaseException:
                try:
                    os.unlink(tmp_name)
                except OSError:
                    pass
                raise
            return True
    except Exception:
        return False


def _pick_region_text(items: Any, preferred: Sequence[str], key_field: str = "region") -> str:
    if not isinstance(items, list):
        return ""
    by_key: Dict[str, str] = {}
    for it in items:
        if not isinstance(it, dict):
            continue
        k = normalize_region(it.get(key_field))
        txt = str(it.get("text") or "").strip()
        if txt and k not in by_key:
            by_key[k] = txt
    for r in preferred:
        if r in by_key:
            return by_key[r]
    return next(iter(by_key.values()), "")


_SS_MEDIA_URL_REGION_RE = re.compile(r"(?:^|[&?])media=[^&()]+?\(([^)&]+)\)")
_SS_MEDIA_URL_DISC_RE = re.compile(r"(?:^|[&?])media=[^&]+?(?:\[|%5B)(\d+)(?:\]|%5D)(?:&|$)", re.I)
_SS_ROM_DISC_RE = re.compile(r"(?:\bdisc|\bdisk|\bcd)\s*[-_ ]?\s*(\d+)\b", re.I)
_SS_MEDIA_RAW_PRIORITY: Dict[str, int] = {
    "wheel-hd": 0,
    "wheel": 1,
}
MULTI_COVER_MEDIA_TYPES = {"box2dfront", "box3d", "box2dback", "box2dside"}


def extract_ss_media_url_region(source_url: str, raw_type: str = "") -> str:
    """从 ScreenScraper 媒体 URL 中提取真实区域标识（排除 maps 地图名括号）。"""
    if str(raw_type or "").strip().lower() == "maps":
        return ""
    m = _SS_MEDIA_URL_REGION_RE.search(str(source_url or ""))
    if not m:
        return ""
    val = normalize_region(m.group(1))
    return val if re.match(r"^[a-z]{2,3}$", val) else ""


def extract_ss_disc_count(jeu: Dict[str, Any]) -> Optional[int]:
    """从 ScreenScraper ROM 列表提取最大碟号，作为多碟 support 的硬上限。"""
    max_disc = 0
    roms = jeu.get("roms") if isinstance(jeu.get("roms"), list) else []
    for rom in roms:
        if not isinstance(rom, dict):
            continue
        name = str(rom.get("romfilename") or rom.get("romname") or rom.get("filename") or "")
        for m in _SS_ROM_DISC_RE.finditer(name):
            try:
                max_disc = max(max_disc, int(m.group(1)))
            except ValueError:
                continue
    return max_disc or None


def extract_ss_media_disc_index(source_url: str) -> Optional[int]:
    """从 ScreenScraper 媒体 URL 提取多碟编号（如 `media=support-2D(jp)[2]` -> `2`）。"""
    m = _SS_MEDIA_URL_DISC_RE.search(str(source_url or ""))
    if not m:
        return None
    try:
        idx = int(m.group(1))
        return idx if idx >= 1 else None
    except ValueError:
        return None


def parse_ss_jeu_to_metadata(jeu: Dict[str, Any], platform_id: str) -> Dict[str, Any]:
    """将 ScreenScraper `response.jeu` 转换为工作台标准 `metadata.json`。"""
    ss_id = str(jeu.get("id") or "").strip()
    sys_node = jeu.get("systeme") if isinstance(jeu.get("systeme"), dict) else {}

    titles: Dict[str, str] = {}
    for nom in jeu.get("noms") or []:
        if isinstance(nom, dict):
            reg = normalize_region(nom.get("region"))
            txt = str(nom.get("text") or "").strip()
            if txt:
                titles[reg] = txt

    synopses: Dict[str, str] = {}
    for syn in jeu.get("synopsis") or []:
        if isinstance(syn, dict):
            lang = normalize_region(syn.get("langue"))
            txt = str(syn.get("text") or "").strip()
            if txt:
                synopses[lang] = txt

    release_dates: Dict[str, str] = {}
    for dt in jeu.get("dates") or []:
        if isinstance(dt, dict):
            reg = normalize_region(dt.get("region"))
            txt = str(dt.get("text") or "").strip()
            if txt:
                release_dates[reg] = txt

    dev = ""
    if isinstance(jeu.get("developpeur"), dict):
        dev = str(jeu["developpeur"].get("text") or "").strip()
    pub = ""
    if isinstance(jeu.get("editeur"), dict):
        pub = str(jeu["editeur"].get("text") or "").strip()

    genres: List[str] = []
    for g in jeu.get("genres") or []:
        if isinstance(g, dict):
            txt = _pick_region_text(g.get("noms"), ("zh", "cn", "en", "ss", "jp"), key_field="langue")
            if txt and txt not in genres:
                genres.append(txt)

    players = ""
    if isinstance(jeu.get("joueurs"), dict):
        players = str(jeu["joueurs"].get("text") or "").strip()
    rating = ""
    if isinstance(jeu.get("note"), dict):
        rating = str(jeu["note"].get("text") or "").strip()

    raw_medias = [m for m in (jeu.get("medias") or []) if isinstance(m, dict)]
    disc_count = extract_ss_disc_count(jeu)
    filtered_entries: List[Tuple[int, str, str, str, str, Optional[int], str]] = []
    for orig_idx, m in enumerate(raw_medias):
        raw_type = str(m.get("type") or "").strip()
        prefix = SS_MEDIA_KIND_PREFIX.get(raw_type)
        if not prefix:
            continue
        reg = normalize_region(m.get("region"))
        src_url = str(m.get("url") or "")
        url_reg = extract_ss_media_url_region(src_url, raw_type)
        # 过滤 ScreenScraper 跨区兜底假别名（例如 region="jp" 但 URL 实为 media=wheel(wor)）
        if url_reg and url_reg != reg:
            continue
        disc_idx = extract_ss_media_disc_index(src_url)
        # 过滤超出实际碟数的 support 条目（SS 偶发把其它游戏/重复碟片挂到 [3]/[4]）
        if prefix == "support" and disc_idx is not None and disc_count and disc_idx > disc_count:
            continue
        fmt = str(m.get("format") or "png").strip().lower()
        filtered_entries.append((orig_idx, raw_type, prefix, reg, src_url, disc_idx, fmt))

    # 多碟冲突消解：同区域同 raw_type 若已带 [1]/[2] 分碟编号，忽略无编号重复汇总图（如 Shadow Hearts II US）
    numbered_support_keys = {
        (rt, r)
        for _, rt, pref, r, _, d_idx, _ in filtered_entries
        if pref == "support" and d_idx is not None
    }
    ordered_entries = sorted(
        [
            e
            for e in filtered_entries
            if not (e[2] == "support" and e[5] is None and (e[1], e[3]) in numbered_support_keys)
        ],
        key=lambda e: (
            _SS_MEDIA_RAW_PRIORITY.get(e[1], 50),
            0 if e[5] is not None else 1,
            e[5] if e[5] is not None else 9999,
            e[0],
        ),
    )

    media_inventory: List[Dict[str, Any]] = []
    used_names: set[str] = set()
    cover_counts: Dict[Tuple[str, str], int] = {}
    seen_media_fp: set[Tuple[str, str, str]] = set()
    for _orig_idx, raw_type, prefix, reg, src_url, disc_idx, fmt in ordered_entries:
        raw_media = raw_medias[_orig_idx] if 0 <= _orig_idx < len(raw_medias) else {}
        if prefix != "support":
            fingerprint = str(
                raw_media.get("crc")
                or raw_media.get("md5")
                or raw_media.get("sha1")
                or ""
            ).strip().lower()
            if fingerprint:
                dedupe_key = (prefix, reg, fingerprint)
                if dedupe_key in seen_media_fp:
                    continue
                seen_media_fp.add(dedupe_key)
        out_reg = reg
        cover_index = 0
        if prefix in MULTI_COVER_MEDIA_TYPES:
            cover_index = cover_counts.get((prefix, reg), 0) + 1
            cover_counts[(prefix, reg)] = cover_index
            if cover_index > 1:
                out_reg = f"{reg}{cover_index}"
        # 文件名统一沿用真实区域 + _2 后缀（与 PSX 多碟 support 一致）；
        # 封面副本仍用 asi2/us2 作为库存展示区域，但文件名是 box_asi_2.png。
        file_region = reg
        if prefix in MULTI_COVER_MEDIA_TYPES and cover_index > 1:
            base_name = f"{prefix}_{file_region}_{cover_index}.{fmt}"
        else:
            base_name = f"{prefix}_{file_region}.{fmt}"
        fname = base_name
        seq = 2
        while fname in used_names:
            fname = f"{prefix}_{file_region}_{seq}.{fmt}"
            seq += 1
        used_names.add(fname)
        item_dict: Dict[str, Any] = {
            "type": prefix,
            "raw_type": raw_type,
            "region": out_reg,
            "format": fmt,
            "url": f"/media/{platform_id}/{ss_id}/{fname}",
            "filename": fname,
            "source_url": src_url,
            "downloaded": False,
        }
        if out_reg != reg:
            item_dict["raw_region"] = reg
            item_dict["cover_index"] = cover_index
        if disc_idx is not None:
            item_dict["disc_index"] = disc_idx
        media_inventory.append(item_dict)

    regions_available = sorted({
        *(titles.keys()),
        *(release_dates.keys()),
        *(item["region"] for item in media_inventory if item.get("region")),
    })

    primary_title = (
        titles.get("jp")
        or titles.get("us")
        or titles.get("ss")
        or titles.get("wor")
        or next(iter(titles.values()), ss_id)
    )

    return {
        "id": ss_id,
        "platform_id": platform_id,
        "system_id": str(sys_node.get("id") or PLATFORM_CATALOG.get(platform_id, {}).get("ss_id") or ""),
        "system_name": str(sys_node.get("text") or PLATFORM_CATALOG.get(platform_id, {}).get("name") or platform_id),
        "title": primary_title,
        "titles": titles,
        "synopses": synopses,
        "release_dates": release_dates,
        "developer": dev,
        "publisher": pub,
        "genres": genres,
        "players": players,
        "rating": rating,
        "regions_available": regions_available,
        "media_inventory": media_inventory,
        **({"disc_count": disc_count} if disc_count else {}),
    }


class ScreenScraperService:
    """按需联网刮削 + 增量补区下载（支持未配置凭据时安全降级）。"""

    def __init__(self, paths: ServerPaths):
        self.paths = paths
        self.session = self._new_session()

    @staticmethod
    def _new_session() -> requests.Session:
        s = requests.Session()
        s.headers.update({
            "User-Agent": "VITRINE-Server/0.1",
            "Accept": "application/json",
            "Connection": "close",
        })
        return s

    def _get_with_retry(
        self,
        url: str,
        *,
        params: Optional[Dict[str, Any]] = None,
        retries: int = 4,
    ) -> requests.Response:
        last_exc: Optional[Exception] = None
        for attempt in range(retries):
            try:
                res = self.session.get(url, params=params, timeout=API_TIMEOUT)
                if res.status_code in (408, 425, 429, 500, 502, 503, 504) and attempt < retries - 1:
                    time.sleep(min(8.0, 1.5 * (attempt + 1)))
                    continue
                return res
            except requests.RequestException as exc:
                last_exc = exc
                try:
                    self.session.close()
                except Exception:
                    pass
                self.session = self._new_session()
                if attempt < retries - 1:
                    time.sleep(min(8.0, 1.2 * (attempt + 1)))
                    continue
        raise RuntimeError(redact_secrets(str(last_exc or "ScreenScraper request failed")))

    def is_configured(self) -> bool:
        creds = load_ss_credentials(self.paths)
        return bool(creds.get("devid") and creds.get("devpassword") and creds.get("ssid"))

    @staticmethod
    def _is_nongame_placeholder(jeu: Any) -> bool:
        if not isinstance(jeu, dict) or not jeu.get("id"):
            return True
        if str(jeu.get("notgame") or "").strip().lower() in {"1", "true"}:
            return True
        for nom in jeu.get("noms") or []:
            if isinstance(nom, dict):
                txt = str(nom.get("text") or "").strip().lower()
                if txt.startswith("zzz(notgame)") or "#nongame" in txt:
                    return True
        return False

    def lookup_by_fingerprint(
        self,
        platform_id: str,
        *,
        crc32: str = "",
        sha1: str = "",
        size: int = 0,
        romnom: str = "",
    ) -> Optional[Dict[str, Any]]:
        creds = load_ss_credentials(self.paths)
        sys_id = PLATFORM_CATALOG.get(platform_id, {}).get("ss_id")
        if not (creds.get("devid") and creds.get("devpassword") and sys_id):
            return None
        params: Dict[str, Any] = {
            **creds,
            "output": "json",
            "systemeid": sys_id,
            "romtype": "rom",
        }
        if crc32:
            params["crc"] = crc32.upper()
        if sha1:
            params["sha1"] = sha1.upper()
        if size:
            params["romtaille"] = size
        is_arcade = platform_id in ARCADE_SS_PLATFORMS
        clean_rn = str(romnom or "").strip()
        # 非街机平台只要提供了哈希，就禁止同时携带 romnom，防止汉化/噪音文件名触发 SS 静默兜底撞库
        if clean_rn and (is_arcade or not (crc32 or sha1)) and is_valid_romnom_candidate(clean_rn, platform_id):
            params["romnom"] = clean_rn
        res = self._get_with_retry(f"{API_BASE_URL}/jeuInfos.php", params=params)
        if res.status_code == 404 or not res.ok:
            return None
        jeu = (res.json().get("response") or {}).get("jeu")
        if not isinstance(jeu, dict) or self._is_nongame_placeholder(jeu):
            return None
        # 非街机平台若带哈希请求，必须核对返回体内的 romcrc/romsha1 确实命中本次查询哈希
        if not is_arcade and (crc32 or sha1) and not verify_fingerprint_match(jeu, crc32=crc32, sha1=sha1):
            return None
        return jeu

    def lookup_by_romnom(
        self,
        platform_id: str,
        romnom: str,
        *,
        expected_title: str = "",
    ) -> Optional[Dict[str, Any]]:
        """仅按 `romnom`（不带 crc/sha1/romtaille）请求 `jeuInfos.php`，并校验返回作品标题。"""
        creds = load_ss_credentials(self.paths)
        sys_id = PLATFORM_CATALOG.get(platform_id, {}).get("ss_id")
        clean_rn = str(romnom or "").strip()
        if not (
            creds.get("devid")
            and creds.get("devpassword")
            and sys_id
            and is_valid_romnom_candidate(clean_rn, platform_id)
        ):
            return None
        params = {
            **creds,
            "output": "json",
            "systemeid": sys_id,
            "romtype": "rom",
            "romnom": clean_rn,
        }
        res = self._get_with_retry(f"{API_BASE_URL}/jeuInfos.php", params=params)
        if res.status_code == 404 or not res.ok:
            return None
        jeu = (res.json().get("response") or {}).get("jeu")
        if not isinstance(jeu, dict) or self._is_nongame_placeholder(jeu):
            return None
        if expected_title and platform_id not in ARCADE_SS_PLATFORMS:
            if not jeu_matches_expected_title(jeu, expected_title):
                return None
        return jeu

    @staticmethod
    def _build_search_fallbacks(query_name: str) -> List[str]:
        raw = str(query_name or "").strip()
        if not raw:
            return []
        out: List[str] = []
        seen = {raw.lower()}

        def push(cand: str) -> None:
            c = re.sub(r"\s+", " ", str(cand or "").strip())
            if c and len(c) >= 2 and c.lower() not in seen:
                seen.add(c.lower())
                out.append(c)

        no_punct = re.sub(r"[\s.…·\-_:：]+$", "", raw).strip()
        push(no_punct)

        # 主标题（如 "Dragon Quest III - Soshite Densetsu e..." -> "Dragon Quest III"）最容易命中 SS 多区索引
        parts = re.split(r"\s+(?:-|—|–|:|/|~)\s+|[:：]\s*", no_punct or raw, maxsplit=1)
        main_title = parts[0].strip() if len(parts) > 1 else ""
        if len(main_title) >= 3:
            push(main_title)

        if " - " in (no_punct or raw):
            push((no_punct or raw).replace(" - ", ": ", 1))

        # 罗马数字 <-> 阿拉伯数字互换兜底
        base_for_num = main_title if len(main_title) >= 3 else (no_punct or raw)
        roman_to_num = [("VIII", "8"), ("VII", "7"), ("VI", "6"), ("IV", "4"), ("III", "3"), ("II", "2"), ("V", "5")]
        for rom, num in roman_to_num:
            swapped = re.sub(rf"\b{rom}\b", num, base_for_num, flags=re.IGNORECASE)
            if swapped != base_for_num:
                push(swapped)
                break
        return out

    def _query_recherche(self, creds: Dict[str, Any], sys_id: Any, q: str) -> List[Dict[str, Any]]:
        params = {
            **creds,
            "output": "json",
            "systemeid": sys_id,
            "recherche": q,
        }
        res = self._get_with_retry(f"{API_BASE_URL}/jeuRecherche.php", params=params)
        if res.status_code == 404 or not res.ok:
            return []
        jeux = (res.json().get("response") or {}).get("jeux") or []
        return [j for j in jeux if not self._is_nongame_placeholder(j)]

    def search_by_system_id(self, ss_system_id: Any, query_name: str, *, fallback: bool = True) -> List[Dict[str, Any]]:
        creds = load_ss_credentials(self.paths)
        raw_q = str(query_name or "").strip()
        if not (creds.get("devid") and creds.get("devpassword") and ss_system_id and raw_q):
            return []
        hits = self._query_recherche(creds, ss_system_id, raw_q)
        if hits or not fallback:
            return hits
        for fb in self._build_search_fallbacks(raw_q)[:3]:
            hits = self._query_recherche(creds, ss_system_id, fb)
            if hits:
                return hits
        return []

    def search_by_name(self, platform_id: str, query_name: str, *, fallback: bool = True) -> List[Dict[str, Any]]:
        sys_id = PLATFORM_CATALOG.get(platform_id, {}).get("ss_id")
        return self.search_by_system_id(sys_id, query_name, fallback=fallback)

    def fetch_game_by_id(
        self,
        platform_id: str,
        ss_game_id: str,
        *,
        ss_system_id: Optional[Any] = None,
    ) -> Optional[Dict[str, Any]]:
        creds = load_ss_credentials(self.paths)
        sys_id = ss_system_id or PLATFORM_CATALOG.get(platform_id, {}).get("ss_id")
        if not (creds.get("devid") and creds.get("devpassword") and sys_id):
            return None
        params = {
            **creds,
            "output": "json",
            "systemeid": sys_id,
            "gameid": ss_game_id,
        }
        res = self._get_with_retry(f"{API_BASE_URL}/jeuInfos.php", params=params)
        if not res.ok:
            return None
        jeu = (res.json().get("response") or {}).get("jeu")
        return None if self._is_nongame_placeholder(jeu) else jeu

    def save_raw_and_metadata(self, platform_id: str, jeu: Dict[str, Any]) -> Dict[str, Any]:
        ss_id = str(jeu.get("id") or "").strip()
        raw_path = self.paths.raw_dir / f"{platform_id}_{ss_id}.json"
        atomic_write_json(raw_path, redact_secrets({"response": {"jeu": jeu}}))

        meta_dir = self.paths.media_dir / platform_id / ss_id
        meta_dir.mkdir(parents=True, exist_ok=True)
        meta_path = meta_dir / "metadata.json"
        existing = read_json(meta_path, {}) or {}
        fresh = parse_ss_jeu_to_metadata(jeu, platform_id)

        # 保留人工 overrides、区域显示偏好与 GameFAQs 关联字段
        for keep_key in ("overrides", "default_region", "miximage_regions", "miximage_layout", "shell_color", "gamefaqs_key", "gamefaqs_id"):
            if keep_key in existing:
                fresh[keep_key] = existing[keep_key]

        # 保留自定义/借用媒体记录，避免重刷 metadata 时丢失或被同区官方条目覆盖
        fresh_inv = list(fresh.get("media_inventory") or [])
        custom_items = [
            dict(it)
            for it in (existing.get("media_inventory") or [])
            if isinstance(it, dict) and it.get("custom") and str(it.get("filename") or "")
        ]
        if custom_items:
            custom_slots = {
                (str(it.get("type") or ""), normalize_region(it.get("region")))
                for it in custom_items
            }
            fresh_inv = [
                it
                for it in fresh_inv
                if (str(it.get("type") or ""), normalize_region(it.get("region"))) not in custom_slots
            ]
            for old_item in custom_items:
                old_item.pop("source_url", None)
                fresh_inv.append(old_item)
                reg = normalize_region(old_item.get("region"))
                if reg not in fresh["regions_available"]:
                    fresh["regions_available"].append(reg)
        fresh["media_inventory"] = fresh_inv

        # 标记硬盘上实际已存在的媒体文件
        for item in fresh["media_inventory"]:
            fpath = meta_dir / item["filename"]
            if fpath.exists() and fpath.stat().st_size > 0:
                item["downloaded"] = True
                item["file_size"] = fpath.stat().st_size
                if not (item.get("width") and item.get("height")):
                    w, h = _image_dimensions(fpath)
                    if w and h:
                        item["width"] = w
                        item["height"] = h

        # 不把带凭据的 source_url 落盘到 metadata.json
        clean_inv = []
        for item in fresh["media_inventory"]:
            cp = {k: v for k, v in item.items() if k != "source_url"}
            clean_inv.append(cp)
        stored = {**fresh, "media_inventory": clean_inv}
        atomic_write_json(meta_path, stored)
        return fresh

    def get_user_quota(self) -> Dict[str, Any]:
        """调用 ScreenScraper ssuserInfos.php 验证凭据并获取每日配额与线程上限。"""
        creds = load_ss_credentials(self.paths)
        configured = bool(creds.get("devid") and creds.get("devpassword") and creds.get("ssid") and creds.get("sspassword"))
        if not configured:
            return {
                "ok": False,
                "configured": False,
                "error": "ScreenScraper 账号或开发者凭据尚未配置完整",
            }
        params = {**creds, "output": "json"}
        try:
            res = self._get_with_retry(f"{API_BASE_URL}/ssuserInfos.php", params=params, retries=2)
        except Exception as exc:
            return {
                "ok": False,
                "configured": True,
                "error": redact_secrets(str(exc)),
            }
        if not res.ok:
            return {
                "ok": False,
                "configured": True,
                "status_code": res.status_code,
                "error": redact_secrets(res.text[:240] or f"HTTP {res.status_code}"),
            }
        try:
            payload = res.json()
        except Exception:
            return {
                "ok": False,
                "configured": True,
                "error": "ScreenScraper 返回了非 JSON 响应",
            }
        user = (payload.get("response") or {}).get("ssuser") or {}
        if not isinstance(user, dict) or not user:
            return {
                "ok": False,
                "configured": True,
                "error": "响应中缺少 ssuser 字段",
            }

        def _to_int(val: Any) -> int:
            try:
                return int(str(val or "0").strip())
            except ValueError:
                return 0

        max_req = _to_int(user.get("maxrequestsperday"))
        req_today = _to_int(user.get("requeststoday"))
        return {
            "ok": True,
            "configured": True,
            "pseudo": str(user.get("nom") or creds.get("ssid") or ""),
            "id": str(user.get("id") or ""),
            "niveau": str(user.get("niveau") or ""),
            "maxthreads": _to_int(user.get("maxthreads")) or 1,
            "maxdownloadspeed": _to_int(user.get("maxdownloadspeed")),
            "requests_today": req_today,
            "maxrequestsperday": max_req,
            "remaining_today": max(0, max_req - req_today) if max_req > 0 else None,
            "favregion": str(user.get("favregion") or ""),
        }

    def download_missing_regions(
        self,
        platform_id: str,
        ss_game_id: str,
        target_regions: Iterable[str],
        *,
        jeu: Optional[Dict[str, Any]] = None,
        media_types: Optional[Iterable[str]] = None,
        region_priority: Optional[Iterable[str]] = None,
        overwrite: bool = False,
        progress_cb: Optional[Callable[[Dict[str, Any]], None]] = None,
        logger: Optional[Callable[[str], None]] = None,
    ) -> int:
        """按指定区域与媒体类型补下载文件；支持进度回调与可选覆盖。"""
        regions_set = {normalize_region(r) for r in target_regions if str(r).strip()}
        if not regions_set:
            regions_set = set(DEFAULT_FETCH_REGIONS)
        types_set = {str(t).strip().lower() for t in media_types if str(t).strip()} if media_types is not None else None

        meta_dir = self.paths.media_dir / platform_id / str(ss_game_id)
        meta_path = meta_dir / "metadata.json"
        if jeu is not None:
            fresh = self.save_raw_and_metadata(platform_id, jeu)
        else:
            existing_meta = read_json(meta_path, {})
            fetched = self.fetch_game_by_id(platform_id, str(ss_game_id))
            if not fetched:
                if not existing_meta:
                    return 0
                return 0
            fresh = self.save_raw_and_metadata(platform_id, fetched)

        candidates: List[Dict[str, Any]] = []
        for item in fresh.get("media_inventory") or []:
            item_region = normalize_region(item.get("region"))
            if item_region not in regions_set and region_base(item_region) not in regions_set:
                continue
            if types_set is not None and str(item.get("type") or "").lower() not in types_set:
                continue
            if not item.get("source_url"):
                continue
            candidates.append(item)

        priority = [normalize_region(r) for r in (region_priority or []) if str(r).strip()]
        if priority and candidates:
            # 快速/补全模式：按优先级锁定各类型最佳区域；support 保留全部碟片，封面保留同区全部版本
            best_reg_by_type: Dict[str, tuple[int, str]] = {}
            for item in candidates:
                region = normalize_region(item.get("region"))
                base_region = region_base(region)
                rank = priority.index(base_region) if base_region in priority else len(priority)
                mtype = str(item.get("type") or "")
                prev = best_reg_by_type.get(mtype)
                if prev is None or rank < prev[0]:
                    best_reg_by_type[mtype] = (rank, base_region)
            picked: List[Dict[str, Any]] = []
            for item in candidates:
                mtype = str(item.get("type") or "")
                region = normalize_region(item.get("region"))
                base_region = region_base(region)
                if best_reg_by_type.get(mtype, (0, ""))[1] != base_region:
                    continue
                picked.append(item)
            candidates = picked

        planned: List[Dict[str, Any]] = []
        for item in candidates:
            dst = meta_dir / item["filename"]
            if not overwrite and dst.exists() and dst.stat().st_size > 0:
                continue
            planned.append(item)
        total_planned = len(planned)
        if progress_cb:
            progress_cb({"current": 0, "total": total_planned, "label": f"待下载 {total_planned} 个媒体文件"})

        downloaded_count = 0
        for idx, item in enumerate(planned, start=1):
            src_url = item.get("source_url")
            dst = meta_dir / item["filename"]
            if progress_cb:
                progress_cb({
                    "current": idx - 1,
                    "total": total_planned,
                    "filename": item["filename"],
                    "label": f"正在下载 ({idx}/{total_planned}): {item['filename']}",
                })
            try:
                time.sleep(0.15)
                resp = self._get_with_retry(src_url, retries=3)
                if resp.ok and resp.content:
                    tmp = dst.with_suffix(dst.suffix + ".part")
                    tmp.write_bytes(resp.content)
                    tmp.replace(dst)
                    if (
                        platform_id == "gba"
                        and item.get("type") == "box2dside"
                        and item.get("region") in ("us", "eu", "es", "sp", "wor")
                    ):
                        if check_and_crop_gba_us_side(dst) and logger:
                            logger(f"自动裁剪 GBA 侧封黑框 {platform_id}/{ss_game_id}/{item['filename']}")
                    downloaded_count += 1
                    if logger:
                        logger(f"下载 {platform_id}/{ss_game_id}/{item['filename']}")
            except Exception as exc:
                if logger:
                    logger(f"下载失败 {item['filename']}: {redact_secrets(str(exc))}")
            if progress_cb:
                progress_cb({
                    "current": idx,
                    "total": total_planned,
                    "filename": item["filename"],
                    "label": f"已处理 ({idx}/{total_planned}): {item['filename']}",
                })

        if downloaded_count > 0:
            # 刷新 downloaded 标记与尺寸
            stored = read_json(meta_path, {}) or {}
            for item in stored.get("media_inventory") or []:
                fpath = meta_dir / item["filename"]
                if fpath.exists() and fpath.stat().st_size > 0:
                    item["downloaded"] = True
                    item["file_size"] = fpath.stat().st_size
                    w, h = _image_dimensions(fpath)
                    if w and h:
                        item["width"] = w
                        item["height"] = h
            atomic_write_json(meta_path, stored)
            # 层区域覆盖可能跨区引用素材，媒体变化时统一失效全部 miximage 缓存
            invalidate_miximages(self.paths, platform_id, str(ss_game_id))
        return downloaded_count

    def fetch_single_region(
        self,
        platform_id: str,
        ss_game_id: str,
        region: str,
        *,
        logger: Optional[Callable[[str], None]] = None,
    ) -> Dict[str, Any]:
        """按需单区补抓媒体并失效该游戏全部 miximage 缓存。"""
        reg = normalize_region(region)
        count = self.download_missing_regions(platform_id, ss_game_id, [reg], logger=logger)
        invalidate_miximages(self.paths, platform_id, str(ss_game_id))
        meta_path = self.paths.media_dir / platform_id / str(ss_game_id) / "metadata.json"
        meta = read_json(meta_path, {}) or {}
        return {
            "platform_id": platform_id,
            "ss_game_id": str(ss_game_id),
            "region": reg,
            "downloaded_count": count,
            "regions_available": meta.get("regions_available") or [],
            "media_inventory": meta.get("media_inventory") or [],
        }

    def upload_custom_asset(
        self,
        platform_id: str,
        ss_game_id: str,
        *,
        media_type: str,
        region: str,
        filename: str,
        content: bytes,
        borrowed_from: str = "",
        append: bool = False,
    ) -> Dict[str, Any]:
        """上传/替换单个游戏媒体资源，原子落盘并刷新 metadata.json 与 miximage 缓存。"""
        if not content:
            raise ValueError("上传文件内容为空")
        raw_type = str(media_type or "").strip()
        mtype = SS_MEDIA_KIND_PREFIX.get(raw_type, raw_type.lower().replace("-", ""))
        if mtype not in ALLOWED_CUSTOM_MEDIA_TYPES:
            raise ValueError(f"不支持的媒体类型: {media_type}")
        reg = normalize_region(region or "wor")

        ext = Path(filename or "").suffix.lower()
        if mtype == "video":
            if ext not in {".mp4", ".webm"}:
                ext = ".mp4"
        elif mtype == "manual":
            if ext != ".pdf":
                ext = ".pdf"
        else:
            if ext not in {".png", ".jpg", ".jpeg", ".webp"}:
                ext = ".png"

        meta_dir = self.paths.media_dir / platform_id / str(ss_game_id)
        meta_dir.mkdir(parents=True, exist_ok=True)
        out_name = f"{mtype}_{reg}{ext}"
        dst = meta_dir / out_name

        if append:
            # 同类型/同区域已有文件时追加 _2/_3，绝不覆盖原图
            same_slot = [
                p for p in meta_dir.iterdir()
                if p.is_file()
                and (p.name.startswith(f"{mtype}_{reg}.") or p.name.startswith(f"{mtype}_{reg}_"))
            ]
            if same_slot:
                idx = 2
                while (meta_dir / f"{mtype}_{reg}_{idx}{ext}").exists():
                    idx += 1
                out_name = f"{mtype}_{reg}_{idx}{ext}"
                dst = meta_dir / out_name
        else:
            # 替换模式：删除同类型同区域的所有旧文件（包括 _2/_3 多图）
            for old_p in list(meta_dir.glob(f"{mtype}_{reg}.*")) + list(meta_dir.glob(f"{mtype}_{reg}_*.*")):
                if old_p.name != out_name and old_p.is_file():
                    try:
                        old_p.unlink()
                    except OSError:
                        pass

        fd, tmp_name = tempfile.mkstemp(prefix=f".{out_name}.", suffix=".tmp", dir=str(meta_dir))
        os.close(fd)
        try:
            Path(tmp_name).write_bytes(content)
            os.replace(tmp_name, dst)
        except BaseException:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise

        meta_path = meta_dir / "metadata.json"
        meta = read_json(meta_path, None)
        if not isinstance(meta, dict):
            meta = {
                "ss_game_id": str(ss_game_id),
                "platform_id": platform_id,
                "titles": {},
                "descriptions": {},
                "regions_available": [],
                "media_inventory": [],
            }
        inv = [
            it
            for it in (meta.get("media_inventory") or [])
            if append or not (it.get("type") == mtype and normalize_region(it.get("region")) == reg)
        ]
        # 追加模式下，若同一文件已存在则先移除旧清单项再重建
        if append:
            inv = [
                it for it in inv
                if str(it.get("filename") or "") != out_name
            ]
        w, h = _image_dimensions(dst)
        entry: Dict[str, Any] = {
            "type": mtype,
            "ss_type": raw_type or mtype,
            "region": reg,
            "format": ext.lstrip("."),
            "filename": out_name,
            "downloaded": True,
            "custom": True,
            "file_size": dst.stat().st_size,
        }
        if w and h:
            entry["width"] = w
            entry["height"] = h
        if borrowed_from:
            entry["borrowed_from"] = str(borrowed_from)
        inv.append(entry)
        meta["media_inventory"] = inv

        regions_avail = [normalize_region(r) for r in (meta.get("regions_available") or []) if r]
        if reg not in regions_avail:
            regions_avail.append(reg)
        meta["regions_available"] = regions_avail
        atomic_write_json(meta_path, meta)

        invalidate_miximages(self.paths, platform_id, str(ss_game_id))
        return {
            "platform_id": platform_id,
            "ss_game_id": str(ss_game_id),
            "asset": entry,
            "regions_available": regions_avail,
            "media_inventory": inv,
        }

    def fetch_system_bezel(
        self,
        platform_id: str,
        *,
        bezel_type: str = "bezel-4-3",
        preferred_regions: Sequence[str] = ("wor", "jp", "us", "eu"),
    ) -> Dict[str, Any]:
        """从 ScreenScraper systemesListe.php 拉取指定平台的真实系统边框遮罩 (RGBA PNG)。"""
        pid = str(platform_id or "").strip().lower()
        sys_id = PLATFORM_CATALOG.get(pid, {}).get("ss_id")
        if not sys_id:
            return {"ok": False, "error": f"平台 {pid} 未映射 ScreenScraper systemeid"}

        creds = load_ss_credentials(self.paths)
        if not (creds.get("devid") and creds.get("devpassword")):
            return {"ok": False, "error": "ScreenScraper 凭据未配置"}

        systemes = getattr(self, "_systems_cache", None)
        if not isinstance(systemes, list):
            params = {**creds, "output": "json"}
            res = self._get_with_retry(f"{API_BASE_URL}/systemesListe.php", params=params)
            if not res.ok:
                return {"ok": False, "error": f"ScreenScraper systemesListe 请求失败 ({res.status_code})"}
            systemes = (res.json().get("response") or {}).get("systemes") or []
            self._systems_cache = systemes

        target_sys = next((s for s in systemes if str(s.get("id")) == str(sys_id)), None)
        if not target_sys:
            return {"ok": False, "error": f"ScreenScraper 未找到 systemeid={sys_id}"}

        cands = [m for m in (target_sys.get("medias") or []) if m.get("type") == bezel_type]
        if not cands and bezel_type != "bezel-16-9":
            cands = [m for m in (target_sys.get("medias") or []) if m.get("type") == "bezel-16-9"]
        if not cands:
            return {"ok": False, "error": f"ScreenScraper 平台 {pid} (#{sys_id}) 暂无 bezel 遮罩资源"}

        chosen = None
        for r in preferred_regions:
            chosen = next((m for m in cands if normalize_region(m.get("region")) == r), None)
            if chosen:
                break
        chosen = chosen or cands[0]
        url = str(chosen.get("url") or "").strip()
        if not url:
            return {"ok": False, "error": "遮罩下载 URL 为空"}

        # 若缓存里的 URL 凭据过期或缺失，确保带最新 devid/ssid
        dl_res = requests.get(url, timeout=API_TIMEOUT)
        if not dl_res.ok:
            return {"ok": False, "error": f"下载遮罩失败 (HTTP {dl_res.status_code})"}

        bdir = self.paths.server_dir / "bezels"
        bdir.mkdir(parents=True, exist_ok=True)
        out_name = f"ss_{pid}.png"
        out_fp = bdir / out_name
        with Image.open(io.BytesIO(dl_res.content)) as im:
            im.convert("RGBA").save(out_fp, format="PNG", optimize=True)

        return {
            "ok": True,
            "bezel_id": f"custom:{out_name}",
            "platform_id": pid,
            "bezel_type": chosen.get("type"),
            "region": normalize_region(chosen.get("region")),
        }
