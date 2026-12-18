"""ROMs 与 RetroGameLib 文件夹的沙盒化增删改查与流式上传下载服务。"""
from __future__ import annotations

import os
import re
import shutil
from pathlib import Path
from typing import Any, BinaryIO, Dict, List, Optional, Tuple

from server.config import PLATFORM_CATALOG, ServerPaths
from server.fsutil import safe_child

PROTECTED_DATA_PATHS = {
    "_server",
    "_src",
}
INVALID_NAME_RE = re.compile(r'[\\/\x00-\x1f]')


class FileManagerError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def _normalize_rel(rel: str) -> str:
    return str(rel or "").replace("\\", "/").strip("/")


def _get_base(paths: ServerPaths, root_name: str) -> Path:
    r = (root_name or "").strip().lower()
    if r == "roms":
        return paths.roms_root
    if r == "data":
        return paths.data_root
    raise FileManagerError("root 必须为 roms 或 data", 400)


def _resolve_path(paths: ServerPaths, root_name: str, rel_path: str, *, allow_root: bool = False) -> Tuple[Path, str]:
    base = _get_base(paths, root_name)
    base_resolved = base.resolve()
    norm = _normalize_rel(rel_path)
    if not norm:
        if allow_root:
            return base_resolved, ""
        raise FileManagerError("路径不能为空", 400)
    target = safe_child(base, norm)
    if target is None:
        raise FileManagerError("非法路径（越界）", 400)
    try:
        canonical_rel = target.resolve().relative_to(base_resolved).as_posix()
    except ValueError as exc:
        raise FileManagerError("非法路径（越界）", 400) from exc
    return target, canonical_rel


def _is_protected(root_name: str, norm_rel: str) -> bool:
    if root_name != "data":
        return False
    low = norm_rel.lower().strip("/")
    return any(low == p or low.startswith(p + "/") for p in PROTECTED_DATA_PATHS)


def detect_affected_platform(root_name: str, norm_rel: str) -> Optional[str]:
    if root_name != "roms" or not norm_rel:
        return None
    top = norm_rel.split("/", 1)[0]
    return top if top in PLATFORM_CATALOG else None


def _validate_entry_name(name: str) -> str:
    cleaned = str(name or "").strip()
    if not cleaned or cleaned in (".", "..") or INVALID_NAME_RE.search(cleaned):
        raise FileManagerError("名称不能为空或包含 / \\ 等非法字符", 400)
    return cleaned


def list_directory(paths: ServerPaths, root_name: str, rel_path: str = "", query: str = "") -> Dict[str, Any]:
    target, norm = _resolve_path(paths, root_name, rel_path, allow_root=True)
    if _is_protected(root_name, norm):
        raise FileManagerError("受保护的系统目录禁止浏览", 403)
    if not target.exists():
        raise FileManagerError("目录不存在", 404)
    if not target.is_dir():
        raise FileManagerError("目标不是目录", 400)

    base = _get_base(paths, root_name).resolve()
    q_low = query.strip().lower()
    items: List[Dict[str, Any]] = []

    with os.scandir(target) as it:
        for entry in it:
            if entry.name.startswith(".") and entry.name == ".gitkeep":
                continue
            if q_low and q_low not in entry.name.lower():
                continue
            try:
                is_dir = entry.is_dir(follow_symlinks=False)
                st = entry.stat(follow_symlinks=False)
            except OSError:
                continue
            child_rel = Path(entry.path).resolve().relative_to(base).as_posix()
            items.append({
                "name": entry.name,
                "rel_path": child_rel,
                "is_dir": is_dir,
                "size": 0 if is_dir else int(st.st_size),
                "mtime": int(st.st_mtime),
                "platform_id": detect_affected_platform(root_name, child_rel),
                "protected": _is_protected(root_name, child_rel),
            })

    items.sort(key=lambda x: (0 if x["is_dir"] else 1, x["name"].lower()))
    return {
        "root": root_name,
        "path": norm,
        "platform_id": detect_affected_platform(root_name, norm),
        "items": items,
    }


def make_directory(paths: ServerPaths, root_name: str, parent_rel: str, name: str) -> Dict[str, Any]:
    parent, norm_parent = _resolve_path(paths, root_name, parent_rel, allow_root=True)
    if _is_protected(root_name, norm_parent):
        raise FileManagerError("受保护的系统目录禁止新建内容", 403)
    if not parent.exists() or not parent.is_dir():
        raise FileManagerError("父目录不存在", 404)
    clean_name = _validate_entry_name(name)
    dst = safe_child(parent, clean_name)
    if dst is None:
        raise FileManagerError("非法目录名", 400)
    if dst.exists():
        raise FileManagerError("同名文件或目录已存在", 409)
    dst.mkdir(parents=False, exist_ok=False)
    base = _get_base(paths, root_name).resolve()
    rel = dst.resolve().relative_to(base).as_posix()
    return {"root": root_name, "rel_path": rel, "platform_id": detect_affected_platform(root_name, rel)}


def rename_entry(paths: ServerPaths, root_name: str, rel_path: str, new_name: str) -> Dict[str, Any]:
    src, norm = _resolve_path(paths, root_name, rel_path, allow_root=False)
    if not src.exists():
        raise FileManagerError("源文件或目录不存在", 404)
    if _is_protected(root_name, norm):
        raise FileManagerError("受保护的系统文件/目录禁止重命名", 403)
    clean_name = _validate_entry_name(new_name)
    dst = src.parent / clean_name
    base = _get_base(paths, root_name).resolve()
    if base not in dst.resolve().parents:
        raise FileManagerError("非法目标路径", 400)
    if dst.exists():
        raise FileManagerError("目标名称已存在", 409)
    src.rename(dst)
    new_rel = dst.resolve().relative_to(base).as_posix()
    return {
        "root": root_name,
        "old_rel_path": norm,
        "rel_path": new_rel,
        "platform_id": detect_affected_platform(root_name, new_rel) or detect_affected_platform(root_name, norm),
    }


def delete_entry(paths: ServerPaths, root_name: str, rel_path: str) -> Dict[str, Any]:
    target, norm = _resolve_path(paths, root_name, rel_path, allow_root=False)
    if not target.exists():
        raise FileManagerError("文件或目录不存在", 404)
    if _is_protected(root_name, norm):
        raise FileManagerError("受保护的系统文件/目录禁止删除", 403)
    plat = detect_affected_platform(root_name, norm)
    if target.is_dir():
        shutil.rmtree(target)
    else:
        target.unlink()
    return {"root": root_name, "deleted": norm, "platform_id": plat}


def resolve_download_entry(paths: ServerPaths, root_name: str, rel_path: str) -> Path:
    target, norm = _resolve_path(paths, root_name, rel_path, allow_root=False)
    if _is_protected(root_name, norm):
        raise FileManagerError("受保护的服务器文件禁止下载", 403)
    if not target.exists() or not target.is_file():
        raise FileManagerError("文件不存在", 404)
    return target


def stream_upload_file(
    paths: ServerPaths,
    root_name: str,
    dir_rel: str,
    filename: str,
    rfile: BinaryIO,
    content_length: int,
    *,
    overwrite: bool = False,
) -> Dict[str, Any]:
    if content_length < 0:
        raise FileManagerError("缺少 Content-Length", 411)
    dst_dir, norm_dir = _resolve_path(paths, root_name, dir_rel, allow_root=True)
    if root_name == "roms" and not norm_dir:
        raise FileManagerError("上传到 roms 根目录时必须指定平台子目录（如 famicom / n3ds）", 400)
    dst_dir.mkdir(parents=True, exist_ok=True)
    if not dst_dir.is_dir():
        raise FileManagerError("目标路径不是目录", 400)

    clean_name = _validate_entry_name(filename)
    dst = safe_child(dst_dir, clean_name)
    if dst is None:
        raise FileManagerError("非法文件名", 400)
    base = _get_base(paths, root_name).resolve()
    rel = dst.resolve().relative_to(base).as_posix()
    if _is_protected(root_name, rel):
        raise FileManagerError("受保护的系统文件禁止覆盖", 403)
    if dst.exists() and not overwrite:
        # 仍把请求流读完，防止 HTTP/1.1 keep-alive 错位
        _drain_stream(rfile, content_length)
        raise FileManagerError("同名文件已存在（如需覆盖请勾选覆盖）", 409)

    part = dst.with_name(f".{dst.name}.upload.part")
    written = 0
    try:
        with open(part, "wb") as fh:
            remaining = content_length
            while remaining > 0:
                chunk = rfile.read(min(262144, remaining))
                if not chunk:
                    raise FileManagerError("上传连接中断，数据未传完", 400)
                fh.write(chunk)
                written += len(chunk)
                remaining -= len(chunk)
        os.replace(part, dst)
    except BaseException:
        try:
            if part.exists():
                part.unlink()
        except OSError:
            pass
        raise

    return {
        "root": root_name,
        "rel_path": rel,
        "file_name": dst.name,
        "size": written,
        "platform_id": detect_affected_platform(root_name, rel),
    }


def _drain_stream(rfile: BinaryIO, content_length: int) -> None:
    remaining = content_length
    while remaining > 0:
        chunk = rfile.read(min(262144, remaining))
        if not chunk:
            break
        remaining -= len(chunk)
