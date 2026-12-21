"""RetroGameLib 服务端 HTTP 入口与 API v2 路由。"""
from __future__ import annotations

import argparse
import base64
import gzip
import hashlib
import hmac
import io
import json
import mimetypes
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import urllib.parse
import uuid
import zipfile
from datetime import datetime, timezone
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from PIL import Image

from server.audit_backfill import (
    audit_work_metadata,
    backfill_work_metadata,
    delete_ss_archive,
    find_raw_json_path,
    import_ss_archive_json,
    list_ss_archives,
    load_raw_jeu,
)
from server.accounts import AccountError, AccountStore
from server.config import (
    DEFAULT_FETCH_REGIONS,
    PLATFORM_CATALOG,
    REGION_LABELS,
    SS_MEDIA_KIND_PREFIX,
    ServerPaths,
    load_server_config,
    load_ss_credentials,
    media_region_candidates,
    normalize_region,
    public_ss_credentials,
    resolve_paths,
    save_env_values,
    save_server_config,
    save_ss_credentials,
)
from server.db import LibraryDB
from server.logstore import LogStore
from server.file_manager import (
    FileManagerError,
    delete_entry,
    list_directory,
    make_directory,
    rename_entry,
    resolve_download_entry,
    stream_upload_file,
)
from server.fsutil import atomic_write_json, read_json, redact_secrets, safe_child, safe_segment
from server.gamefaqs_service import (
    bind_gamefaqs_to_work,
    delete_gamefaqs_entry,
    get_also_playing_cover_path,
    get_gamefaqs_cover_path,
    import_gamefaqs_json,
    list_gamefaqs_entries,
    list_pending_works_for_gamefaqs,
    normalize_gamefaqs_payload_releases,
    resolve_also_playing_covers,
    save_gamefaqs_cover,
    unbind_gamefaqs_from_work,
)
from server.miximage import (
    DEFAULT_MIXIMAGE_LAYOUT,
    DEFAULT_MIXIMAGE_PROFILES,
    MIXIMAGE_PROFILE_ORDER,
    MIXIMAGE_PROFILES_META,
    _pick_media_file,
    apply_miximage_config_patch,
    build_miximage_config_from_draft,
    classify_game_profile,
    clear_miximage_caches,
    ensure_miximage,
    get_miximage_config_internal,
    get_miximage_config_payload,
    get_miximage_layout,
    get_miximage_profiles_cfg,
    invalidate_miximages,
    list_available_bezels,
    merge_miximage_layout_patch,
    miximage_layout_diff,
    normalize_miximage_layout,
    normalize_platform_layout_key,
    preview_miximage_rule_changes,
    recipe_public_view,
    rebuild_existing_miximages,
    render_miximage_preview_result,
    resolve_bezel_path,
    resolve_miximage_recipe,
    save_miximage_layout,
)
from server.network import build_lan_info, port_in_use
from server.saves import SaveConflictError, SaveService
from server.scanner import (
    load_bindings,
    save_bindings,
    scan_all_platforms,
    scan_platform,
    scrape_all_platforms,
    scrape_first_per_platform,
    scrape_platform_unbound,
    scrape_single_work,
    decode_zip_filename,
    _format_release_date,
)
from server.ss_client import (
    ALLOWED_CUSTOM_MEDIA_TYPES,
    ScreenScraperService,
    build_romnom_candidates,
    extract_ss_media_url_region,
)

STATIC_DIR = Path(__file__).resolve().parent / "static"
MIXIMAGE_NAME_RE = re.compile(r"^miximage_([a-z0-9_-]+)\.webp$", re.IGNORECASE)
_THUMBABLE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif"}
_THUMB_LOCK = threading.Lock()


def resolve_image_thumbnail(
    paths: ServerPaths,
    src: Path,
    *,
    width: int,
    quality: int = 80,
    fmt: str = "webp",
) -> Path:
    """按指定宽度与画质生成并磁盘缓存缩略图；失败或无需缩放时回退原图。"""
    if not src.exists() or not src.is_file():
        return src
    if src.suffix.lower() not in _THUMBABLE_EXTS:
        return src
    clamped_w = max(64, min(1920, int(width)))
    clamped_q = max(40, min(95, int(quality)))
    norm_fmt = fmt.lower().strip()
    if norm_fmt not in ("webp", "jpeg", "png"):
        norm_fmt = "webp"
    ext = "jpg" if norm_fmt == "jpeg" else norm_fmt
    try:
        st = src.stat()
    except OSError:
        return src
    key_src = f"{src.resolve()}|{st.st_mtime_ns}|{st.st_size}|{clamped_w}|{clamped_q}|{norm_fmt}"
    key = hashlib.sha256(key_src.encode("utf-8")).hexdigest()[:24]
    out_dir = paths.thumb_cache_dir / key[:2]
    out_path = out_dir / f"{key}.{ext}"
    if out_path.exists() and out_path.is_file():
        return out_path

    with _THUMB_LOCK:
        if out_path.exists() and out_path.is_file():
            return out_path
        try:
            with Image.open(src) as im:
                orig_w, orig_h = im.size
                if orig_w <= 0 or orig_h <= 0:
                    return src
                if orig_w <= clamped_w and src.suffix.lower() == f".{ext}" and clamped_q >= 85:
                    return src
                if norm_fmt == "jpeg":
                    work = im.convert("RGB")
                elif im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
                    work = im.convert("RGBA")
                else:
                    work = im.convert("RGB")
                if work.width > clamped_w:
                    new_h = max(1, round(work.height * (clamped_w / work.width)))
                    work = work.resize((clamped_w, new_h), Image.Resampling.LANCZOS)
                out_dir.mkdir(parents=True, exist_ok=True)
                fd, tmp_name = tempfile.mkstemp(prefix=f".{key}.", suffix=f".{ext}.tmp", dir=str(out_dir))
                try:
                    with os.fdopen(fd, "wb") as fh:
                        save_kwargs: Dict[str, Any] = {}
                        if norm_fmt == "webp":
                            save_kwargs = {"quality": clamped_q, "method": 4}
                        elif norm_fmt == "jpeg":
                            save_kwargs = {"quality": clamped_q, "optimize": True}
                        elif norm_fmt == "png":
                            save_kwargs = {"optimize": True}
                        work.save(fh, format=norm_fmt.upper(), **save_kwargs)
                    os.replace(tmp_name, out_path)
                    return out_path
                except BaseException:
                    try:
                        os.unlink(tmp_name)
                    except OSError:
                        pass
                    raise
        except Exception:
            return src


def _to_epoch(value: Any, default: int = 0) -> int:
    """把秒/毫秒时间戳或 ISO 时间字符串规范成 Unix 秒。"""
    if value is None or value == "":
        return int(default)
    if isinstance(value, (int, float)):
        num = float(value)
        return int(num / 1000) if num > 10_000_000_000 else int(num)
    text = str(value).strip()
    if not text:
        return int(default)
    if text.isdigit():
        return _to_epoch(int(text), default)
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return int(parsed.timestamp())
    except Exception:
        return int(default)

# 快速平台刮削：只取元数据 + 核心图片，跳过视频/说明书/盒纹理等大媒体
QUICK_SCRAPE_MEDIA_TYPES = (
    "box3d",
    "box2dfront",
    "wheel",
    "screenshottitle",
    "screenshot",
    "fanart",
    "support",
)

# 跨平台借用媒体时可额外选择的 ScreenScraper 独立系统（非独立 ROM 目录平台）
EXTRA_BORROW_SS_SYSTEMS: Tuple[Tuple[str, str, str], ...] = (
    ("fds", "106", "Famicom Disk System (FDS)"),
    ("gw", "52", "Game & Watch"),
    ("satellaview", "107", "Satellaview"),
    ("sufami", "108", "Sufami Turbo"),
    ("segacd32x", "20", "Sega 32X CD"),
)

# 按源平台推荐的关联借用系统顺序（用于“智能关联平台”筛选，绝不用于默认 SS 自动刮削）
RELATED_BORROW_SS_MAP: Dict[str, Tuple[Tuple[str, str], ...]] = {
    "famicom": (("106", "FDS 磁碟机"), ("12", "GBA"), ("4", "SFC")),
    "sfc": (("107", "Satellaview"), ("12", "GBA"), ("3", "FC/NES")),
    "gb": (("10", "GBC"), ("12", "GBA"), ("3", "FC/NES")),
    "gbc": (("9", "GB"), ("12", "GBA")),
    "gba": (("4", "SFC"), ("3", "FC/NES"), ("106", "FDS 磁碟机")),
    "megadrive": (("20", "Mega-CD"), ("75", "Arcade/MAME")),
    "pcengine": (("114", "PC Engine CD"), ("75", "Arcade/MAME")),
    "pcenginecd": (("31", "PC Engine"), ("75", "Arcade/MAME")),
    "neogeo": (("70", "Neo Geo CD"), ("75", "Arcade/MAME")),
    "neocd": (("142", "Neo Geo"), ("75", "Arcade/MAME")),
}
QUICK_SCRAPE_REGIONS = ("jp", "asi", "en", "us", "eu", "wor")

_DOC_EXTS = {".txt", ".md", ".nfo"}
_DOC_HINTS = ("汉化", "汉化说明", "说明", "翻译", "中文", "补丁", "readme", "read me", "changelog")
_DOC_MAX_BYTES = 512 * 1024
_DOC_MAX_CHARS = 120000
_DOC_MAX_COUNT = 20


_SCRAPE_MODE_LABELS = {
    "configured": "按设定刮削",
    "quick": "快速刮削",
    "full": "全量刮削",
    "fill_quick": "补全快速刮削缺失",
    "fill_full": "补全全量刮削缺失",
}


def _resolve_scrape_mode_opts(raw_mode: str, *, allowed: Tuple[str, ...], default: str) -> Dict[str, Any]:
    """统一归一化刮削/补全模式，并返回是否仅处理已绑定作品与媒体/区域范围。"""
    mode = str(raw_mode or "").strip().lower()
    if mode == "fill":
        mode = "fill_quick"
    if mode not in allowed:
        mode = default
    include_bound = mode in ("fill_quick", "fill_full")
    quick_like = mode in ("quick", "fill_quick")
    return {
        "mode": mode,
        "include_bound": include_bound,
        "quick_like": quick_like,
        "media_types": list(QUICK_SCRAPE_MEDIA_TYPES) if quick_like else None,
        "target_regions": list(QUICK_SCRAPE_REGIONS) if quick_like else None,
        "region_priority": list(QUICK_SCRAPE_REGIONS) if quick_like else None,
        "mode_label": _SCRAPE_MODE_LABELS.get(mode, "刮削"),
        "scope_label": "已绑定作品" if include_bound else "未绑定作品",
    }


def _decode_document_bytes(raw: bytes) -> str:
    text = ""
    for enc in ("utf-8-sig", "utf-8", "gb18030", "big5"):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if not text:
        text = raw.decode("utf-8", errors="replace")
    text = text.replace("\x00", "")
    text = "".join(ch for ch in text if ch in "\n\r\t" or ord(ch) >= 32)
    if len(text) > _DOC_MAX_CHARS:
        text = text[:_DOC_MAX_CHARS] + "\n\n…（内容已截断）"
    return text.strip()


def _read_document_file(path: Path) -> str:
    try:
        with open(path, "rb") as fh:
            raw = fh.read(_DOC_MAX_BYTES + 1)
        if len(raw) > _DOC_MAX_BYTES:
            raw = raw[:_DOC_MAX_BYTES]
        return _decode_document_bytes(raw)
    except OSError:
        return ""


def _is_document_name(name: str) -> bool:
    low = name.lower()
    if low.startswith("__macosx/") or low.endswith("/"):
        return False
    return Path(low).suffix in _DOC_EXTS


def _document_matches_rom(doc: Path, rom_stem: str, single_rom_in_dir: bool) -> bool:
    stem = doc.stem
    if stem == rom_stem or stem.startswith(rom_stem + "."):
        return True
    for sep in (" ", "(", "[", "."):
        if rom_stem.startswith(stem + sep):
            return True
    low = stem.lower()
    return single_rom_in_dir and any(h in low for h in _DOC_HINTS)


def _collect_release_documents(paths: ServerPaths, rel: Dict[str, Any], *, store_kind: str = "docs") -> List[Dict[str, Any]]:
    rel_path = str(rel.get("rel_path") or "").strip()
    if not rel_path:
        return []
    is_guide = store_kind == "guides"
    store_source = "guide" if is_guide else "store"
    try:
        root = paths.roms_root.resolve()
        rom_abs = (paths.roms_root / rel_path).resolve()
        rom_abs.relative_to(root)
    except (OSError, ValueError):
        return []
    if not rom_abs.is_file():
        return []

    docs: List[Dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()

    def add_doc(name: str, source: str, text: str) -> None:
        if not text or len(docs) >= _DOC_MAX_COUNT:
            return
        key = (name, text[:200])
        if key in seen:
            return
        seen.add(key)
        docs.append({"name": name, "source": source, "text": text})

    # 优先读取 RetroGameLib/docs 或 RetroGameLib/guides，按 ROM 相对路径镜像。
    try:
        store_root_dir = paths.guides_dir if is_guide else paths.docs_dir
        store_root = store_root_dir.resolve()
        store_base = (store_root_dir / rel_path).resolve()
        store_base.relative_to(store_root)
    except (OSError, ValueError):
        store_root = None
        store_base = None
    if store_root is not None and store_base is not None:
        store_suffix = ".guides" if is_guide else ".docs"
        for doc_dir in (store_base, Path(str(store_base) + store_suffix)):
            if not doc_dir.is_dir():
                continue
            try:
                candidates = sorted(
                    (p for p in doc_dir.iterdir() if p.is_file() and p.suffix.lower() in _DOC_EXTS),
                    key=lambda p: p.name.lower(),
                )
            except OSError:
                continue
            for doc in candidates:
                add_doc(doc.name, store_source, _read_document_file(doc))
        # 单文件形式：<ROM完整文件名>.<自定义标签>.txt / .md / .nfo
        store_parent = store_base.parent
        rom_filename = store_base.name
        if store_parent.is_dir():
            try:
                prefixed = sorted(
                    (
                        p for p in store_parent.iterdir()
                        if p.is_file()
                        and p.suffix.lower() in _DOC_EXTS
                        and p.name.lower().startswith(rom_filename.lower() + ".")
                    ),
                    key=lambda p: p.name.lower(),
                )
            except OSError:
                prefixed = []
            for doc in prefixed:
                add_doc(doc.name, store_source, _read_document_file(doc))
        for ext in sorted(_DOC_EXTS):
            for doc in (store_base.with_suffix(ext), Path(str(store_base) + ext)):
                if doc.is_file():
                    add_doc(doc.name, store_source, _read_document_file(doc))

    if not is_guide and rom_abs.suffix.lower() == ".zip":
        try:
            with zipfile.ZipFile(rom_abs, "r") as zf:
                for info in zf.infolist():
                    if len(docs) >= _DOC_MAX_COUNT:
                        break
                    name = decode_zip_filename(info.filename)
                    if not _is_document_name(name) or info.file_size > _DOC_MAX_BYTES:
                        continue
                    try:
                        with zf.open(info, "r") as fh:
                            raw = fh.read(_DOC_MAX_BYTES + 1)
                    except (OSError, RuntimeError):
                        continue
                    add_doc(Path(name).name, "zip", _decode_document_bytes(raw[:_DOC_MAX_BYTES]))
        except (OSError, zipfile.BadZipFile):
            pass

    if is_guide:
        return docs

    parent = rom_abs.parent
    dirs = [parent]
    docs_dir = parent / "docs"
    if docs_dir.is_dir():
        dirs.append(docs_dir)
    try:
        sibling_files = [p for p in parent.iterdir() if p.is_file()]
    except OSError:
        sibling_files = []
    non_doc_files = [
        p for p in sibling_files
        if p.suffix.lower() not in _DOC_EXTS and p.suffix.lower() not in (".jpg", ".jpeg", ".png", ".webp")
    ]
    single_rom_in_dir = len(non_doc_files) <= 1

    for doc_dir in dirs:
        try:
            candidates = sorted(
                (p for p in doc_dir.iterdir() if p.is_file() and p.suffix.lower() in _DOC_EXTS),
                key=lambda p: p.name.lower(),
            )
        except OSError:
            continue
        for doc in candidates:
            if len(docs) >= _DOC_MAX_COUNT:
                break
            if not _document_matches_rom(doc, rom_abs.stem, single_rom_in_dir):
                continue
            add_doc(doc.name, "sidecar", _read_document_file(doc))
    return docs


def _enrich_work_documents(paths: ServerPaths, work: Dict[str, Any]) -> None:
    for rel in work.get("releases") or []:
        rel["documents"] = _collect_release_documents(paths, rel, store_kind="docs")
        rel["guides"] = _collect_release_documents(paths, rel, store_kind="guides")


def _store_release_document(
    paths: ServerPaths,
    rel: Dict[str, Any],
    *,
    filename: str,
    raw: bytes,
    mode: str = "upload",
) -> Dict[str, Any]:
    """把上传或粘贴的汉化说明写入该 ROM 对应的文档库目录。"""
    if not raw:
        raise ValueError("文档内容为空")
    if len(raw) > _DOC_MAX_BYTES:
        raise ValueError(f"文档超过 {_DOC_MAX_BYTES // 1024}KB 限制")
    rel_path = str(rel.get("rel_path") or "").strip()
    if not rel_path:
        raise ValueError("ROM 文件路径为空")
    try:
        rom_root = paths.roms_root.resolve()
        rom_abs = (paths.roms_root / rel_path).resolve()
        rom_abs.relative_to(rom_root)
    except (OSError, ValueError):
        raise ValueError("ROM 文件路径无效")
    if not rom_abs.is_file():
        raise ValueError("ROM 文件不存在")

    raw_name = Path(str(filename or "").replace("\\", "/")).name.strip()
    if mode == "paste":
        raw_name = raw_name or "汉化说明.txt"
        if Path(raw_name).suffix.lower() not in _DOC_EXTS:
            raw_name = f"{Path(raw_name).stem or '汉化说明'}.txt"
    else:
        if not raw_name or Path(raw_name).suffix.lower() not in _DOC_EXTS:
            raise ValueError("仅支持上传 .txt / .md / .nfo 文档")

    text = _decode_document_bytes(raw)
    if not text.strip():
        raise ValueError("无法读取文档内容")

    docs_root = paths.docs_dir.resolve()
    target_dir = (paths.docs_dir / rel_path).resolve()
    try:
        target_dir.relative_to(docs_root)
    except ValueError:
        raise ValueError("文档目标路径无效")
    target_dir.mkdir(parents=True, exist_ok=True)

    out_name = raw_name
    if (target_dir / out_name).exists():
        stem, suffix = Path(raw_name).stem, Path(raw_name).suffix
        idx = 2
        while (target_dir / f"{stem}_{idx}{suffix}").exists():
            idx += 1
        out_name = f"{stem}_{idx}{suffix}"
    dst = target_dir / out_name
    fd, tmp_name = tempfile.mkstemp(prefix=f".{out_name}.", suffix=".tmp", dir=str(target_dir))
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(text.encode("utf-8"))
        os.replace(tmp_name, dst)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise

    return {
        "name": out_name,
        "release_id": str(rel.get("id") or ""),
        "relative_path": f"{rel.get('file_name') or Path(rel_path).name}/{out_name}",
        "size": dst.stat().st_size,
    }


class RetroThreadingHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class ServerContext:
    def __init__(self, roms_root: Path, data_root: Path, bind_host: str = "0.0.0.0", port: int = 8780):
        self.paths = ServerPaths(roms_root=roms_root, data_root=data_root)
        self.paths.ensure_data_dirs()
        self.db = LibraryDB(self.paths.db_file)
        self.accounts = AccountStore(self.paths.accounts_db_file)
        self.saves = SaveService(self.paths, self.db, self.accounts)
        self.ss = ScreenScraperService(self.paths)
        self.jobs: Dict[str, Dict[str, Any]] = {}
        self.jobs_lock = threading.Lock()
        self.scan_lock = threading.Lock()
        self.preview_urls: Dict[str, str] = {}
        self.bind_host = bind_host
        self.port = int(port)
        self.admin_token = os.getenv("RETRO_ADMIN_TOKEN", "").strip()
        self.read_token = os.getenv("RETRO_READ_TOKEN", "").strip()
        self.allow_insecure_local = os.getenv("RETRO_ALLOW_INSECURE_LOCAL", "").strip().lower() in (
            "1", "true", "yes", "on"
        )
        self.logs = LogStore(self.paths.logs_dir)
        self.logs.log("info", "server", "服务启动", bind=self.bind_host, port=self.port,
                      roms_root=str(self.paths.roms_root))

    def account_mode(self) -> bool:
        """一旦初始化账户，所有用户数据请求必须绑定账户；旧共享 Token 只保留馆藏自动化能力。"""
        return self.accounts.has_accounts()

    def update_roms_root(self, new_roms_root: Path) -> None:
        """更新 ROM 根目录并持久化到 _server/.env，同步刷新子服务路径引用。"""
        resolved = new_roms_root.expanduser()
        save_env_values(self.paths, {"ROMS_ROOT": str(resolved)})
        self.paths = ServerPaths(roms_root=resolved, data_root=self.paths.data_root)
        self.saves.paths = self.paths
        self.ss.paths = self.paths
        self.logs.log("info", "server", "更新 ROM 根目录", roms_root=str(self.paths.roms_root))

    def setup_preflight(self, candidate_roms_root: str = "") -> Dict[str, Any]:
        """检查当前默认目录、平台子目录、已有库索引与 ScreenScraper 凭据状态，供初始化向导预填与校验。"""
        raw_cand = str(candidate_roms_root or "").strip()
        roms_path = Path(raw_cand).expanduser() if raw_cand else self.paths.roms_root
        roms_exists = roms_path.exists() and roms_path.is_dir()
        roms_readable = bool(roms_exists and os.access(roms_path, os.R_OK))
        plat_dirs: List[str] = []
        if roms_readable:
            try:
                plat_dirs = sorted(
                    d.name for d in roms_path.iterdir()
                    if d.is_dir() and d.name in PLATFORM_CATALOG
                )
            except OSError:
                plat_dirs = []
        data_exists = self.paths.data_root.exists() and self.paths.data_root.is_dir()
        data_writable = bool(data_exists and os.access(self.paths.data_root, os.W_OK))
        bios_exists = self.paths.bios_dir.exists() and self.paths.bios_dir.is_dir()
        stats = self.db.stats()
        media_games = 0
        if self.paths.media_dir.is_dir():
            try:
                for pdir in self.paths.media_dir.iterdir():
                    if pdir.is_dir():
                        media_games += sum(1 for g in pdir.iterdir() if g.is_dir())
            except OSError:
                pass
        creds = public_ss_credentials(self.paths)
        cfg = load_server_config(self.paths)
        return {
            "ok": True,
            "paths": {
                "roms_root": str(roms_path),
                "default_roms_root": str(self.paths.roms_root),
                "data_root": str(self.paths.data_root),
                "bios_dir": str(self.paths.bios_dir),
                "roms_exists": roms_exists,
                "roms_readable": roms_readable,
                "data_exists": data_exists,
                "data_writable": data_writable,
                "bios_exists": bios_exists,
                "platform_dirs": plat_dirs,
                "platform_dir_count": len(plat_dirs),
            },
            "library": {
                "works": int(stats.get("works") or 0),
                "releases": int(stats.get("releases") or 0),
                "media_games": media_games,
            },
            "ss_credentials": creds,
            "fetch_regions": cfg.get("fetch_regions") or list(DEFAULT_FETCH_REGIONS),
            "region_labels": cfg.get("region_labels") or dict(REGION_LABELS),
        }

    def bootstrap_owner(self, handle: str, password: str, display_name: str = "", avatar: str = "") -> Dict[str, Any]:
        owner = self.accounts.create_owner(handle, password, display_name=display_name, avatar=avatar)
        claimed = self.claim_legacy_data(owner["id"])
        self.logs.log("info", "accounts", "初始化 owner 账户", handle=owner["handle"], **claimed)
        return {**owner, "legacy_claimed": claimed}

    def claim_legacy_data(self, owner_id: str) -> Dict[str, Any]:
        """把旧单人全局存档/游玩时间一次性认领给首个 owner，避免丢失或隐式共享。"""
        save_result = self.saves.migrate_legacy_to_account(owner_id)
        play_records: List[Dict[str, Any]] = []
        for row in self.db.list_legacy_playtime():
            raw_time = str(row.get("last_played_at") or "").strip()
            epoch = 0
            if raw_time:
                try:
                    from datetime import datetime
                    epoch = int(datetime.strptime(raw_time, "%Y-%m-%dT%H:%M:%S%z").timestamp())
                except Exception:
                    epoch = 0
            play_records.append({
                "work_key": row.get("work_key") or "",
                "play_seconds": row.get("play_seconds") or 0,
                "last_played_epoch": epoch,
            })
        imported_plays = self.accounts.import_legacy_playtime(owner_id, play_records)
        return {"saves": int(save_result.get("saves") or 0), "playtime_games": imported_plays}

    def register_preview_url(self, raw_url: str) -> str:
        if not raw_url:
            return ""
        tok = hashlib.sha1(raw_url.encode("utf-8")).hexdigest()[:16]
        with self.jobs_lock:
            if len(self.preview_urls) > 500:
                keys = list(self.preview_urls.keys())[:250]
                for k in keys:
                    self.preview_urls.pop(k, None)
            self.preview_urls[tok] = raw_url
        return tok

    def start_single_work_scrape_job(
        self,
        work_key: str,
        *,
        manual_ss_id: str = "",
        regions: Optional[List[str]] = None,
        media_types: Optional[List[str]] = None,
        overwrite: bool = False,
        build_miximage: bool = True,
    ) -> Dict[str, Any]:
        job_id = uuid.uuid4().hex[:12]
        t0 = time.time()
        work_meta = self.db.get_work(work_key) or {}
        work_title = work_meta.get("title_zh") or work_meta.get("title_en") or work_key
        job = {
            "job_id": job_id,
            "kind": "scrape_work",
            "work_key": work_key,
            "title": work_title,
            "stage": "准备中",
            "filename": "",
            "file_current": 0,
            "file_total": 0,
            "state": "running",
            "current": 2,
            "total": 100,
            "label": "正在准备单游戏刮削任务...",
            "logs": [],
            "result": None,
            "error": "",
            "started_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "updated_at": t0,
        }
        with self.jobs_lock:
            self.jobs[job_id] = job

        def _append_log(msg: str) -> None:
            with self.jobs_lock:
                j = self.jobs.get(job_id)
                if j is not None:
                    logs = j.setdefault("logs", [])
                    logs.append(msg)
                    if len(logs) > 60:
                        del logs[:len(logs) - 60]
                    j["updated_at"] = time.time()

        def _worker() -> None:
            try:
                with self.scan_lock:
                    res = scrape_single_work(
                        self.paths,
                        self.db,
                        work_key,
                        manual_ss_id=manual_ss_id,
                        target_regions=regions,
                        media_types=media_types,
                        overwrite=overwrite,
                        build_miximage=build_miximage,
                        ss_service=self.ss,
                        should_stop=lambda: self.is_cancelled(job_id),
                        progress_cb=lambda p: self._update_job(
                            job_id,
                            current=int(p.get("current") or 0),
                            total=max(1, int(p.get("total") or 100)),
                            label=str(p.get("label") or ""),
                            title=str(p.get("title") or work_title),
                            stage=str(p.get("stage") or ""),
                            filename=str(p.get("filename") or ""),
                            file_current=int(p.get("file_current") or 0),
                            file_total=int(p.get("file_total") or 0),
                        ),
                        logger=_append_log,
                    )
                if self.is_cancelled(job_id):
                    self._update_job(
                        job_id,
                        state="cancelled",
                        stage="已停止",
                        label="已停止",
                        result=res,
                    )
                elif not res.get("ok"):
                    self._update_job(
                        job_id,
                        state="error",
                        error=res.get("error") or res.get("status") or "Scrape failed",
                        result=res,
                    )
                else:
                    res["elapsed_sec"] = round(time.time() - t0, 2)
                    self._update_job(
                        job_id,
                        state="done",
                        current=100,
                        total=100,
                        stage="完成",
                        filename="",
                        file_current=0,
                        file_total=0,
                        title=res.get("title") or work_title,
                        label=f"刮削完成：SS #{res.get('ss_game_id')}（新增/更新 {res.get('downloaded_files', 0)} 项）",
                        result=res,
                    )
            except Exception as exc:
                self._update_job(job_id, state="error", error=redact_secrets(str(exc)))

        threading.Thread(target=_worker, daemon=True).start()
        return job

    def start_miximage_rebuild_job(
        self,
        *,
        platform_id: Optional[str] = None,
        include_missing: bool = True,
        force: bool = False,
    ) -> Dict[str, Any]:
        job_id = uuid.uuid4().hex[:12]
        platform_label = platform_id.upper() if platform_id else "全部平台"
        job = {
            "job_id": job_id,
            "kind": "rebuild_miximages",
            "platform_id": platform_id or "",
            "title": f"Miximage 重建：{platform_label}",
            "stage": "准备中",
            "filename": "",
            "file_current": 0,
            "file_total": 0,
            "state": "running",
            "current": 0,
            "total": 1,
            "label": "正在扫描需要重建的 Miximage...",
            "logs": [],
            "result": None,
            "error": "",
            "started_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "updated_at": time.time(),
        }
        with self.jobs_lock:
            self.jobs[job_id] = job

        def _on_rebuild_progress(p: Dict[str, Any]) -> None:
            cur = int(p.get("current") or 0)
            tot = max(1, int(p.get("total") or 1))
            lbl = str(p.get("label") or "")
            item_ok = p.get("ok")
            with self.jobs_lock:
                j = self.jobs.get(job_id)
                if j is not None:
                    j["current"] = cur
                    j["total"] = tot
                    j["label"] = lbl
                    if p.get("title"):
                        j["title"] = str(p["title"])
                    if p.get("filename") is not None:
                        j["filename"] = str(p.get("filename") or "")
                    j["stage"] = str(p.get("stage") or "合成 Miximage")
                    j["matched"] = int(p.get("rebuilt") or 0)
                    if lbl and (item_ok is False or cur <= 3 or cur == tot or cur % 5 == 0):
                        logs = j.setdefault("logs", [])
                        logs.append(f"[{cur}/{tot}] {lbl}")
                        if len(logs) > 80:
                            del logs[:len(logs) - 80]
                    j["updated_at"] = time.time()

        def _worker() -> None:
            try:
                with self.scan_lock:
                    res = rebuild_existing_miximages(
                        self.paths,
                        platform_id=platform_id,
                        include_missing=include_missing,
                        force=force,
                        db=self.db,
                        should_stop=lambda: self.is_cancelled(job_id),
                        progress_cb=_on_rebuild_progress,
                    )
                if self.is_cancelled(job_id) or res.get("cancelled"):
                    self._update_job(
                        job_id,
                        state="cancelled",
                        stage="已停止",
                        label="Miximage 重建已停止",
                        result=res,
                    )
                else:
                    self._update_job(
                        job_id,
                        state="done",
                        current=max(1, int(res.get("total") or 1)),
                        total=max(1, int(res.get("total") or 1)),
                        stage="完成",
                        label=f"Miximage 重建完成：成功 {res.get('rebuilt', 0)}，失败 {res.get('failed', 0)}",
                        result=res,
                    )
            except Exception as exc:
                self._update_job(job_id, state="error", error=redact_secrets(str(exc)))

        threading.Thread(target=_worker, daemon=True).start()
        return job

    def lan_info(self) -> Dict[str, Any]:
        return build_lan_info(
            self.bind_host,
            self.port,
            read_auth_enabled=bool(self.read_token or self.admin_token),
            admin_auth_enabled=bool(self.admin_token),
        )

    def start_scan_job(self, *, platform_id: Optional[str] = None, enable_scrape: bool = False) -> Dict[str, Any]:
        job_id = uuid.uuid4().hex[:12]
        t0 = time.time()
        job = {
            "job_id": job_id,
            "kind": "scan",
            "platform_id": platform_id or "all",
            "enable_scrape": enable_scrape,
            "state": "running",
            "current": 0,
            "total": 1 if platform_id else len(PLATFORM_CATALOG),
            "label": f"准备扫描 {platform_id or '全部平台'}...",
            "works": 0,
            "releases": 0,
            "result": None,
            "error": "",
            "started_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "updated_at": t0,
        }
        with self.jobs_lock:
            self.jobs[job_id] = job

        def _worker() -> None:
            try:
                with self.scan_lock:
                    if platform_id:
                        res = scan_platform(
                            self.paths,
                            self.db,
                            platform_id,
                            enable_scrape=enable_scrape,
                            ss_service=self.ss,
                            should_stop=lambda: self.is_cancelled(job_id),
                        )
                        summary = {"platforms_scanned": 1, **res, "details": [res]}
                    else:
                        summary = scan_all_platforms(
                            self.paths,
                            self.db,
                            enable_scrape=enable_scrape,
                            should_stop=lambda: self.is_cancelled(job_id),
                            progress_cb=lambda p: self._update_job(
                                job_id,
                                current=p["current"],
                                total=p["total"],
                                label=p.get("label") or f"扫描 {p.get('platform_id', '')}",
                                works=p.get("works", 0),
                                releases=p.get("releases", 0),
                            ),
                        )
                summary["elapsed_sec"] = round(time.time() - t0, 2)
                if self.is_cancelled(job_id):
                    self._update_job(
                        job_id,
                        state="cancelled",
                        stage="已停止",
                        label=f"扫描已停止（已处理 {summary.get('works', 0)} 款作品）",
                        works=summary.get("works", 0),
                        releases=summary.get("releases", 0),
                        result=summary,
                    )
                    return
                self._update_job(
                    job_id,
                    state="done",
                    current=job["total"],
                    label=f"扫描完成（{summary.get('works', 0)} 款作品，耗时 {summary['elapsed_sec']}s）",
                    works=summary.get("works", 0),
                    releases=summary.get("releases", 0),
                    result=summary,
                )
            except Exception as exc:
                self._update_job(job_id, state="error", error=str(exc))

        threading.Thread(target=_worker, daemon=True).start()
        return job

    def start_platform_scrape_job(self, platform_id: str, mode: str = "full") -> Dict[str, Any]:
        opts = _resolve_scrape_mode_opts(mode, allowed=("quick", "full", "fill_quick", "fill_full"), default="full")
        mode = opts["mode"]
        include_bound = opts["include_bound"]
        works = self.db.list_works(platform_id)
        if include_bound:
            target_cnt = sum(1 for w in works if w.get("bind_status") == "bound" and w.get("ss_game_id"))
        else:
            target_cnt = sum(1 for w in works if w.get("bind_status") != "bound" or not w.get("ss_game_id"))
        media_types = opts["media_types"]
        target_regions = opts["target_regions"]
        region_priority = opts["region_priority"]
        mode_label = opts["mode_label"]
        scope_label = opts["scope_label"]
        job_id = uuid.uuid4().hex[:12]
        t0 = time.time()
        job = {
            "job_id": job_id,
            "kind": "scrape_platform",
            "mode": mode,
            "platform_id": platform_id,
            "title": "",
            "stage": "准备中",
            "filename": "",
            "file_current": 0,
            "file_total": 0,
            "state": "running",
            "current": 0,
            "total": target_cnt,
            "matched": 0,
            "label": f"准备{mode_label} {platform_id} {scope_label}（{target_cnt} 款）...",
            "result": None,
            "error": "",
            "started_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "updated_at": t0,
        }
        with self.jobs_lock:
            self.jobs[job_id] = job

        def _progress_cb(p: Dict[str, Any]) -> None:
            self._update_job(
                job_id,
                current=int(p.get("current") or 0),
                total=max(1, int(p.get("total") or target_cnt or 1)),
                matched=int(p.get("matched") or 0),
                title=str(p.get("title") or ""),
                stage=str(p.get("stage") or ""),
                filename=str(p.get("filename") or ""),
                file_current=int(p.get("file_current") or 0),
                file_total=int(p.get("file_total") or 0),
                label=str(p.get("label") or ""),
            )

        def _worker() -> None:
            try:
                with self.scan_lock:
                    summary = scrape_platform_unbound(
                        self.paths,
                        self.db,
                        platform_id,
                        ss_service=self.ss,
                        progress_cb=_progress_cb,
                        media_types=media_types,
                        target_regions=target_regions,
                        region_priority=region_priority,
                        include_bound=include_bound,
                        refresh_index=not include_bound,
                        should_stop=lambda: self.is_cancelled(job_id),
                    )
                if self.is_cancelled(job_id):
                    summary["elapsed_sec"] = round(time.time() - t0, 2)
                    self._update_job(
                        job_id,
                        state="cancelled",
                        stage="已停止",
                        filename="",
                        file_current=0,
                        file_total=0,
                        label=f"{platform_id} 刮削已停止：已成功 {summary.get('matched', 0)}/{summary.get('total', 0)}",
                        result=summary,
                    )
                elif not summary.get("ok"):
                    self._update_job(job_id, state="error", error=summary.get("error") or "Scrape failed", result=summary)
                else:
                    summary["elapsed_sec"] = round(time.time() - t0, 2)
                    summary["mode"] = mode
                    self._update_job(
                        job_id,
                        state="done",
                        current=summary.get("total", target_cnt),
                        matched=summary.get("matched", 0),
                        stage="完成",
                        filename="",
                        file_current=0,
                        file_total=0,
                        label=f"{platform_id} {mode_label}完成：成功 {summary.get('matched', 0)}/{summary.get('total', 0)}",
                        result=summary,
                    )
            except Exception as exc:
                self._update_job(job_id, state="error", error=str(exc))

        threading.Thread(target=_worker, daemon=True).start()
        return job

    def start_global_scrape_job(self, mode: str = "configured") -> Dict[str, Any]:
        opts = _resolve_scrape_mode_opts(mode, allowed=("configured", "quick", "fill_quick", "fill_full"), default="configured")
        mode = opts["mode"]
        include_bound = opts["include_bound"]
        media_types = opts["media_types"]
        target_regions = opts["target_regions"]
        region_priority = opts["region_priority"]
        mode_label = opts["mode_label"]
        scope_label = opts["scope_label"]

        total = 0
        for pid, info in self.db.platform_counts().items():
            if pid not in PLATFORM_CATALOG or int(info.get("work_count") or 0) <= 0:
                continue
            works = self.db.list_works(pid)
            if include_bound:
                total += sum(1 for w in works if w.get("bind_status") == "bound" and w.get("ss_game_id"))
            else:
                total += sum(1 for w in works if w.get("bind_status") != "bound" or not w.get("ss_game_id"))

        job_id = uuid.uuid4().hex[:12]
        t0 = time.time()
        job = {
            "job_id": job_id,
            "kind": "scrape_global",
            "mode": mode,
            "platform_id": "",
            "title": "全部平台",
            "stage": "准备中",
            "filename": "",
            "file_current": 0,
            "file_total": 0,
            "state": "running",
            "current": 0,
            "total": total,
            "matched": 0,
            "label": f"准备全局{mode_label}全部平台 {scope_label}（{total} 款）...",
            "result": None,
            "error": "",
            "started_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "updated_at": t0,
        }
        with self.jobs_lock:
            self.jobs[job_id] = job

        def _progress_cb(p: Dict[str, Any]) -> None:
            self._update_job(
                job_id,
                current=int(p.get("current") or 0),
                total=max(1, int(p.get("total") or total or 1)),
                matched=int(p.get("matched") or 0),
                title=str(p.get("title") or ""),
                stage=str(p.get("stage") or ""),
                filename=str(p.get("filename") or ""),
                file_current=int(p.get("file_current") or 0),
                file_total=int(p.get("file_total") or 0),
                label=str(p.get("label") or ""),
            )

        def _worker() -> None:
            try:
                with self.scan_lock:
                    summary = scrape_all_platforms(
                        self.paths,
                        self.db,
                        mode=mode,
                        ss_service=self.ss,
                        progress_cb=_progress_cb,
                        media_types=media_types,
                        target_regions=target_regions,
                        region_priority=region_priority,
                        should_stop=lambda: self.is_cancelled(job_id),
                    )
                if self.is_cancelled(job_id):
                    summary["elapsed_sec"] = round(time.time() - t0, 2)
                    self._update_job(
                        job_id,
                        state="cancelled",
                        stage="已停止",
                        filename="",
                        file_current=0,
                        file_total=0,
                        label=f"全局{mode_label}已停止：已成功 {summary.get('matched', 0)}/{summary.get('total', 0)}",
                        result=summary,
                    )
                elif not summary.get("ok"):
                    self._update_job(job_id, state="error", error=summary.get("error") or "Scrape failed", result=summary)
                else:
                    summary["elapsed_sec"] = round(time.time() - t0, 2)
                    summary["mode"] = mode
                    self._update_job(
                        job_id,
                        state="done",
                        current=summary.get("total", total),
                        matched=summary.get("matched", 0),
                        stage="完成",
                        filename="",
                        file_current=0,
                        file_total=0,
                        label=f"全局{mode_label}完成：成功 {summary.get('matched', 0)}/{summary.get('total', 0)}",
                        result=summary,
                    )
            except Exception as exc:
                self._update_job(job_id, state="error", error=str(exc))

        threading.Thread(target=_worker, daemon=True).start()
        return job

    def start_platforms_scrape_job(self, platform_ids: List[str], mode: str = "full") -> Dict[str, Any]:
        opts = _resolve_scrape_mode_opts(mode, allowed=("quick", "full", "fill_quick", "fill_full"), default="full")
        mode = opts["mode"]
        ids = [p for p in dict.fromkeys(platform_ids) if p in PLATFORM_CATALOG]
        include_bound = opts["include_bound"]
        media_types = opts["media_types"]
        target_regions = opts["target_regions"]
        region_priority = opts["region_priority"]
        mode_label = opts["mode_label"]

        total = 0
        for pid in ids:
            for w in self.db.list_works(pid):
                if include_bound:
                    if w.get("bind_status") == "bound" and w.get("ss_game_id"):
                        total += 1
                elif w.get("bind_status") != "bound" or not w.get("ss_game_id"):
                    total += 1

        job_id = uuid.uuid4().hex[:12]
        t0 = time.time()
        job = {
            "job_id": job_id,
            "kind": "scrape_platforms",
            "mode": mode,
            "platform_id": ",".join(ids),
            "platform_ids": ids,
            "title": "",
            "stage": "准备中",
            "filename": "",
            "file_current": 0,
            "file_total": 0,
            "state": "running",
            "current": 0,
            "total": total,
            "matched": 0,
            "label": f"准备{mode_label} {len(ids)} 个平台（{total} 款）...",
            "result": None,
            "error": "",
            "started_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "updated_at": t0,
        }
        with self.jobs_lock:
            self.jobs[job_id] = job

        def _progress_cb(p: Dict[str, Any]) -> None:
            self._update_job(
                job_id,
                current=int(p.get("current") or 0),
                total=max(1, int(p.get("total") or total or 1)),
                matched=int(p.get("matched") or 0),
                title=str(p.get("title") or ""),
                stage=str(p.get("stage") or ""),
                filename=str(p.get("filename") or ""),
                file_current=int(p.get("file_current") or 0),
                file_total=int(p.get("file_total") or 0),
                label=str(p.get("label") or ""),
            )

        def _worker() -> None:
            try:
                with self.scan_lock:
                    summary = scrape_all_platforms(
                        self.paths,
                        self.db,
                        mode=mode,
                        ss_service=self.ss,
                        progress_cb=_progress_cb,
                        media_types=media_types,
                        target_regions=target_regions,
                        region_priority=region_priority,
                        should_stop=lambda: self.is_cancelled(job_id),
                        platform_ids=ids,
                    )
                if self.is_cancelled(job_id):
                    summary["elapsed_sec"] = round(time.time() - t0, 2)
                    self._update_job(
                        job_id,
                        state="cancelled",
                        stage="已停止",
                        filename="",
                        file_current=0,
                        file_total=0,
                        label=f"{len(ids)} 个平台{mode_label}已停止：已成功 {summary.get('matched', 0)}/{summary.get('total', 0)}",
                        result=summary,
                    )
                elif not summary.get("ok"):
                    self._update_job(job_id, state="error", error=summary.get("error") or "Scrape failed", result=summary)
                else:
                    summary["elapsed_sec"] = round(time.time() - t0, 2)
                    summary["mode"] = mode
                    self._update_job(
                        job_id,
                        state="done",
                        current=summary.get("total", total),
                        matched=summary.get("matched", 0),
                        stage="完成",
                        filename="",
                        file_current=0,
                        file_total=0,
                        label=f"{len(ids)} 个平台{mode_label}完成：成功 {summary.get('matched', 0)}/{summary.get('total', 0)}",
                        result=summary,
                    )
            except Exception as exc:
                self._update_job(job_id, state="error", error=str(exc))

        threading.Thread(target=_worker, daemon=True).start()
        return job

    def start_first_per_platform_scrape_job(self) -> Dict[str, Any]:
        counts = self.db.platform_counts()
        active_cnt = sum(1 for c in counts.values() if int(c.get("work_count") or 0) > 0)
        job_id = uuid.uuid4().hex[:12]
        job = {
            "job_id": job_id,
            "kind": "scrape_first_per_platform",
            "state": "running",
            "current": 0,
            "total": active_cnt,
            "result": None,
            "error": "",
            "started_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "updated_at": time.time(),
        }
        with self.jobs_lock:
            self.jobs[job_id] = job

        def _worker() -> None:
            try:
                with self.scan_lock:
                    summary = scrape_first_per_platform(
                        self.paths,
                        self.db,
                        ss_service=self.ss,
                        should_stop=lambda: self.is_cancelled(job_id),
                        progress_cb=lambda p: self._update_job(job_id, current=p["current"], total=p["total"]),
                    )
                if self.is_cancelled(job_id):
                    self._update_job(job_id, state="cancelled", stage="已停止", label="已停止", result=summary)
                elif not summary.get("ok"):
                    self._update_job(job_id, state="error", error=summary.get("error") or "Scrape failed", result=summary)
                else:
                    self._update_job(job_id, state="done", current=job["total"], result=summary)
            except Exception as exc:
                self._update_job(job_id, state="error", error=str(exc))

        threading.Thread(target=_worker, daemon=True).start()
        return job

    def _update_job(self, job_id: str, **fields: Any) -> None:
        job = None
        with self.jobs_lock:
            if job_id in self.jobs:
                self.jobs[job_id].update(fields)
                self.jobs[job_id]["updated_at"] = time.time()
                job = dict(self.jobs[job_id])
        state = fields.get("state")
        if job and state in ("done", "error", "cancelled"):
            level = "error" if state == "error" else "info"
            self.logs.log(
                level, "job",
                f'{job.get("kind", "job")} {state}',
                job_id=job_id,
                platform=job.get("platform_id") or "",
                label=job.get("label") or "",
                error=job.get("error") or "",
                current=job.get("current"),
                total=job.get("total"),
            )

    def request_cancel(self, job_id: str) -> bool:
        """请求停止一个正在运行的任务（协作式：worker 在下一个检查点退出）。"""
        with self.jobs_lock:
            job = self.jobs.get(job_id)
            if not job or job.get("state") != "running":
                return False
            job["cancel_requested"] = True
            job["label"] = "正在停止…"
            job["updated_at"] = time.time()
            return True

    def job_conflict_message(self) -> str:
        """同一时间只允许一个后台批处理任务，避免并发排队导致提示条闪烁/停止卡住。"""
        with self.jobs_lock:
            for job in self.jobs.values():
                if job.get("state") in ("running", "queued"):
                    title = job.get("title") or job.get("label") or job.get("kind") or "未命名任务"
                    return f"已有任务运行中：{title}。请等待当前任务完成或先停止后再开始新任务。"
        return ""

    def is_cancelled(self, job_id: str) -> bool:
        with self.jobs_lock:
            job = self.jobs.get(job_id)
            return bool(job and job.get("cancel_requested"))

    def list_jobs(self) -> List[Dict[str, Any]]:
        with self.jobs_lock:
            jobs = [dict(j) for j in self.jobs.values()]
        # 运行中的排前面，然后按开始时间倒序
        jobs.sort(key=lambda j: (j.get("state") != "running", -float(j.get("updated_at") or 0)))
        return jobs[:50]


def _guess_mime(path: Path) -> str:
    ext = path.suffix.lower()
    extra = {
        ".webp": "image/webp",
        ".mp4": "video/mp4",
        ".pdf": "application/pdf",
        ".json": "application/json; charset=utf-8",
        ".js": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".svg": "image/svg+xml",
    }
    if ext in extra:
        return extra[ext]
    mime, _ = mimetypes.guess_type(str(path))
    return mime or "application/octet-stream"


def _list_miximage_platforms(ctx: ServerContext) -> List[Dict[str, Any]]:
    """列举 media_dir 中全部拥有可调校素材的平台及作品数（不受单次样本截断上限影响）。"""
    media_root = ctx.paths.media_dir
    if not media_root.exists():
        return []
    cfg_internal = get_miximage_config_internal(ctx.paths)
    plat_diffs = cfg_internal.get("platform_layout_diffs") or {}
    out: List[Dict[str, Any]] = []
    for pdir in sorted(media_root.iterdir()):
        if not pdir.is_dir():
            continue
        pid = pdir.name
        if pid not in PLATFORM_CATALOG:
            continue
        cnt = 0
        for gdir in pdir.iterdir():
            if not gdir.is_dir():
                continue
            if (gdir / "metadata.json").exists() or any(gdir.glob("*.png")) or any(gdir.glob("*.jpg")):
                cnt += 1
        if cnt <= 0:
            continue
        pmeta = PLATFORM_CATALOG[pid]
        out.append({
            "id": pid,
            "short": pmeta.get("short") or pid.upper(),
            "name": pmeta.get("name") or pid,
            "count": cnt,
            "has_platform_layout": pid in plat_diffs,
        })
    out.sort(key=lambda it: (str(it["short"]).lower(), it["id"]))
    return out


def _list_miximage_samples(
    ctx: ServerContext,
    platform_filter: str = "",
    query: str = "",
    limit: int = 400,
) -> List[Dict[str, Any]]:
    """列举 media_dir 中可用于 Miximage 调试的真实作品素材目录（支持搜索）。"""
    media_root = ctx.paths.media_dir
    limit = max(1, min(1000, int(limit or 400)))
    needle = str(query or "").strip().lower()
    if not media_root.exists():
        return []
    db_titles: Dict[Tuple[str, str], Dict[str, Any]] = {}
    counts = ctx.db.platform_counts()
    for pid, c in counts.items():
        if int(c.get("work_count") or 0) <= 0:
            continue
        if platform_filter and pid != platform_filter:
            continue
        for w in ctx.db.list_works(pid):
            gid = str(w.get("ss_game_id") or "").strip()
            if gid:
                db_titles[(pid, gid)] = w

    items: List[Dict[str, Any]] = []
    for pdir in sorted(media_root.iterdir()):
        if not pdir.is_dir():
            continue
        pid = pdir.name
        if pid not in PLATFORM_CATALOG:
            continue
        if platform_filter and pid != platform_filter:
            continue
        pmeta = PLATFORM_CATALOG[pid]
        for gdir in sorted(pdir.iterdir()):
            if not gdir.is_dir():
                continue
            gid = gdir.name
            meta = read_json(gdir / "metadata.json", {}) or {}
            inv = meta.get("media_inventory") or []
            if not inv and not any(gdir.glob("*.png")) and not any(gdir.glob("*.jpg")):
                continue
            regs: List[str] = []
            for entry in inv:
                r = normalize_region(entry.get("region"))
                if r and r not in regs:
                    regs.append(r)
            if not regs:
                regs = ["wor"]
            w_info = db_titles.get((pid, gid)) or {}
            titles_obj = meta.get("titles") or {}
            title = (
                w_info.get("display_title")
                or w_info.get("title_zh")
                or titles_obj.get("zh")
                or titles_obj.get("ja")
                or titles_obj.get("en")
                or w_info.get("title_en")
                or gid
            )
            default_reg = w_info.get("default_region") or regs[0]
            if needle and needle not in str(title).lower() and needle not in gid.lower():
                continue
            items.append({
                "platform_id": pid,
                "platform_short": pmeta.get("short") or pid.upper(),
                "platform_name": pmeta.get("name") or pid,
                "ss_game_id": gid,
                "work_key": str(w_info.get("work_key") or ""),
                "title": str(title),
                "regions": regs,
                "default_region": default_reg if default_reg in regs else regs[0],
                "layer_regions": meta.get("miximage_regions") if isinstance(meta.get("miximage_regions"), dict) else {},
                "has_game_layout": isinstance(meta.get("miximage_layout"), dict) and bool(meta.get("miximage_layout")),
            })
            if len(items) >= limit:
                return items
    return items


def _get_miximage_sample_assets(
    ctx: ServerContext,
    platform_id: str,
    ss_game_id: str,
    region: str = "wor",
    layer_regions: Optional[Dict[str, str]] = None,
) -> Optional[Dict[str, Any]]:
    gdir = safe_child(ctx.paths.media_dir, f"{platform_id}/{ss_game_id}")
    if gdir is None or not gdir.exists() or not gdir.is_dir():
        return None
    reg = normalize_region(region)
    meta = read_json(gdir / "metadata.json", {}) or {}
    inv = meta.get("media_inventory") or []
    regions: List[str] = []
    for entry in inv:
        r = normalize_region(entry.get("region"))
        if r and r not in regions:
            regions.append(r)
    if not regions:
        regions = [reg]
    recipe = resolve_miximage_recipe(
        ctx.paths, platform_id, ss_game_id, reg, layer_regions=layer_regions
    )
    if not recipe:
        return None
    fanart_p = _pick_media_file(gdir, inv, "fanart", media_region_candidates(reg))

    def _to_url(filename: Optional[str]) -> Optional[str]:
        if not filename:
            return None
        return (
            f"/media/{urllib.parse.quote(platform_id)}/"
            f"{urllib.parse.quote(ss_game_id)}/{urllib.parse.quote(str(filename))}"
        )

    source_paths = recipe.get("source_paths") or {}
    support_urls = [
        u
        for u in (
            _to_url(fp.name)
            for fp in (recipe.get("source_support_paths") or [])
            if fp and fp.exists()
        )
        if u
    ]
    sources = {
        layer: _to_url((recipe.get("sources") or {}).get(layer, {}).get("filename") if recipe.get("sources") and recipe["sources"].get(layer) else None)
        for layer in ("screenshot", "box", "support", "wheel")
    }
    # 诊断里返回的文件必须真实存在
    for layer in list(sources.keys()):
        fp = source_paths.get(layer)
        if not fp or not fp.exists():
            sources[layer] = None
    titles_obj = meta.get("titles") or {}
    title = titles_obj.get("zh") or titles_obj.get("ja") or titles_obj.get("en") or ss_game_id
    pmeta = PLATFORM_CATALOG.get(platform_id, {})
    matched_profile = dict(recipe.get("matched") or {})
    return {
        "ok": True,
        "platform_id": platform_id,
        "platform_short": pmeta.get("short") or platform_id.upper(),
        "ss_game_id": ss_game_id,
        "region": reg,
        "regions": regions,
        "title": str(title),
        "developer": str(meta.get("developer") or ""),
        "publisher": str(meta.get("publisher") or ""),
        "fanart_url": _to_url(fanart_p.name if fanart_p else None),
        "sources": sources,
        "support_list": support_urls,
        "source_info": recipe.get("sources") or {},
        "box_front": recipe.get("box_front"),
        "layer_regions": recipe.get("layer_regions") or {},
        "game_layout": meta.get("miximage_layout") if isinstance(meta.get("miximage_layout"), dict) else None,
        "has_game_layout": isinstance(meta.get("miximage_layout"), dict) and bool(meta.get("miximage_layout")),
        "matched_profile": matched_profile,
        "recipe": recipe_public_view(recipe),
    }


def _decode_custom_images_b64(raw_map: Any) -> Dict[str, Any]:
    if not isinstance(raw_map, dict):
        return {}
    from PIL import Image
    out: Dict[str, Any] = {}

    def _dec_one(val: Any) -> Optional[Image.Image]:
        if not isinstance(val, str) or not val.strip():
            return None
        payload = val.split(",", 1)[1] if val.startswith("data:") and "," in val else val
        try:
            raw_bytes = base64.b64decode(payload, validate=False)
            im = Image.open(io.BytesIO(raw_bytes))
            im.load()
            return im
        except Exception:
            return None

    for k in ("screenshot", "box", "support", "wheel"):
        val = raw_map.get(k)
        if k == "support" and isinstance(val, list):
            imgs = [im for im in (_dec_one(v) for v in val[:8]) if im is not None]
            if imgs:
                out[k] = imgs if len(imgs) > 1 else imgs[0]
        else:
            im = _dec_one(val)
            if im is not None:
                out[k] = im
    return out


def make_handler(ctx: ServerContext):
    class RetroLibraryHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:
            # 保持控制台简洁
            pass

        def _send_cors_headers(self) -> None:
            origin = self.headers.get("Origin") or "*"
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, HEAD, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, Range")
            self.send_header(
                "Access-Control-Expose-Headers",
                "Content-Range, Accept-Ranges, Content-Length, Content-Disposition",
            )

        # ---------------------------------------------------------- 鉴权与账户上下文
        def _cookie(self, name: str) -> str:
            raw = self.headers.get("Cookie", "")
            if not raw:
                return ""
            try:
                jar = SimpleCookie()
                jar.load(raw)
                morsel = jar.get(name)
                return morsel.value if morsel else ""
            except Exception:
                return ""

        def _bearer_token(self) -> str:
            auth_hdr = self.headers.get("Authorization", "")
            if auth_hdr.lower().startswith("bearer "):
                return auth_hdr[7:].strip()
            return ""

        def _legacy_token_principal(self, token: str) -> Optional[Dict[str, Any]]:
            if not token:
                return None
            if ctx.admin_token and hmac.compare_digest(token, ctx.admin_token):
                return {
                    "kind": "legacy_admin",
                    "account": None,
                    "device": None,
                    "session": None,
                    "role": "owner",
                    "legacy_admin": True,
                    "legacy_read": False,
                }
            if ctx.read_token and hmac.compare_digest(token, ctx.read_token):
                return {
                    "kind": "legacy_read",
                    "account": None,
                    "device": None,
                    "session": None,
                    "role": "member",
                    "legacy_admin": False,
                    "legacy_read": True,
                }
            return None

        @staticmethod
        def _is_loopback(address: str) -> bool:
            return str(address or "") in ("127.0.0.1", "::1", "localhost")

        def _is_local_request(self) -> bool:
            # 反向代理会把远端请求显示为 127.0.0.1；初始化请求必须没有代理转发痕迹。
            if not self._is_loopback(getattr(self, "client_address", ("", 0))[0]):
                return False
            for header in ("X-Forwarded-For", "X-Real-IP", "Forwarded", "X-Forwarded-Host"):
                if self.headers.get(header):
                    return False
            return True

        def _principal(self, force: bool = False) -> Optional[Dict[str, Any]]:
            """解析本次请求的调用者：账户会话优先，其次旧共享 Token 与显式本地开发模式。"""
            auth_key = (
                self.headers.get("Authorization", ""),
                self.headers.get("Cookie", ""),
                self.path,
            )
            if not force and getattr(self, "_principal_cache_key", None) == auth_key:
                return getattr(self, "_principal_value", None)
            principal: Optional[Dict[str, Any]] = None
            token = self._bearer_token()
            if not token:
                token = self._cookie("rgl_access")
            if token:
                data = ctx.accounts.authenticate_access(token)
                if data:
                    principal = {
                        "kind": "account",
                        "account": data["account"],
                        "device": data["device"],
                        "session": data["session"],
                        "role": data["account"].get("role") or "member",
                        "account_id": data["account"]["id"],
                        "device_id": data["device"]["id"],
                    }
                else:
                    principal = self._legacy_token_principal(token)
            if not principal:
                # 旧客户端把 Token 放在查询串中；仅作为过渡兼容，账户 Token 不接受该方式。
                qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                qs_token = (qs.get("token", [""])[0] or "").strip()
                principal = self._legacy_token_principal(qs_token) if qs_token else None
            if (
                not principal
                and ctx.allow_insecure_local
                and not ctx.accounts.has_accounts()
                and not ctx.admin_token
                and not ctx.read_token
                and self._is_local_request()
            ):
                principal = {
                    "kind": "local_legacy",
                    "account": None,
                    "device": None,
                    "session": None,
                    "role": "owner",
                    "legacy_admin": True,
                    "legacy_read": False,
                }
            self._principal_cache_key = auth_key
            self._principal_value = principal
            return principal

        def _check_auth(self, require_admin: bool = False) -> bool:
            principal = self._principal()
            if not principal:
                self._send_error_json("Unauthorized", 401)
                return False
            if require_admin and principal.get("role") not in ("owner", "admin"):
                self._send_error_json("Admin permission required", 403)
                return False
            return True

        def _account_principal(self) -> Optional[Dict[str, Any]]:
            principal = self._principal()
            if principal and principal.get("kind") == "account":
                return principal
            return None

        def _player_context(self) -> Optional[Tuple[Optional[str], Optional[str]]]:
            """玩家数据作用域：账户模式返回 (account_id, device_id)；旧模式返回 (None, None)。"""
            principal = self._principal()
            if principal and principal.get("kind") == "account":
                return principal["account_id"], principal.get("device_id")
            if ctx.account_mode():
                self._send_error_json("请先登录账户", 401, extra={"code": "account_required"})
                return None
            if principal and principal.get("kind") in ("legacy_admin", "legacy_read", "local_legacy"):
                return None, None
            self._send_error_json("Unauthorized", 401)
            return None

        def _admin_can_manage(self, principal: Dict[str, Any], target: Optional[Dict[str, Any]] = None) -> bool:
            if principal.get("legacy_admin") or principal.get("role") == "owner":
                return True
            if principal.get("role") != "admin":
                return False
            if target is None:
                return True
            return target.get("role") == "member"

        def _queue_auth_cookies(self, access_token: str, refresh_token: str) -> None:
            secure = "; Secure" if (self.headers.get("X-Forwarded-Proto", "").lower() == "https") else ""
            max_age_access = 3600
            max_age_refresh = 90 * 24 * 3600
            cookies = getattr(self, "_pending_cookies", None)
            if cookies is None:
                return
            cookies.append(
                f"rgl_access={access_token}; Path=/; Max-Age={max_age_access}; HttpOnly; SameSite=Lax{secure}"
            )
            cookies.append(
                f"rgl_refresh={refresh_token}; Path=/; Max-Age={max_age_refresh}; HttpOnly; SameSite=Lax{secure}"
            )

        def _queue_clear_auth_cookies(self) -> None:
            cookies = getattr(self, "_pending_cookies", None)
            if cookies is None:
                return
            cookies.append("rgl_access=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax")
            cookies.append("rgl_refresh=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax")

        def _send_account_error(self, exc: AccountError) -> None:
            extra: Dict[str, Any] = {"code": exc.code}
            if exc.extra:
                extra.update(exc.extra)
            self._send_error_json(exc.message, exc.status, extra=extra)

        def _apply_account_work_overlay(self, works: List[Dict[str, Any]], *, include_saves: bool = False) -> List[Dict[str, Any]]:
            principal = self._account_principal()
            if not principal:
                return works
            account_id = principal["account_id"]
            keys = [str(w.get("work_key") or "") for w in works]
            stats = ctx.accounts.get_play_stats_map(account_id, keys)
            saves_by_work = ctx.accounts.list_saves_by_work(account_id, keys)
            for work in works:
                work_key = str(work.get("work_key") or "")
                stat = stats.get(work_key) or {}
                work["play_seconds"] = int(stat.get("play_seconds") or 0)
                work["last_played_at"] = stat.get("last_played_at") or ""
                work["has_save"] = bool(saves_by_work.get(work_key))
                work["save_count"] = len(saves_by_work.get(work_key) or [])
                if include_saves:
                    work["saves"] = ctx.saves.describe_account_saves(account_id, work_key)
            return works

        def _enrich_work_detail(self, work: Dict[str, Any]) -> Dict[str, Any]:
            """为单作品详情接口补全文档、SS 元数据、GameFAQs、发售日与云存档明细。"""
            _enrich_work_documents(ctx.paths, work)
            if work.get("ss_game_id"):
                meta_file = ctx.paths.media_dir / work["platform_id"] / work["ss_game_id"] / "metadata.json"
                work["ss_metadata"] = read_json(meta_file, None)
                work["raw_available"] = bool(find_raw_json_path(ctx.paths, work["platform_id"], work["ss_game_id"]))
            if work.get("gamefaqs_key"):
                gf_file = ctx.paths.gamefaqs_dir / f"{work['gamefaqs_key']}.json"
                gf_raw_obj = read_json(gf_file, None)
                work["gamefaqs_data"] = normalize_gamefaqs_payload_releases(gf_raw_obj) if isinstance(gf_raw_obj, dict) else gf_raw_obj
            if not work.get("release_date"):
                rel_dates = (work.get("ss_metadata") or {}).get("release_dates") or {}
                ov_dt = ((work.get("ss_metadata") or {}).get("overrides") or {}).get("release_date")
                rd = _format_release_date(ov_dt)
                if not rd:
                    for reg in ("jp", "us", "eu", "wor"):
                        cand = _format_release_date(rel_dates.get(reg))
                        if len(cand) == 10:
                            rd = cand
                            break
                if not rd:
                    for reg in ("jp", "us", "eu", "wor", *rel_dates.keys()):
                        cand = _format_release_date(rel_dates.get(reg))
                        if cand:
                            rd = cand
                            break
                if not rd:
                    rd = _format_release_date(((work.get("gamefaqs_data") or {}).get("game") or {}).get("summary", {}).get("first_release"))
                if not rd and work.get("year"):
                    rd = str(work["year"])
                work["release_date"] = rd
            if self._account_principal():
                self._apply_account_work_overlay([work], include_saves=True)
            else:
                enriched_saves = []
                for sr in work.get("saves") or []:
                    res_s = ctx.saves.resolve_save(
                        work["platform_id"],
                        rom_rel_path=sr.get("rom_rel_path") or "",
                        rom_crc32=sr.get("rom_crc32") or "",
                    )
                    if res_s:
                        enriched_saves.append({
                            **sr,
                            "size_bytes": (res_s.get("meta") or {}).get("size_bytes", 0),
                            "has_archive": res_s.get("has_archive", False),
                            "history": res_s.get("history") or [],
                        })
                    else:
                        enriched_saves.append(sr)
                work["saves"] = enriched_saves
            return work

        def do_OPTIONS(self) -> None:
            self._pending_cookies = []
            self.send_response(204)
            self._send_cors_headers()
            self.send_header("Content-Length", "0")
            self.end_headers()

        def _read_json_body(self) -> Optional[Dict[str, Any]]:
            length = int(self.headers.get("Content-Length") or "0")
            if length <= 0:
                return {}
            raw = self.rfile.read(length)
            try:
                data = json.loads(raw.decode("utf-8"))
                return data if isinstance(data, dict) else {}
            except Exception:
                self._send_error_json("Invalid JSON body", 400)
                return None

        def _send_json(self, payload: Any, status: int = 200) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            accept_enc = (self.headers.get("Accept-Encoding") or "").lower()
            use_gzip = "gzip" in accept_enc and len(body) >= 512
            if use_gzip:
                body = gzip.compress(body, compresslevel=5)
            self.send_response(status)
            self._send_cors_headers()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            if use_gzip:
                self.send_header("Content-Encoding", "gzip")
                self.send_header("Vary", "Accept-Encoding")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            for cookie in getattr(self, "_pending_cookies", []):
                self.send_header("Set-Cookie", cookie)
            self._pending_cookies = []
            self.end_headers()
            self.wfile.write(body)

        def _send_error_json(self, message: str, status: int = 400, extra: Optional[Dict[str, Any]] = None) -> None:
            payload: Dict[str, Any] = {"ok": False, "error": message}
            if extra:
                payload.update(extra)
            self._send_json(payload, status=status)

        def _send_file_range(self, filepath: Path, *, download_name: str = "", cache_control: str = "no-cache") -> None:
            if not filepath.exists() or not filepath.is_file():
                self._send_error_json("File not found", 404)
                return
            st = filepath.stat()
            total_size = st.st_size
            etag = f'W/"{st.st_mtime_ns}-{total_size}"'
            inm = (self.headers.get("If-None-Match") or "").strip()
            if not download_name and not self.headers.get("Range") and inm == etag:
                self.send_response(304)
                self._send_cors_headers()
                self.send_header("ETag", etag)
                self.send_header("Cache-Control", cache_control)
                self.end_headers()
                return
            mime = _guess_mime(filepath)
            range_hdr = self.headers.get("Range")
            start = 0
            end = max(0, total_size - 1)
            status = 200

            if range_hdr and range_hdr.startswith("bytes=") and total_size > 0:
                spec = range_hdr[6:].split(",")[0].strip()
                if "-" in spec:
                    s_part, e_part = spec.split("-", 1)
                    try:
                        if s_part:
                            start = int(s_part)
                            end = int(e_part) if e_part else total_size - 1
                        else:
                            suffix_len = int(e_part)
                            start = max(0, total_size - suffix_len)
                            end = total_size - 1
                        if start < 0 or start > end or end >= total_size:
                            self.send_response(416)
                            self.send_header("Content-Range", f"bytes */{total_size}")
                            self.send_header("Content-Length", "0")
                            self.end_headers()
                            return
                        status = 206
                    except ValueError:
                        start, end, status = 0, total_size - 1, 200

            length = (end - start + 1) if total_size > 0 else 0
            self.send_response(status)
            self._send_cors_headers()
            self.send_header("Content-Type", mime)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(length))
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", cache_control)
            if status == 206:
                self.send_header("Content-Range", f"bytes {start}-{end}/{total_size}")
            if download_name:
                encoded = urllib.parse.quote(download_name)
                self.send_header("Content-Disposition", f"attachment; filename*=UTF-8''{encoded}")
            self.end_headers()

            if length == 0 or self.command == "HEAD":
                return
            with open(filepath, "rb") as fh:
                fh.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = fh.read(min(1024 * 256, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)

        def _send_image_maybe_resized(
            self,
            filepath: Path,
            qs: Dict[str, List[str]],
            *,
            cache_control: str = "public, max-age=86400",
        ) -> None:
            raw_w = (qs.get("w", [""])[0] or "").strip()
            if raw_w.isdigit() and int(raw_w) > 0 and filepath.suffix.lower() in _THUMBABLE_EXTS:
                raw_q = (qs.get("q", [""])[0] or "").strip()
                quality = int(raw_q) if raw_q.isdigit() else 80
                fmt = (qs.get("fmt", ["webp"])[0] or "webp").strip()
                served = resolve_image_thumbnail(
                    ctx.paths,
                    filepath,
                    width=int(raw_w),
                    quality=quality,
                    fmt=fmt,
                )
                effective_cc = "public, max-age=86400" if served != filepath else cache_control
                return self._send_file_range(served, cache_control=effective_cc)
            return self._send_file_range(filepath, cache_control=cache_control)

        def do_HEAD(self) -> None:
            self.do_GET()

        def do_GET(self) -> None:
            self._pending_cookies = []
            parsed = urllib.parse.urlparse(self.path)
            path = urllib.parse.unquote(parsed.path)
            qs = urllib.parse.parse_qs(parsed.query)

            if path == "/api/v2/health":
                creds = load_ss_credentials(ctx.paths)
                return self._send_json({
                    "ok": True,
                    "mode": os.getenv("VITRINE_MODE", "local-server"),
                    "roms_root": str(ctx.paths.roms_root),
                    "roms_root_exists": ctx.paths.roms_root.exists(),
                    "data_root": str(ctx.paths.data_root),
                    "ss_configured": bool(creds.get("devid") and creds.get("devpassword") and creds.get("ssid")),
                    "capabilities": {
                        "image_resize": True,
                        "gzip": True,
                    },
                    "lan": ctx.lan_info(),
                    "stats": ctx.db.stats(),
                })

            if path == "/api/v2/network":
                return self._send_json({"ok": True, **ctx.lan_info()})

            if path == "/api/v2/auth/status":
                has_accounts = ctx.account_mode()
                has_tokens = bool(ctx.admin_token or ctx.read_token)
                auth_mode = "accounts" if has_accounts else ("legacy" if has_tokens else ("local_open" if ctx.allow_insecure_local and self._is_local_request() else "unconfigured"))
                return self._send_json({
                    "ok": True,
                    "accounts_initialized": has_accounts,
                    "setup_required": not has_accounts,
                    "local_setup_allowed": not has_accounts,
                    "auth_mode": auth_mode,
                    "legacy_token_configured": has_tokens,
                    "allow_insecure_local": bool(ctx.allow_insecure_local),
                    "setup_command": "python -m server.accounts create-owner --handle <登录名> --password <密码>",
                })

            if path == "/api/v2/setup/preflight":
                if ctx.account_mode() and not self._check_auth(True):
                    return
                cand_roms = (qs.get("roms_root", [""])[0] or "").strip()
                return self._send_json(ctx.setup_preflight(cand_roms))

            if path == "/api/v2/auth/me":
                principal = self._account_principal()
                if not principal:
                    return self._send_error_json("Not signed in", 401, extra={"code": "not_authenticated"})
                return self._send_json({
                    "ok": True,
                    "authenticated": True,
                    "account": principal["account"],
                    "device": ctx.accounts.get_device(principal["device_id"]),
                    "role": principal["role"],
                    "session_id": (principal.get("session") or {}).get("id") or "",
                })

            if path == "/api/v2/me":
                principal = self._account_principal()
                if not principal:
                    return self._send_error_json("请先登录账户", 401, extra={"code": "account_required"})
                account_id = principal["account_id"]
                return self._send_json({
                    "ok": True,
                    "account": principal["account"],
                    "device": ctx.accounts.get_device(principal["device_id"]),
                    "role": principal["role"],
                    "play_total_seconds": ctx.accounts.play_total(account_id),
                })

            if path == "/api/v2/me/devices":
                principal = self._account_principal()
                if not principal:
                    return self._send_error_json("请先登录账户", 401, extra={"code": "account_required"})
                devices = ctx.accounts.list_devices(principal["account_id"])
                return self._send_json({
                    "ok": True,
                    "devices": devices,
                    "sessions": ctx.accounts.list_sessions(principal["account_id"]),
                    "current_device_id": principal["device_id"],
                })

            if path == "/api/v2/me/play-stats":
                principal = self._account_principal()
                if not principal:
                    return self._send_error_json("请先登录账户", 401, extra={"code": "account_required"})
                limit_raw = qs.get("limit", ["100"])[0]
                try:
                    limit = max(1, min(500, int(limit_raw or "100")))
                except Exception:
                    limit = 100
                stats = ctx.accounts.recent_plays(principal["account_id"], limit=limit)
                return self._send_json({
                    "ok": True,
                    "account_id": principal["account_id"],
                    "total_play_seconds": ctx.accounts.play_total(principal["account_id"]),
                    "stats": stats,
                })

            if path == "/api/v2/admin/accounts":
                if not self._check_auth(True):
                    return
                return self._send_json({"ok": True, "accounts": ctx.accounts.list_accounts()})

            if path == "/api/v2/admin/devices":
                if not self._check_auth(True):
                    return
                return self._send_json({"ok": True, "devices": ctx.accounts.list_devices()})

            if path == "/api/v2/platforms":
                if not self._check_auth(False):
                    return
                include_empty = qs.get("include_empty", ["0"])[0] in ("1", "true")
                counts = ctx.db.platform_counts()
                account_save_counts = (
                    ctx.accounts.save_counts_by_platform(self._account_principal()["account_id"])
                    if self._account_principal()
                    else {}
                )
                items = []
                for pid, meta in PLATFORM_CATALOG.items():
                    c = counts.get(pid, {})
                    work_cnt = int(c.get("work_count") or 0)
                    if not include_empty and work_cnt == 0:
                        continue
                    save_count = int(c.get("save_count") or 0)
                    if self._account_principal():
                        save_count = int(account_save_counts.get(pid) or 0)
                    items.append({
                        "id": pid,
                        **meta,
                        "work_count": work_cnt,
                        "release_count": int(c.get("release_count") or 0),
                        "save_count": save_count,
                        "total_bytes": int(c.get("total_bytes") or 0),
                    })
                return self._send_json({"ok": True, "platforms": items})

            if path == "/api/v2/search":
                if not self._check_auth(False):
                    return
                q = (qs.get("q", [""])[0] or "").strip()
                try:
                    limit = int(qs.get("limit", ["60"])[0] or "60")
                except Exception:
                    limit = 60
                limit = max(1, min(limit, 200))
                if not q:
                    return self._send_json({"ok": True, "total": 0, "works": []})
                counts = ctx.db.platform_counts()
                matches: List[Dict[str, Any]] = []
                for pid, c in counts.items():
                    if int(c.get("work_count") or 0) <= 0:
                        continue
                    for w in ctx.db.list_works(pid, q=q):
                        matches.append({
                            "work_key": w.get("work_key"),
                            "platform_id": w.get("platform_id"),
                            "platform_name": PLATFORM_CATALOG.get(pid, {}).get("name") or pid,
                            "platform_short": PLATFORM_CATALOG.get(pid, {}).get("short") or pid,
                            "title_zh": w.get("title_zh"),
                            "title_en": w.get("title_en"),
                            "title_jp": w.get("title_jp"),
                            "year": w.get("year"),
                            "release_date": w.get("release_date") or "",
                            "developer": w.get("developer"),
                            "publisher": w.get("publisher"),
                            "bind_status": w.get("bind_status"),
                            "media_summary": w.get("media_summary") or {},
                        })
                q_norm = q.casefold()

                def _rank(item: Dict[str, Any]) -> tuple[int, str, str]:
                    title = str(item.get("title_zh") or item.get("title_en") or item.get("title_jp") or "").casefold()
                    if title == q_norm:
                        pos = 0
                    elif title.startswith(q_norm):
                        pos = 1
                    elif q_norm in title:
                        pos = 2
                    else:
                        pos = 3
                    return (pos, title, str(item.get("work_key") or ""))

                matches.sort(key=_rank)
                total = len(matches)
                return self._send_json({"ok": True, "total": total, "works": matches[:limit]})

            if path.startswith("/api/v2/platforms/") and path.endswith("/works"):
                if not self._check_auth(False):
                    return
                pid = path[len("/api/v2/platforms/"):-len("/works")].strip("/")
                if pid not in PLATFORM_CATALOG:
                    return self._send_error_json("Unknown platform", 404)
                works = ctx.db.list_works(
                    pid,
                    q=qs.get("q", [""])[0],
                    letter=qs.get("letter", [""])[0],
                    region=qs.get("region", [""])[0],
                    bind_status=qs.get("bind_status", [""])[0],
                )
                for w in works:
                    sid = str(w.get("ss_game_id") or "").strip()
                    if sid:
                        meta = read_json(ctx.paths.media_dir / pid / sid / "metadata.json", {}) or {}
                        seen_mr: List[str] = []
                        for item in meta.get("media_inventory") or []:
                            if not item.get("downloaded"):
                                continue
                            mr = normalize_region(item.get("region"))
                            if not mr or mr in ("wor", "ss"):
                                continue
                            if mr not in seen_mr:
                                seen_mr.append(mr)
                        w["media_regions"] = seen_mr
                    else:
                        w["media_regions"] = []
                works = self._apply_account_work_overlay(works)
                return self._send_json({
                    "ok": True,
                    "platform": {"id": pid, **PLATFORM_CATALOG[pid]},
                    "total": len(works),
                    "works": works,
                })

            if path.startswith("/api/v2/works/") and path.endswith("/raw"):
                if not self._check_auth(False):
                    return
                work_key = path[len("/api/v2/works/"):-len("/raw")].strip("/")
                work = ctx.db.get_work(work_key)
                if not work:
                    return self._send_error_json("Work not found", 404)
                ss_id = str(work.get("ss_game_id") or "").strip()
                raw_path, jeu = load_raw_jeu(ctx.paths, work["platform_id"], ss_id) if ss_id else (None, None)
                raw_obj = read_json(raw_path, None) if raw_path else None
                ss_payload = redact_secrets(raw_obj if raw_obj is not None else ({"response": {"jeu": jeu}} if jeu else None))

                gf_key = str(work.get("gamefaqs_key") or "").strip()
                gf_file = (ctx.paths.gamefaqs_dir / f"{gf_key}.json") if gf_key else None
                gf_raw_obj = read_json(gf_file, None) if (gf_file and gf_file.exists()) else None
                gf_obj = normalize_gamefaqs_payload_releases(gf_raw_obj) if isinstance(gf_raw_obj, dict) else gf_raw_obj

                if ss_payload is None and gf_obj is None:
                    return self._send_error_json("No ScreenScraper or GameFAQs raw JSON found", 404)
                return self._send_json({
                    "ok": True,
                    "work_key": work_key,
                    "ss_available": ss_payload is not None,
                    "raw_file": str(raw_path.relative_to(ctx.paths.data_root)).replace("\\", "/") if raw_path else None,
                    "raw": ss_payload,
                    "gamefaqs_available": gf_obj is not None,
                    "gamefaqs_key": gf_key or None,
                    "gamefaqs_file": str(gf_file.relative_to(ctx.paths.data_root)).replace("\\", "/") if (gf_file and gf_obj is not None) else None,
                    "gamefaqs": gf_obj,
                })

            if path.startswith("/api/v2/works/") and path.endswith("/assets/self-candidates"):
                if not self._check_auth(False):
                    return
                work_key = path[len("/api/v2/works/"):-len("/assets/self-candidates")].strip("/")
                work = ctx.db.get_work(work_key)
                if not work:
                    return self._send_error_json("Work not found", 404)
                pid = work["platform_id"]
                ss_id = str(work.get("ss_game_id") or "").strip()
                media_type = (qs.get("media_type", ["wheel"])[0] or "wheel").strip().lower()
                filter_reg = (qs.get("region", [""])[0] or "").strip().lower()
                exclude_reg = (qs.get("exclude_region", [""])[0] or "").strip().lower()
                include_variants = qs.get("include_variants", ["0"])[0] in ("1", "true")
                if media_type not in ALLOWED_CUSTOM_MEDIA_TYPES:
                    return self._send_error_json(f"Unsupported media_type: {media_type}", 400)
                if not ss_id:
                    return self._send_json({"ok": True, "items": []})

                gtitle = work.get("title_zh") or work.get("title_en") or work.get("title_jp") or work_key
                meta_file = ctx.paths.media_dir / pid / ss_id / "metadata.json"
                meta = read_json(meta_file, {}) or {}

                items: List[Dict[str, Any]] = []
                seen_slots: set[Tuple[str, str]] = set()
                for it in meta.get("media_inventory") or []:
                    if it.get("type") != media_type or not it.get("downloaded") or not it.get("filename"):
                        continue
                    ireg = normalize_region(it.get("region"))
                    if exclude_reg and ireg == exclude_reg:
                        continue
                    if filter_reg and ireg != filter_reg:
                        continue
                    fname = str(it["filename"])
                    if not (ctx.paths.media_dir / pid / ss_id / fname).exists():
                        continue
                    rtype = str(it.get("raw_type") or it.get("ss_type") or media_type)
                    seen_slots.add((rtype, ireg))
                    items.append({
                        "source": "self",
                        "source_work_key": work_key,
                        "source_filename": fname,
                        "game_title": gtitle,
                        "system_name": "本作品已下载",
                        "media_type": media_type,
                        "raw_type": rtype,
                        "region": ireg,
                        "format": it.get("format") or Path(fname).suffix.lstrip(".") or "png",
                        "downloaded": True,
                        "preview_url": f"/media/{pid}/{ss_id}/{fname}",
                        "borrowed_from": f"本作品 ({ireg.upper()}) · {fname}",
                    })

                _, jeu = load_raw_jeu(ctx.paths, pid, ss_id)
                if not jeu and ctx.ss.is_configured():
                    jeu = ctx.ss.fetch_game_by_id(pid, ss_id)
                    if jeu:
                        ctx.ss.save_raw_and_metadata(pid, jeu)
                if jeu and isinstance(jeu, dict):
                    creds = load_ss_credentials(ctx.paths)
                    ss_configured = bool(creds.get("devid") and creds.get("devpassword"))
                    type_map = dict(SS_MEDIA_KIND_PREFIX)
                    if include_variants and media_type == "wheel":
                        type_map["wheel-carbon"] = "wheel"
                        type_map["wheel-steel"] = "wheel"
                    seen_urls: set[str] = set()
                    for m in jeu.get("medias") or []:
                        if not isinstance(m, dict):
                            continue
                        rtype = str(m.get("type") or "").strip()
                        if type_map.get(rtype) != media_type:
                            continue
                        raw_url = str(m.get("url") or "").strip()
                        if not raw_url:
                            continue
                        mreg = normalize_region(m.get("region"))
                        url_reg = extract_ss_media_url_region(raw_url, rtype)
                        if url_reg and url_reg != mreg:
                            continue
                        if exclude_reg and mreg == exclude_reg:
                            continue
                        if filter_reg and mreg != filter_reg:
                            continue
                        if (rtype, mreg) in seen_slots:
                            continue
                        if not ss_configured and "***" in raw_url:
                            continue
                        # 将 raw JSON 中脱敏的凭据占位符替换为当前有效凭据以支持预览与下载
                        parsed = urllib.parse.urlsplit(raw_url)
                        q_pairs = urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
                        hydrated = []
                        present_keys = set()
                        for k, v in q_pairs:
                            if k in creds and creds[k]:
                                hydrated.append((k, creds[k]))
                                present_keys.add(k)
                            else:
                                hydrated.append((k, v))
                        for k, v in creds.items():
                            if v and k not in present_keys:
                                hydrated.append((k, v))
                        live_url = urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, urllib.parse.urlencode(hydrated), parsed.fragment))
                        if live_url in seen_urls:
                            continue
                        seen_urls.add(live_url)
                        seen_slots.add((rtype, mreg))
                        tok = ctx.register_preview_url(live_url)
                        fmt = str(m.get("format") or "png").strip().lower()
                        items.append({
                            "source": "ss",
                            "ss_game_id": ss_id,
                            "game_title": gtitle,
                            "system_name": "本作品 SS 未下载",
                            "media_type": media_type,
                            "raw_type": rtype,
                            "region": mreg,
                            "format": fmt,
                            "downloaded": False,
                            "token": tok,
                            "preview_url": f"/api/v2/ss/preview?id={tok}" if tok else "",
                            "borrowed_from": f"本作品 SS #{ss_id} {rtype} ({mreg})",
                        })

                raw_rank = {"wheel-hd": 0, "wheel": 1, "wheel-carbon": 2, "wheel-steel": 3}
                items.sort(key=lambda x: (0 if x.get("downloaded") else 1, raw_rank.get(x["raw_type"], 10), x["region"]))
                return self._send_json({"ok": True, "items": items[:48]})

            if path.startswith("/api/v2/works/"):
                if not self._check_auth(False):
                    return
                work_key = path[len("/api/v2/works/"):].strip("/")
                work = ctx.db.get_work(work_key)
                if not work:
                    return self._send_error_json("Work not found", 404)
                return self._send_json({"ok": True, "work": self._enrich_work_detail(work)})

            if path == "/api/v2/ss/credentials":
                if not self._check_auth(False):
                    return
                return self._send_json({"ok": True, "credentials": public_ss_credentials(ctx.paths)})

            if path == "/api/v2/ss/quota":
                if not self._check_auth(False):
                    return
                return self._send_json(ctx.ss.get_user_quota())

            if path == "/api/v2/ss/regions":
                if not self._check_auth(False):
                    return
                return self._send_json({"ok": True, **load_server_config(ctx.paths)})

            if path == "/api/v2/ss/archives":
                if not self._check_auth(False):
                    return
                plat_f = (qs.get("platform", [""])[0] or "").strip()
                status_f = (qs.get("status", [""])[0] or "").strip()
                items = list_ss_archives(ctx.paths, ctx.db, platform_filter=plat_f, status_filter=status_f)
                return self._send_json({"ok": True, "total": len(items), "items": items})

            if path == "/api/v2/miximages/layout":
                if not self._check_auth(False):
                    return
                return self._send_json({
                    "ok": True,
                    "layout": get_miximage_layout(ctx.paths),
                    "default_layout": DEFAULT_MIXIMAGE_LAYOUT,
                    "profiles_cfg": get_miximage_profiles_cfg(ctx.paths),
                    "profiles_meta": MIXIMAGE_PROFILES_META,
                    "profile_order": list(MIXIMAGE_PROFILE_ORDER),
                    "default_profiles": DEFAULT_MIXIMAGE_PROFILES,
                    "config_v2": get_miximage_config_payload(ctx.paths),
                    "bezels": list_available_bezels(ctx.paths),
                })

            if path == "/api/v2/miximages/bezels":
                if not self._check_auth(False):
                    return
                return self._send_json({"ok": True, "bezels": list_available_bezels(ctx.paths)})

            if path.startswith("/api/v2/miximages/bezel/"):
                if not self._check_auth(False):
                    return
                bezel_id = urllib.parse.unquote(path[len("/api/v2/miximages/bezel/"):].strip("/"))
                bp = resolve_bezel_path(bezel_id, paths=ctx.paths)
                if not bp or not bp.exists():
                    return self._send_error_json("Bezel not found", 404)
                return self._send_file_range(bp, cache_control="no-cache, must-revalidate")

            if path == "/api/v2/miximages/samples":
                if not self._check_auth(False):
                    return
                plat_f = (qs.get("platform", [""])[0] or "").strip().lower()
                query = (qs.get("q", [""])[0] or "").strip()
                platforms_only = (qs.get("platforms_only", [""])[0] or "").strip() in ("1", "true", "yes")
                limit_raw = (qs.get("limit", ["400"])[0] or "400").strip()
                try:
                    limit = int(limit_raw)
                except ValueError:
                    limit = 400
                platforms = _list_miximage_platforms(ctx)
                items = [] if platforms_only else _list_miximage_samples(ctx, platform_filter=plat_f, query=query, limit=limit)
                return self._send_json({"ok": True, "total": len(items), "items": items, "platforms": platforms})

            if path == "/api/v2/miximages/sample-assets":
                if not self._check_auth(False):
                    return
                pid = (qs.get("platform_id", [""])[0] or "").strip()
                gid = (qs.get("ss_game_id", [""])[0] or "").strip()
                reg = (qs.get("region", ["wor"])[0] or "wor").strip()
                if pid not in PLATFORM_CATALOG or not gid:
                    return self._send_error_json("Invalid platform_id or ss_game_id", 400)
                layer_regions = None
                raw_lr = (qs.get("layer_regions", [""])[0] or "").strip()
                if raw_lr:
                    try:
                        parsed_lr = json.loads(raw_lr)
                        if isinstance(parsed_lr, dict):
                            layer_regions = {
                                layer: normalize_region(str(val))
                                for layer, val in parsed_lr.items()
                                if layer in ("screenshot", "box", "support", "wheel") and str(val or "").strip()
                            }
                    except Exception:
                        layer_regions = None
                assets = _get_miximage_sample_assets(ctx, pid, gid, reg, layer_regions)
                if not assets:
                    return self._send_error_json("Media sample not found", 404)
                return self._send_json(assets)

            if path == "/api/v2/miximages/recipe":
                if not self._check_auth(False):
                    return
                pid = (qs.get("platform_id", [""])[0] or "").strip()
                gid = (qs.get("ss_game_id", [""])[0] or "").strip()
                reg = (qs.get("region", ["wor"])[0] or "wor").strip()
                if pid not in PLATFORM_CATALOG or not gid:
                    return self._send_error_json("Invalid platform_id or ss_game_id", 400)
                layer_regions = None
                raw_lr = (qs.get("layer_regions", [""])[0] or "").strip()
                if raw_lr:
                    try:
                        parsed_lr = json.loads(raw_lr)
                        if isinstance(parsed_lr, dict):
                            layer_regions = {
                                layer: normalize_region(str(val))
                                for layer, val in parsed_lr.items()
                                if layer in ("screenshot", "box", "support", "wheel") and str(val or "").strip()
                            }
                    except Exception:
                        layer_regions = None
                recipe = resolve_miximage_recipe(
                    ctx.paths, pid, gid, reg, layer_regions=layer_regions
                )
                if not recipe:
                    return self._send_error_json("Media sample not found", 404)
                return self._send_json({"ok": True, "recipe": recipe_public_view(recipe)})

            if path == "/api/v2/gamefaqs":
                if not self._check_auth(False):
                    return
                plat_f = (qs.get("platform", [""])[0] or "").strip()
                status_f = (qs.get("status", [""])[0] or "").strip()
                items = list_gamefaqs_entries(ctx.paths, platform_filter=plat_f, status_filter=status_f)
                return self._send_json({"ok": True, "total": len(items), "items": items})

            if path == "/api/gamefaqs/pending":
                if not self._check_auth(False):
                    return
                plat_f = (qs.get("platform", [""])[0] or "").strip()
                inc_out = qs.get("include_outdated", ["1"])[0] in ("1", "true")
                limit_n = int(qs.get("limit", ["300"])[0] or "300")
                res = list_pending_works_for_gamefaqs(
                    ctx.paths,
                    ctx.db,
                    platform_filter=plat_f,
                    include_outdated=inc_out,
                    limit=limit_n,
                )
                return self._send_json(res)

            if path == "/api/v2/gamefaqs/cover":
                if not self._check_auth(False):
                    return
                fname = (qs.get("filename", [""])[0] or "").strip()
                cov = get_gamefaqs_cover_path(ctx.paths, fname)
                if not cov:
                    return self._send_error_json("Cover not found", 404)
                return self._send_file_range(cov, cache_control="public, max-age=3600")

            if path == "/api/v2/logs":
                if not self._check_auth(False):
                    return
                try:
                    limit = int((qs.get("limit", ["200"])[0] or "200"))
                except Exception:
                    limit = 200
                limit = max(1, min(limit, 2000))
                level = (qs.get("level", [""])[0] or "").strip().lower() or None
                return self._send_json({"ok": True, "logs": ctx.logs.read(limit=limit, level=level)})

            if path == "/api/v2/jobs" or path == "/api/v2/jobs/":
                if not self._check_auth(False):
                    return
                return self._send_json({"ok": True, "jobs": ctx.list_jobs()})

            if path.startswith("/api/v2/jobs/"):
                job_id = path[len("/api/v2/jobs/"):].strip("/")
                with ctx.jobs_lock:
                    job = ctx.jobs.get(job_id)
                if not job:
                    return self._send_error_json("Job not found", 404)
                return self._send_json({"ok": True, "job": job})

            if path == "/api/v2/ss/preview":
                if not self._check_auth(False):
                    return
                tok = (qs.get("id", [""])[0] or "").strip()
                with ctx.jobs_lock:
                    raw_url = ctx.preview_urls.get(tok, "")
                if not raw_url:
                    return self._send_error_json("Preview expired or not found", 404)
                try:
                    resp = ctx.ss._get_with_retry(raw_url, retries=2)
                    if not resp.ok or not resp.content:
                        return self._send_error_json("Preview unavailable", 404)
                    ctype = resp.headers.get("Content-Type") or "image/png"
                    self.send_response(200)
                    self._send_cors_headers()
                    self.send_header("Content-Type", ctype)
                    self.send_header("Content-Length", str(len(resp.content)))
                    self.send_header("Cache-Control", "public, max-age=1800")
                    self.end_headers()
                    if self.command != "HEAD":
                        self.wfile.write(resp.content)
                    return
                except Exception as exc:
                    return self._send_error_json(redact_secrets(str(exc)), 502)

            if path == "/api/v2/ss/search":
                if not self._check_auth(False):
                    return
                pid = (qs.get("platform", [""])[0] or "").strip()
                query_q = (qs.get("q", [""])[0] or "").strip()
                work_key = (qs.get("work_key", [""])[0] or "").strip()
                probe_fp = qs.get("probe", ["0"])[0] in ("1", "true")
                if pid not in PLATFORM_CATALOG:
                    return self._send_error_json("Unknown platform", 400)
                if not ctx.ss.is_configured():
                    return self._send_error_json("ScreenScraper credentials not configured in _server/.env", 400)

                work_obj = ctx.db.get_work(work_key) if work_key else None
                if not query_q and work_obj:
                    first_rel = (work_obj.get("releases") or [{}])[0]
                    query_q = str(work_obj.get("title_en") or first_rel.get("title_en") or work_obj.get("title_zh") or "").strip()
                if not query_q and not work_obj:
                    return self._send_error_json("Missing search query q", 400)

                def _format_candidate(j: Dict[str, Any], *, fingerprint_match: bool = False) -> Dict[str, Any]:
                    noms = {
                        normalize_region(n.get("region")): str(n.get("text") or "").strip()
                        for n in (j.get("noms") or [])
                        if isinstance(n, dict) and n.get("text")
                    }
                    dates = {
                        normalize_region(d.get("region")): str(d.get("text") or "").strip()
                        for d in (j.get("dates") or [])
                        if isinstance(d, dict) and d.get("text")
                    }
                    syns = {
                        normalize_region(s.get("langue")): str(s.get("text") or "").strip()
                        for s in (j.get("synopsis") or [])
                        if isinstance(s, dict) and s.get("text")
                    }
                    dev = j.get("developpeur", {}).get("text") if isinstance(j.get("developpeur"), dict) else ""
                    pub = j.get("editeur", {}).get("text") if isinstance(j.get("editeur"), dict) else ""
                    note = j.get("note", {}).get("text") if isinstance(j.get("note"), dict) else ""
                    genres: List[str] = []
                    for g in (j.get("genres") or []):
                        if isinstance(g, dict):
                            gn = next((str(x.get("text") or "") for x in (g.get("noms") or []) if isinstance(x, dict) and x.get("langue") in ("zh", "en") and x.get("text")), "")
                            if gn:
                                genres.append(gn)

                    medias = [m for m in (j.get("medias") or []) if isinstance(m, dict) and m.get("url")]
                    thumb_raw = ""
                    for want_type in ("box-2D", "box-3D", "ss", "sstitle", "wheel"):
                        by_reg = {normalize_region(m.get("region")): str(m["url"]) for m in medias if m.get("type") == want_type}
                        for reg_pick in ("jp", "us", "eu", "wor", "cn", "ss"):
                            if reg_pick in by_reg:
                                thumb_raw = by_reg[reg_pick]
                                break
                        if not thumb_raw and by_reg:
                            thumb_raw = next(iter(by_reg.values()))
                        if thumb_raw:
                            break
                    thumb_tok = ctx.register_preview_url(thumb_raw) if thumb_raw else ""

                    return {
                        "ss_game_id": str(j.get("id") or ""),
                        "title": noms.get("zh") or noms.get("cn") or noms.get("us") or noms.get("jp") or noms.get("ss") or next(iter(noms.values()), ""),
                        "title_zh": noms.get("zh") or noms.get("cn") or "",
                        "title_jp": noms.get("jp", ""),
                        "title_us": noms.get("us", ""),
                        "year": next((d[:4] for d in dates.values() if len(d) >= 4), ""),
                        "developer": str(dev or ""),
                        "publisher": str(pub or ""),
                        "rating": str(note or ""),
                        "genres": genres[:4],
                        "synopsis": (syns.get("zh") or syns.get("cn") or syns.get("en") or syns.get("jp") or next(iter(syns.values()), ""))[:220],
                        "regions": sorted({normalize_region(m.get("region")) for m in medias if m.get("region")}),
                        "media_count": len(medias),
                        "thumb_url": f"/api/v2/ss/preview?id={thumb_tok}" if thumb_tok else "",
                        "fingerprint_match": fingerprint_match,
                    }

                try:
                    items: List[Dict[str, Any]] = []
                    seen_ids: set[str] = set()
                    if probe_fp and work_obj:
                        first_rel = (work_obj.get("releases") or [{}])[0]
                        crc = str(first_rel.get("crc32") or "")
                        sha1 = str(first_rel.get("sha1") or "")
                        fsize = int(first_rel.get("inner_size") or first_rel.get("file_size") or 0)
                        fname = str(first_rel.get("inner_name") or first_rel.get("file_name") or "")
                        if crc or sha1 or (fname and pid in {"arcade", "cps1", "cps2", "cps3", "neogeo", "naomi", "model2", "mame", "fbneo"}):
                            fp_jeu = ctx.ss.lookup_by_fingerprint(pid, crc32=crc, sha1=sha1, size=fsize, romnom=fname)
                            if fp_jeu and fp_jeu.get("id"):
                                sid = str(fp_jeu["id"])
                                seen_ids.add(sid)
                                items.append(_format_candidate(fp_jeu, fingerprint_match=True))
                        if not items:
                            expected_t = str(work_obj.get("title_en") or query_q or "")
                            for rn in build_romnom_candidates(
                                pid,
                                file_name=str(first_rel.get("file_name") or ""),
                                inner_name=str(first_rel.get("inner_name") or ""),
                                clean_title_en=expected_t,
                            ):
                                rn_jeu = ctx.ss.lookup_by_romnom(pid, rn, expected_title=expected_t)
                                if rn_jeu and rn_jeu.get("id"):
                                    sid = str(rn_jeu["id"])
                                    if sid not in seen_ids:
                                        seen_ids.add(sid)
                                        items.append(_format_candidate(rn_jeu, fingerprint_match=False))
                                    break

                    if query_q:
                        raw_jeux = ctx.ss.search_by_name(pid, query_q)
                        if not raw_jeux:
                            for rn in build_romnom_candidates(pid, clean_title_en=query_q):
                                rn_jeu = ctx.ss.lookup_by_romnom(pid, rn, expected_title=query_q)
                                if rn_jeu and rn_jeu.get("id"):
                                    raw_jeux = [rn_jeu]
                                    break
                        if not raw_jeux and work_obj and work_obj.get("title_jp") and work_obj["title_jp"].strip() != query_q:
                            raw_jeux = ctx.ss.search_by_name(pid, work_obj["title_jp"].strip())
                        for j in raw_jeux[:16]:
                            sid = str(j.get("id") or "")
                            if sid and sid not in seen_ids:
                                seen_ids.add(sid)
                                items.append(_format_candidate(j, fingerprint_match=False))
                    return self._send_json({"ok": True, "query": query_q, "results": items[:15]})
                except Exception as exc:
                    return self._send_error_json(redact_secrets(str(exc)), 500)

            if path == "/api/v2/ss/borrow/search":
                if not self._check_auth(False):
                    return
                if not ctx.ss.is_configured():
                    return self._send_error_json("ScreenScraper credentials not configured in _server/.env", 400)
                target_plat = (qs.get("platform", ["related"])[0] or "related").strip()
                source_plat = (qs.get("source_platform", [""])[0] or "").strip()
                query_q = (qs.get("q", [""])[0] or "").strip()
                direct_ssid = (qs.get("ss_game_id", [""])[0] or "").strip()
                media_type = (qs.get("media_type", ["wheel"])[0] or "wheel").strip().lower()
                filter_reg = (qs.get("region", [""])[0] or "").strip().lower()
                include_variants = qs.get("include_variants", ["0"])[0] in ("1", "true")
                if media_type not in ALLOWED_CUSTOM_MEDIA_TYPES:
                    return self._send_error_json(f"Unsupported media_type: {media_type}", 400)

                extra_by_key = {k: (sid, label) for k, sid, label in EXTRA_BORROW_SS_SYSTEMS}
                extra_by_sid = {sid: label for _, sid, label in EXTRA_BORROW_SS_SYSTEMS}
                cat_by_sid = {
                    str(meta.get("ss_id")): str(meta.get("name") or k)
                    for k, meta in PLATFORM_CATALOG.items()
                    if meta.get("ss_id")
                }

                # 解析需要检索的目标 SS 系统列表（限定 1~3 个，确保响应迅速）
                target_systems: List[Tuple[str, str]] = []
                if target_plat == "related":
                    rel_list = RELATED_BORROW_SS_MAP.get(source_plat)
                    if rel_list:
                        target_systems.extend(rel_list[:3])
                    elif source_plat in PLATFORM_CATALOG and PLATFORM_CATALOG[source_plat].get("ss_id"):
                        target_systems.append((str(PLATFORM_CATALOG[source_plat]["ss_id"]), PLATFORM_CATALOG[source_plat]["name"]))
                elif target_plat in extra_by_key:
                    target_systems.append(extra_by_key[target_plat])
                elif target_plat in PLATFORM_CATALOG and PLATFORM_CATALOG[target_plat].get("ss_id"):
                    target_systems.append((str(PLATFORM_CATALOG[target_plat]["ss_id"]), str(PLATFORM_CATALOG[target_plat]["name"])))
                elif target_plat.isdigit():
                    target_systems.append((target_plat, extra_by_sid.get(target_plat) or cat_by_sid.get(target_plat) or f"System #{target_plat}"))
                else:
                    return self._send_error_json("Unknown target platform", 400)

                if not target_systems:
                    return self._send_json({"ok": True, "items": [], "systems_queried": []})
                if not direct_ssid and not query_q:
                    return self._send_error_json("Missing q or ss_game_id", 400)

                type_map = dict(SS_MEDIA_KIND_PREFIX)
                if include_variants and media_type == "wheel":
                    type_map["wheel-carbon"] = "wheel"
                    type_map["wheel-steel"] = "wheel"
                raw_rank = {"wheel-hd": 0, "wheel": 1, "wheel-carbon": 2, "wheel-steel": 3}

                try:
                    found_items: List[Dict[str, Any]] = []
                    seen_urls: set[str] = set()
                    for sys_id, sys_label in target_systems:
                        if direct_ssid:
                            g = ctx.ss.fetch_game_by_id(source_plat or "famicom", direct_ssid, ss_system_id=sys_id)
                            jeux = [g] if g else []
                        else:
                            jeux = ctx.ss.search_by_system_id(sys_id, query_q)
                        for j in (jeux or [])[:8]:
                            gid = str(j.get("id") or "")
                            noms = {
                                normalize_region(n.get("region")): str(n.get("text") or "").strip()
                                for n in (j.get("noms") or [])
                                if isinstance(n, dict) and n.get("text")
                            }
                            gtitle = noms.get("jp") or noms.get("us") or noms.get("ss") or next(iter(noms.values()), f"#{gid}")
                            for m in (j.get("medias") or []):
                                if not isinstance(m, dict):
                                    continue
                                rtype = str(m.get("type") or "").strip()
                                if type_map.get(rtype) != media_type:
                                    continue
                                src_url = str(m.get("url") or "").strip()
                                if not src_url or src_url in seen_urls:
                                    continue
                                mreg = normalize_region(m.get("region"))
                                url_reg = extract_ss_media_url_region(src_url, rtype)
                                if url_reg and url_reg != mreg:
                                    continue
                                if filter_reg and mreg != filter_reg:
                                    continue
                                seen_urls.add(src_url)
                                tok = ctx.register_preview_url(src_url)
                                fmt = str(m.get("format") or "png").strip().lower()
                                found_items.append({
                                    "source": "ss",
                                    "ss_game_id": gid,
                                    "game_title": gtitle,
                                    "system_id": str(sys_id),
                                    "system_name": sys_label,
                                    "media_type": media_type,
                                    "raw_type": rtype,
                                    "region": mreg,
                                    "format": fmt,
                                    "token": tok,
                                    "preview_url": f"/api/v2/ss/preview?id={tok}" if tok else "",
                                    "borrowed_from": f"SS {sys_label} #{gid} {rtype} ({mreg})",
                                })
                    found_items.sort(key=lambda x: (
                        0 if (filter_reg and x["region"] == filter_reg) else 1,
                        raw_rank.get(x["raw_type"], 10),
                        x["system_name"],
                        x["game_title"],
                    ))
                    return self._send_json({
                        "ok": True,
                        "items": found_items[:48],
                        "systems_queried": [{"system_id": s, "name": n} for s, n in target_systems],
                    })
                except Exception as exc:
                    return self._send_error_json(redact_secrets(str(exc)), 500)

            if path == "/api/v2/assets/local-search":
                if not self._check_auth(False):
                    return
                pid_filter = (qs.get("platform", [""])[0] or "").strip()
                query_q = (qs.get("q", [""])[0] or "").strip()
                media_type = (qs.get("media_type", ["wheel"])[0] or "wheel").strip().lower()
                filter_reg = (qs.get("region", [""])[0] or "").strip().lower()
                exclude_wk = (qs.get("exclude_work_key", [""])[0] or "").strip()
                if media_type not in ALLOWED_CUSTOM_MEDIA_TYPES:
                    return self._send_error_json(f"Unsupported media_type: {media_type}", 400)

                if pid_filter:
                    plat_ids = [pid_filter] if pid_filter in PLATFORM_CATALOG else []
                else:
                    plat_ids = [
                        p for p in PLATFORM_CATALOG
                        if (ctx.paths.media_dir / p).exists()
                    ]

                local_items: List[Dict[str, Any]] = []
                for p_id in plat_ids:
                    for w in ctx.db.list_works(p_id, q=query_q):
                        wk = str(w.get("work_key") or "")
                        sid = str(w.get("ss_game_id") or "").strip()
                        if not sid or (exclude_wk and wk == exclude_wk):
                            continue
                        meta_path = ctx.paths.media_dir / p_id / sid / "metadata.json"
                        meta = read_json(meta_path, {}) or {}
                        gtitle = w.get("title_zh") or w.get("title_en") or w.get("title_jp") or wk
                        for it in meta.get("media_inventory") or []:
                            if it.get("type") != media_type or not it.get("downloaded") or not it.get("filename"):
                                continue
                            ireg = normalize_region(it.get("region"))
                            if filter_reg and ireg != filter_reg:
                                continue
                            fname = str(it["filename"])
                            if not (ctx.paths.media_dir / p_id / sid / fname).exists():
                                continue
                            local_items.append({
                                "source": "local",
                                "source_work_key": wk,
                                "platform_id": p_id,
                                "platform_name": PLATFORM_CATALOG.get(p_id, {}).get("short") or p_id,
                                "ss_game_id": sid,
                                "game_title": gtitle,
                                "media_type": media_type,
                                "raw_type": it.get("raw_type") or media_type,
                                "region": ireg,
                                "format": it.get("format") or Path(fname).suffix.lstrip("."),
                                "filename": fname,
                                "width": it.get("width"),
                                "height": it.get("height"),
                                "preview_url": f"/media/{p_id}/{sid}/{fname}",
                                "borrowed_from": f"{p_id}/{sid} ({ireg}) {fname}",
                            })
                        if len(local_items) >= 60:
                            break
                    if len(local_items) >= 60:
                        break
                return self._send_json({"ok": True, "items": local_items[:60]})

            if path == "/api/v2/sync/manifest":
                if not self._check_auth(False):
                    return
                since = qs.get("since", [""])[0]
                manifest = ctx.db.list_manifest_since(since)
                manifest["works"] = self._apply_account_work_overlay(manifest.get("works") or [])
                return self._send_json({"ok": True, **manifest})

            if path == "/api/v2/bios":
                if not self._check_auth(False):
                    return
                items = []
                if ctx.paths.bios_dir.exists():
                    for p in sorted(ctx.paths.bios_dir.rglob("*")):
                        if p.is_file() and p.name != ".gitkeep":
                            items.append({
                                "rel_path": p.relative_to(ctx.paths.bios_dir).as_posix(),
                                "size": p.stat().st_size,
                            })
                return self._send_json({"ok": True, "files": items})

            if path.startswith("/api/v2/roms/") and path.endswith("/files"):
                if not self._check_auth(False):
                    return
                rel_id = path[len("/api/v2/roms/"):-len("/files")].strip("/")
                rel = ctx.db.get_release(rel_id)
                if not rel:
                    return self._send_error_json("Release not found", 404)
                files = [rel["rel_path"], *(rel.get("companion_files") or [])]
                return self._send_json({"ok": True, "release_id": rel_id, "files": files})

            if path.startswith("/api/v2/roms/") and path.endswith("/download"):
                if not self._check_auth(False):
                    return
                rel_id = path[len("/api/v2/roms/"):-len("/download")].strip("/")
                rel = ctx.db.get_release(rel_id)
                if not rel:
                    return self._send_error_json("Release not found", 404)
                main_file = safe_child(ctx.paths.roms_root, rel["rel_path"])
                if not main_file or not main_file.exists():
                    return self._send_error_json("ROM file missing on disk", 404)

                companions = rel.get("companion_files") or []
                force_archive = qs.get("archive", ["0"])[0] in ("1", "true")
                if companions or force_archive:
                    all_rels = [rel["rel_path"], *companions]
                    fd, tmp_zip = tempfile.mkstemp(prefix="rom_pack_", suffix=".zip")
                    os.close(fd)
                    try:
                        with zipfile.ZipFile(tmp_zip, "w", compression=zipfile.ZIP_STORED) as zf:
                            for rpath in all_rels:
                                fp = safe_child(ctx.paths.roms_root, rpath)
                                if fp and fp.exists() and fp.is_file():
                                    zf.write(fp, arcname=fp.name)
                        zip_name = f"{Path(rel['file_name']).stem}.zip"
                        self._send_file_range(Path(tmp_zip), download_name=zip_name)
                    finally:
                        try:
                            os.unlink(tmp_zip)
                        except OSError:
                            pass
                    return
                return self._send_file_range(main_file, download_name=main_file.name)

            if path == "/api/v2/fs/list":
                if not self._check_auth(True):
                    return
                root_name = qs.get("root", ["roms"])[0]
                rel_p = qs.get("path", [""])[0]
                query_s = qs.get("q", [""])[0]
                try:
                    return self._send_json({"ok": True, **list_directory(ctx.paths, root_name, rel_p, query_s)})
                except FileManagerError as exc:
                    return self._send_error_json(str(exc), exc.status)

            if path == "/api/v2/fs/download":
                if not self._check_auth(True):
                    return
                root_name = qs.get("root", ["roms"])[0]
                rel_p = qs.get("path", [""])[0]
                try:
                    fp = resolve_download_entry(ctx.paths, root_name, rel_p)
                    return self._send_file_range(fp, download_name=fp.name)
                except FileManagerError as exc:
                    return self._send_error_json(str(exc), exc.status)

            if path == "/api/v2/saves/resolve":
                player = self._player_context()
                if player is None:
                    return
                account_id, _device_id = player
                pid = qs.get("platform", [""])[0]
                rom_rel_path = qs.get("rom_rel_path", [""])[0]
                rom_crc32 = qs.get("rom_crc32", [""])[0]
                if not pid:
                    return self._send_error_json("Missing platform", 400)
                resolved = ctx.saves.resolve_save(
                    pid,
                    rom_rel_path=rom_rel_path,
                    rom_crc32=rom_crc32,
                    account_id=account_id,
                )
                return self._send_json({"ok": True, "save": resolved})

            if path.startswith("/api/v2/saves/") and path.endswith("/download"):
                player = self._player_context()
                if player is None:
                    return
                account_id, _device_id = player
                save_key = path[len("/api/v2/saves/"):-len("/download")].strip("/")
                hist = qs.get("history", [""])[0]
                fpath = ctx.saves.get_archive_path(save_key, history_name=hist, account_id=account_id)
                if not fpath:
                    return self._send_error_json("Save archive not found", 404)
                dl_name = Path((qs.get("name", [""])[0] or f"{save_key}.zip").strip()).name
                if not dl_name.lower().endswith(".zip"):
                    dl_name = f"{dl_name}.zip"
                return self._send_file_range(fpath, download_name=dl_name)

            # 媒体静态路由：支持 miximage_<region>.webp 懒生成、按 ?w=&q=&fmt= 缩略图与 Range
            if path.startswith("/media/"):
                rel_media = path[len("/media/"):].lstrip("/")
                parts = rel_media.split("/")
                is_mix = False
                target: Optional[Path] = None
                if len(parts) == 3:
                    plat, gid, fname = parts
                    m = MIXIMAGE_NAME_RE.match(fname)
                    if m and plat in PLATFORM_CATALOG:
                        is_mix = True
                        target = safe_child(ctx.paths.media_dir, rel_media)
                        if target is None:
                            return self._send_error_json("Invalid path", 400)
                        generated = ensure_miximage(ctx.paths, plat, gid, m.group(1))
                        if generated and generated.exists():
                            target = generated
                if target is None:
                    target = safe_child(ctx.paths.media_dir, rel_media)
                if not target or not target.exists():
                    return self._send_error_json("Media not found", 404)
                cc = "no-cache, must-revalidate" if is_mix else "public, max-age=86400"
                return self._send_image_maybe_resized(target, qs, cache_control=cc)

            # GameFAQs 封面路由（兼容根目录与 covers/ 子目录）
            if path.startswith("/gamefaqs-cover/"):
                fname = path[len("/gamefaqs-cover/"):].lstrip("/")
                target = get_gamefaqs_cover_path(ctx.paths, fname)
                if not target:
                    return self._send_error_json("Cover not found", 404)
                return self._send_image_maybe_resized(target, qs, cache_control="public, max-age=86400")

            # Also Playing 封面缓存路由
            if path.startswith("/also-playing-covers/"):
                fname = path[len("/also-playing-covers/"):].lstrip("/")
                target = get_also_playing_cover_path(ctx.paths, fname)
                if not target:
                    return self._send_error_json("Cover not found", 404)
                return self._send_image_maybe_resized(target, qs, cache_control="public, max-age=86400")

            # 前端静态页面（含独立移动端 /m/）
            if path in ("/m", "/m/"):
                rel_static = "m/index.html"
            elif path in ("/account", "/account/", "/login", "/login/"):
                rel_static = "account.html"
            elif path in ("/", ""):
                rel_static = "index.html"
            else:
                rel_static = path.lstrip("/")
            static_file = safe_child(STATIC_DIR, rel_static)
            if static_file and static_file.exists() and static_file.is_file():
                return self._send_file_range(static_file)

            return self._send_error_json("Not found", 404)

        def do_POST(self) -> None:
            self._pending_cookies = []
            parsed = urllib.parse.urlparse(self.path)
            path = urllib.parse.unquote(parsed.path)
            qs = urllib.parse.parse_qs(parsed.query)

            if path == "/api/v2/auth/setup-owner":
                if ctx.account_mode():
                    return self._send_error_json("所有者已经初始化", 409, extra={"code": "owner_exists"})
                body = self._read_json_body()
                if body is None:
                    return
                raw_roms = str(body.get("roms_root") or "").strip()
                if raw_roms:
                    cand_roms = Path(raw_roms).expanduser()
                    if not cand_roms.exists() or not cand_roms.is_dir():
                        return self._send_error_json(
                            f"ROM 目录不存在或不可访问：{raw_roms}",
                            400,
                            extra={"code": "invalid_roms_root"},
                        )
                    if str(cand_roms) != str(ctx.paths.roms_root):
                        ctx.update_roms_root(cand_roms)
                handle = str(body.get("handle") or body.get("username") or "").strip()
                password = str(body.get("password") or "")
                try:
                    owner = ctx.bootstrap_owner(
                        handle,
                        password,
                        display_name=str(body.get("display_name") or handle),
                        avatar=str(body.get("avatar") or ""),
                    )
                    login_res = ctx.accounts.login(
                        handle,
                        password,
                        device_name=str(body.get("device_name") or "服务器管理台"),
                        platform=str(body.get("platform") or "web"),
                        client_version=str(body.get("client_version") or "server-ui"),
                    )
                except AccountError as exc:
                    return self._send_account_error(exc)
                self._queue_auth_cookies(login_res["access_token"], login_res["refresh_token"])
                return self._send_json(
                    {
                        "ok": True,
                        "owner": owner,
                        "account": login_res["account"],
                        "device": login_res["device"],
                        "access_token": login_res["access_token"],
                        "refresh_token": login_res["refresh_token"],
                        "expires_in": login_res["expires_in"],
                        "legacy_claimed": owner.get("legacy_claimed") or {},
                    },
                    status=201,
                )

            if path == "/api/v2/auth/login":
                body = self._read_json_body()
                if body is None:
                    return
                raw_roms = str(body.get("roms_root") or "").strip()
                if raw_roms:
                    cand_roms = Path(raw_roms).expanduser()
                    if not cand_roms.exists() or not cand_roms.is_dir():
                        return self._send_error_json(
                            f"ROM 目录不存在或不可访问：{raw_roms}",
                            400,
                            extra={"code": "invalid_roms_root"},
                        )
                    if str(cand_roms) != str(ctx.paths.roms_root):
                        ctx.update_roms_root(cand_roms)
                handle = str(body.get("handle") or body.get("username") or "").strip()
                password = str(body.get("password") or "")
                device = body.get("device") if isinstance(body.get("device"), dict) else {}
                device_id = str(device.get("id") or body.get("device_id") or "").strip()
                device_secret = str(device.get("secret") or body.get("device_secret") or "").strip()
                if not handle or not password:
                    return self._send_error_json("请输入登录名和密码", 400, extra={"code": "missing_credentials"})
                try:
                    login_res = ctx.accounts.login(
                        handle,
                        password,
                        device_id=device_id,
                        device_secret=device_secret,
                        device_name=str(device.get("name") or body.get("device_name") or ""),
                        platform=str(device.get("platform") or body.get("platform") or ""),
                        client_version=str(device.get("client_version") or body.get("client_version") or ""),
                    )
                except AccountError as exc:
                    return self._send_account_error(exc)
                self._queue_auth_cookies(login_res["access_token"], login_res["refresh_token"])
                return self._send_json({
                    "ok": True,
                    "account": login_res["account"],
                    "device": login_res["device"],
                    "new_device": login_res["new_device"],
                    "session_id": login_res["session_id"],
                    "access_token": login_res["access_token"],
                    "refresh_token": login_res["refresh_token"],
                    "token_type": login_res["token_type"],
                    "expires_in": login_res["expires_in"],
                    "access_expires_at": login_res["access_expires_at"],
                    "refresh_expires_at": login_res["refresh_expires_at"],
                })

            if path == "/api/v2/auth/refresh":
                body = self._read_json_body() or {}
                refresh_token = str(body.get("refresh_token") or self._cookie("rgl_refresh") or "").strip()
                if not refresh_token:
                    return self._send_error_json("缺少 refresh token", 401, extra={"code": "missing_refresh_token"})
                try:
                    refreshed = ctx.accounts.refresh_session(refresh_token)
                except AccountError as exc:
                    self._queue_clear_auth_cookies()
                    return self._send_account_error(exc)
                self._queue_auth_cookies(refreshed["access_token"], refreshed["refresh_token"])
                return self._send_json({
                    "ok": True,
                    "access_token": refreshed["access_token"],
                    "refresh_token": refreshed["refresh_token"],
                    "token_type": refreshed["token_type"],
                    "expires_in": refreshed["expires_in"],
                    "access_expires_at": refreshed["access_expires_at"],
                    "refresh_expires_at": refreshed["refresh_expires_at"],
                })

            if path == "/api/v2/auth/logout":
                body = self._read_json_body() or {}
                refresh_token = str(body.get("refresh_token") or self._cookie("rgl_refresh") or "").strip()
                access_token = self._bearer_token() or self._cookie("rgl_access")
                if refresh_token:
                    ctx.accounts.revoke_session_by_refresh(refresh_token)
                elif access_token:
                    ctx.accounts.revoke_session_by_token(access_token)
                self._queue_clear_auth_cookies()
                return self._send_json({"ok": True})

            if path == "/api/v2/auth/change-password":
                principal = self._account_principal()
                if not principal:
                    return self._send_error_json("请先登录账户", 401, extra={"code": "account_required"})
                body = self._read_json_body() or {}
                old_password = str(body.get("old_password") or "")
                new_password = str(body.get("new_password") or "")
                try:
                    ctx.accounts.set_password(principal["account_id"], new_password, old_password=old_password)
                    refreshed = ctx.accounts.issue_session(principal["account_id"], principal["device_id"])
                except AccountError as exc:
                    return self._send_account_error(exc)
                self._queue_auth_cookies(refreshed["access_token"], refreshed["refresh_token"])
                return self._send_json({
                    "ok": True,
                    "access_token": refreshed["access_token"],
                    "refresh_token": refreshed["refresh_token"],
                    "expires_in": refreshed["expires_in"],
                })

            if path.startswith("/api/v2/me/sessions/") and path.endswith("/revoke"):
                principal = self._account_principal()
                if not principal:
                    return self._send_error_json("请先登录账户", 401, extra={"code": "account_required"})
                session_id = path[len("/api/v2/me/sessions/"):-len("/revoke")].strip("/")
                own = {s["id"] for s in ctx.accounts.list_sessions(principal["account_id"])}
                if session_id not in own:
                    return self._send_error_json("会话不存在", 404)
                ctx.accounts.revoke_session_id(session_id)
                if session_id == (principal.get("session") or {}).get("id"):
                    self._queue_clear_auth_cookies()
                return self._send_json({"ok": True})

            if path == "/api/v2/admin/accounts":
                if not self._check_auth(True):
                    return
                actor = self._principal() or {}
                body = self._read_json_body()
                if body is None:
                    return
                role = str(body.get("role") or "member").strip().lower()
                if not actor.get("legacy_admin") and actor.get("role") != "owner" and role != "member":
                    return self._send_error_json("只有 owner 可以创建管理员账户", 403)
                try:
                    account = ctx.accounts.create_account(
                        str(body.get("handle") or body.get("username") or ""),
                        str(body.get("password") or ""),
                        display_name=str(body.get("display_name") or ""),
                        avatar=str(body.get("avatar") or ""),
                        role=role,
                    )
                except AccountError as exc:
                    return self._send_account_error(exc)
                return self._send_json({"ok": True, "account": account}, status=201)

            if path.startswith("/api/v2/admin/accounts/") and path.endswith("/password"):
                if not self._check_auth(True):
                    return
                actor = self._principal() or {}
                account_id = path[len("/api/v2/admin/accounts/"):-len("/password")].strip("/")
                target = ctx.accounts.get_account(account_id)
                if not target:
                    return self._send_error_json("账户不存在", 404)
                if not self._admin_can_manage(actor, target):
                    return self._send_error_json("无权管理该账户", 403)
                body = self._read_json_body() or {}
                try:
                    ctx.accounts.set_password(account_id, str(body.get("password") or ""))
                except AccountError as exc:
                    return self._send_account_error(exc)
                return self._send_json({"ok": True})

            if path.startswith("/api/v2/admin/accounts/") and path.endswith("/revoke-sessions"):
                if not self._check_auth(True):
                    return
                actor = self._principal() or {}
                account_id = path[len("/api/v2/admin/accounts/"):-len("/revoke-sessions")].strip("/")
                target = ctx.accounts.get_account(account_id)
                if not target:
                    return self._send_error_json("账户不存在", 404)
                if not self._admin_can_manage(actor, target):
                    return self._send_error_json("无权管理该账户", 403)
                ctx.accounts.revoke_account_sessions(account_id)
                return self._send_json({"ok": True})

            if path == "/api/v2/plays/start":
                principal = self._account_principal()
                if not principal:
                    return self._send_error_json("请先登录账户", 401, extra={"code": "account_required"})
                body = self._read_json_body() or {}
                work_key = str(body.get("work_key") or body.get("work") or "").strip()
                client_play_id = str(body.get("client_play_id") or uuid.uuid4().hex).strip()
                try:
                    session, created = ctx.accounts.start_play(
                        account_id=principal["account_id"],
                        device_id=principal["device_id"],
                        client_play_id=client_play_id,
                        work_key=work_key,
                        release_key=str(body.get("release_key") or ""),
                        game_uid=str(body.get("game_uid") or ""),
                        source="online",
                        started_at=_to_epoch(body.get("started_at"), default=int(time.time())),
                    )
                except AccountError as exc:
                    return self._send_account_error(exc)
                return self._send_json({"ok": True, "session": session, "created": created})

            if path == "/api/v2/plays/heartbeat":
                principal = self._account_principal()
                if not principal:
                    return self._send_error_json("请先登录账户", 401, extra={"code": "account_required"})
                body = self._read_json_body() or {}
                try:
                    session = ctx.accounts.heartbeat_play(
                        principal["account_id"],
                        principal["device_id"],
                        str(body.get("client_play_id") or ""),
                    )
                except AccountError as exc:
                    return self._send_account_error(exc)
                return self._send_json({"ok": True, "session": session})

            if path == "/api/v2/plays/finish":
                principal = self._account_principal()
                if not principal:
                    return self._send_error_json("请先登录账户", 401, extra={"code": "account_required"})
                body = self._read_json_body() or {}
                client_play_id = str(body.get("client_play_id") or "").strip()
                ended_epoch = _to_epoch(body.get("ended_at"), default=int(time.time()))
                try:
                    session, updated = ctx.accounts.finish_play(
                        account_id=principal["account_id"],
                        device_id=principal["device_id"],
                        client_play_id=client_play_id,
                        ended_at=ended_epoch,
                        active_seconds=body.get("active_seconds"),
                    )
                except AccountError as exc:
                    if exc.code == "play_not_found" and str(body.get("work_key") or "").strip():
                        try:
                            session, updated = ctx.accounts.sync_play(
                                account_id=principal["account_id"],
                                device_id=principal["device_id"],
                                client_play_id=client_play_id,
                                work_key=str(body.get("work_key") or "").strip(),
                                release_key=str(body.get("release_key") or ""),
                                game_uid=str(body.get("game_uid") or ""),
                                started_at=_to_epoch(body.get("started_at"), default=ended_epoch),
                                ended_at=ended_epoch,
                                active_seconds=body.get("active_seconds"),
                                source=str(body.get("source") or "offline"),
                            )
                        except AccountError as exc2:
                            return self._send_account_error(exc2)
                    else:
                        return self._send_account_error(exc)
                return self._send_json({"ok": True, "session": session, "updated": updated})

            if path == "/api/v2/plays/sync":
                principal = self._account_principal()
                if not principal:
                    return self._send_error_json("请先登录账户", 401, extra={"code": "account_required"})
                body = self._read_json_body() or {}
                items = body.get("sessions")
                if not isinstance(items, list) or len(items) > 500:
                    return self._send_error_json("sessions 必须是数组且不超过 500 条", 400)
                results: List[Dict[str, Any]] = []
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    try:
                        session, updated = ctx.accounts.sync_play(
                            account_id=principal["account_id"],
                            device_id=principal["device_id"],
                            client_play_id=str(item.get("client_play_id") or ""),
                            work_key=str(item.get("work_key") or ""),
                            release_key=str(item.get("release_key") or ""),
                            game_uid=str(item.get("game_uid") or ""),
                            started_at=_to_epoch(item.get("started_at"), default=0) or None,
                            ended_at=_to_epoch(item.get("ended_at"), default=int(time.time())),
                            active_seconds=item.get("active_seconds"),
                            source=str(item.get("source") or "offline"),
                        )
                        results.append({"ok": True, "session": session, "updated": updated})
                    except AccountError as exc:
                        results.append({"ok": False, "error": exc.message, "code": exc.code, "client_play_id": str(item.get("client_play_id") or "")})
                return self._send_json({"ok": True, "results": results})

            if path in ("/api/v2/fs/upload", "/api/v2/roms/upload"):
                if not self._check_auth(True):
                    return
                content_len = int(self.headers.get("Content-Length") or "-1")
                if path == "/api/v2/roms/upload":
                    root_name = "roms"
                    dir_rel = (qs.get("platform", [""])[0] or "").strip()
                    if dir_rel not in PLATFORM_CATALOG:
                        return self._send_error_json("Unknown platform", 400)
                else:
                    root_name = (qs.get("root", ["roms"])[0] or "roms").strip().lower()
                    dir_rel = qs.get("dir", [""])[0]
                filename = qs.get("filename", [""])[0] or urllib.parse.unquote(self.headers.get("X-File-Name", ""))
                overwrite = qs.get("overwrite", ["0"])[0] in ("1", "true")
                do_rescan = qs.get("rescan", ["1"])[0] in ("1", "true")
                try:
                    res = stream_upload_file(
                        ctx.paths,
                        root_name,
                        dir_rel,
                        filename,
                        self.rfile,
                        content_len,
                        overwrite=overwrite,
                    )
                except FileManagerError as exc:
                    return self._send_error_json(str(exc), exc.status)

                scan_res = None
                if do_rescan and res.get("platform_id"):
                    with ctx.scan_lock:
                        scan_res = scan_platform(ctx.paths, ctx.db, res["platform_id"], enable_scrape=False, ss_service=ctx.ss)
                return self._send_json({"ok": True, "file": res, "scan": scan_res}, status=201)

            if path == "/api/v2/fs/mkdir":
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                try:
                    res = make_directory(ctx.paths, str(body.get("root") or "roms"), str(body.get("path") or ""), str(body.get("name") or ""))
                    return self._send_json({"ok": True, **res})
                except FileManagerError as exc:
                    return self._send_error_json(str(exc), exc.status)

            if path == "/api/v2/fs/rename":
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                try:
                    res = rename_entry(ctx.paths, str(body.get("root") or "roms"), str(body.get("path") or ""), str(body.get("new_name") or ""))
                except FileManagerError as exc:
                    return self._send_error_json(str(exc), exc.status)
                scan_res = None
                if body.get("rescan", True) and res.get("platform_id"):
                    with ctx.scan_lock:
                        scan_res = scan_platform(ctx.paths, ctx.db, res["platform_id"], enable_scrape=False, ss_service=ctx.ss)
                return self._send_json({"ok": True, **res, "scan": scan_res})

            if path == "/api/v2/fs/delete":
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                try:
                    res = delete_entry(ctx.paths, str(body.get("root") or "roms"), str(body.get("path") or ""))
                except FileManagerError as exc:
                    return self._send_error_json(str(exc), exc.status)
                scan_res = None
                if body.get("rescan", True) and res.get("platform_id"):
                    with ctx.scan_lock:
                        scan_res = scan_platform(ctx.paths, ctx.db, res["platform_id"], enable_scrape=False, ss_service=ctx.ss)
                return self._send_json({"ok": True, **res, "scan": scan_res})

            if path == "/api/v2/scrape/platforms":
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                raw_ids = body.get("platforms") or []
                if not isinstance(raw_ids, list) or not raw_ids:
                    return self._send_error_json("platforms required", 400)
                ids = [str(x).strip() for x in raw_ids if str(x).strip()]
                bad = [p for p in ids if p not in PLATFORM_CATALOG]
                if bad:
                    return self._send_error_json(f"Unknown platform: {', '.join(bad[:5])}", 400)
                mode = str(body.get("mode") or "full").strip().lower()
                conflict = ctx.job_conflict_message()
                if conflict:
                    return self._send_error_json(conflict, 409)
                job = ctx.start_platforms_scrape_job(ids, mode)
                return self._send_json({"ok": True, "job": job}, status=202)

            if path == "/api/v2/scrape/global":
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                mode = str(body.get("mode") or "configured").strip().lower()
                conflict = ctx.job_conflict_message()
                if conflict:
                    return self._send_error_json(conflict, 409)
                job = ctx.start_global_scrape_job(mode)
                return self._send_json({"ok": True, "job": job}, status=202)

            if path == "/api/v2/logs/clear":
                if not self._check_auth(True):
                    return
                ctx.logs.clear()
                ctx.logs.log("info", "log", "日志已清空")
                return self._send_json({"ok": True})

            if path.startswith("/api/v2/jobs/") and path.endswith("/cancel"):
                if not self._check_auth(True):
                    return
                job_id = path[len("/api/v2/jobs/"):-len("/cancel")].strip("/")
                if not job_id:
                    return self._send_error_json("Job id required", 400)
                if not ctx.request_cancel(job_id):
                    return self._send_error_json("Job not running", 404)
                with ctx.jobs_lock:
                    job = dict(ctx.jobs.get(job_id) or {})
                return self._send_json({"ok": True, "job": job})

            if path == "/api/v2/scan":
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                pid = str(body.get("platform") or "").strip() or None
                if pid and pid not in PLATFORM_CATALOG:
                    return self._send_error_json("Unknown platform", 400)
                enable_scrape = bool(body.get("enable_scrape", False))
                conflict = ctx.job_conflict_message()
                if conflict:
                    return self._send_error_json(conflict, 409)
                job = ctx.start_scan_job(platform_id=pid, enable_scrape=enable_scrape)
                return self._send_json({"ok": True, "job": job}, status=202)

            if path.startswith("/api/v2/platforms/") and path.endswith("/scrape"):
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                pid = path[len("/api/v2/platforms/"):-len("/scrape")].strip("/")
                if pid not in PLATFORM_CATALOG:
                    return self._send_error_json("Unknown platform", 404)
                if not ctx.ss.is_configured():
                    return self._send_error_json("ScreenScraper credentials not configured in _server/.env", 400)
                mode = str(body.get("mode") or "full").strip().lower()
                conflict = ctx.job_conflict_message()
                if conflict:
                    return self._send_error_json(conflict, 409)
                job = ctx.start_platform_scrape_job(pid, mode=mode)
                return self._send_json({"ok": True, "job": job}, status=202)

            if path == "/api/v2/scrape/first-per-platform":
                if not self._check_auth(True):
                    return
                if self._read_json_body() is None:
                    return
                if not ctx.ss.is_configured():
                    return self._send_error_json("ScreenScraper credentials not configured in _server/.env", 400)
                conflict = ctx.job_conflict_message()
                if conflict:
                    return self._send_error_json(conflict, 409)
                job = ctx.start_first_per_platform_scrape_job()
                return self._send_json({"ok": True, "job": job}, status=202)

            if path.startswith("/api/v2/works/") and path.endswith("/scrape"):
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                work_key = path[len("/api/v2/works/"):-len("/scrape")].strip("/")
                if not ctx.ss.is_configured():
                    return self._send_error_json("ScreenScraper credentials not configured in _server/.env", 400)
                if not ctx.db.get_work(work_key):
                    return self._send_error_json("Work not found", 404)
                conflict = ctx.job_conflict_message()
                if conflict:
                    return self._send_error_json(conflict, 409)

                manual_ss_id = str(body.get("ss_game_id") or "").strip()
                regions_param = body.get("regions") if isinstance(body.get("regions"), list) else None
                media_types_param = body.get("media_types") if isinstance(body.get("media_types"), list) else None
                overwrite_param = bool(body.get("overwrite", False))
                build_mix_param = bool(body.get("build_miximage", True))

                if body.get("async"):
                    job = ctx.start_single_work_scrape_job(
                        work_key,
                        manual_ss_id=manual_ss_id,
                        regions=regions_param,
                        media_types=media_types_param,
                        overwrite=overwrite_param,
                        build_miximage=build_mix_param,
                    )
                    return self._send_json({"ok": True, "job": job}, status=202)

                with ctx.scan_lock:
                    res = scrape_single_work(
                        ctx.paths,
                        ctx.db,
                        work_key,
                        manual_ss_id=manual_ss_id,
                        target_regions=regions_param,
                        media_types=media_types_param,
                        overwrite=overwrite_param,
                        build_miximage=build_mix_param,
                        ss_service=ctx.ss,
                    )
                status_code = 200 if res.get("ok") else (404 if res.get("status") == "not_found_in_db" else 400)
                return self._send_json(res, status=status_code)

            if path.startswith("/api/v2/works/") and path.endswith("/bind"):
                if not self._check_auth(True):
                    return
                work_key = path[len("/api/v2/works/"):-len("/bind")].strip("/")
                body = self._read_json_body()
                if body is None:
                    return
                work = ctx.db.get_work(work_key)
                if not work:
                    return self._send_error_json("Work not found", 404)

                action = str(body.get("action") or "bind").strip()
                bindings = load_bindings(ctx.paths)
                pid = work["platform_id"]

                if action == "split":
                    rel_id = str(body.get("release_id") or "").strip()
                    rel = next((r for r in work["releases"] if r["id"] == rel_id), None)
                    if not rel:
                        return self._send_error_json("Release not found in work", 404)
                    split_key = f"split::{pid}::{rel['id']}"
                    if split_key == work_key:
                        split_key = f"split::{pid}::detached_{rel['id']}"
                    bindings["by_rel_path"][rel["rel_path"]] = {
                        "platform_id": pid,
                        "split_work_key": split_key,
                        "updated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                    }
                    save_bindings(ctx.paths, bindings)
                    res = scan_platform(ctx.paths, ctx.db, pid, enable_scrape=False, ss_service=ctx.ss)
                    return self._send_json({"ok": True, "split_work_key": split_key, "scan": res})

                if action == "merge":
                    src_wk = str(body.get("source_work_key") or "").strip()
                    src_work = ctx.db.get_work(src_wk) if src_wk else None
                    if not src_work or src_work["platform_id"] != pid:
                        return self._send_error_json("Source work not found in same platform", 404)
                    if src_work["work_key"] == work["work_key"]:
                        return self._send_error_json("Cannot merge work into itself", 400)
                    now_str = time.strftime("%Y-%m-%dT%H:%M:%S%z")
                    target_ss = str(work.get("ss_game_id") or "").strip()
                    if target_ss:
                        for r in src_work["releases"]:
                            rec = {
                                "platform_id": pid,
                                "ss_game_id": target_ss,
                                "bind_status": "bound",
                                "updated_at": now_str,
                            }
                            bindings["by_rel_path"][r["rel_path"]] = rec
                            if r.get("sha1"):
                                bindings["by_sha1"][r["sha1"].lower()] = rec
                            if r.get("crc32"):
                                bindings["by_crc32"][r["crc32"].lower()] = rec
                        merged_wk = f"ss::{pid}::{target_ss}"
                    else:
                        first_id = work["releases"][0]["id"] if work["releases"] else hashlib.sha1(work_key.encode("utf-8")).hexdigest()[:12]
                        merged_wk = work_key if work_key.startswith("split::") else f"split::{pid}::{first_id}"
                        for r in [*work["releases"], *src_work["releases"]]:
                            bindings["by_rel_path"][r["rel_path"]] = {
                                "platform_id": pid,
                                "split_work_key": merged_wk,
                                "updated_at": now_str,
                            }
                    save_bindings(ctx.paths, bindings)
                    res = scan_platform(ctx.paths, ctx.db, pid, enable_scrape=False, ss_service=ctx.ss)
                    return self._send_json(
                        {
                            "ok": True,
                            "merged_work_key": merged_wk,
                            "bound_work_key": merged_wk,
                            "merged_count": len(src_work["releases"]),
                            "scan": res,
                        }
                    )

                ss_id = str(body.get("ss_game_id") or "").strip()
                if not ss_id:
                    return self._send_error_json("Missing ss_game_id", 400)
                rel_id = str(body.get("release_id") or "").strip()
                target_rels = [r for r in work["releases"] if not rel_id or r["id"] == rel_id]
                for r in target_rels:
                    rec = {
                        "platform_id": pid,
                        "ss_game_id": ss_id,
                        "bind_status": "bound",
                        "updated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                    }
                    bindings["by_rel_path"][r["rel_path"]] = rec
                    if r.get("sha1"):
                        bindings["by_sha1"][r["sha1"].lower()] = rec
                    if r.get("crc32"):
                        bindings["by_crc32"][r["crc32"].lower()] = rec
                save_bindings(ctx.paths, bindings)
                res = scan_platform(ctx.paths, ctx.db, pid, enable_scrape=False, ss_service=ctx.ss)
                return self._send_json({"ok": True, "bound_work_key": f"ss::{pid}::{ss_id}", "scan": res})

            if path == "/api/v2/miximages/preferences":
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                pid = str(body.get("platform_id") or "").strip().lower()
                gid = str(body.get("ss_game_id") or "").strip()
                if pid not in PLATFORM_CATALOG or not gid:
                    return self._send_error_json("Invalid platform_id or ss_game_id", 400)
                gdir = safe_child(ctx.paths.media_dir, f"{pid}/{gid}")
                if gdir is None or not gdir.is_dir():
                    return self._send_error_json("Media directory not found", 404)
                default_region = normalize_region(body.get("default_region") or "wor")
                raw_layers = body.get("layer_regions") if isinstance(body.get("layer_regions"), dict) else {}
                layer_regions: Dict[str, str] = {}
                for layer in ("screenshot", "box", "support", "wheel"):
                    raw_reg = raw_layers.get(layer)
                    if raw_reg is not None and str(raw_reg).strip():
                        layer_regions[layer] = normalize_region(str(raw_reg))
                meta_path = gdir / "metadata.json"
                meta = read_json(meta_path, {}) or {}
                meta["default_region"] = default_region
                meta["miximage_regions"] = layer_regions
                if "game_layout" in body:
                    raw_gl = body.get("game_layout")
                    if raw_gl is None:
                        meta.pop("miximage_layout", None)
                    elif isinstance(raw_gl, dict):
                        parent_recipe = resolve_miximage_recipe(
                            ctx.paths,
                            pid,
                            gid,
                            default_region,
                            layer_regions=layer_regions,
                            active_game_layout=False,
                        )
                        parent_layout = (parent_recipe or {}).get("layout") or get_miximage_layout(ctx.paths)
                        full_gl = merge_miximage_layout_patch(parent_layout, raw_gl)
                        gl_diff = miximage_layout_diff(full_gl, parent_layout)
                        if gl_diff:
                            meta["miximage_layout"] = gl_diff
                        else:
                            meta.pop("miximage_layout", None)
                    else:
                        return self._send_error_json("game_layout must be an object or null", 400)
                atomic_write_json(meta_path, meta)
                invalidate_miximages(ctx.paths, pid, gid)
                built = False
                mix_url = ""
                if body.get("build", True):
                    p = ensure_miximage(
                        ctx.paths,
                        pid,
                        gid,
                        default_region,
                        force=bool(body.get("force", True)),
                        layer_regions=layer_regions,
                    )
                    built = bool(p)
                    if p:
                        mix_url = f"/media/{urllib.parse.quote(pid)}/{urllib.parse.quote(gid)}/{urllib.parse.quote(p.name)}"
                work = None
                for w in ctx.db.list_works(pid):
                    if str(w.get("ss_game_id") or "") == gid:
                        work = w
                        break
                if work:
                    summary = dict(work.get("media_summary") or {})
                    if mix_url:
                        summary["miximage"] = mix_url
                    ctx.db.update_work_display(
                        work["work_key"], default_region=default_region, media_summary=summary
                    )
                saved_gl = meta.get("miximage_layout") if isinstance(meta.get("miximage_layout"), dict) else None
                return self._send_json({
                    "ok": True,
                    "platform_id": pid,
                    "ss_game_id": gid,
                    "default_region": default_region,
                    "layer_regions": layer_regions,
                    "game_layout": saved_gl,
                    "has_game_layout": bool(saved_gl),
                    "built": built,
                    "miximage": mix_url,
                })

            if path == "/api/v2/miximages/prebuild":
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                work_key = str(body.get("work_key") or "").strip()
                if work_key:
                    work = ctx.db.get_work(work_key)
                    if not work:
                        return self._send_error_json("Work not found", 404)
                    ss_game_id = str(work.get("ss_game_id") or "").strip()
                    if not ss_game_id:
                        return self._send_error_json("Work is not bound to ScreenScraper", 400)
                    pid = str(work.get("platform_id") or "").strip()
                    default_region = normalize_region(body.get("default_region") or work.get("default_region") or "wor")
                    raw_layers = body.get("layer_regions") if isinstance(body.get("layer_regions"), dict) else {}
                    layer_regions: Dict[str, str] = {}
                    for layer in ("screenshot", "box", "support", "wheel"):
                        raw_reg = raw_layers.get(layer)
                        if not raw_reg or not str(raw_reg).strip():
                            continue
                        layer_regions[layer] = normalize_region(str(raw_reg))
                    meta_path = ctx.paths.media_dir / pid / ss_game_id / "metadata.json"
                    meta = read_json(meta_path, {}) or {}
                    meta["default_region"] = default_region
                    meta["miximage_regions"] = layer_regions
                    atomic_write_json(meta_path, meta)
                    p = ensure_miximage(
                        ctx.paths,
                        pid,
                        ss_game_id,
                        default_region,
                        force=bool(body.get("force", True)),
                        layer_regions=layer_regions,
                    )
                    if p:
                        summary = dict(work.get("media_summary") or {})
                        summary["miximage"] = f"/media/{pid}/{ss_game_id}/{p.name}"
                        ctx.db.update_work_display(work_key, default_region=default_region, media_summary=summary)
                    return self._send_json({
                        "ok": True,
                        "work_key": work_key,
                        "platform_id": pid,
                        "default_region": default_region,
                        "layer_regions": layer_regions,
                        "built": 1 if p else 0,
                        "miximage": f"/media/{pid}/{ss_game_id}/{p.name}" if p else "",
                    })
                pid = str(body.get("platform") or "").strip()
                if pid not in PLATFORM_CATALOG:
                    return self._send_error_json("Unknown platform", 400)
                works = ctx.db.list_works(pid)
                built = 0
                for w in works:
                    if w.get("ss_game_id"):
                        p = ensure_miximage(ctx.paths, pid, w["ss_game_id"], w.get("default_region") or "wor", force=bool(body.get("force")))
                        if p:
                            built += 1
                return self._send_json({"ok": True, "platform_id": pid, "built": built})

            if path == "/api/v2/miximages/layout":
                if not self._check_auth(True):
                    return
                body = self._read_json_body() or {}
                config_patch = body.get("config_patch") if isinstance(body.get("config_patch"), dict) else None
                if config_patch is not None:
                    try:
                        config_payload = apply_miximage_config_patch(ctx.paths, config_patch)
                    except ValueError as exc:
                        return self._send_error_json(str(exc), 400)
                    saved = get_miximage_layout(ctx.paths)
                    saved_profiles = get_miximage_profiles_cfg(ctx.paths)
                    resp: Dict[str, Any] = {
                        "ok": True,
                        "layout": saved,
                        "profiles_cfg": saved_profiles,
                        "config_v2": config_payload,
                    }
                else:
                    reset = bool(body.get("reset"))
                    profiles_cfg_in = body.get("profiles_cfg") if isinstance(body.get("profiles_cfg"), dict) else None
                    plat_layout_id = normalize_platform_layout_key(body.get("platform_layout_id"))
                    if body.get("platform_layout_id") is not None and str(body.get("platform_layout_id") or "").strip():
                        if not plat_layout_id:
                            return self._send_error_json("Unknown platform_layout_id", 400)
                        base_profiles = dict(profiles_cfg_in) if profiles_cfg_in is not None else get_miximage_profiles_cfg(ctx.paths)
                        plat_layouts = dict(base_profiles.get("platform_layouts") or {})
                        if body.get("clear_platform_layout") or body.get("platform_layout") is None:
                            plat_layouts.pop(plat_layout_id, None)
                        elif isinstance(body.get("platform_layout"), dict):
                            plat_layouts[plat_layout_id] = body.get("platform_layout")
                        base_profiles["platform_layouts"] = plat_layouts
                        profiles_cfg_in = base_profiles
                    layout_in = body.get("layout") if isinstance(body.get("layout"), dict) else get_miximage_layout(ctx.paths)
                    saved = save_miximage_layout(ctx.paths, layout_in, reset=reset, profiles_cfg=profiles_cfg_in)
                    saved_profiles = get_miximage_profiles_cfg(ctx.paths)
                    resp = {
                        "ok": True,
                        "layout": saved,
                        "profiles_cfg": saved_profiles,
                        "config_v2": get_miximage_config_payload(ctx.paths),
                    }
                if body.get("rebuild"):
                    pid = str(body.get("platform") or "").strip() or None
                    if pid and pid not in PLATFORM_CATALOG:
                        return self._send_error_json("Unknown platform", 400)
                    include_missing = bool(body.get("include_missing", False))
                    # 不强行传入单一 layout，使平台专属布局、智能分流规则与分平台截图比例在重建时自动生效
                    resp["rebuild_stats"] = rebuild_existing_miximages(
                        ctx.paths,
                        platform_id=pid,
                        include_missing=include_missing,
                        db=ctx.db,
                    )
                return self._send_json(resp)

            if path == "/api/v2/miximages/bezel":
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                raw_name = Path(str(body.get("filename") or "custom_bezel.png")).stem
                safe_stem = re.sub(r"[^a-zA-Z0-9_-]+", "_", raw_name).strip("_") or f"bezel_{int(time.time())}"
                data_b64 = str(body.get("data_b64") or "").strip()
                if not data_b64:
                    return self._send_error_json("Missing data_b64", 400)
                payload = data_b64.split(",", 1)[1] if data_b64.startswith("data:") and "," in data_b64 else data_b64
                try:
                    raw_bytes = base64.b64decode(payload, validate=False)
                    from PIL import Image
                    with Image.open(io.BytesIO(raw_bytes)) as im:
                        rgba = im.convert("RGBA")
                        bdir = ctx.paths.server_dir / "bezels"
                        bdir.mkdir(parents=True, exist_ok=True)
                        out_fp = bdir / f"{safe_stem}.png"
                        rgba.save(out_fp, format="PNG")
                except Exception as exc:
                    return self._send_error_json(f"Invalid PNG bezel image: {exc}", 400)
                return self._send_json({
                    "ok": True,
                    "bezel_id": f"custom:{safe_stem}.png",
                    "bezels": list_available_bezels(ctx.paths),
                })

            if path == "/api/v2/miximages/bezel-from-ss":
                if not self._check_auth(True):
                    return
                body = self._read_json_body() or {}
                pid = str(body.get("platform_id") or "").strip().lower()
                if pid not in PLATFORM_CATALOG:
                    return self._send_error_json("Unknown platform_id", 400)
                btype = str(body.get("bezel_type") or "bezel-4-3").strip()
                res = ctx.ss.fetch_system_bezel(pid, bezel_type=btype)
                if not res.get("ok"):
                    return self._send_json(res, status=400)
                return self._send_json({
                    **res,
                    "bezels": list_available_bezels(ctx.paths),
                })

            if path == "/api/v2/miximages/preview":
                if not self._check_auth(False):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                pid = str(body.get("platform_id") or "").strip()
                gid = str(body.get("ss_game_id") or "").strip()
                reg = str(body.get("region") or "wor").strip()
                layout_explicit = body.get("layout") if isinstance(body.get("layout"), dict) else None
                draft = body.get("config_draft") if isinstance(body.get("config_draft"), dict) else None
                config_internal = None
                if draft is not None:
                    try:
                        config_internal = build_miximage_config_from_draft(
                            draft, get_miximage_config_internal(ctx.paths)
                        )
                    except ValueError as exc:
                        return self._send_error_json(str(exc), 400)
                profile_override = body.get("profile_override")
                if profile_override is not None:
                    profile_override = str(profile_override or "").strip()
                    if profile_override != "__base__" and profile_override not in MIXIMAGE_PROFILE_ORDER:
                        return self._send_error_json("Unknown profile_override", 400)
                layer_regions = None
                raw_lr = body.get("layer_regions")
                if isinstance(raw_lr, dict):
                    layer_regions = {
                        layer: normalize_region(str(val))
                        for layer, val in raw_lr.items()
                        if layer in ("screenshot", "box", "support", "wheel") and str(val or "").strip()
                    }
                custom_imgs = _decode_custom_images_b64(body.get("custom_images_b64"))
                gl_kwargs: Dict[str, Any] = {
                    "active_game_layout": bool(body.get("active_game_layout", True)),
                }
                if "game_layout" in body:
                    gl_val = body.get("game_layout")
                    if gl_val is not None and not isinstance(gl_val, dict):
                        return self._send_error_json("game_layout must be an object or null", 400)
                    gl_kwargs["game_layout"] = gl_val
                try:
                    result = render_miximage_preview_result(
                        ctx.paths,
                        platform_id=pid,
                        ss_game_id=gid,
                        region=reg,
                        layout=layout_explicit,
                        custom_images=custom_imgs or None,
                        layer_regions=layer_regions,
                        config=config_internal,
                        profile_override=profile_override,
                        active_platform_layout=bool(body.get("active_platform_layout", True)),
                        apply_traits=bool(body.get("apply_traits", True)),
                        **gl_kwargs,
                    )
                finally:
                    for val in custom_imgs.values():
                        items_to_close = val if isinstance(val, list) else [val]
                        for im in items_to_close:
                            try:
                                im.close()
                            except Exception:
                                pass
                if not result:
                    return self._send_error_json("No valid source images to render preview", 400)
                data_url = "data:image/webp;base64," + base64.b64encode(result["bytes"]).decode("ascii")
                return self._send_json({
                    "ok": True,
                    "data_url": data_url,
                    "width": result["width"],
                    "height": result["height"],
                    "layout": result["layout"],
                    "layer_boxes": result["layer_boxes"],
                    "recipe": result["recipe"],
                })

            if path == "/api/v2/miximages/rules/preview":
                if not self._check_auth(True):
                    return
                body = self._read_json_body() or {}
                draft = body.get("config_draft") if isinstance(body.get("config_draft"), dict) else None
                if draft is None and isinstance(body.get("config"), dict):
                    draft = body.get("config")
                config_internal = None
                if draft is not None:
                    try:
                        config_internal = build_miximage_config_from_draft(
                            draft, get_miximage_config_internal(ctx.paths)
                        )
                    except ValueError as exc:
                        return self._send_error_json(str(exc), 400)
                platform_filter = str(body.get("platform") or "").strip().lower()
                if platform_filter and platform_filter not in PLATFORM_CATALOG:
                    return self._send_error_json("Unknown platform", 400)
                try:
                    result = preview_miximage_rule_changes(
                        ctx.paths,
                        ctx.db,
                        config_internal,
                        platform_filter,
                    )
                except ValueError as exc:
                    return self._send_error_json(str(exc), 400)
                return self._send_json({"ok": True, **result})

            if path == "/api/v2/miximages/rebuild":
                if not self._check_auth(True):
                    return
                body = self._read_json_body() or {}
                pid = str(body.get("platform") or "").strip() or None
                if pid and pid not in PLATFORM_CATALOG:
                    return self._send_error_json("Unknown platform", 400)
                include_missing = bool(body.get("include_missing", True))
                conflict = ctx.job_conflict_message()
                if conflict:
                    return self._send_error_json(conflict, 409)
                if body.get("async") or body.get("async_mode"):
                    job = ctx.start_miximage_rebuild_job(
                        platform_id=pid,
                        include_missing=include_missing,
                        force=bool(body.get("force", False)),
                    )
                    return self._send_json({"ok": True, "job": job, "job_id": job["job_id"]})
                stats = rebuild_existing_miximages(
                    ctx.paths,
                    platform_id=pid,
                    include_missing=include_missing,
                    force=bool(body.get("force", True)),
                    db=ctx.db,
                )
                return self._send_json({"ok": True, "platform_id": pid, **stats})

            if path == "/api/v2/cache/refresh":
                if not self._check_auth(True):
                    return
                body = self._read_json_body() or {}
                clear_files = bool(body.get("clear_miximages"))
                do_rebuild = bool(body.get("rebuild_miximages"))
                cache_res = clear_miximage_caches(ctx.paths, clear_files=clear_files)
                rebuild_res: Dict[str, int] = {}
                if do_rebuild:
                    rebuild_res = rebuild_existing_miximages(ctx.paths, db=ctx.db)
                return self._send_json({
                    "ok": True,
                    **cache_res,
                    "rebuilt_miximages": rebuild_res.get("rebuilt", 0),
                    "failed_miximages": rebuild_res.get("failed", 0),
                    "timestamp": int(time.time() * 1000),
                })

            if path == "/api/v2/saves/upload":
                player = self._player_context()
                if player is None:
                    return
                account_id, session_device_id = player
                principal = self._principal() or {}
                if not account_id and not principal.get("legacy_admin"):
                    return self._send_error_json("只读令牌不能上传存档", 403)
                body = self._read_json_body()
                if body is None:
                    return
                pid = str(body.get("platform_id") or "").strip()
                rom_rel_path = str(body.get("rom_rel_path") or "").strip()
                data_b64 = str(body.get("archive_base64") or "").strip()
                if not (pid and rom_rel_path and data_b64):
                    return self._send_error_json("Missing platform_id, rom_rel_path, or archive_base64", 400)
                try:
                    raw_bytes = base64.b64decode(data_b64, validate=True)
                except Exception:
                    return self._send_error_json("Invalid base64 archive", 400)
                try:
                    meta = ctx.saves.upload_save(
                        platform_id=pid,
                        work_key=str(body.get("work_key") or ""),
                        release_key=str(body.get("release_key") or hashlib.sha1(rom_rel_path.encode()).hexdigest()[:12]),
                        rom_rel_path=rom_rel_path,
                        rom_crc32=str(body.get("rom_crc32") or ""),
                        device_id=str(session_device_id or body.get("device_id") or "unknown"),
                        base_version=int(body.get("base_version") or 0),
                        payload_bytes=raw_bytes,
                        play_seconds=0 if account_id else int(body.get("play_seconds") or 0),
                        # 账户模式下不接受客户端强制覆盖，避免绕过版本冲突保护。
                        force=bool(body.get("force", False)) and not account_id,
                        account_id=account_id,
                        game_uid=str(body.get("game_uid") or body.get("work_key") or ""),
                    )
                except SaveConflictError as exc:
                    return self._send_error_json(
                        str(exc),
                        409,
                        extra={"current_version": exc.current_version, "server_meta": exc.meta},
                    )
                return self._send_json({"ok": True, "save": meta})

            if path == "/api/v2/ss/credentials":
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                creds = save_ss_credentials(ctx.paths, body)
                quota = ctx.ss.get_user_quota() if body.get("verify") else None
                return self._send_json({"ok": True, "credentials": creds, "quota": quota})

            if path == "/api/v2/ss/regions":
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                cfg = save_server_config(ctx.paths, {"fetch_regions": body.get("fetch_regions") or []})
                return self._send_json({"ok": True, **cfg})

            if path == "/api/v2/ss/archives/import":
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                payload = body.get("data") if isinstance(body.get("data"), dict) else body
                try:
                    res = import_ss_archive_json(
                        ctx.paths,
                        payload,
                        platform_id=str(body.get("platform_id") or ""),
                        filename_hint=str(body.get("filename") or ""),
                        db=ctx.db,
                    )
                    return self._send_json(res, status=201)
                except ValueError as exc:
                    return self._send_error_json(str(exc), 400)

            if path == "/api/v2/ss/archives/delete":
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                try:
                    res = delete_ss_archive(
                        ctx.paths,
                        key=str(body.get("key") or ""),
                        platform=str(body.get("platform") or ""),
                        ss_id=str(body.get("ss_id") or ""),
                    )
                    return self._send_json(res)
                except FileNotFoundError as exc:
                    return self._send_error_json(str(exc), 404)

            if path == "/api/v2/ss/archives/backfill":
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                pid = str(body.get("platform") or "").strip()
                ssid = str(body.get("ss_id") or "").strip()
                if pid and ssid:
                    res = backfill_work_metadata(ctx.paths, ctx.db, pid, ssid, download_missing=False)
                    return self._send_json({"ok": True, "processed": 1, **res})
                all_items = list_ss_archives(ctx.paths, ctx.db)
                raw_items = [it for it in all_items if it.get("has_raw")]
                done = 0
                for it in raw_items:
                    try:
                        backfill_work_metadata(ctx.paths, ctx.db, it["platform"], it["ss_id"], download_missing=False)
                        done += 1
                    except Exception:
                        pass
                return self._send_json({"ok": True, "processed": done, "total": len(raw_items)})

            if path.startswith("/api/v2/works/") and path.endswith("/fetch-region"):
                if not self._check_auth(True):
                    return
                work_key = path[len("/api/v2/works/"):-len("/fetch-region")].strip("/")
                work = ctx.db.get_work(work_key)
                if not work:
                    return self._send_error_json("Work not found", 404)
                ss_id = str(work.get("ss_game_id") or "").strip()
                if not ss_id:
                    return self._send_error_json("Work has no ScreenScraper ID", 400)
                if not ctx.ss.is_configured():
                    return self._send_error_json("ScreenScraper credentials not configured", 400)
                body = self._read_json_body()
                if body is None:
                    return
                region = str(body.get("region") or qs.get("region", ["wor"])[0] or "wor").strip()
                res = ctx.ss.fetch_single_region(work["platform_id"], ss_id, region)
                backfill_work_metadata(ctx.paths, ctx.db, work["platform_id"], ss_id, work_key=work_key, download_missing=False)
                return self._send_json({"ok": True, **res})

            if path.startswith("/api/v2/works/") and path.endswith("/delete-region"):
                if not self._check_auth(True):
                    return
                work_key = path[len("/api/v2/works/"):-len("/delete-region")].strip("/")
                work = ctx.db.get_work(work_key)
                if not work:
                    return self._send_error_json("Work not found", 404)
                ss_id = str(work.get("ss_game_id") or "").strip()
                if not ss_id:
                    return self._send_error_json("Work has no ScreenScraper ID", 400)
                body = self._read_json_body()
                if body is None:
                    return
                region = normalize_region(body.get("region"))
                if not region:
                    return self._send_error_json("Missing region", 400)
                gdir = ctx.paths.media_dir / work["platform_id"] / ss_id
                meta_path = gdir / "metadata.json"
                meta = read_json(meta_path, {}) or {}
                deleted_files = 0
                remaining_inv: List[Dict[str, Any]] = []
                for it in meta.get("media_inventory") or []:
                    if not isinstance(it, dict):
                        continue
                    it_reg = normalize_region(it.get("region"))
                    if it_reg == region and it.get("filename"):
                        fp = gdir / str(it["filename"])
                        if fp.exists() and fp.is_file():
                            try:
                                fp.unlink()
                                deleted_files += 1
                            except OSError:
                                pass
                        if it.get("custom"):
                            continue
                        it_copy = dict(it)
                        it_copy["downloaded"] = False
                        it_copy.pop("file_size", None)
                        remaining_inv.append(it_copy)
                    else:
                        remaining_inv.append(it)
                # 层区域覆盖可能跨区引用素材：删除任一区域后失效该作品全部合成缓存
                invalidate_miximages(ctx.paths, work["platform_id"], ss_id)
                meta["media_inventory"] = remaining_inv
                meta["regions_available"] = sorted(
                    {normalize_region(it.get("region")) for it in remaining_inv if it.get("downloaded")}
                )
                atomic_write_json(meta_path, meta)
                backfill_work_metadata(ctx.paths, ctx.db, work["platform_id"], ss_id, work_key=work_key, download_missing=False)
                return self._send_json({"ok": True, "region": region, "deleted_files": deleted_files})

            if path.startswith("/api/v2/works/") and path.endswith("/documents/upload"):
                if not self._check_auth(True):
                    return
                work_key = path[len("/api/v2/works/"):-len("/documents/upload")].strip("/")
                work = ctx.db.get_work(work_key)
                if not work:
                    return self._send_error_json("Work not found", 404)
                content_len = int(self.headers.get("Content-Length") or "-1")
                if content_len <= 0 or content_len > _DOC_MAX_BYTES:
                    return self._send_error_json(f"文档大小必须在 1B ~ {_DOC_MAX_BYTES // 1024}KB 之间", 400)
                raw_bytes = self.rfile.read(content_len)
                rel_id = (qs.get("release_id", [""])[0] or "").strip()
                mode = (qs.get("mode", ["upload"])[0] or "upload").strip().lower()
                fname = qs.get("filename", [""])[0] or urllib.parse.unquote(self.headers.get("X-File-Name", "")) or "汉化说明.txt"
                rels = work.get("releases") or []
                target_rel = next((r for r in rels if r.get("id") == rel_id), None) or (rels[0] if rels else None)
                if not target_rel:
                    return self._send_error_json("Work has no ROM releases", 400)
                try:
                    stored = _store_release_document(
                        ctx.paths,
                        target_rel,
                        filename=fname,
                        raw=raw_bytes,
                        mode=mode,
                    )
                except ValueError as exc:
                    return self._send_error_json(str(exc), 400)
                docs = _collect_release_documents(ctx.paths, target_rel, store_kind="docs")
                return self._send_json({
                    "ok": True,
                    "release_id": str(target_rel.get("id") or ""),
                    "release_name": str(target_rel.get("file_name") or ""),
                    "document": stored,
                    "documents": docs,
                }, status=201)

            if path.startswith("/api/v2/works/") and path.endswith("/saves/import"):
                player = self._player_context()
                if player is None:
                    return
                account_id, session_device_id = player
                principal = self._principal() or {}
                if not account_id and not principal.get("legacy_admin"):
                    return self._send_error_json("只读令牌不能导入存档", 403)
                work_key = path[len("/api/v2/works/"):-len("/saves/import")].strip("/")
                work = ctx.db.get_work(work_key)
                if not work:
                    return self._send_error_json("Work not found", 404)
                content_len = int(self.headers.get("Content-Length") or "-1")
                if content_len <= 0 or content_len > 64 * 1024 * 1024:
                    return self._send_error_json("Invalid Content-Length (1B ~ 64MB)", 400)
                raw_bytes = self.rfile.read(content_len)
                rel_id = (qs.get("release_id", [""])[0] or "").strip()
                fname = Path((qs.get("filename", [""])[0] or urllib.parse.unquote(self.headers.get("X-File-Name", "")) or "save.sav").strip()).name
                device_id = str(session_device_id or (qs.get("device_id", ["web-ui"])[0] or "web-ui").strip())

                rels = work.get("releases") or []
                target_rel = next((r for r in rels if r.get("id") == rel_id), None) or (rels[0] if rels else None)
                rom_rel_path = (target_rel or {}).get("rel_path") or work_key
                rom_crc32 = (target_rel or {}).get("crc32") or ""
                release_key = (target_rel or {}).get("id") or hashlib.sha1(rom_rel_path.encode("utf-8")).hexdigest()[:12]

                wrapped_zip = False
                payload_bytes = raw_bytes
                if not zipfile.is_zipfile(io.BytesIO(raw_bytes)):
                    buf = io.BytesIO()
                    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                        zf.writestr(fname or "save.sav", raw_bytes)
                    payload_bytes = buf.getvalue()
                    wrapped_zip = True

                meta = ctx.saves.upload_save(
                    platform_id=work["platform_id"],
                    work_key=work_key,
                    release_key=release_key,
                    rom_rel_path=rom_rel_path,
                    rom_crc32=rom_crc32,
                    device_id=device_id,
                    base_version=0,
                    payload_bytes=payload_bytes,
                    force=True,
                    account_id=account_id,
                    game_uid=work_key,
                )
                return self._send_json({"ok": True, "save": meta, "wrapped_zip": wrapped_zip}, status=201)

            if path.startswith("/api/v2/works/") and path.endswith("/assets/upload"):
                if not self._check_auth(True):
                    return
                work_key = path[len("/api/v2/works/"):-len("/assets/upload")].strip("/")
                work = ctx.db.get_work(work_key)
                if not work:
                    return self._send_error_json("Work not found", 404)
                ss_id = str(work.get("ss_game_id") or "").strip()
                if not ss_id:
                    return self._send_error_json("请先将该作品绑定或刮削 ScreenScraper ID 后再上传媒体", 400)

                ctype = (self.headers.get("Content-Type") or "").lower()
                if "application/json" in ctype:
                    body = self._read_json_body()
                    if body is None:
                        return
                    mtype = str(body.get("media_type") or body.get("type") or "").strip()
                    reg = str(body.get("region") or "wor").strip()
                    fname = str(body.get("filename") or "asset.png").strip()
                    append = bool(body.get("append", False))
                    b64 = str(body.get("content_base64") or "").strip()
                    if b64.startswith("data:") and "," in b64:
                        b64 = b64.split(",", 1)[1]
                    try:
                        raw_bytes = base64.b64decode(b64, validate=True)
                    except Exception:
                        return self._send_error_json("Invalid base64 payload", 400)
                else:
                    content_len = int(self.headers.get("Content-Length") or "-1")
                    if content_len <= 0 or content_len > 64 * 1024 * 1024:
                        return self._send_error_json("Invalid Content-Length (1B ~ 64MB)", 400)
                    raw_bytes = self.rfile.read(content_len)
                    mtype = (qs.get("media_type", [""])[0] or qs.get("type", [""])[0] or "").strip()
                    reg = (qs.get("region", ["wor"])[0] or "wor").strip()
                    fname = (qs.get("filename", [""])[0] or urllib.parse.unquote(self.headers.get("X-File-Name", "")) or "asset.png").strip()
                    append = qs.get("append", ["0"])[0] in ("1", "true")

                try:
                    res = ctx.ss.upload_custom_asset(
                        work["platform_id"],
                        ss_id,
                        media_type=mtype,
                        region=reg,
                        filename=fname,
                        content=raw_bytes,
                        append=append,
                    )
                    backfill_work_metadata(ctx.paths, ctx.db, work["platform_id"], ss_id, work_key=work_key, download_missing=False)
                    return self._send_json({"ok": True, **res}, status=201)
                except ValueError as exc:
                    return self._send_error_json(str(exc), 400)

            if path.startswith("/api/v2/works/") and path.endswith("/assets/borrow"):
                if not self._check_auth(True):
                    return
                work_key = path[len("/api/v2/works/"):-len("/assets/borrow")].strip("/")
                work = ctx.db.get_work(work_key)
                if not work:
                    return self._send_error_json("Work not found", 404)
                ss_id = str(work.get("ss_game_id") or "").strip()
                if not ss_id:
                    return self._send_error_json("请先将该作品绑定或刮削 ScreenScraper ID 后再导入媒体", 400)
                body = self._read_json_body()
                if body is None:
                    return

                source = str(body.get("source") or "ss").strip().lower()
                mtype = str(body.get("media_type") or "").strip().lower()
                target_reg = normalize_region(body.get("target_region") or "wor")
                borrowed_from = str(body.get("borrowed_from") or "").strip()
                append = bool(body.get("append", False))
                if mtype not in ALLOWED_CUSTOM_MEDIA_TYPES:
                    return self._send_error_json(f"不支持的媒体类型: {mtype}", 400)

                raw_bytes = b""
                fname_hint = f"{mtype}.{str(body.get('format') or 'png').strip().lower() or 'png'}"
                try:
                    if source == "ss":
                        tok = str(body.get("token") or "").strip()
                        with ctx.jobs_lock:
                            raw_url = ctx.preview_urls.get(tok, "")
                        if not raw_url:
                            return self._send_error_json("借用预览令牌已失效，请重新搜索后再试", 404)
                        resp = ctx.ss._get_with_retry(raw_url, retries=3)
                        if not resp.ok or not resp.content:
                            return self._send_error_json("从 ScreenScraper 下载目标素材失败", 502)
                        ctype = (resp.headers.get("Content-Type") or "").lower()
                        if "text/html" in ctype or resp.content.strip()[:16].upper().startswith((b"NOMEDIA", b"<HTML", b"<!DOCTYPE")):
                            return self._send_error_json("ScreenScraper 未返回有效的媒体文件内容", 404)
                        raw_bytes = resp.content
                    elif source in ("local", "self"):
                        src_wk = str(body.get("source_work_key") or work_key).strip()
                        src_work = work if src_wk == work_key else ctx.db.get_work(src_wk)
                        if not src_work or not src_work.get("ss_game_id"):
                            return self._send_error_json("源作品不存在或未绑定 SS ID", 404)
                        src_fname = str(body.get("source_filename") or "").strip()
                        if not src_fname:
                            return self._send_error_json("缺少源文件名 source_filename", 400)
                        src_dir = ctx.paths.media_dir / src_work["platform_id"] / str(src_work["ss_game_id"])
                        src_file = safe_child(src_dir, src_fname)
                        if not src_file.exists() or not src_file.is_file():
                            return self._send_error_json("源媒体文件不存在", 404)
                        raw_bytes = src_file.read_bytes()
                        fname_hint = src_file.name
                    else:
                        return self._send_error_json("Unknown borrow source", 400)

                    res = ctx.ss.upload_custom_asset(
                        work["platform_id"],
                        ss_id,
                        media_type=mtype,
                        region=target_reg,
                        filename=fname_hint,
                        content=raw_bytes,
                        borrowed_from=borrowed_from,
                        append=append,
                    )
                    backfill_work_metadata(ctx.paths, ctx.db, work["platform_id"], ss_id, work_key=work_key, download_missing=False)
                    return self._send_json({"ok": True, **res}, status=201)
                except ValueError as exc:
                    return self._send_error_json(str(exc), 400)
                except Exception as exc:
                    return self._send_error_json(redact_secrets(str(exc)), 500)

            if path.startswith("/api/v2/works/") and path.endswith("/audit"):
                if not self._check_auth(False):
                    return
                work_key = path[len("/api/v2/works/"):-len("/audit")].strip("/")
                work = ctx.db.get_work(work_key)
                if not work:
                    return self._send_error_json("Work not found", 404)
                ss_id = str(work.get("ss_game_id") or "").strip()
                if not ss_id:
                    return self._send_error_json("Work has no ScreenScraper ID", 400)
                report = audit_work_metadata(ctx.paths, work["platform_id"], ss_id)
                return self._send_json({"ok": True, **report})

            if path.startswith("/api/v2/works/") and path.endswith("/backfill"):
                if not self._check_auth(True):
                    return
                work_key = path[len("/api/v2/works/"):-len("/backfill")].strip("/")
                work = ctx.db.get_work(work_key)
                if not work:
                    return self._send_error_json("Work not found", 404)
                ss_id = str(work.get("ss_game_id") or "").strip()
                if not ss_id:
                    return self._send_error_json("Work has no ScreenScraper ID", 400)
                body = self._read_json_body()
                if body is None:
                    return
                res = backfill_work_metadata(
                    ctx.paths,
                    ctx.db,
                    work["platform_id"],
                    ss_id,
                    work_key=work_key,
                    ss_service=ctx.ss,
                    download_missing=bool(body.get("download_missing")),
                )
                return self._send_json({"ok": True, **res})

            if path in ("/api/v2/gamefaqs/import", "/api/gamefaqs/import"):
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                payload = body.get("data") if isinstance(body.get("data"), dict) and "game" not in body else body
                try:
                    res = import_gamefaqs_json(ctx.paths, payload, db=ctx.db)
                    ap_raw = ((payload.get("game") or {}).get("also_playing") or [])
                    if isinstance(ap_raw, list) and ap_raw and res.get("key"):
                        threading.Thread(
                            target=resolve_also_playing_covers,
                            kwargs={
                                "paths": ctx.paths,
                                "gf_key": res["key"],
                                "download_remote": False,
                                "persist": True,
                                "verify_cdn": True,
                                "force": False,
                                "db": ctx.db,
                                "ss_service": ctx.ss,
                            },
                            daemon=True,
                        ).start()
                    return self._send_json(res, status=201)
                except ValueError as exc:
                    return self._send_error_json(str(exc), 400)

            if path in ("/api/v2/gamefaqs/delete", "/api/gamefaqs/delete"):
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                target = str(body.get("key") or body.get("filename") or "").strip()
                if not target:
                    return self._send_error_json("Missing key or filename", 400)
                try:
                    return self._send_json(delete_gamefaqs_entry(ctx.paths, target))
                except FileNotFoundError as exc:
                    return self._send_error_json(str(exc), 404)

            if path in ("/api/v2/gamefaqs/bind", "/api/gamefaqs/bind"):
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                action = str(body.get("action") or "bind").strip().lower()
                work_key = str(body.get("work_key") or "").strip()
                plat_arg = str(body.get("ss_platform") or body.get("platform") or "").strip()
                id_arg = str(body.get("ss_id") or body.get("game_id") or "").strip()
                if not work_key and plat_arg and id_arg:
                    work_key = f"ss::{plat_arg}::{id_arg}"
                if not work_key:
                    return self._send_error_json("Missing work_key or (platform + game_id)", 400)
                try:
                    if action == "unbind":
                        return self._send_json(unbind_gamefaqs_from_work(ctx.paths, ctx.db, work_key=work_key))
                    gf_key = str(body.get("gf_key") or body.get("gamefaqs_key") or body.get("filename") or "").strip()
                    if not gf_key:
                        return self._send_error_json("Missing gf_key", 400)
                    return self._send_json(bind_gamefaqs_to_work(ctx.paths, ctx.db, work_key=work_key, gf_key=gf_key))
                except FileNotFoundError as exc:
                    return self._send_error_json(str(exc), 404)
                except ValueError as exc:
                    return self._send_error_json(str(exc), 400)

            if path in ("/api/v2/gamefaqs/upload-cover", "/api/gamefaqs/upload-cover"):
                if not self._check_auth(True):
                    return
                ctype = (self.headers.get("Content-Type") or "").lower()
                if "application/json" in ctype:
                    body = self._read_json_body()
                    if body is None:
                        return
                    gf_key = str(body.get("gf_key") or body.get("key") or "").strip()
                    fname = str(body.get("filename") or f"{gf_key or 'cover'}.jpg").strip()
                    b64 = str(body.get("content_base64") or "").strip()
                    if b64.startswith("data:") and "," in b64:
                        b64 = b64.split(",", 1)[1]
                    try:
                        raw_bytes = base64.b64decode(b64, validate=True)
                    except Exception:
                        return self._send_error_json("Invalid base64 payload", 400)
                else:
                    content_len = int(self.headers.get("Content-Length") or "-1")
                    if content_len <= 0 or content_len > 32 * 1024 * 1024:
                        return self._send_error_json("Invalid Content-Length", 400)
                    raw_bytes = self.rfile.read(content_len)
                    gf_key = (qs.get("gf_key", [""])[0] or "").strip()
                    fname = (qs.get("filename", [""])[0] or f"{gf_key or 'cover'}.jpg").strip()
                try:
                    return self._send_json(save_gamefaqs_cover(ctx.paths, filename=fname, gf_key=gf_key, content=raw_bytes), status=201)
                except ValueError as exc:
                    return self._send_error_json(str(exc), 400)

            if path in ("/api/v2/gamefaqs/resolve-playing-covers", "/api/gamefaqs/save-covers"):
                if not self._check_auth(True):
                    return
                body = self._read_json_body()
                if body is None:
                    return
                res = resolve_also_playing_covers(
                    ctx.paths,
                    gf_key=body.get("gf_key") or body.get("gamefaqs_key"),
                    items=body.get("items") if isinstance(body.get("items"), list) else None,
                    download_remote=bool(body.get("download_remote", False)),
                    persist=bool(body.get("persist", True)),
                    verify_cdn=bool(body.get("verify_cdn", True)),
                    force=bool(body.get("force", False)),
                    db=ctx.db,
                    ss_service=ctx.ss,
                )
                return self._send_json(res)

            return self._send_error_json("Not found", 404)

        def do_PATCH(self) -> None:
            self._pending_cookies = []
            parsed = urllib.parse.urlparse(self.path)
            path = urllib.parse.unquote(parsed.path)

            if path == "/api/v2/me":
                principal = self._account_principal()
                if not principal:
                    return self._send_error_json("请先登录账户", 401, extra={"code": "account_required"})
                body = self._read_json_body()
                if body is None:
                    return
                try:
                    account = ctx.accounts.update_account(
                        principal["account_id"],
                        {k: body[k] for k in ("display_name", "avatar") if k in body},
                    )
                except AccountError as exc:
                    return self._send_account_error(exc)
                return self._send_json({"ok": True, "account": account})

            if path.startswith("/api/v2/me/devices/"):
                principal = self._account_principal()
                if not principal:
                    return self._send_error_json("请先登录账户", 401, extra={"code": "account_required"})
                device_id = path[len("/api/v2/me/devices/"):].strip("/")
                body = self._read_json_body()
                if body is None:
                    return
                try:
                    device = ctx.accounts.rename_device(
                        device_id,
                        str(body.get("name") or body.get("label") or ""),
                        account_id=principal["account_id"],
                    )
                except AccountError as exc:
                    return self._send_account_error(exc)
                return self._send_json({"ok": True, "device": device})

            if path.startswith("/api/v2/admin/devices/"):
                if not self._check_auth(True):
                    return
                device_id = path[len("/api/v2/admin/devices/"):].strip("/")
                body = self._read_json_body()
                if body is None:
                    return
                try:
                    device = ctx.accounts.rename_device(
                        device_id,
                        str(body.get("name") or body.get("label") or ""),
                    )
                except AccountError as exc:
                    return self._send_account_error(exc)
                return self._send_json({"ok": True, "device": device})

            if path.startswith("/api/v2/admin/accounts/"):
                if not self._check_auth(True):
                    return
                actor = self._principal() or {}
                account_id = path[len("/api/v2/admin/accounts/"):].strip("/")
                target = ctx.accounts.get_account(account_id)
                if not target:
                    return self._send_error_json("账户不存在", 404)
                if not self._admin_can_manage(actor, target):
                    return self._send_error_json("无权管理该账户", 403)
                body = self._read_json_body()
                if body is None:
                    return
                updates = {k: body[k] for k in ("display_name", "avatar", "role", "status") if k in body}
                if "role" in updates:
                    if not (actor.get("legacy_admin") or actor.get("role") == "owner"):
                        return self._send_error_json("只有 owner 可以调整角色", 403)
                if target.get("role") in ("owner", "admin") and not (actor.get("legacy_admin") or actor.get("role") == "owner"):
                    return self._send_error_json("无权管理该账户", 403)
                try:
                    account = ctx.accounts.update_account(account_id, updates)
                except AccountError as exc:
                    return self._send_account_error(exc)
                return self._send_json({"ok": True, "account": account})

            if path.startswith("/api/v2/works/") and path.endswith("/metadata"):
                if not self._check_auth(True):
                    return
                work_key = path[len("/api/v2/works/"):-len("/metadata")].strip("/")
                work = ctx.db.get_work(work_key)
                if not work:
                    return self._send_error_json("Work not found", 404)
                body = self._read_json_body()
                if body is None:
                    return
                ss_id = work.get("ss_game_id")
                if not ss_id:
                    return self._send_error_json("Work has no ss_game_id directory yet; bind ss_id first", 400)

                gdir = ctx.paths.media_dir / work["platform_id"] / ss_id
                gdir.mkdir(parents=True, exist_ok=True)
                meta_path = gdir / "metadata.json"
                meta = read_json(meta_path, {"id": ss_id, "platform_id": work["platform_id"]}) or {}
                overrides = meta.get("overrides") if isinstance(meta.get("overrides"), dict) else {}
                allowed_fields = ("title_zh", "title_en", "title_jp", "sort_title", "year", "release_date", "developer", "publisher", "genres", "players", "synopsis")
                for k in allowed_fields:
                    if k in body:
                        overrides[k] = body[k]
                if "release_date" in body and "year" not in body:
                    fmt_rd = _format_release_date(body["release_date"])
                    if fmt_rd:
                        overrides["release_date"] = fmt_rd
                        if len(fmt_rd) >= 4 and fmt_rd[:4].isdigit():
                            overrides["year"] = int(fmt_rd[:4])
                    else:
                        overrides.pop("release_date", None)
                meta["overrides"] = overrides
                atomic_write_json(meta_path, meta)

                res = scan_platform(ctx.paths, ctx.db, work["platform_id"], enable_scrape=False, ss_service=ctx.ss)
                updated_work = ctx.db.get_work(work_key) or work
                return self._send_json({"ok": True, "work": self._enrich_work_detail(updated_work), "scan": res})

            return self._send_error_json("Not found", 404)

        def do_DELETE(self) -> None:
            self._pending_cookies = []
            parsed = urllib.parse.urlparse(self.path)
            path = urllib.parse.unquote(parsed.path)

            if path.startswith("/api/v2/me/sessions/"):
                principal = self._account_principal()
                if not principal:
                    return self._send_error_json("请先登录账户", 401, extra={"code": "account_required"})
                session_id = path[len("/api/v2/me/sessions/"):].strip("/")
                own = {s["id"] for s in ctx.accounts.list_sessions(principal["account_id"])}
                if session_id not in own:
                    return self._send_error_json("会话不存在", 404)
                ctx.accounts.revoke_session_id(session_id)
                if session_id == (principal.get("session") or {}).get("id"):
                    self._queue_clear_auth_cookies()
                return self._send_json({"ok": True})

            if path.startswith("/api/v2/me/devices/"):
                principal = self._account_principal()
                if not principal:
                    return self._send_error_json("请先登录账户", 401, extra={"code": "account_required"})
                device_id = path[len("/api/v2/me/devices/"):].strip("/")
                count = ctx.accounts.revoke_account_device_sessions(principal["account_id"], device_id)
                if not count:
                    return self._send_error_json("未找到该设备上的登录会话", 404)
                if device_id == principal["device_id"]:
                    self._queue_clear_auth_cookies()
                return self._send_json({"ok": True, "revoked_sessions": count})

            if path.startswith("/api/v2/admin/devices/"):
                if not self._check_auth(True):
                    return
                device_id = path[len("/api/v2/admin/devices/"):].strip("/")
                if not ctx.accounts.revoke_device(device_id):
                    return self._send_error_json("设备不存在", 404)
                return self._send_json({"ok": True})

            if path.startswith("/api/v2/admin/accounts/"):
                if not self._check_auth(True):
                    return
                actor = self._principal() or {}
                account_id = path[len("/api/v2/admin/accounts/"):].strip("/")
                target = ctx.accounts.get_account(account_id)
                if not target:
                    return self._send_error_json("账户不存在", 404)
                if not self._admin_can_manage(actor, target):
                    return self._send_error_json("无权管理该账户", 403)
                try:
                    removed = ctx.accounts.delete_account(account_id)
                except AccountError as exc:
                    return self._send_account_error(exc)
                shutil.rmtree(ctx.paths.saves_dir / "accounts" / safe_segment(account_id, 64), ignore_errors=True)
                return self._send_json({"ok": True, "account": removed})

            return self._send_error_json("Not found", 404)

    return RetroLibraryHandler


def create_server(
    host: str = "127.0.0.1",
    port: int = 8780,
    *,
    roms_root: Optional[Path] = None,
    data_root: Optional[Path] = None,
) -> Tuple[ThreadingHTTPServer, ServerContext]:
    default_roms, default_data = resolve_paths()
    ctx = ServerContext(
        roms_root=Path(roms_root) if roms_root else default_roms,
        data_root=Path(data_root) if data_root else default_data,
        bind_host=host,
        port=int(port),
    )
    httpd = RetroThreadingHTTPServer((host, int(port)), make_handler(ctx))
    ctx.port = httpd.server_address[1]
    return httpd, ctx


def main() -> None:
    parser = argparse.ArgumentParser(description="RetroGameLib 服务端")
    parser.add_argument("port_pos", nargs="?", type=int, help="监听端口（可选，默认 8780）")
    parser.add_argument("--host", default=os.getenv("VITRINE_HOST", "0.0.0.0"), help="监听地址，默认 0.0.0.0（允许局域网）")
    parser.add_argument("-p", "--port", type=int, default=None, help="监听端口")
    args = parser.parse_args()

    host = str(args.host or "0.0.0.0").strip()
    port = args.port or args.port_pos or int(os.getenv("VITRINE_PORT", "8780"))

    if port_in_use(port):
        print("=" * 64)
        print(f"[!] 端口 {port} 已被占用，请先关闭旧实例或更换端口：python -m server.app {port + 1}")
        print("=" * 64)
        sys.exit(1)

    httpd, ctx = create_server(host, port)
    lan = ctx.lan_info()
    print("=" * 64)
    print("  RetroGameLib 服务端已启动 (Pure Game Library Layer)")
    print(f"  ROM 根目录 (只读): {ctx.paths.roms_root}")
    print(f"  数据中心 (读写):   {ctx.paths.data_root}")
    print(f"  监听绑定:          {host}:{port}")
    print(f"  本机访问:          {lan['local_url']}")
    if lan["lan_enabled"] and lan["lan_urls"]:
        for idx, url in enumerate(lan["lan_urls"]):
            label = "局域网访问" if idx == 0 else "备用地址  "
            print(f"  {label}:        {url}")
        print("  提示: 若局域网设备打不开，请运行 .\\apps\\server\\scripts\\allow_lan_firewall.ps1 放行端口")
    elif not lan["lan_enabled"]:
        print("  局域网访问:        已禁用（仅本机模式）")
    account_count = ctx.accounts.account_count()
    if account_count <= 0:
        center_url = (lan.get("primary_lan_url") or lan["local_url"]).rstrip("/")
        print("  账户系统:          尚未初始化")
        print(f"  账户初始化入口:    {center_url}/account")
        print("  或命令行:          python -m server.accounts create-owner --handle <登录名> --password <密码>")
    else:
        center_url = (lan.get("primary_lan_url") or lan["local_url"]).rstrip("/")
        print(f"  账户中心:          {center_url}/account（{account_count} 个账户）")
    print("=" * 64)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[!] 服务端已停止")
        httpd.server_close()


if __name__ == "__main__":
    main()
