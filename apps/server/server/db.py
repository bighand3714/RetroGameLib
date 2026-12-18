"""服务端 SQLite (WAL) 聚合索引数据库。"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional


SCHEMA_SQL = """
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS works (
    work_key        TEXT PRIMARY KEY,
    platform_id     TEXT NOT NULL,
    ss_game_id      TEXT DEFAULT '',
    gamefaqs_key    TEXT DEFAULT '',
    gamefaqs_id     TEXT DEFAULT '',
    title_zh        TEXT DEFAULT '',
    title_en        TEXT DEFAULT '',
    title_jp        TEXT DEFAULT '',
    sort_title      TEXT NOT NULL,
    pinyin_initial  TEXT DEFAULT '#',
    year            INTEGER,
    release_date    TEXT DEFAULT '',
    developer       TEXT DEFAULT '',
    publisher       TEXT DEFAULT '',
    genres_json     TEXT DEFAULT '[]',
    players         TEXT DEFAULT '',
    rating_ss       TEXT DEFAULT '',
    rating_gf       REAL,
    metascore       INTEGER,
    synopsis        TEXT DEFAULT '',
    default_region  TEXT DEFAULT 'wor',
    regions_json    TEXT DEFAULT '[]',
    media_summary_json TEXT DEFAULT '{}',
    bind_status     TEXT NOT NULL DEFAULT 'unbound',
    has_save        INTEGER NOT NULL DEFAULT 0,
    play_seconds    INTEGER NOT NULL DEFAULT 0,
    last_played_at  TEXT DEFAULT '',
    updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS releases (
    id                  TEXT PRIMARY KEY,
    work_key            TEXT NOT NULL REFERENCES works(work_key) ON DELETE CASCADE,
    platform_id         TEXT NOT NULL,
    rel_path            TEXT NOT NULL UNIQUE,
    file_name           TEXT NOT NULL,
    file_size           INTEGER NOT NULL DEFAULT 0,
    file_mtime          INTEGER NOT NULL DEFAULT 0,
    is_zip              INTEGER NOT NULL DEFAULT 0,
    inner_name          TEXT DEFAULT '',
    inner_size          INTEGER NOT NULL DEFAULT 0,
    crc32               TEXT DEFAULT '',
    sha1                TEXT DEFAULT '',
    quick_fp            TEXT DEFAULT '',
    region              TEXT DEFAULT 'wor',
    title_en            TEXT DEFAULT '',
    title_zh            TEXT DEFAULT '',
    edition_tags_json   TEXT DEFAULT '[]',
    companion_files_json TEXT DEFAULT '[]',
    match_source        TEXT DEFAULT '',
    match_confidence    REAL DEFAULT 0.0,
    scanned_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS saves_index (
    save_key        TEXT PRIMARY KEY,
    platform_id     TEXT NOT NULL,
    work_key        TEXT DEFAULT '',
    release_key     TEXT DEFAULT '',
    rom_rel_path    TEXT DEFAULT '',
    rom_crc32       TEXT DEFAULT '',
    version         INTEGER NOT NULL DEFAULT 1,
    last_device_id  TEXT DEFAULT '',
    play_seconds    INTEGER NOT NULL DEFAULT 0,
    last_played_at  TEXT DEFAULT '',
    updated_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_works_plat_sort ON works(platform_id, sort_title);
CREATE INDEX IF NOT EXISTS idx_works_ss ON works(platform_id, ss_game_id);
CREATE INDEX IF NOT EXISTS idx_releases_work ON releases(work_key);
CREATE INDEX IF NOT EXISTS idx_releases_crc ON releases(platform_id, crc32);
CREATE INDEX IF NOT EXISTS idx_saves_path ON saves_index(platform_id, rom_rel_path);
CREATE INDEX IF NOT EXISTS idx_saves_crc ON saves_index(platform_id, rom_crc32);
"""


class LibraryDB:
    """线程安全的 SQLite 索引封装（仅由服务端进程独占读写）。"""

    def __init__(self, db_path: Path):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=30.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        return conn

    def _init_schema(self) -> None:
        with self._lock:
            with self._connect() as conn:
                conn.executescript(SCHEMA_SQL)
                cols = {r["name"] for r in conn.execute("PRAGMA table_info(releases)").fetchall()}
                if "file_mtime" not in cols:
                    conn.execute("ALTER TABLE releases ADD COLUMN file_mtime INTEGER NOT NULL DEFAULT 0")
                if "inner_size" not in cols:
                    conn.execute("ALTER TABLE releases ADD COLUMN inner_size INTEGER NOT NULL DEFAULT 0")
                w_cols = {r["name"] for r in conn.execute("PRAGMA table_info(works)").fetchall()}
                if "release_date" not in w_cols:
                    conn.execute("ALTER TABLE works ADD COLUMN release_date TEXT DEFAULT ''")

    def get_platform_fingerprint_cache(self, platform_id: str) -> Dict[str, Dict[str, Any]]:
        """读取已有平台文件指纹缓存，用于扫描时跳过未变更文件的硬盘读取。"""
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT rel_path, file_size, file_mtime, is_zip, inner_name, inner_size, crc32, sha1, quick_fp "
                "FROM releases WHERE platform_id = ?",
                (platform_id,),
            ).fetchall()
        return {r["rel_path"]: dict(r) for r in rows}

    def replace_platform_catalog(
        self,
        platform_id: str,
        works: List[Dict[str, Any]],
        releases: List[Dict[str, Any]],
    ) -> None:
        """原子替换单个平台的 works 与 releases（扫描落库）。"""
        now = time.strftime("%Y-%m-%dT%H:%M:%S%z")
        with self._lock:
            with self._connect() as conn:
                # 保留已有云存档统计，扫描后回填
                save_rows = conn.execute(
                    "SELECT work_key, MAX(play_seconds) AS ps, MAX(last_played_at) AS lp "
                    "FROM saves_index WHERE platform_id = ? GROUP BY work_key",
                    (platform_id,),
                ).fetchall()
                save_map = {r["work_key"]: (int(r["ps"] or 0), r["lp"] or "") for r in save_rows}

                conn.execute("DELETE FROM releases WHERE platform_id = ?", (platform_id,))
                conn.execute("DELETE FROM works WHERE platform_id = ?", (platform_id,))

                for w in works:
                    wk = w["work_key"]
                    has_save = 1 if wk in save_map else int(w.get("has_save") or 0)
                    play_sec, last_played = save_map.get(wk, (int(w.get("play_seconds") or 0), w.get("last_played_at") or ""))
                    conn.execute(
                        """
                        INSERT INTO works (
                            work_key, platform_id, ss_game_id, gamefaqs_key, gamefaqs_id,
                            title_zh, title_en, title_jp, sort_title, pinyin_initial,
                            year, release_date, developer, publisher, genres_json, players,
                            rating_ss, rating_gf, metascore, synopsis,
                            default_region, regions_json, media_summary_json,
                            bind_status, has_save, play_seconds, last_played_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            wk,
                            platform_id,
                            str(w.get("ss_game_id") or ""),
                            str(w.get("gamefaqs_key") or ""),
                            str(w.get("gamefaqs_id") or ""),
                            str(w.get("title_zh") or ""),
                            str(w.get("title_en") or ""),
                            str(w.get("title_jp") or ""),
                            str(w.get("sort_title") or ""),
                            str(w.get("pinyin_initial") or "#"),
                            w.get("year"),
                            str(w.get("release_date") or ""),
                            str(w.get("developer") or ""),
                            str(w.get("publisher") or ""),
                            json.dumps(w.get("genres") or [], ensure_ascii=False),
                            str(w.get("players") or ""),
                            str(w.get("rating_ss") or ""),
                            w.get("rating_gf"),
                            w.get("metascore"),
                            str(w.get("synopsis") or ""),
                            str(w.get("default_region") or "wor"),
                            json.dumps(w.get("regions") or [], ensure_ascii=False),
                            json.dumps(w.get("media_summary") or {}, ensure_ascii=False),
                            str(w.get("bind_status") or "unbound"),
                            has_save,
                            play_sec,
                            last_played,
                            w.get("updated_at") or now,
                        ),
                    )

                for rel in releases:
                    conn.execute(
                        """
                        INSERT INTO releases (
                            id, work_key, platform_id, rel_path, file_name, file_size, file_mtime,
                            is_zip, inner_name, inner_size, crc32, sha1, quick_fp,
                            region, title_en, title_zh, edition_tags_json, companion_files_json,
                            match_source, match_confidence, scanned_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            rel["id"],
                            rel["work_key"],
                            platform_id,
                            rel["rel_path"],
                            rel["file_name"],
                            int(rel.get("file_size") or 0),
                            int(rel.get("file_mtime") or 0),
                            1 if rel.get("is_zip") else 0,
                            str(rel.get("inner_name") or ""),
                            int(rel.get("inner_size") or 0),
                            str(rel.get("crc32") or ""),
                            str(rel.get("sha1") or ""),
                            str(rel.get("quick_fp") or ""),
                            str(rel.get("region") or "wor"),
                            str(rel.get("title_en") or ""),
                            str(rel.get("title_zh") or ""),
                            json.dumps(rel.get("edition_tags") or [], ensure_ascii=False),
                            json.dumps(rel.get("companion_files") or [], ensure_ascii=False),
                            str(rel.get("match_source") or ""),
                            float(rel.get("match_confidence") or 0.0),
                            rel.get("scanned_at") or now,
                        ),
                    )

    def platform_counts(self) -> Dict[str, Dict[str, int]]:
        with self._lock, self._connect() as conn:
            w_rows = conn.execute(
                "SELECT platform_id, COUNT(*) AS cnt, SUM(has_save) AS saves "
                "FROM works GROUP BY platform_id"
            ).fetchall()
            r_rows = conn.execute(
                "SELECT platform_id, COUNT(*) AS cnt, COALESCE(SUM(file_size), 0) AS bytes "
                "FROM releases GROUP BY platform_id"
            ).fetchall()
        out: Dict[str, Dict[str, int]] = {}
        for r in w_rows:
            out.setdefault(r["platform_id"], {})
            out[r["platform_id"]]["work_count"] = int(r["cnt"])
            out[r["platform_id"]]["save_count"] = int(r["saves"] or 0)
        for r in r_rows:
            out.setdefault(r["platform_id"], {})
            out[r["platform_id"]]["release_count"] = int(r["cnt"])
            out[r["platform_id"]]["total_bytes"] = int(r["bytes"] or 0)
        return out

    def list_works(
        self,
        platform_id: str,
        *,
        q: str = "",
        letter: str = "",
        region: str = "",
        bind_status: str = "",
        has_save: Optional[bool] = None,
    ) -> List[Dict[str, Any]]:
        clauses = ["platform_id = ?"]
        params: List[Any] = [platform_id]
        if q:
            like = f"%{q.strip()}%"
            clauses.append("(title_zh LIKE ? OR title_en LIKE ? OR title_jp LIKE ? OR developer LIKE ?)")
            params.extend([like, like, like, like])
        if letter:
            clauses.append("pinyin_initial = ?")
            params.append(letter.strip().upper()[:1])
        if bind_status:
            clauses.append("bind_status = ?")
            params.append(bind_status.strip())
        if has_save is True:
            clauses.append("has_save = 1")
        elif has_save is False:
            clauses.append("has_save = 0")

        sql = (
            "SELECT * FROM works WHERE "
            + " AND ".join(clauses)
            + " ORDER BY sort_title COLLATE NOCASE ASC"
        )
        with self._lock, self._connect() as conn:
            w_rows = conn.execute(sql, params).fetchall()
            rel_rows = conn.execute(
                "SELECT * FROM releases WHERE platform_id = ? ORDER BY region, file_name",
                (platform_id,),
            ).fetchall()

        rels_by_work: Dict[str, List[Dict[str, Any]]] = {}
        for rr in rel_rows:
            d = self._row_to_release(rr)
            rels_by_work.setdefault(d["work_key"], []).append(d)

        results: List[Dict[str, Any]] = []
        reg_filter = region.strip().lower()
        for wr in w_rows:
            w = self._row_to_work(wr)
            w["releases"] = rels_by_work.get(w["work_key"], [])
            if reg_filter:
                if not any(r["region"] == reg_filter for r in w["releases"]):
                    continue
            results.append(w)
        return results

    def get_work(self, work_key: str) -> Optional[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            wr = conn.execute("SELECT * FROM works WHERE work_key = ?", (work_key,)).fetchone()
            if not wr:
                return None
            rel_rows = conn.execute(
                "SELECT * FROM releases WHERE work_key = ? ORDER BY region, file_name",
                (work_key,),
            ).fetchall()
            save_rows = conn.execute(
                "SELECT * FROM saves_index WHERE work_key = ? ORDER BY updated_at DESC",
                (work_key,),
            ).fetchall()
        w = self._row_to_work(wr)
        w["releases"] = [self._row_to_release(rr) for rr in rel_rows]
        w["saves"] = [dict(sr) for sr in save_rows]
        return w

    def get_release(self, release_id: str) -> Optional[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rr = conn.execute("SELECT * FROM releases WHERE id = ?", (release_id,)).fetchone()
        return self._row_to_release(rr) if rr else None

    def list_manifest_since(self, since: str = "") -> Dict[str, Any]:
        with self._lock, self._connect() as conn:
            if since:
                w_rows = conn.execute(
                    "SELECT * FROM works WHERE updated_at > ? ORDER BY platform_id, sort_title",
                    (since,),
                ).fetchall()
            else:
                w_rows = conn.execute(
                    "SELECT * FROM works ORDER BY platform_id, sort_title"
                ).fetchall()
            r_rows = conn.execute("SELECT * FROM releases ORDER BY platform_id, file_name").fetchall()
        rels_by_work: Dict[str, List[Dict[str, Any]]] = {}
        for rr in r_rows:
            d = self._row_to_release(rr)
            rels_by_work.setdefault(d["work_key"], []).append(d)
        works = []
        for wr in w_rows:
            w = self._row_to_work(wr)
            w["releases"] = rels_by_work.get(w["work_key"], [])
            works.append(w)
        return {
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "since": since,
            "work_count": len(works),
            "works": works,
        }

    def upsert_save_record(self, rec: Dict[str, Any]) -> None:
        now = time.strftime("%Y-%m-%dT%H:%M:%S%z")
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO saves_index (
                    save_key, platform_id, work_key, release_key,
                    rom_rel_path, rom_crc32, version, last_device_id,
                    play_seconds, last_played_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(save_key) DO UPDATE SET
                    work_key = excluded.work_key,
                    release_key = excluded.release_key,
                    rom_rel_path = excluded.rom_rel_path,
                    rom_crc32 = excluded.rom_crc32,
                    version = excluded.version,
                    last_device_id = excluded.last_device_id,
                    play_seconds = excluded.play_seconds,
                    last_played_at = excluded.last_played_at,
                    updated_at = excluded.updated_at
                """,
                (
                    rec["save_key"],
                    rec["platform_id"],
                    rec.get("work_key") or "",
                    rec.get("release_key") or "",
                    rec.get("rom_rel_path") or "",
                    rec.get("rom_crc32") or "",
                    int(rec.get("version") or 1),
                    rec.get("last_device_id") or "",
                    int(rec.get("play_seconds") or 0),
                    rec.get("last_played_at") or "",
                    rec.get("updated_at") or now,
                ),
            )
            if rec.get("work_key"):
                conn.execute(
                    "UPDATE works SET has_save = 1, play_seconds = MAX(play_seconds, ?), "
                    "last_played_at = MAX(last_played_at, ?) WHERE work_key = ?",
                    (int(rec.get("play_seconds") or 0), rec.get("last_played_at") or "", rec["work_key"]),
                )

    def find_save_by_path_or_crc(
        self,
        platform_id: str,
        rom_rel_path: str = "",
        rom_crc32: str = "",
    ) -> Optional[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            if rom_rel_path:
                row = conn.execute(
                    "SELECT * FROM saves_index WHERE platform_id = ? AND rom_rel_path = ? ORDER BY version DESC LIMIT 1",
                    (platform_id, rom_rel_path),
                ).fetchone()
                if row:
                    return dict(row)
            if rom_crc32:
                row = conn.execute(
                    "SELECT * FROM saves_index WHERE platform_id = ? AND LOWER(rom_crc32) = LOWER(?) ORDER BY version DESC LIMIT 1",
                    (platform_id, rom_crc32),
                ).fetchone()
                if row:
                    return dict(row)
        return None

    def get_save(self, save_key: str) -> Optional[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM saves_index WHERE save_key = ?", (save_key,)).fetchone()
        return dict(row) if row else None

    def list_save_records(self) -> List[Dict[str, Any]]:
        """返回全部旧全局存档记录（仅用于一次性迁移到账户作用域）。"""
        with self._lock, self._connect() as conn:
            rows = conn.execute("SELECT * FROM saves_index ORDER BY updated_at ASC, save_key ASC").fetchall()
        return [dict(row) for row in rows]

    def list_legacy_playtime(self) -> List[Dict[str, Any]]:
        """返回旧全局游玩时间统计（仅用于迁移给首个 owner）。"""
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT work_key, play_seconds, last_played_at FROM works WHERE play_seconds > 0 "
                "ORDER BY last_played_at ASC"
            ).fetchall()
        return [dict(row) for row in rows]

    def update_work_display(
        self,
        work_key: str,
        *,
        default_region: str,
        media_summary: Optional[Dict[str, Any]] = None,
    ) -> None:
        now = time.strftime("%Y-%m-%dT%H:%M:%S%z")
        with self._lock, self._connect() as conn:
            if media_summary is None:
                conn.execute(
                    "UPDATE works SET default_region = ?, updated_at = ? WHERE work_key = ?",
                    (default_region, now, work_key),
                )
            else:
                conn.execute(
                    "UPDATE works SET default_region = ?, media_summary_json = ?, updated_at = ? WHERE work_key = ?",
                    (default_region, json.dumps(media_summary, ensure_ascii=False), now, work_key),
                )

    def stats(self) -> Dict[str, int]:
        with self._lock, self._connect() as conn:
            w = conn.execute("SELECT COUNT(*) FROM works").fetchone()[0]
            r = conn.execute("SELECT COUNT(*) FROM releases").fetchone()[0]
            b = conn.execute("SELECT COUNT(*) FROM works WHERE bind_status = 'bound'").fetchone()[0]
            s = conn.execute("SELECT COUNT(*) FROM saves_index").fetchone()[0]
        return {"works": int(w), "releases": int(r), "bound_works": int(b), "saves": int(s)}

    @staticmethod
    def _row_to_work(row: sqlite3.Row) -> Dict[str, Any]:
        d = dict(row)
        d["genres"] = json.loads(d.pop("genres_json", "[]") or "[]")
        d["regions"] = json.loads(d.pop("regions_json", "[]") or "[]")
        d["media_summary"] = json.loads(d.pop("media_summary_json", "{}") or "{}")
        d["has_save"] = bool(d.get("has_save"))
        return d

    @staticmethod
    def _row_to_release(row: sqlite3.Row) -> Dict[str, Any]:
        d = dict(row)
        d["edition_tags"] = json.loads(d.pop("edition_tags_json", "[]") or "[]")
        d["companion_files"] = json.loads(d.pop("companion_files_json", "[]") or "[]")
        d["is_zip"] = bool(d.get("is_zip"))
        return d
