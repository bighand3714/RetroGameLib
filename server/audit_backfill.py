"""离线 Raw JSON 审计与零配额元数据回填服务。"""
from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from server.config import ServerPaths, load_server_config, normalize_region
from server.fsutil import atomic_write_json, read_json, utc_now_iso
from server.ss_client import ScreenScraperService, _image_dimensions, parse_ss_jeu_to_metadata


def find_raw_json_path(paths: ServerPaths, platform_id: str, ss_game_id: str) -> Optional[Path]:
    """按优先级定位缓存的 ScreenScraper raw JSON 文件。"""
    sid = str(ss_game_id).strip()
    if not sid:
        return None
    candidates = [
        paths.raw_dir / f"{platform_id}_{sid}.json",
        paths.raw_dir / platform_id / f"{sid}.json",
    ]
    if platform_id == "famicom":
        candidates.append(paths.raw_dir / f"{sid}.json")
    for p in candidates:
        if p.exists() and p.is_file() and p.stat().st_size > 0:
            return p
    return None


def load_raw_jeu(paths: ServerPaths, platform_id: str, ss_game_id: str) -> Tuple[Optional[Path], Optional[Dict[str, Any]]]:
    raw_path = find_raw_json_path(paths, platform_id, ss_game_id)
    if not raw_path:
        return None, None
    data = read_json(raw_path, None)
    if not isinstance(data, dict):
        return raw_path, None
    jeu = (data.get("response") or {}).get("jeu")
    if not isinstance(jeu, dict):
        jeu = data.get("jeu")
    if not isinstance(jeu, dict) and data.get("id"):
        jeu = data
    return raw_path, (jeu if isinstance(jeu, dict) and jeu.get("id") else None)


def audit_work_metadata(paths: ServerPaths, platform_id: str, ss_game_id: str) -> Dict[str, Any]:
    """对比 raw JSON、metadata.json 与磁盘媒体文件，报告缺口与可离线修复项。"""
    cfg = load_server_config(paths)
    target_regions = [normalize_region(r) for r in (cfg.get("fetch_regions") or [])]

    raw_path, jeu = load_raw_jeu(paths, platform_id, ss_game_id)
    meta_dir = paths.media_dir / platform_id / str(ss_game_id)
    meta_path = meta_dir / "metadata.json"
    meta = read_json(meta_path, None)
    has_meta = isinstance(meta, dict)

    raw_parsed = parse_ss_jeu_to_metadata(jeu, platform_id) if jeu else None

    missing_fields: List[str] = []
    if not has_meta:
        missing_fields.append("metadata.json")
    else:
        titles = meta.get("titles") or {}
        if not any(titles.values()):
            missing_fields.append("titles")
        for fld in ("descriptions", "developer", "publisher", "genres", "release_dates", "rating"):
            val = meta.get(fld)
            is_empty = (not val) or (isinstance(val, dict) and not any(val.values()))
            if is_empty and raw_parsed:
                rval = raw_parsed.get(fld)
                r_nonempty = bool(rval) and (not isinstance(rval, dict) or any(rval.values()))
                if r_nonempty:
                    missing_fields.append(fld)

    inv = (meta or {}).get("media_inventory") or []
    inv_by_fname = {str(it.get("filename")): it for it in inv if it.get("filename")}

    unmarked_files: List[str] = []
    zero_byte_files: List[str] = []
    missing_dimensions: List[str] = []
    if meta_dir.exists():
        for fp in sorted(meta_dir.iterdir()):
            if not fp.is_file() or fp.name == "metadata.json" or fp.name.startswith("miximage_") or fp.name.endswith(".part"):
                continue
            if fp.stat().st_size <= 0:
                zero_byte_files.append(fp.name)
                continue
            item = inv_by_fname.get(fp.name)
            if not item or not item.get("downloaded"):
                unmarked_files.append(fp.name)
            if fp.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}:
                if not item or not (item.get("width") and item.get("height")):
                    missing_dimensions.append(fp.name)

    missing_media_for_regions: List[Dict[str, str]] = []
    ref_inv = (raw_parsed or {}).get("media_inventory") or inv
    for item in ref_inv:
        reg = normalize_region(item.get("region"))
        if target_regions and reg not in target_regions:
            continue
        fname = str(item.get("filename") or "")
        if not fname:
            continue
        fp = meta_dir / fname
        if not fp.exists() or fp.stat().st_size <= 0:
            missing_media_for_regions.append({
                "type": str(item.get("type") or ""),
                "region": reg,
                "filename": fname,
            })

    can_backfill = bool(
        (raw_parsed and (not has_meta or missing_fields))
        or unmarked_files
        or missing_dimensions
        or zero_byte_files
    )
    return {
        "platform_id": platform_id,
        "ss_game_id": str(ss_game_id),
        "has_raw": bool(jeu),
        "raw_file": str(raw_path.relative_to(paths.data_root)).replace("\\", "/") if raw_path else None,
        "has_metadata": has_meta,
        "target_regions": target_regions,
        "missing_fields": missing_fields,
        "unmarked_files": unmarked_files,
        "missing_dimensions": missing_dimensions,
        "zero_byte_files": zero_byte_files,
        "missing_media_count": len(missing_media_for_regions),
        "missing_media_sample": missing_media_for_regions[:20],
        "can_backfill": can_backfill,
    }


def _infer_type_region_from_filename(filename: str) -> Tuple[str, str]:
    stem = Path(filename).stem
    if "_" in stem:
        mtype, reg = stem.rsplit("_", 1)
        return mtype.lower(), normalize_region(reg)
    return stem.lower(), "wor"


def backfill_work_metadata(
    paths: ServerPaths,
    db: Any,
    platform_id: str,
    ss_game_id: str,
    *,
    work_key: Optional[str] = None,
    ss_service: Optional[ScreenScraperService] = None,
    download_missing: bool = False,
) -> Dict[str, Any]:
    """零配额优先：从本地 raw JSON 与硬盘媒体重整 metadata.json 并刷新 DB，可选补下载缺失媒体。"""
    sid = str(ss_game_id).strip()
    meta_dir = paths.media_dir / platform_id / sid
    meta_dir.mkdir(parents=True, exist_ok=True)
    meta_path = meta_dir / "metadata.json"

    existing = read_json(meta_path, None)
    if not isinstance(existing, dict):
        existing = {}

    raw_path, jeu = load_raw_jeu(paths, platform_id, sid)
    parsed = parse_ss_jeu_to_metadata(jeu, platform_id) if jeu else None

    if parsed:
        merged: Dict[str, Any] = dict(parsed)
        # 保留手工编辑及外部关联
        for keep_key in ("overrides", "shell_color", "gamefaqs_key", "gamefaqs_id"):
            if keep_key in existing:
                merged[keep_key] = existing[keep_key]
        # 若 existing 中已有某些补全字段而 parsed 为空，也保留
        for merge_dict_key in ("titles", "descriptions", "release_dates"):
            base_map = dict(parsed.get(merge_dict_key) or {})
            for k, v in (existing.get(merge_dict_key) or {}).items():
                if v and not base_map.get(k):
                    base_map[k] = v
            merged[merge_dict_key] = base_map
        for scalar_key in ("developer", "publisher", "players", "rating"):
            if not merged.get(scalar_key) and existing.get(scalar_key):
                merged[scalar_key] = existing[scalar_key]
        if not merged.get("genres") and existing.get("genres"):
            merged["genres"] = existing["genres"]
    else:
        merged = dict(existing) if existing else {
            "ss_game_id": sid,
            "platform_id": platform_id,
            "titles": {},
            "descriptions": {},
            "release_dates": {},
            "developer": "",
            "publisher": "",
            "genres": [],
            "players": "",
            "rating": None,
            "regions_available": [],
            "media_inventory": [],
        }

    # 合并 media_inventory 并去除 source_url
    inv_by_fname: Dict[str, Dict[str, Any]] = {}
    for item in (parsed or {}).get("media_inventory") or []:
        fname = str(item.get("filename") or "")
        if fname:
            inv_by_fname[fname] = {k: v for k, v in item.items() if k != "source_url"}
    for item in existing.get("media_inventory") or []:
        fname = str(item.get("filename") or "")
        if not fname:
            continue
        clean = {k: v for k, v in item.items() if k != "source_url"}
        if fname not in inv_by_fname:
            inv_by_fname[fname] = clean
        elif clean.get("custom"):
            inv_by_fname[fname] = {**inv_by_fname[fname], **clean}

    # 清理 0 字节残文件并扫描硬盘实际存在文件
    cleaned_zero = 0
    for fp in sorted(meta_dir.iterdir()):
        if not fp.is_file() or fp.name == "metadata.json" or fp.name.startswith("miximage_") or fp.name.endswith(".part"):
            continue
        if fp.stat().st_size <= 0:
            try:
                fp.unlink()
                cleaned_zero += 1
            except OSError:
                pass
            continue
        if fp.name not in inv_by_fname:
            mtype, reg = _infer_type_region_from_filename(fp.name)
            inv_by_fname[fp.name] = {
                "type": mtype,
                "ss_type": mtype,
                "region": reg,
                "format": fp.suffix.lstrip(".").lower(),
                "filename": fp.name,
                "downloaded": True,
                "custom": True,
            }

    regions_avail: List[str] = [normalize_region(r) for r in (merged.get("regions_available") or []) if r]
    fixed_files = 0
    final_inv: List[Dict[str, Any]] = []
    for fname, item in inv_by_fname.items():
        fp = meta_dir / fname
        if fp.exists() and fp.stat().st_size > 0:
            if not item.get("downloaded"):
                fixed_files += 1
            item["downloaded"] = True
            item["file_size"] = fp.stat().st_size
            w, h = _image_dimensions(fp)
            if w and h:
                item["width"] = w
                item["height"] = h
            reg = normalize_region(item.get("region"))
            if reg not in regions_avail:
                regions_avail.append(reg)
        else:
            item["downloaded"] = False
            item.pop("file_size", None)
        final_inv.append(item)

    merged["media_inventory"] = final_inv
    merged["regions_available"] = regions_avail
    atomic_write_json(meta_path, merged)

    downloaded_count = 0
    if download_missing and ss_service is not None and ss_service.is_configured():
        cfg = load_server_config(paths)
        downloaded_count = ss_service.download_missing_regions(
            platform_id,
            sid,
            cfg.get("fetch_regions") or [],
        )
        merged = read_json(meta_path, merged) or merged

    # 同步刷新 SQLite works 表对应条目
    db_updated = _sync_work_db_from_metadata(db, platform_id, sid, merged, work_key=work_key)

    return {
        "platform_id": platform_id,
        "ss_game_id": sid,
        "used_raw": bool(raw_path and jeu),
        "cleaned_zero_files": cleaned_zero,
        "fixed_file_records": fixed_files,
        "downloaded_count": downloaded_count,
        "db_updated": db_updated,
        "audit": audit_work_metadata(paths, platform_id, sid),
    }


def _sync_work_db_from_metadata(
    db: Any,
    platform_id: str,
    ss_game_id: str,
    meta: Dict[str, Any],
    *,
    work_key: Optional[str] = None,
) -> int:
    if db is None:
        return 0
    titles = meta.get("titles") or {}
    descs = meta.get("descriptions") or {}
    rel_dates = meta.get("release_dates") or {}
    year = None
    for reg in ("jp", "us", "eu", "wor"):
        val = str(rel_dates.get(reg) or "")
        if len(val) >= 4 and val[:4].isdigit():
            year = int(val[:4])
            break
    if year is None:
        for val in rel_dates.values():
            s = str(val or "")
            if len(s) >= 4 and s[:4].isdigit():
                year = int(s[:4])
                break

    title_zh = titles.get("zh") or titles.get("cn") or titles.get("tw") or ""
    title_en = titles.get("en") or titles.get("us") or titles.get("eu") or titles.get("wor") or ""
    title_jp = titles.get("jp") or ""
    desc = descs.get("zh") or descs.get("cn") or descs.get("en") or descs.get("jp") or ""
    genres = meta.get("genres") or []
    regions_avail = meta.get("regions_available") or []
    ss_rating = str(meta.get("rating") or "")

    with db._lock, db._connect() as conn:
        if work_key:
            rows = conn.execute(
                "SELECT work_key, rating_ss FROM works WHERE work_key = ?",
                (work_key,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT work_key, rating_ss FROM works WHERE platform_id = ? AND ss_game_id = ?",
                (platform_id, str(ss_game_id)),
            ).fetchall()
        updated = 0
        now = utc_now_iso()
        for row in rows:
            wk = row["work_key"]
            conn.execute(
                """
                UPDATE works
                SET title_zh = COALESCE(NULLIF(?, ''), title_zh),
                    title_en = COALESCE(NULLIF(?, ''), title_en),
                    title_jp = COALESCE(NULLIF(?, ''), title_jp),
                    synopsis = COALESCE(NULLIF(?, ''), synopsis),
                    developer = COALESCE(NULLIF(?, ''), developer),
                    publisher = COALESCE(NULLIF(?, ''), publisher),
                    year = COALESCE(?, year),
                    genres_json = ?,
                    rating_ss = COALESCE(NULLIF(?, ''), rating_ss),
                    regions_json = ?,
                    updated_at = ?
                WHERE work_key = ?
                """,
                (
                    title_zh,
                    title_en,
                    title_jp,
                    desc,
                    meta.get("developer") or "",
                    meta.get("publisher") or "",
                    year,
                    __import__("json").dumps(genres, ensure_ascii=False),
                    ss_rating,
                    __import__("json").dumps(regions_avail, ensure_ascii=False),
                    now,
                    wk,
                ),
            )
            updated += 1
        conn.commit()
    return updated
