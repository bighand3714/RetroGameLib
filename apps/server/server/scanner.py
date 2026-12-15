"""只读 ROM 扫描器、多文件归并、四级 ss_id 匹配与自动合并引擎。"""
from __future__ import annotations

import hashlib
import os
import re
import time
import zipfile
import zlib
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Set, Tuple

from server.config import (
    ARCADE_BIOS_STEMS,
    DEFAULT_FETCH_REGIONS,
    PLATFORM_CATALOG,
    ServerPaths,
    allowed_extensions_for,
    load_server_config,
    media_region_candidates,
    normalize_region,
)
from server.db import LibraryDB
from server.fsutil import atomic_write_json, read_json, redact_secrets, safe_segment
from server.gamefaqs_service import load_crosswalk, normalize_gf_platform
from server.ss_client import ScreenScraperService, build_romnom_candidates, sequel_numbers_compatible

QUICK_FP_LIMIT = 64 * 1024 * 1024
ARCADE_PLATFORMS = {"arcade", "cps1", "cps2", "cps3", "neogeo", "naomi", "model2", "mame", "fbneo"}
REGION_CODES = {
    "JP", "US", "EU", "WOR", "WORLD", "CHS", "CHT", "CN", "EN", "KR",
    "JU", "JUE", "IQUE", "TW", "HK", "ASIA", "DE", "FR", "ES", "IT",
}

EDITION_TAG_RE = re.compile(
    r"\s*(?:\(([^()]*?(?:Disc\s*\d+|Disk\s*\d+|Side\s*[AB]|Rev\s*[A-Z0-9]+|v\d[\d.]*|Beta|Proto|Demo|Sample|Unl|Hack)[^()]*)\)|"
    r"\[([^\[\]]*?(?:Disc\s*\d+|v\d[\d.]*|Hack|Fix|Beta|汉化|修正|改版|UPD|DLC)[^\[\]]*)\])",
    re.IGNORECASE,
)
CUE_FILE_RE = re.compile(r'^\s*FILE\s+(?:"([^"]+)"|(\S+))', re.IGNORECASE | re.MULTILINE)
NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")


def normalize_title(text: str) -> str:
    s = re.sub(r"\[[^\]]*\]|\([^)]*\)", " ", str(text or ""))
    s = re.sub(r"\b(?:the|a|an)\b", " ", s, flags=re.IGNORECASE)
    return NON_ALNUM_RE.sub("", s.lower())


def decode_zip_filename(name: str) -> str:
    try:
        return name.encode("cp437").decode("gbk")
    except Exception:
        try:
            return name.encode("cp437").decode("utf-8")
        except Exception:
            return name


def chinese_pinyin_initial(text: str) -> str:
    """无第三方依赖提取中文/英文首字母（GBK 一级汉字区位边界法），用于 A-Z 索引。"""
    s = str(text or "").strip()
    if not s:
        return "#"
    ch = s[0]
    if "a" <= ch.lower() <= "z":
        return ch.upper()
    if "0" <= ch <= "9":
        return "#"
    try:
        gbk = ch.encode("gbk")
    except UnicodeEncodeError:
        return "#"
    if len(gbk) < 2:
        return "#"
    code = (gbk[0] << 8) + gbk[1]
    boundaries = [
        (0xB0A1, 0xB0C4, "A"), (0xB0C5, 0xB2C0, "B"), (0xB2C1, 0xB4ED, "C"),
        (0xB4EE, 0xB6E9, "D"), (0xB6EA, 0xB7A1, "E"), (0xB7A2, 0xB8C0, "F"),
        (0xB8C1, 0xB9FD, "G"), (0xB9FE, 0xBBF6, "H"), (0xBBF7, 0xBFA5, "J"),
        (0xBFA6, 0xC0AB, "K"), (0xC0AC, 0xC2E7, "L"), (0xC2E8, 0xC4C2, "M"),
        (0xC4C3, 0xC5B5, "N"), (0xC5B6, 0xC5BD, "O"), (0xC5BE, 0xC6D9, "P"),
        (0xC6DA, 0xC8BA, "Q"), (0xC8BB, 0xC8F5, "R"), (0xC8F6, 0xCBF9, "S"),
        (0xCBFA, 0xCDD9, "T"), (0xCDDA, 0xCEF3, "W"), (0xCEF4, 0xD188, "X"),
        (0xD1B9, 0xD4D0, "Y"), (0xD4D1, 0xD7F9, "Z"),
    ]
    for lo, hi, letter in boundaries:
        if lo <= code <= hi:
            return letter
    return "#"


def parse_rom_filename(filename: str) -> Dict[str, Any]:
    """解析 `roms_example` 与实机多括号命名：英文/原名 [中文译名][语言/区域][附加标记].ext。"""
    name = filename
    lower_name = name.lower()
    if lower_name.endswith(".p8.png"):
        base = name[:-7]
    elif lower_name.endswith(".nkit.rvz") or lower_name.endswith(".nkit.iso"):
        base = name[:-9]
    else:
        base = Path(name).stem

    first_bracket = base.find("[")
    if first_bracket > 0:
        raw_en = base[:first_bracket].strip()
        tail = base[first_bracket:]
    else:
        raw_en = base.strip()
        tail = ""

    # 剥离尾随多余的孤立 ']'（如 `[JP]]`）
    raw_en = raw_en.rstrip("]").strip()

    brackets = [b.strip() for b in re.findall(r"\[([^\[\]]+)\]", tail) if b.strip()]
    title_zh = ""
    region = "wor"
    edition_tags: List[str] = []
    tech_tag_re = re.compile(
        r"^(?:rom|v\d[\d.]*|disc\s*\d+|disk\s*\d+|\d+dlc|mai|中文|汉化|修正|改版|card\s*\d+|upd|dlc|[0-9a-f]{16}|[a-z]{4}\d{5}|修复.*)$",
        re.IGNORECASE,
    )

    for tok in brackets:
        up = tok.upper()
        if up in REGION_CODES:
            # 若已有 CHS/CHT，不被 iQue 这类次级标签覆盖
            if region in ("wor", "ique") or up in ("CHS", "CHT", "JP", "US", "EU", "EN"):
                region = up.lower()
            if up == "IQUE":
                edition_tags.append(tok)
            continue
        if tech_tag_re.match(tok):
            edition_tags.append(tok)
            continue
        if not title_zh:
            title_zh = tok
        else:
            edition_tags.append(tok)

    if not title_zh:
        title_zh = raw_en

    def _collect_tag(match: re.Match) -> str:
        tag = (match.group(1) or match.group(2) or "").strip()
        if tag and tag not in edition_tags:
            edition_tags.append(tag)
        return ""

    clean_en = EDITION_TAG_RE.sub(_collect_tag, raw_en).strip(" -_")
    # 同时去掉常见的圆括号地区标注如 (Japan), (USA, Europe)
    clean_en = re.sub(r"\s*\((?:Japan|USA|Europe|World|En|Ja|China|Korea|Asia|Unl|USA,\s*Europe)[^)]*\)", "", clean_en, flags=re.IGNORECASE).strip(" -_")
    if not clean_en:
        clean_en = re.sub(r"\[[^\]]*\]|\([^)]*\)", "", raw_en).strip() or raw_en

    if region in ("chs", "cht", "cn") and title_zh and title_zh != raw_en:
        if "中文版" not in edition_tags:
            edition_tags.append("中文版")

    return {
        "base": base,
        "title_en": raw_en,
        "clean_title_en": clean_en,
        "title_zh": title_zh,
        "region": normalize_region(region),
        "edition_tags": edition_tags,
    }


def extract_rom_fingerprint(
    filepath: Path,
    *,
    file_size: Optional[int] = None,
    file_mtime: Optional[int] = None,
    compute_sha1: bool = False,
) -> Dict[str, Any]:
    """高速提取 ROM 指纹：zip 仅读文件头 CRC32/大小（零解压），小文件算 CRC32，大镜像零寻道。"""
    if file_size is None or file_mtime is None:
        st = filepath.stat()
        file_size = int(st.st_size)
        file_mtime = int(st.st_mtime)

    if filepath.suffix.lower() == ".zip":
        try:
            with zipfile.ZipFile(filepath, "r") as zf:
                candidates = [
                    info for info in zf.infolist()
                    if not info.is_dir()
                    and not info.filename.lower().endswith((".txt", ".nfo", ".diz", ".jpg", ".png"))
                ]
                if candidates:
                    target = max(candidates, key=lambda x: x.file_size)
                    crc32 = format(target.CRC & 0xFFFFFFFF, "08x")
                    sha1 = ""
                    if compute_sha1 and target.file_size <= QUICK_FP_LIMIT:
                        with zf.open(target.filename, "r") as inner_f:
                            h = hashlib.sha1()
                            while chunk := inner_f.read(65536):
                                h.update(chunk)
                            sha1 = h.hexdigest()
                    return {
                        "is_zip": True,
                        "inner_name": Path(decode_zip_filename(target.filename)).name,
                        "inner_size": int(target.file_size),
                        "crc32": crc32,
                        "sha1": sha1,
                        "quick_fp": f"zip:{crc32}:{target.file_size}",
                    }
        except Exception:
            pass

    if file_size <= QUICK_FP_LIMIT:
        crc = 0
        h = hashlib.sha1() if compute_sha1 else None
        with open(filepath, "rb") as fh:
            while chunk := fh.read(131072):
                crc = zlib.crc32(chunk, crc)
                if h is not None:
                    h.update(chunk)
        crc32 = format(crc & 0xFFFFFFFF, "08x")
        sha1 = h.hexdigest() if h is not None else ""
        return {
            "is_zip": False,
            "inner_name": filepath.name,
            "inner_size": file_size,
            "crc32": crc32,
            "sha1": sha1,
            "quick_fp": f"full:{crc32}:{file_size}",
        }

    # >64MB 大镜像：直接基于精确大小与修改时间生成特征，避免机械盘跨区 seek 卡顿
    return {
        "is_zip": False,
        "inner_name": filepath.name,
        "inner_size": file_size,
        "crc32": "",
        "sha1": "",
        "quick_fp": f"large:{file_size}:{file_mtime}",
    }


def _is_rom_candidate_name(filename: str, platform_id: str, allowed_exts: Set[str]) -> bool:
    low = filename.lower()
    if platform_id == "pico8" and low.endswith(".p8.png"):
        return True
    _, ext = os.path.splitext(low)
    return ext in allowed_exts


def _walk_rom_candidates(platform_dir: Path, platform_id: str) -> List[Tuple[Path, int, int]]:
    """使用 os.scandir 递归遍历单平台目录，一次系统调用拿到 size/mtime，大幅降低 NAS/FUSE 开销。"""
    allowed_exts = allowed_extensions_for(platform_id)
    results: List[Tuple[Path, int, int]] = []
    stack: List[Path] = [platform_dir]
    while stack:
        cur = stack.pop()
        try:
            with os.scandir(cur) as it:
                for entry in it:
                    if entry.is_dir(follow_symlinks=False):
                        stack.append(Path(entry.path))
                    elif entry.is_file(follow_symlinks=False):
                        if _is_rom_candidate_name(entry.name, platform_id, allowed_exts):
                            st = entry.stat(follow_symlinks=False)
                            results.append((Path(entry.path), int(st.st_size), int(st.st_mtime)))
        except OSError:
            continue
    results.sort(key=lambda item: str(item[0]).lower())
    return results


def _collect_platform_rom_entries(
    platform_dir: Path,
    platform_id: str,
    roms_root: Path,
    *,
    fp_cache: Optional[Dict[str, Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """遍历单平台 ROM 目录，执行 .m3u / .cue 附属文件折叠、增量指纹复用与非游戏过滤。"""
    scanned_items = _walk_rom_candidates(platform_dir, platform_id)
    all_files = [item[0] for item in scanned_items]
    stat_map = {item[0]: (item[1], item[2]) for item in scanned_items}
    hidden_paths: Set[Path] = set()
    companions_map: Dict[Path, List[Path]] = {}

    # 1. 解析 .m3u 引用的子碟片
    for p in all_files:
        if p.suffix.lower() == ".m3u":
            refs: List[Path] = []
            try:
                for line in p.read_text(encoding="utf-8", errors="ignore").splitlines():
                    item = line.strip()
                    if not item or item.startswith("#"):
                        continue
                    target = (p.parent / item).resolve()
                    if target.exists() and target.is_file():
                        refs.append(target)
                        hidden_paths.add(target)
            except OSError:
                pass
            companions_map[p.resolve()] = refs

    # 2. 解析 .cue 引用的 .bin/.wav/.iso
    for p in all_files:
        if p.suffix.lower() == ".cue":
            refs = []
            try:
                text = p.read_text(encoding="utf-8", errors="ignore")
                for m in CUE_FILE_RE.finditer(text):
                    fname = (m.group(1) or m.group(2) or "").strip()
                    if not fname:
                        continue
                    target = (p.parent / fname).resolve()
                    if target.exists() and target.is_file():
                        refs.append(target)
                        hidden_paths.add(target)
            except OSError:
                pass
            companions_map[p.resolve()] = refs

    # 把 .m3u 下的 .cue 关联 .bin 也纳入打包清单
    for p, refs in list(companions_map.items()):
        if p.suffix.lower() == ".m3u":
            expanded = list(refs)
            for ref in refs:
                if ref in companions_map:
                    for sub in companions_map[ref]:
                        if sub not in expanded:
                            expanded.append(sub)
            companions_map[p] = expanded

    cache = fp_cache or {}
    entries: List[Dict[str, Any]] = []
    for p in all_files:
        rp = p.resolve()
        if rp in hidden_paths:
            continue
        stem_lower = p.stem.lower()
        if platform_id in ARCADE_PLATFORMS and stem_lower in ARCADE_BIOS_STEMS:
            continue
        if re.match(r"^\[BIOS\]", p.name, re.IGNORECASE):
            continue
        if re.search(r"\[(UPD|DLC)\]", p.name, re.IGNORECASE):
            continue

        fsize, fmtime = stat_map[p]
        rel_path = p.relative_to(roms_root).as_posix()
        parsed = parse_rom_filename(p.name)

        cached = cache.get(rel_path)
        if (
            cached
            and int(cached.get("file_size") or -1) == fsize
            and int(cached.get("file_mtime") or -1) == fmtime
            and (cached.get("quick_fp") or cached.get("crc32"))
        ):
            fp = {
                "is_zip": bool(cached.get("is_zip")),
                "inner_name": str(cached.get("inner_name") or p.name),
                "inner_size": int(cached.get("inner_size") or fsize),
                "crc32": str(cached.get("crc32") or ""),
                "sha1": str(cached.get("sha1") or ""),
                "quick_fp": str(cached.get("quick_fp") or ""),
            }
        else:
            fp = extract_rom_fingerprint(p, file_size=fsize, file_mtime=fmtime, compute_sha1=False)

        comp_rels = [c.relative_to(roms_root).as_posix() for c in companions_map.get(rp, [])]

        entries.append({
            "abs_path": p,
            "rel_path": rel_path,
            "file_name": p.name,
            "file_size": fsize,
            "file_mtime": fmtime,
            "companion_files": comp_rels,
            **parsed,
            **fp,
        })
    return entries


# ---------------------------------------------------------------------------
# 本地工作台资产索引与绑定管理
# ---------------------------------------------------------------------------

def load_bindings(paths: ServerPaths) -> Dict[str, Any]:
    data = read_json(paths.bindings_file, None)
    if not isinstance(data, dict):
        return {"by_rel_path": {}, "by_sha1": {}, "by_crc32": {}}
    data.setdefault("by_rel_path", {})
    data.setdefault("by_sha1", {})
    data.setdefault("by_crc32", {})
    return data


def save_bindings(paths: ServerPaths, data: Dict[str, Any]) -> None:
    atomic_write_json(paths.bindings_file, data)


_SEQUEL_NUM_WORDS = {
    "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10",
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
    "i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x",
}


def _rom_title_consistent_with_noms(candidate_title: str, noms: List[str]) -> bool:
    """校验 raw.roms 中的 romfilename 标题是否与游戏正式标题 noms 一致，防止 SS 脏条目跨作串台。"""
    if not noms:
        return True
    cand_norm = normalize_title(candidate_title)
    if not cand_norm:
        return False
    cand_tokens = [t for t in re.findall(r"[a-z0-9]+", candidate_title.lower()) if t not in ("disc", "disk", "dvd", "cd")]
    if not cand_tokens:
        return False
    cand_set = set(cand_tokens)
    cand_nums = {t for t in cand_tokens if t in _SEQUEL_NUM_WORDS or t.isdigit()}

    for nom in noms:
        nom_norm = normalize_title(nom)
        if not nom_norm:
            continue
        if cand_norm == nom_norm:
            return True
        nom_tokens = [t for t in re.findall(r"[a-z0-9]+", nom.lower()) if t not in ("disc", "disk", "dvd", "cd")]
        if not nom_tokens:
            continue
        nom_nums = {t for t in nom_tokens if t in _SEQUEL_NUM_WORDS or t.isdigit()}
        if cand_nums != nom_nums:
            continue
        nom_set = set(nom_tokens)
        jaccard = len(cand_set & nom_set) / max(1, len(cand_set | nom_set))
        if jaccard >= 0.75:
            return True
    return False


def _extract_raw_rom_fingerprints(raw_json: Dict[str, Any]) -> Tuple[Set[str], Set[str], Set[str], List[str]]:
    crcs: Set[str] = set()
    sha1s: Set[str] = set()
    rom_titles: Set[str] = set()
    noms_list: List[str] = []
    jeu = (raw_json.get("response") or {}).get("jeu") if isinstance(raw_json, dict) else None
    if not isinstance(jeu, dict):
        return crcs, sha1s, rom_titles, noms_list
    if isinstance(jeu.get("nom"), str) and jeu["nom"].strip():
        noms_list.append(jeu["nom"].strip())
    for n in jeu.get("noms") or []:
        if isinstance(n, dict) and str(n.get("text") or "").strip():
            noms_list.append(str(n["text"]).strip())

    for rom in jeu.get("roms") or []:
        if not isinstance(rom, dict):
            continue
        c = str(rom.get("romcrc") or "").strip().lower()
        s = str(rom.get("romsha1") or "").strip().lower()
        rf = str(rom.get("romfilename") or "").strip()
        if c:
            crcs.add(c)
        if s:
            sha1s.add(s)
        if rf:
            stem = Path(rf).stem
            norm_stem = normalize_title(stem)
            if norm_stem and _rom_title_consistent_with_noms(stem, noms_list):
                rom_titles.add(norm_stem)
            parsed_rf = parse_rom_filename(rf)
            clean_en = parsed_rf.get("clean_title_en") or ""
            norm_clean = normalize_title(clean_en)
            if norm_clean and _rom_title_consistent_with_noms(clean_en, noms_list):
                rom_titles.add(norm_clean)
    return crcs, sha1s, rom_titles, noms_list


def _build_local_lookup_indexes(paths: ServerPaths, platform_id: str) -> Dict[str, Any]:
    """为单平台构建本地零网络反查索引：raw 指纹 -> ss_id、metadata 标题 -> ss_id、GameFAQs 对照。"""
    crc_to_ssid: Dict[str, str] = {}
    sha1_to_ssid: Dict[str, str] = {}
    title_to_ssid: Dict[str, str] = {}
    rom_title_to_ssids: Dict[str, Set[str]] = {}
    media_metas: Dict[str, Dict[str, Any]] = {}

    if paths.raw_dir.exists():
        for raw_file in paths.raw_dir.glob("*.json"):
            stem = raw_file.stem
            # 支持 `{platform}_{ss_id}.json` 或旧版 `{ss_id}.json`（仅 famicom）
            if stem.startswith(f"{platform_id}_"):
                ss_id = stem[len(platform_id) + 1:]
            elif platform_id == "famicom" and stem.isdigit():
                ss_id = stem
            else:
                continue
            raw_data = read_json(raw_file, {}) or {}
            crcs, sha1s, rom_titles, noms_list = _extract_raw_rom_fingerprints(raw_data)
            for c in crcs:
                crc_to_ssid.setdefault(c, ss_id)
            for s in sha1s:
                sha1_to_ssid.setdefault(s, ss_id)
            for nom in noms_list:
                norm_n = normalize_title(nom)
                if norm_n:
                    title_to_ssid.setdefault(norm_n, ss_id)
            for rt in rom_titles:
                rom_title_to_ssids.setdefault(rt, set()).add(ss_id)

    plat_media_dir = paths.media_dir / platform_id
    if plat_media_dir.exists():
        for gdir in plat_media_dir.iterdir():
            if not gdir.is_dir():
                continue
            meta_file = gdir / "metadata.json"
            meta = read_json(meta_file, None)
            if not isinstance(meta, dict):
                continue
            ss_id = str(meta.get("id") or gdir.name).strip()
            media_metas[ss_id] = meta
            cand_titles = [meta.get("title", "")]
            cand_titles.extend((meta.get("titles") or {}).values())
            for t in cand_titles:
                norm = normalize_title(t)
                if norm:
                    title_to_ssid.setdefault(norm, ss_id)

    cw_loaded = load_crosswalk(paths)
    cw_mappings = cw_loaded.get("mappings") or []
    gf_by_key: Dict[str, Dict[str, Any]] = {}
    if paths.gamefaqs_dir.exists():
        for gf_file in paths.gamefaqs_dir.glob("*.json"):
            gf_data = read_json(gf_file, None)
            if isinstance(gf_data, dict):
                gf_by_key[gf_file.stem] = gf_data

    # 把 crosswalk 已绑定的 GameFAQs 别名也纳入本地标题反查（兼容 list 与 dict 两种格式）
    norm_plat = normalize_gf_platform(platform_id)
    cw_by_ssid: Dict[str, Dict[str, Any]] = {}
    for val in cw_mappings:
        if not isinstance(val, dict):
            continue
        val_plat = normalize_gf_platform(val.get("ss_platform") or val.get("platform") or "")
        ss_id = str(val.get("ss_id") or val.get("screenscraper_id") or "").strip()
        gf_key = str(val.get("gamefaqs_key") or "").strip()
        if val_plat == norm_plat and ss_id:
            cw_by_ssid[ss_id] = val
            if gf_key in gf_by_key:
                gf_game = (gf_by_key[gf_key].get("game") or {})
                akas = [gf_game.get("title", "")]
                summary = gf_game.get("summary") if isinstance(gf_game.get("summary"), dict) else {}
                for _, alias_list in (summary.get("also_known_as") or {}).items():
                    if isinstance(alias_list, list):
                        akas.extend(alias_list)
                for t in akas:
                    norm = normalize_title(t)
                    if norm:
                        title_to_ssid.setdefault(norm, ss_id)

    # 仅把无歧义、未与正式标题冲突的 romfilename 清洗名补充进 title_to_ssid
    for rt, ssids in rom_title_to_ssids.items():
        if len(ssids) == 1 and rt not in title_to_ssid:
            title_to_ssid[rt] = next(iter(ssids))

    return {
        "crc_to_ssid": crc_to_ssid,
        "sha1_to_ssid": sha1_to_ssid,
        "title_to_ssid": title_to_ssid,
        "media_metas": media_metas,
        "crosswalk_by_ssid": cw_by_ssid,
        "gf_by_key": gf_by_key,
    }


ROM_TITLE_REGION_PRIORITY: Tuple[str, ...] = ("chs", "cht", "jp", "en")


def _pick_rom_title_zh(releases: List[Dict[str, Any]]) -> str:
    """按 CHS -> CHT -> JP -> EN 的 ROM 区域顺序提取中文显示名称。"""
    candidates = [
        r for r in releases
        if str(r.get("title_zh") or "").strip() and r.get("title_zh") != r.get("title_en")
    ]
    if not candidates:
        return ""
    priority_map = {reg: idx for idx, reg in enumerate(ROM_TITLE_REGION_PRIORITY)}
    best = min(
        candidates,
        key=lambda r: (
            priority_map.get(normalize_region(r.get("region")), len(ROM_TITLE_REGION_PRIORITY)),
            str(r.get("file_name") or ""),
        ),
    )
    return str(best["title_zh"]).strip()


def _format_release_date(raw: Any) -> str:
    s = str(raw or "").strip()
    if not s:
        return ""
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})$", s)
    if m:
        y, mo, d = m.groups()
        if mo == "00":
            return y
        if d == "00":
            return f"{y}-{mo}"
        return f"{y}-{mo}-{d}"
    digits = re.sub(r"\D", "", s)
    if len(digits) >= 8:
        y, mo, d = digits[:4], digits[4:6], digits[6:8]
        if mo == "00":
            return y
        if d == "00":
            return f"{y}-{mo}"
        return f"{y}-{mo}-{d}"
    if len(digits) == 6:
        return f"{digits[:4]}-{digits[4:6]}"
    if len(digits) >= 4:
        return digits[:4]
    return ""


def merge_work_metadata(
    platform_id: str,
    ss_game_id: str,
    releases: List[Dict[str, Any]],
    media_meta: Optional[Dict[str, Any]],
    gf_data: Optional[Dict[str, Any]],
    paths: ServerPaths,
) -> Dict[str, Any]:
    """按设计文档 §5 优先级融合 ROM 名 + ScreenScraper + GameFAQs + 人工 overrides。"""
    meta = media_meta or {}
    overrides = meta.get("overrides") if isinstance(meta.get("overrides"), dict) else {}
    titles = meta.get("titles") if isinstance(meta.get("titles"), dict) else {}
    synopses = meta.get("synopses") if isinstance(meta.get("synopses"), dict) else {}
    release_dates = meta.get("release_dates") if isinstance(meta.get("release_dates"), dict) else {}

    gf_game = (gf_data or {}).get("game") if isinstance((gf_data or {}).get("game"), dict) else {}
    gf_summary = gf_game.get("summary") if isinstance(gf_game.get("summary"), dict) else {}
    gf_stats = gf_game.get("community_stats") if isinstance(gf_game.get("community_stats"), dict) else {}

    # 1. 标题提取（ROM 中文名严格按 CHS -> CHT -> JP -> EN 优先级选取）
    rom_zh = _pick_rom_title_zh(releases)
    rom_en = next((r["clean_title_en"] for r in releases if r.get("clean_title_en")), "")
    title_zh = str(overrides.get("title_zh") or rom_zh or titles.get("zh") or titles.get("cn") or "").strip()
    title_en = str(overrides.get("title_en") or titles.get("us") or titles.get("ss") or gf_game.get("title") or rom_en or title_zh).strip()
    title_jp = str(overrides.get("title_jp") or titles.get("jp") or "").strip()

    display_title = title_zh or title_en or title_jp or "Untitled"
    sort_title = str(overrides.get("sort_title") or display_title).strip()
    pinyin_initial = chinese_pinyin_initial(display_title)

    # 2. 发售日期 (YYYY-MM-DD)、年份与厂商
    release_date = _format_release_date(overrides.get("release_date"))
    if not release_date:
        for reg in ("jp", "us", "eu", "wor"):
            cand = _format_release_date(release_dates.get(reg))
            if len(cand) == 10:
                release_date = cand
                break
        if not release_date:
            for reg in ("jp", "us", "eu", "wor", *release_dates.keys()):
                cand = _format_release_date(release_dates.get(reg))
                if cand:
                    release_date = cand
                    break
    if not release_date:
        release_date = _format_release_date(gf_summary.get("first_release"))

    year = overrides.get("year")
    if year is None and len(release_date) >= 4 and release_date[:4].isdigit():
        year = int(release_date[:4])
    if not release_date and year is not None:
        release_date = str(year)

    developer = str(overrides.get("developer") or meta.get("developer") or gf_summary.get("developer") or "").strip()
    publisher = str(overrides.get("publisher") or meta.get("publisher") or gf_summary.get("publisher") or "").strip()

    genres = overrides.get("genres")
    if not isinstance(genres, list) or not genres:
        genres = list(meta.get("genres") or [])
        if not genres and isinstance(gf_summary.get("genre"), dict):
            for k in ("main", "sub"):
                gv = str(gf_summary["genre"].get(k) or "").strip()
                if gv and gv not in genres:
                    genres.append(gv)

    players = str(overrides.get("players") or meta.get("players") or "").strip()
    rating_ss = str(meta.get("rating") or "").strip()
    rating_gf = None
    if isinstance(gf_stats.get("rating"), dict) and gf_stats["rating"].get("score") is not None:
        try:
            rating_gf = float(gf_stats["rating"]["score"])
        except (TypeError, ValueError):
            rating_gf = None
    metascore = gf_stats.get("metascore") if isinstance(gf_stats.get("metascore"), int) else None

    synopsis = str(
        overrides.get("synopsis")
        or synopses.get("zh")
        or synopses.get("cn")
        or synopses.get("en")
        or gf_summary.get("description")
        or next(iter(synopses.values()), "")
    ).strip()

    # 3. 默认展示区域与实际可用媒体汇总
    preferred_rom_reg = releases[0]["region"] if releases else "wor"
    cand_regions = media_region_candidates(preferred_rom_reg)
    inv = meta.get("media_inventory") or []
    avail_regions = list(meta.get("regions_available") or [])
    cover_regions = {
        normalize_region(it.get("region"))
        for it in inv
        if it.get("type") in ("box2dfront", "box3d") and it.get("region")
    }
    raw_override_region = str(meta.get("default_region") or "").strip()
    override_region = normalize_region(raw_override_region) if raw_override_region else ""
    if override_region and override_region in avail_regions:
        default_region = override_region
    else:
        cover_order = [r for r in cand_regions if r in cover_regions]
        real_cover_order = [r for r in cover_order if r not in ("wor", "ss")]
        if real_cover_order or cover_order:
            default_region = (real_cover_order or cover_order)[0]
        else:
            default_region = next((r for r in cand_regions if r in avail_regions), cand_regions[0] if cand_regions else "wor")

    media_summary: Dict[str, str] = {}
    if ss_game_id:
        gdir = paths.media_dir / platform_id / ss_game_id
        summary_regions = media_region_candidates(default_region)
        media_summary["miximage"] = f"/media/{platform_id}/{ss_game_id}/miximage_{default_region}.webp"
        if gdir.exists():
            for mtype in ("wheel", "fanart", "screenshot", "box3d", "box2dfront", "box2dback", "box2dside", "support", "video", "manual"):
                picked = _pick_downloaded_asset(gdir, inv, mtype, summary_regions)
                if picked:
                    media_summary[mtype] = f"/media/{platform_id}/{ss_game_id}/{picked}"

    return {
        "title_zh": title_zh,
        "title_en": title_en,
        "title_jp": title_jp,
        "sort_title": sort_title,
        "pinyin_initial": pinyin_initial,
        "year": year,
        "release_date": release_date,
        "developer": developer,
        "publisher": publisher,
        "genres": genres,
        "players": players,
        "rating_ss": rating_ss,
        "rating_gf": rating_gf,
        "metascore": metascore,
        "synopsis": synopsis,
        "default_region": default_region,
        "regions": sorted({r["region"] for r in releases} | set(avail_regions)),
        "media_summary": media_summary,
    }


def _pick_downloaded_asset(gdir: Path, inventory: List[Dict[str, Any]], mtype: str, region_order: List[str]) -> str:
    """统一复用 Miximage 的媒体选择逻辑，返回文件名。"""
    from server.miximage import _pick_media_file

    picked = _pick_media_file(gdir, inventory, mtype, region_order)
    return picked.name if picked else ""


def _resolve_gamefaqs_for_work(
    platform_id: str,
    ss_game_id: str,
    media_meta: Optional[Dict[str, Any]],
    indexes: Dict[str, Any],
) -> Tuple[str, str, Optional[Dict[str, Any]]]:
    gf_key = str((media_meta or {}).get("gamefaqs_key") or "").strip()
    gf_id = str((media_meta or {}).get("gamefaqs_id") or "").strip()
    if not gf_key and ss_game_id:
        val = (indexes.get("crosswalk_by_ssid") or {}).get(str(ss_game_id))
        if isinstance(val, dict):
            gf_key = str(val.get("gamefaqs_key") or "").strip()
            gf_id = str(val.get("gamefaqs_id") or gf_id).strip()
    gf_data = indexes["gf_by_key"].get(gf_key) if gf_key else None
    return gf_key, gf_id, gf_data


def scan_platform(
    paths: ServerPaths,
    db: LibraryDB,
    platform_id: str,
    *,
    enable_scrape: bool = False,
    ss_service: Optional[ScreenScraperService] = None,
    logger: Optional[Callable[[str], None]] = None,
    should_stop: Optional[Callable[[], bool]] = None,
) -> Dict[str, Any]:
    """扫描单个平台目录，完成四级 ss_id 绑定与同 ss_id 自动合并。"""
    if should_stop and should_stop():
        return {"platform_id": platform_id, "works": 0, "releases": 0, "merged_hits": 0,
                "scraped": 0, "cancelled": True}
    paths.ensure_data_dirs()
    platform_dir = paths.roms_root / platform_id
    if not platform_dir.exists() or not platform_dir.is_dir():
        db.replace_platform_catalog(platform_id, [], [])
        return {"platform_id": platform_id, "works": 0, "releases": 0, "merged_hits": 0, "scraped": 0}

    fp_cache = db.get_platform_fingerprint_cache(platform_id)
    entries = _collect_platform_rom_entries(platform_dir, platform_id, paths.roms_root, fp_cache=fp_cache)
    bindings = load_bindings(paths)
    indexes = _build_local_lookup_indexes(paths, platform_id)
    ss = ss_service or ScreenScraperService(paths)
    can_scrape = enable_scrape and ss.is_configured()

    grouped_releases: Dict[str, List[Dict[str, Any]]] = {}
    work_meta_hints: Dict[str, Dict[str, Any]] = {}
    merged_hits = 0
    scraped_count = 0

    for entry in entries:
        rel_path = entry["rel_path"]
        crc32 = entry["crc32"].lower()
        sha1 = entry["sha1"].lower()
        clean_norm = normalize_title(entry["clean_title_en"])

        ss_id = ""
        bind_status = "unbound"
        match_source = "unbound"
        match_conf = 0.0
        split_group = ""

        # Level 1: bindings.json（人工/历史持久化绑定）
        b_rec = (
            bindings["by_rel_path"].get(rel_path)
            or (bindings["by_sha1"].get(sha1) if sha1 else None)
            or (bindings["by_crc32"].get(crc32) if crc32 else None)
        )
        if isinstance(b_rec, dict) and b_rec.get("platform_id", platform_id) == platform_id:
            if b_rec.get("split_work_key"):
                split_group = str(b_rec["split_work_key"])
                match_source = "manual_split"
                match_conf = 1.0
            elif b_rec.get("ss_game_id"):
                ss_id = str(b_rec["ss_game_id"])
                bind_status = str(b_rec.get("bind_status") or "bound")
                match_source = "binding"
                match_conf = 1.0

        # Level 2: 本地 raw/*.json 指纹 + media/gamefaqs 标题别名反查（零网络）
        if not ss_id and not split_group:
            if sha1 and sha1 in indexes["sha1_to_ssid"]:
                ss_id = indexes["sha1_to_ssid"][sha1]
                bind_status, match_source, match_conf = "bound", "local_raw_sha1", 1.0
            elif crc32 and crc32 in indexes["crc_to_ssid"]:
                ss_id = indexes["crc_to_ssid"][crc32]
                bind_status, match_source, match_conf = "bound", "local_raw_crc", 1.0
            elif clean_norm and clean_norm in indexes["title_to_ssid"]:
                ss_id = indexes["title_to_ssid"][clean_norm]
                bind_status, match_source, match_conf = "bound", "local_title", 0.92

        # Level 3: 在线 ScreenScraper 刮削（仅本地未中且开启刮削时）
        scraped_jeu: Optional[Dict[str, Any]] = None
        if not ss_id and not split_group and can_scrape:
            scraped_jeu = ss.lookup_by_fingerprint(
                platform_id,
                crc32=crc32,
                sha1=sha1,
                size=entry["inner_size"],
                romnom=entry["inner_name"],
            )
            if scraped_jeu:
                ss_id = str(scraped_jeu["id"])
                bind_status, match_source, match_conf = "bound", "ss_fingerprint", 1.0
            else:
                for rn in build_romnom_candidates(
                    platform_id,
                    file_name=entry["file_name"],
                    inner_name=entry["inner_name"],
                    clean_title_en=entry["clean_title_en"],
                ):
                    rn_jeu = ss.lookup_by_romnom(
                        platform_id,
                        rn,
                        expected_title=entry["clean_title_en"],
                    )
                    if rn_jeu:
                        scraped_jeu = rn_jeu
                        ss_id = str(rn_jeu["id"])
                        bind_status, match_source, match_conf = "bound", "ss_romnom", 0.95
                        break
            if not scraped_jeu:
                cands = ss.search_by_name(platform_id, entry["clean_title_en"])
                best_jeu, best_score = _pick_best_ss_candidate(cands, entry["clean_title_en"])
                if best_jeu and best_score >= 0.88:
                    ss_id = str(best_jeu["id"])
                    scraped_jeu = best_jeu
                    bind_status, match_source, match_conf = "bound", "ss_name_auto", best_score
                elif best_jeu and best_score >= 0.72:
                    ss_id = str(best_jeu["id"])
                    scraped_jeu = best_jeu
                    bind_status, match_source, match_conf = "pending_confirm", "ss_name_candidate", best_score

            if ss_id and scraped_jeu:
                scraped_count += 1
                cfg_regions = load_server_config(paths).get("fetch_regions") or list(DEFAULT_FETCH_REGIONS)
                target_regs = list(cfg_regions) + list(media_region_candidates(entry["region"])[:2])
                if ss_id in indexes["media_metas"]:
                    # 已存在：仅增量补下载缺失区域
                    ss.download_missing_regions(platform_id, ss_id, target_regs, jeu=scraped_jeu, logger=logger)
                else:
                    ss.download_missing_regions(platform_id, ss_id, target_regs, jeu=scraped_jeu, logger=logger)
                indexes["media_metas"][ss_id] = read_json(paths.media_dir / platform_id / ss_id / "metadata.json", {}) or {}

        # 若命中的 ss_id 已存在但当前 ROM 对应首选区素材尚未下，在线开启时顺带增量补图
        if ss_id and can_scrape and scraped_jeu is None:
            meta_existing = indexes["media_metas"].get(ss_id)
            if meta_existing:
                pref_regs = media_region_candidates(entry["region"])[:2]
                avail = set(meta_existing.get("regions_available") or [])
                inv = meta_existing.get("media_inventory") or []
                needs_fetch = any(
                    r in avail and not any(it.get("region") == r and it.get("downloaded") for it in inv)
                    for r in pref_regs
                )
                if needs_fetch:
                    ss.download_missing_regions(platform_id, ss_id, pref_regs, logger=logger)
                    indexes["media_metas"][ss_id] = read_json(paths.media_dir / platform_id / ss_id / "metadata.json", {}) or {}

        # 确定聚合 work_key
        if split_group:
            work_key = split_group
        elif ss_id:
            work_key = f"ss::{platform_id}::{ss_id}"
            if work_key in grouped_releases:
                merged_hits += 1
        else:
            slug = safe_segment(re.sub(r"[^a-z0-9]+", "-", entry["clean_title_en"].lower()).strip("-") or "game", 48)
            digest = hashlib.sha1(f"{platform_id}::{clean_norm or entry['base']}".encode("utf-8")).hexdigest()[:8]
            work_key = f"unbound::{platform_id}::{slug}__{digest}"
            if work_key in grouped_releases:
                merged_hits += 1

        rel_id = hashlib.sha1(rel_path.encode("utf-8")).hexdigest()[:16]
        rel_record = {
            "id": rel_id,
            "work_key": work_key,
            "platform_id": platform_id,
            "rel_path": rel_path,
            "file_name": entry["file_name"],
            "file_size": entry["file_size"],
            "file_mtime": entry["file_mtime"],
            "is_zip": entry["is_zip"],
            "inner_name": entry["inner_name"],
            "inner_size": entry["inner_size"],
            "crc32": entry["crc32"],
            "sha1": entry["sha1"],
            "quick_fp": entry["quick_fp"],
            "region": entry["region"],
            "title_en": entry["title_en"],
            "clean_title_en": entry["clean_title_en"],
            "title_zh": entry["title_zh"],
            "edition_tags": entry["edition_tags"],
            "companion_files": entry["companion_files"],
            "match_source": match_source,
            "match_confidence": match_conf,
            "scanned_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        }
        grouped_releases.setdefault(work_key, []).append(rel_record)
        work_meta_hints[work_key] = {"ss_game_id": ss_id, "bind_status": bind_status}

    # 生成融合后的 works 列表写入 SQLite
    works_out: List[Dict[str, Any]] = []
    releases_out: List[Dict[str, Any]] = []

    for work_key, rels in grouped_releases.items():
        hint = work_meta_hints[work_key]
        ss_id = hint["ss_game_id"]
        media_meta = indexes["media_metas"].get(ss_id) if ss_id else None
        gf_key, gf_id, gf_data = _resolve_gamefaqs_for_work(platform_id, ss_id, media_meta, indexes)
        merged = merge_work_metadata(platform_id, ss_id, rels, media_meta, gf_data, paths)

        works_out.append({
            "work_key": work_key,
            "platform_id": platform_id,
            "ss_game_id": ss_id,
            "gamefaqs_key": gf_key,
            "gamefaqs_id": gf_id,
            "bind_status": hint["bind_status"],
            **merged,
        })
        releases_out.extend(rels)

    db.replace_platform_catalog(platform_id, works_out, releases_out)
    return {
        "platform_id": platform_id,
        "works": len(works_out),
        "releases": len(releases_out),
        "merged_hits": merged_hits,
        "scraped": scraped_count,
    }


def scan_all_platforms(
    paths: ServerPaths,
    db: LibraryDB,
    *,
    platform_filter: Optional[str] = None,
    enable_scrape: bool = False,
    progress_cb: Optional[Callable[[Dict[str, Any]], None]] = None,
    should_stop: Optional[Callable[[], bool]] = None,
) -> Dict[str, Any]:
    """扫描所有（或指定）平台，只读读取 paths.roms_root。"""
    paths.ensure_data_dirs()
    ss = ScreenScraperService(paths)
    targets = [platform_filter] if platform_filter else sorted(PLATFORM_CATALOG.keys())
    summary = {"platforms_scanned": 0, "works": 0, "releases": 0, "merged_hits": 0, "scraped": 0,
               "details": [], "cancelled": False}

    for idx, pid in enumerate(targets, start=1):
        if should_stop and should_stop():
            summary["cancelled"] = True
            break
        if pid not in PLATFORM_CATALOG:
            continue
        if progress_cb:
            progress_cb({"current": idx - 1, "total": len(targets), "platform_id": pid, "label": f"正在扫描 {pid}...", **summary})
        res = scan_platform(paths, db, pid, enable_scrape=enable_scrape, ss_service=ss)
        summary["platforms_scanned"] += 1
        summary["works"] += res["works"]
        summary["releases"] += res["releases"]
        summary["merged_hits"] += res["merged_hits"]
        summary["scraped"] += res["scraped"]
        summary["details"].append(res)
        if progress_cb:
            progress_cb({"current": idx, "total": len(targets), "platform_id": pid, "label": f"已完成 {pid}", **summary})

    return summary


def _pick_best_ss_candidate(cands: List[Dict[str, Any]], target_title: str) -> Tuple[Optional[Dict[str, Any]], float]:
    norm_target = normalize_title(target_title)
    main_part = re.split(r"\s+(?:-|—|–|:|/)\s+|[:：]\s*", str(target_title or ""), maxsplit=1)[0]
    norm_main = normalize_title(main_part) if len(normalize_title(main_part)) >= 4 else ""
    if not norm_target:
        return None, 0.0
    best_jeu = None
    best_score = 0.0
    for jeu in cands:
        for nom in jeu.get("noms") or []:
            if not isinstance(nom, dict):
                continue
            cand_norm = normalize_title(nom.get("text") or "")
            if not cand_norm:
                continue
            score = SequenceMatcher(None, norm_target, cand_norm).ratio()
            if norm_main and norm_main != norm_target:
                main_score = SequenceMatcher(None, norm_main, cand_norm).ratio() * 0.96
                if main_score > score:
                    score = main_score
            if not sequel_numbers_compatible(target_title, str(nom.get("text") or "")):
                score *= 0.55
            if score > best_score:
                best_score = score
                best_jeu = jeu
    return best_jeu, best_score


def _build_search_queries(raw_title: str) -> List[str]:
    cleaned = re.sub(r"\s*\((?:Reboot|Remastered|HD|Rev\s*\w+|Unl)\)", "", str(raw_title or ""), flags=re.IGNORECASE)
    cleaned = re.sub(r"\s+(?:HD Edition|for Nintendo 3DS|for 3DS)$", "", cleaned, flags=re.IGNORECASE).strip(" -_:")
    queries: List[str] = []
    if cleaned:
        queries.append(cleaned)
    no_dash = re.sub(r"\s*[-:]\s*", " ", cleaned).strip()
    if no_dash and no_dash not in queries:
        queries.append(no_dash)
    if " - " in cleaned:
        head = cleaned.split(" - ", 1)[0].strip()
        if len(head) >= 4 and head not in queries:
            queries.append(head)
    return queries


def scrape_single_work(
    paths: ServerPaths,
    db: LibraryDB,
    work_key: str,
    *,
    manual_ss_id: str = "",
    target_regions: Optional[Iterable[str]] = None,
    media_types: Optional[Iterable[str]] = None,
    region_priority: Optional[Iterable[str]] = None,
    overwrite: bool = False,
    build_miximage: bool = True,
    refresh_index: bool = True,
    ss_service: Optional[ScreenScraperService] = None,
    progress_cb: Optional[Callable[[Dict[str, Any]], None]] = None,
    logger: Optional[Callable[[str], None]] = None,
    should_stop: Optional[Callable[[], bool]] = None,
) -> Dict[str, Any]:
    """针对单款作品触发 ScreenScraper 刮削并落盘绑定（支持选定候选、区域/媒体过滤与阶段进度回调）。"""
    from server.miximage import ensure_miximage

    if should_stop and should_stop():
        return {"ok": False, "status": "cancelled", "error": "cancelled", "work_key": work_key}

    def _emit(cur: int, total: int, label: str, **extra: Any) -> None:
        if progress_cb:
            payload: Dict[str, Any] = {"current": cur, "total": total, "label": label}
            payload.update(extra)
            progress_cb(payload)

    work = db.get_work(work_key)
    if not work:
        return {"ok": False, "work_key": work_key, "status": "not_found_in_db"}

    disp_title = work.get("title_zh") or work.get("title_en") or work.get("title_jp") or work_key

    pid = work["platform_id"]
    if not PLATFORM_CATALOG.get(pid, {}).get("ss_id"):
        return {"ok": False, "work_key": work_key, "platform_id": pid, "status": "no_ss_system_id"}

    ss = ss_service or ScreenScraperService(paths)
    if not ss.is_configured():
        return {"ok": False, "work_key": work_key, "platform_id": pid, "status": "ss_not_configured"}

    rels = work.get("releases") or []
    first_rel = rels[0] if rels else {}
    rom_reg = normalize_region(first_rel.get("region") or "wor")
    if target_regions is not None:
        picked_regs = [normalize_region(r) for r in target_regions if str(r).strip()]
        target_regs = picked_regs or list(DEFAULT_FETCH_REGIONS)
    else:
        cfg_regions = load_server_config(paths).get("fetch_regions") or list(DEFAULT_FETCH_REGIONS)
        target_regs = list(cfg_regions) + list(media_region_candidates(rom_reg)[:2])

    ss_id = str(manual_ss_id or work.get("ss_game_id") or "").strip()
    bind_status = "bound" if manual_ss_id else (work.get("bind_status") or "bound")
    match_source = "manual_select" if manual_ss_id else "existing"
    jeu: Optional[Dict[str, Any]] = None

    _emit(8, 100, "正在查询 ScreenScraper 游戏资料...", stage="查询资料", title=disp_title)
    if manual_ss_id:
        jeu = ss.fetch_game_by_id(pid, manual_ss_id)
        if not jeu:
            return {"ok": False, "work_key": work_key, "platform_id": pid, "status": "ss_id_not_found", "error": f"ScreenScraper 未找到 ID={manual_ss_id}"}
    elif not ss_id:
        crc = str(first_rel.get("crc32") or "")
        sha1 = str(first_rel.get("sha1") or "")
        fsize = int(first_rel.get("inner_size") or first_rel.get("file_size") or 0)
        fname = str(first_rel.get("inner_name") or first_rel.get("file_name") or "")
        if crc or sha1:
            jeu = ss.lookup_by_fingerprint(pid, crc32=crc, sha1=sha1, size=fsize, romnom=fname)
            if jeu:
                ss_id = str(jeu["id"])
                bind_status, match_source = "bound", "ss_fingerprint"

        # 哈希未中（如汉化/改版包或街机短包）：用纯 romnom 请求 jeuInfos 匹配 SS romfilename
        if not ss_id:
            romnom_cands = build_romnom_candidates(
                pid,
                file_name=str(first_rel.get("file_name") or ""),
                inner_name=str(first_rel.get("inner_name") or ""),
                clean_title_en=str(work.get("title_en") or ""),
            )
            for rn in romnom_cands:
                jeu = ss.lookup_by_romnom(
                    pid,
                    rn,
                    expected_title=str(work.get("title_en") or ""),
                )
                if jeu:
                    ss_id = str(jeu["id"])
                    bind_status, match_source = "bound", "ss_romnom"
                    break

        if not ss_id:
            parsed = parse_rom_filename(str(first_rel.get("file_name") or work.get("title_en") or ""))
            base_query = parsed.get("clean_title_en") or work.get("title_en") or ""
            for q_str in _build_search_queries(base_query):
                cands = ss.search_by_name(pid, q_str)
                best_jeu, score = _pick_best_ss_candidate(cands, base_query)
                if best_jeu and score >= 0.72:
                    jeu = best_jeu
                    ss_id = str(best_jeu["id"])
                    bind_status = "bound" if score >= 0.88 else "pending_confirm"
                    match_source = f"ss_name({score:.2f})"
                    break

    if not ss_id:
        return {
            "ok": False,
            "work_key": work_key,
            "platform_id": pid,
            "title": work.get("title_zh") or work.get("title_en"),
            "status": "not_matched",
        }

    _emit(20, 100, f"已锁定 SS #{ss_id}，准备下载所选媒体...", stage="已匹配", title=disp_title, ss_id=ss_id, match_source=match_source)

    def _dl_progress(p: Dict[str, Any]) -> None:
        tot = max(1, int(p.get("total") or 0))
        cur = int(p.get("current") or 0)
        pct = 20 + int(round((cur / tot) * 70))
        _emit(
            min(90, pct),
            100,
            str(p.get("label") or f"正在下载媒体 ({cur}/{tot})..."),
            stage="下载媒体",
            title=disp_title,
            ss_id=ss_id,
            filename=str(p.get("filename") or ""),
            file_current=cur,
            file_total=tot,
        )

    dl_kwargs: Dict[str, Any] = {"jeu": jeu, "logger": logger}
    if media_types is not None:
        dl_kwargs["media_types"] = media_types
    if region_priority is not None:
        dl_kwargs["region_priority"] = region_priority
    if overwrite:
        dl_kwargs["overwrite"] = True
    if progress_cb is not None:
        dl_kwargs["progress_cb"] = _dl_progress

    downloaded = ss.download_missing_regions(
        pid,
        ss_id,
        target_regs,
        **dl_kwargs,
    )

    if refresh_index:
        _emit(93, 100, "正在更新 bindings.json 并刷新索引...", stage="写入索引", title=disp_title, ss_id=ss_id, filename="", file_current=0, file_total=0)
        # 持久化绑定到 bindings.json，确保重扫自动合并
        bindings = load_bindings(paths)
        for r in rels:
            rec = {
                "platform_id": pid,
                "ss_game_id": ss_id,
                "bind_status": bind_status,
                "updated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            }
            bindings["by_rel_path"][r["rel_path"]] = rec
            if r.get("sha1"):
                bindings["by_sha1"][r["sha1"].lower()] = rec
            if r.get("crc32"):
                bindings["by_crc32"][r["crc32"].lower()] = rec
        save_bindings(paths, bindings)

        # 刷新本平台索引，实现同 ss_id 自动合并
        scan_platform(paths, db, pid, enable_scrape=False, ss_service=ss)
        new_work_key = f"ss::{pid}::{ss_id}"
        updated_work = db.get_work(new_work_key)
    else:
        _emit(93, 100, "已绑定作品，跳过索引重建，准备合成图片...", stage="整理媒体", title=disp_title, ss_id=ss_id, filename="", file_current=0, file_total=0)
        new_work_key = work_key
        updated_work = work
    def_reg = (updated_work or {}).get("default_region") or rom_reg
    mix_path = None
    if build_miximage:
        _emit(97, 100, "正在合成 Artbook Miximage...", stage="合成 Miximage", title=disp_title, ss_id=ss_id, filename="", file_current=0, file_total=0)
        mix_path = ensure_miximage(paths, pid, ss_id, def_reg, force=bool(overwrite))

    _emit(100, 100, f"刮削完成！SS #{ss_id}（新增/更新 {downloaded} 个媒体）", stage="完成", title=disp_title, ss_id=ss_id, matched=True, filename="", file_current=0, file_total=0)
    return {
        "ok": True,
        "platform_id": pid,
        "old_work_key": work_key,
        "work_key": new_work_key,
        "ss_game_id": ss_id,
        "bind_status": bind_status,
        "match_source": match_source,
        "downloaded_files": downloaded,
        "miximage_built": bool(mix_path),
        "title": (updated_work or {}).get("title_zh") or (updated_work or {}).get("title_en") or "",
    }


def scrape_first_per_platform(
    paths: ServerPaths,
    db: LibraryDB,
    *,
    ss_service: Optional[ScreenScraperService] = None,
    progress_cb: Optional[Callable[[Dict[str, Any]], None]] = None,
    skip_existing: bool = True,
    should_stop: Optional[Callable[[], bool]] = None,
) -> Dict[str, Any]:
    """按当前已扫描到的活跃平台，仅刮削每个平台的第一款作品（单平台出错不中断整批）。"""
    from server.miximage import ensure_miximage

    ss = ss_service or ScreenScraperService(paths)
    if not ss.is_configured():
        return {"ok": False, "error": "ScreenScraper credentials not configured in _server/.env", "items": []}

    counts = db.platform_counts()
    active_pids = [pid for pid in PLATFORM_CATALOG if int(counts.get(pid, {}).get("work_count") or 0) > 0]
    items: List[Dict[str, Any]] = []
    matched = 0
    cancelled = False

    for idx, pid in enumerate(active_pids, start=1):
        if should_stop and should_stop():
            cancelled = True
            break
        works = db.list_works(pid)
        if not works:
            continue
        first_w = works[0]
        existing_sid = str(first_w.get("ss_game_id") or "").strip()
        if (
            skip_existing
            and first_w.get("bind_status") == "bound"
            and existing_sid
            and (paths.media_dir / pid / existing_sid / "metadata.json").exists()
        ):
            mix_path = ensure_miximage(paths, pid, existing_sid, first_w.get("default_region") or "wor")
            res = {
                "ok": True,
                "platform_id": pid,
                "work_key": first_w["work_key"],
                "ss_game_id": existing_sid,
                "bind_status": "bound",
                "match_source": "already_bound",
                "downloaded_files": 0,
                "miximage_built": bool(mix_path),
                "title": first_w.get("title_zh") or first_w.get("title_en") or "",
            }
        else:
            try:
                res = scrape_single_work(paths, db, first_w["work_key"], ss_service=ss)
            except Exception as exc:
                res = {
                    "ok": False,
                    "platform_id": pid,
                    "work_key": first_w["work_key"],
                    "title": first_w.get("title_zh") or first_w.get("title_en") or "",
                    "status": "error",
                    "error": redact_secrets(str(exc)),
                }
            time.sleep(0.35)

        items.append(res)
        if res.get("ok"):
            matched += 1
        if progress_cb:
            progress_cb({"current": idx, "total": len(active_pids), "platform_id": pid, "matched": matched})

    return {
        "ok": True,
        "platforms_total": len(active_pids),
        "matched": matched,
        "items": items,
        "cancelled": cancelled,
    }


def scrape_platform_unbound(
    paths: ServerPaths,
    db: LibraryDB,
    platform_id: str,
    *,
    ss_service: Optional[ScreenScraperService] = None,
    progress_cb: Optional[Callable[[Dict[str, Any]], None]] = None,
    media_types: Optional[Iterable[str]] = None,
    target_regions: Optional[Iterable[str]] = None,
    region_priority: Optional[Iterable[str]] = None,
    overwrite: bool = False,
    include_bound: bool = False,
    refresh_index: bool = True,
    should_stop: Optional[Callable[[], bool]] = None,
) -> Dict[str, Any]:
    """刮削指定平台作品；默认只处理未绑定作品，include_bound 时改为补全已绑定作品。"""
    ss = ss_service or ScreenScraperService(paths)
    if not ss.is_configured():
        return {"ok": False, "error": "ScreenScraper credentials not configured in _server/.env"}
    if not PLATFORM_CATALOG.get(platform_id, {}).get("ss_id"):
        return {"ok": False, "error": f"平台 {platform_id} 暂无 ScreenScraper system_id"}

    works = db.list_works(platform_id)
    if include_bound:
        targets = [w for w in works if w.get("bind_status") == "bound" and w.get("ss_game_id")]
    else:
        targets = [w for w in works if w.get("bind_status") != "bound" or not w.get("ss_game_id")]
    matched = 0
    cancelled = False
    items: List[Dict[str, Any]] = []
    verb = "补全" if include_bound else "刮削"

    for idx, w in enumerate(targets, start=1):
        if should_stop and should_stop():
            cancelled = True
            break
        title = w.get("title_zh") or w.get("title_en") or w["work_key"]
        if progress_cb:
            progress_cb({
                "current": idx - 1,
                "total": len(targets),
                "matched": matched,
                "stage": "匹配中",
                "title": title,
                "filename": "",
                "file_current": 0,
                "file_total": 0,
                "label": f"正在{verb} {title}...",
            })

        def _on_single(p: Dict[str, Any], _title: str = title, _idx: int = idx) -> None:
            if not progress_cb:
                return
            progress_cb({
                "current": _idx - 1,
                "total": len(targets),
                "matched": matched,
                "stage": str(p.get("stage") or "处理中"),
                "title": _title,
                "filename": str(p.get("filename") or ""),
                "file_current": int(p.get("file_current") or 0),
                "file_total": int(p.get("file_total") or 0),
                "label": str(p.get("label") or ""),
            })

        try:
            res = scrape_single_work(
                paths,
                db,
                w["work_key"],
                ss_service=ss,
                progress_cb=_on_single,
                media_types=media_types,
                target_regions=target_regions,
                region_priority=region_priority,
                overwrite=overwrite,
                refresh_index=refresh_index,
            )
        except Exception as exc:
            res = {"ok": False, "work_key": w["work_key"], "title": title, "status": "error", "error": redact_secrets(str(exc))}
        items.append(res)
        if res.get("ok"):
            matched += 1
        if progress_cb:
            stage = "已匹配" if res.get("ok") else ("未匹配" if res.get("status") == "not_matched" else "失败")
            progress_cb({
                "current": idx,
                "total": len(targets),
                "matched": matched,
                "stage": stage,
                "title": title,
                "filename": "",
                "file_current": 0,
                "file_total": 0,
                "label": f"{title} · {stage}",
            })
        time.sleep(0.25)

    if include_bound and targets:
        if progress_cb:
            progress_cb({
                "current": len(targets),
                "total": len(targets),
                "matched": matched,
                "stage": "整理媒体",
                "title": "",
                "filename": "",
                "file_current": 0,
                "file_total": 0,
                "label": "正在刷新平台媒体索引（更新 fanart / 背景图缓存）...",
            })
        scan_platform(paths, db, platform_id, enable_scrape=False, ss_service=ss)

    return {
        "ok": True,
        "platform_id": platform_id,
        "total": len(targets),
        "matched": matched,
        "items": items,
        "cancelled": cancelled,
    }


def scrape_all_platforms(
    paths: ServerPaths,
    db: LibraryDB,
    *,
    mode: str = "configured",
    ss_service: Optional[ScreenScraperService] = None,
    progress_cb: Optional[Callable[[Dict[str, Any]], None]] = None,
    media_types: Optional[Iterable[str]] = None,
    target_regions: Optional[Iterable[str]] = None,
    region_priority: Optional[Iterable[str]] = None,
    should_stop: Optional[Callable[[], bool]] = None,
    platform_ids: Optional[Iterable[str]] = None,
) -> Dict[str, Any]:
    """跨全部平台执行刮削/快速/补全；按平台复用单平台任务与进度。"""
    ss = ss_service or ScreenScraperService(paths)
    if not ss.is_configured():
        return {"ok": False, "error": "ScreenScraper credentials not configured in _server/.env"}
    include_bound = mode in ("fill", "fill_quick", "fill_full")
    counts = db.platform_counts()
    only = set(platform_ids) if platform_ids is not None else None
    platform_plan: List[Tuple[str, int]] = []
    total = 0
    for pid in PLATFORM_CATALOG:
        if only is not None and pid not in only:
            continue
        if int(counts.get(pid, {}).get("work_count") or 0) <= 0:
            continue
        works = db.list_works(pid)
        if include_bound:
            cnt = sum(1 for w in works if w.get("bind_status") == "bound" and w.get("ss_game_id"))
        else:
            cnt = sum(1 for w in works if w.get("bind_status") != "bound" or not w.get("ss_game_id"))
        if cnt:
            platform_plan.append((pid, cnt))
            total += cnt

    if total == 0:
        return {"ok": True, "mode": mode, "platforms": 0, "total": 0, "matched": 0, "items": [], "errors": []}

    if progress_cb:
        progress_cb({
            "current": 0,
            "total": total,
            "matched": 0,
            "stage": "准备中",
            "title": "",
            "filename": "",
            "file_current": 0,
            "file_total": 0,
            "label": f"全局任务：共 {len(platform_plan)} 个平台 / {total} 款作品",
        })

    offset = 0
    matched = 0
    cancelled = False
    items: List[Dict[str, Any]] = []
    errors: List[Dict[str, Any]] = []
    for pid, _cnt in platform_plan:
        if should_stop and should_stop():
            cancelled = True
            break
        base_matched = matched

        def _forward(p: Dict[str, Any], _offset: int = offset, _base: int = base_matched) -> None:
            if not progress_cb:
                return
            progress_cb({
                "current": _offset + int(p.get("current") or 0),
                "total": total,
                "matched": _base + int(p.get("matched") or 0),
                "stage": str(p.get("stage") or "处理中"),
                "title": str(p.get("title") or ""),
                "filename": str(p.get("filename") or ""),
                "file_current": int(p.get("file_current") or 0),
                "file_total": int(p.get("file_total") or 0),
                "label": str(p.get("label") or ""),
                "platform_id": pid,
            })

        try:
            res = scrape_platform_unbound(
                paths,
                db,
                pid,
                ss_service=ss,
                progress_cb=_forward,
                media_types=media_types,
                target_regions=target_regions,
                region_priority=region_priority,
                include_bound=include_bound,
                refresh_index=not include_bound,
                should_stop=should_stop,
            )
        except Exception as exc:
            res = {"ok": False, "error": redact_secrets(str(exc)), "total": 0, "matched": 0, "items": []}
        if not res.get("ok"):
            errors.append({"platform_id": pid, "error": res.get("error") or "failed"})
        matched += int(res.get("matched") or 0)
        offset += int(res.get("total") or _cnt)
        items.extend(res.get("items") or [])

    if progress_cb:
        progress_cb({
            "current": total,
            "total": total,
            "matched": matched,
            "stage": "完成",
            "title": "",
            "filename": "",
            "file_current": 0,
            "file_total": 0,
            "label": f"全局任务完成：成功 {matched}/{total}",
        })
    return {
        "ok": True,
        "mode": mode,
        "platforms": len(platform_plan),
        "total": total,
        "matched": matched,
        "items": items,
        "errors": errors,
        "cancelled": cancelled,
    }
