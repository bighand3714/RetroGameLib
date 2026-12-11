"""服务端云存档管理（路径为主 + ROM 指纹回退迁移 + 乐观锁版本控制与历史快照）。"""
from __future__ import annotations

import hashlib
import shutil
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from server.config import ServerPaths
from server.db import LibraryDB
from server.fsutil import atomic_write_json, read_json, safe_segment


class SaveConflictError(Exception):
    def __init__(self, current_version: int, meta: Dict[str, Any]):
        super().__init__(f"Save version conflict: server at v{current_version}")
        self.current_version = current_version
        self.meta = meta


class SaveService:
    """对齐《云存档功能设计.md》的服务器端存档维护层。"""

    def __init__(self, paths: ServerPaths, db: LibraryDB, max_history: int = 10):
        self.paths = paths
        self.db = db
        self.max_history = max_history

    @staticmethod
    def make_save_key(platform_id: str, rom_rel_path: str) -> str:
        digest = hashlib.sha1(f"{platform_id}::{rom_rel_path}".encode("utf-8")).hexdigest()[:12]
        return f"{platform_id}__{digest}"

    def _save_dir(self, platform_id: str, work_key: str, release_key: str) -> Path:
        w_seg = safe_segment(work_key.replace("::", "_"), 64)
        r_seg = safe_segment(release_key, 48)
        return self.paths.saves_dir / safe_segment(platform_id, 32) / w_seg / r_seg

    def resolve_save(
        self,
        platform_id: str,
        *,
        rom_rel_path: str = "",
        rom_crc32: str = "",
    ) -> Optional[Dict[str, Any]]:
        """先按游戏相对路径查找，找不到时按 ROM CRC32 指纹自动匹配历史存档。"""
        rec = self.db.find_save_by_path_or_crc(platform_id, rom_rel_path=rom_rel_path, rom_crc32=rom_crc32)
        if not rec:
            return None
        sdir = self._save_dir(platform_id, rec.get("work_key") or "unbound", rec.get("release_key") or rec["save_key"])
        meta = read_json(sdir / "meta.json", {}) or {}
        # 如果之前是旧路径、这次通过 CRC32 找回，标记 migrated_from
        migrated_from = ""
        if rom_rel_path and rec.get("rom_rel_path") and rec["rom_rel_path"] != rom_rel_path:
            migrated_from = rec["rom_rel_path"]
        return {
            **rec,
            "meta": meta,
            "migrated_from": migrated_from,
            "has_archive": (sdir / "current.zip").exists(),
            "history": self._list_history(sdir),
        }

    def upload_save(
        self,
        *,
        platform_id: str,
        work_key: str,
        release_key: str,
        rom_rel_path: str,
        rom_crc32: str,
        device_id: str,
        base_version: int,
        payload_bytes: bytes,
        play_seconds: int = 0,
        force: bool = False,
    ) -> Dict[str, Any]:
        """上传存档包：带版本号乐观锁、路径变动自动迁移，并保留历史快照。"""
        existing = self.db.find_save_by_path_or_crc(platform_id, rom_rel_path=rom_rel_path, rom_crc32=rom_crc32)
        now = time.strftime("%Y-%m-%dT%H:%M:%S%z")

        if existing:
            save_key = existing["save_key"]
            cur_ver = int(existing.get("version") or 0)
            use_work = existing.get("work_key") or work_key
            use_rel = existing.get("release_key") or release_key
            sdir = self._save_dir(platform_id, use_work, use_rel)
            if not force and base_version != cur_ver:
                meta = read_json(sdir / "meta.json", {}) or {}
                raise SaveConflictError(cur_ver, meta)
            new_ver = cur_ver + 1
            total_play = max(int(existing.get("play_seconds") or 0), int(play_seconds or 0))
        else:
            save_key = self.make_save_key(platform_id, rom_rel_path or release_key)
            use_work = work_key or f"unbound::{platform_id}"
            use_rel = release_key or save_key
            sdir = self._save_dir(platform_id, use_work, use_rel)
            new_ver = 1
            total_play = int(play_seconds or 0)

        sdir.mkdir(parents=True, exist_ok=True)
        hist_dir = sdir / "history"
        hist_dir.mkdir(parents=True, exist_ok=True)

        current_zip = sdir / "current.zip"
        if current_zip.exists() and existing:
            prev_ver = int(existing.get("version") or 0)
            snap = hist_dir / f"v{prev_ver:04d}_{int(time.time())}.zip"
            shutil.copy2(current_zip, snap)
            self._prune_history(hist_dir)

        tmp_zip = sdir / ".current.zip.part"
        tmp_zip.write_bytes(payload_bytes)
        tmp_zip.replace(current_zip)

        sha256 = hashlib.sha256(payload_bytes).hexdigest()
        meta = {
            "save_key": save_key,
            "platform_id": platform_id,
            "work_key": use_work,
            "release_key": use_rel,
            "rom_rel_path": rom_rel_path,
            "rom_crc32": rom_crc32,
            "version": new_ver,
            "sha256": sha256,
            "size_bytes": len(payload_bytes),
            "last_device_id": device_id,
            "play_seconds": total_play,
            "last_played_at": now,
            "updated_at": now,
        }
        atomic_write_json(sdir / "meta.json", meta)
        self.db.upsert_save_record(meta)
        return meta

    def get_archive_path(self, save_key: str, history_name: str = "") -> Optional[Path]:
        rec = self.db.get_save(save_key)
        if not rec:
            return None
        sdir = self._save_dir(rec["platform_id"], rec.get("work_key") or "unbound", rec.get("release_key") or save_key)
        if history_name:
            cand = (sdir / "history" / Path(history_name).name).resolve()
            if cand.exists() and cand.is_file() and (sdir / "history").resolve() in cand.parents:
                return cand
            return None
        cur = sdir / "current.zip"
        return cur if cur.exists() else None

    def _list_history(self, sdir: Path) -> List[Dict[str, Any]]:
        hdir = sdir / "history"
        if not hdir.exists():
            return []
        items = []
        for p in sorted(hdir.glob("*.zip"), reverse=True):
            items.append({"filename": p.name, "size_bytes": p.stat().st_size, "mtime": int(p.stat().st_mtime)})
        return items

    def _prune_history(self, hist_dir: Path) -> None:
        snaps = sorted(hist_dir.glob("*.zip"), key=lambda p: p.stat().st_mtime, reverse=True)
        for old in snaps[self.max_history:]:
            try:
                old.unlink()
            except OSError:
                pass
