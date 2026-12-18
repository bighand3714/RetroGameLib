"""持久账户系统：账户、设备、会话、游玩记录与账户级存档索引。

该模块使用独立的 SQLite 数据库，不依赖可重建的馆藏索引库。
"""
from __future__ import annotations

import hashlib
import hmac
import os
import re
import secrets
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

ACCESS_TTL_SECONDS = 3600
REFRESH_TTL_SECONDS = 90 * 24 * 3600
PLAY_LEASE_SECONDS = 300
MIN_PLAY_SECONDS = 5
MAX_PLAY_SECONDS = 24 * 3600
HANDLE_RE = re.compile(r"^[\w.\-]{2,32}$", re.UNICODE)
ROLES = ("owner", "admin", "member")


def _now() -> int:
    return int(time.time())


def _iso(ts: Any) -> str:
    try:
        value = int(ts or 0)
    except (TypeError, ValueError):
        value = 0
    if value <= 0:
        return ""
    return time.strftime("%Y-%m-%dT%H:%M:%S%z", time.localtime(value))


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2 ** 14, r=8, p=1, dklen=32)
    return f"scrypt$16384$8$1${salt.hex()}${digest.hex()}"


def verify_password(password: str, encoded: str) -> bool:
    try:
        scheme, n_s, r_s, p_s, salt_hex, digest_hex = str(encoded or "").split("$", 5)
        if scheme != "scrypt":
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(digest_hex)
        actual = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=int(n_s),
            r=int(r_s),
            p=int(p_s),
            dklen=len(expected),
        )
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


class AccountError(Exception):
    """带 HTTP 语义的账户域错误。"""

    def __init__(
        self,
        message: str,
        status: int = 400,
        code: str = "",
        extra: Optional[Dict[str, Any]] = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status = int(status)
        self.code = code
        self.extra = dict(extra or {})


class AccountStore:
    """线程安全的服务端账户与用户数据存储。"""

    def __init__(self, db_path: Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._init_schema()
        self.purge_expired_sessions()

    # ------------------------------------------------------------------ 基础
    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=30.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA journal_mode = WAL;")
        return conn

    def _init_schema(self) -> None:
        with self._lock, self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS accounts (
                    id            TEXT PRIMARY KEY,
                    handle        TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    display_name  TEXT NOT NULL,
                    avatar        TEXT NOT NULL DEFAULT '',
                    password_hash TEXT NOT NULL,
                    role          TEXT NOT NULL DEFAULT 'member',
                    status        TEXT NOT NULL DEFAULT 'active',
                    created_at    INTEGER NOT NULL,
                    updated_at    INTEGER NOT NULL,
                    last_login_at INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS devices (
                    id             TEXT PRIMARY KEY,
                    name           TEXT NOT NULL DEFAULT '',
                    platform       TEXT NOT NULL DEFAULT '',
                    client_version TEXT NOT NULL DEFAULT '',
                    secret_hash    TEXT NOT NULL,
                    created_at     INTEGER NOT NULL,
                    last_seen_at   INTEGER NOT NULL,
                    revoked_at     INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS sessions (
                    id                 TEXT PRIMARY KEY,
                    account_id         TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                    device_id          TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
                    access_hash        TEXT NOT NULL UNIQUE,
                    refresh_hash       TEXT NOT NULL UNIQUE,
                    access_expires_at  INTEGER NOT NULL,
                    refresh_expires_at INTEGER NOT NULL,
                    created_at         INTEGER NOT NULL,
                    last_used_at       INTEGER NOT NULL,
                    revoked_at         INTEGER NOT NULL DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_sessions_account ON sessions(account_id, revoked_at);
                CREATE INDEX IF NOT EXISTS idx_sessions_device ON sessions(device_id, revoked_at);

                CREATE TABLE IF NOT EXISTS play_sessions (
                    id               TEXT PRIMARY KEY,
                    account_id       TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                    device_id        TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
                    client_play_id   TEXT NOT NULL,
                    game_uid         TEXT NOT NULL,
                    work_key         TEXT NOT NULL DEFAULT '',
                    release_key      TEXT NOT NULL DEFAULT '',
                    started_at       INTEGER NOT NULL,
                    ended_at         INTEGER NOT NULL DEFAULT 0,
                    active_seconds   INTEGER NOT NULL DEFAULT 0,
                    status           TEXT NOT NULL DEFAULT 'active',
                    source           TEXT NOT NULL DEFAULT 'online',
                    created_at       INTEGER NOT NULL,
                    updated_at       INTEGER NOT NULL,
                    lease_expires_at INTEGER NOT NULL DEFAULT 0,
                    UNIQUE(account_id, client_play_id)
                );
                CREATE INDEX IF NOT EXISTS idx_play_account_game ON play_sessions(account_id, game_uid, status);
                CREATE INDEX IF NOT EXISTS idx_play_account_time ON play_sessions(account_id, started_at DESC);

                CREATE TABLE IF NOT EXISTS account_game_stats (
                    account_id      TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                    game_uid        TEXT NOT NULL,
                    total_seconds   INTEGER NOT NULL DEFAULT 0,
                    last_played_at  INTEGER NOT NULL DEFAULT 0,
                    last_device_id  TEXT NOT NULL DEFAULT '',
                    updated_at      INTEGER NOT NULL,
                    PRIMARY KEY (account_id, game_uid)
                );

                CREATE TABLE IF NOT EXISTS save_records (
                    save_key        TEXT PRIMARY KEY,
                    account_id      TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                    platform_id     TEXT NOT NULL,
                    game_uid        TEXT NOT NULL DEFAULT '',
                    work_key        TEXT NOT NULL DEFAULT '',
                    release_key     TEXT NOT NULL DEFAULT '',
                    rom_rel_path    TEXT NOT NULL DEFAULT '',
                    rom_crc32       TEXT NOT NULL DEFAULT '',
                    version         INTEGER NOT NULL DEFAULT 1,
                    sha256          TEXT NOT NULL DEFAULT '',
                    size_bytes      INTEGER NOT NULL DEFAULT 0,
                    last_device_id  TEXT NOT NULL DEFAULT '',
                    updated_at      TEXT NOT NULL DEFAULT ''
                );
                CREATE INDEX IF NOT EXISTS idx_save_account_path
                    ON save_records(account_id, platform_id, rom_rel_path);
                CREATE INDEX IF NOT EXISTS idx_save_account_crc
                    ON save_records(account_id, platform_id, rom_crc32);
                CREATE INDEX IF NOT EXISTS idx_save_account_work
                    ON save_records(account_id, work_key);
                """
            )
            conn.execute("PRAGMA user_version = 1;")

    @staticmethod
    def _public_account(row: sqlite3.Row) -> Dict[str, Any]:
        d = dict(row)
        d.pop("password_hash", None)
        return d

    def _get_account_row(self, account_id: str) -> Optional[sqlite3.Row]:
        with self._lock, self._connect() as conn:
            return conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)).fetchone()

    # ------------------------------------------------------------------ 账户
    def account_count(self) -> int:
        with self._lock, self._connect() as conn:
            return int(conn.execute("SELECT COUNT(*) FROM accounts").fetchone()[0])

    def has_accounts(self) -> bool:
        return self.account_count() > 0

    def list_accounts(self) -> List[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM accounts ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, "
                "handle COLLATE NOCASE ASC"
            ).fetchall()
        return [self._public_account(r) for r in rows]

    def get_account(self, account_id: str) -> Optional[Dict[str, Any]]:
        row = self._get_account_row(account_id)
        return self._public_account(row) if row else None

    def get_account_by_handle(self, handle: str) -> Optional[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM accounts WHERE handle = ? COLLATE NOCASE", (handle.strip(),)).fetchone()
        return self._public_account(row) if row else None

    @staticmethod
    def _normalize_handle(handle: str) -> str:
        value = str(handle or "").strip()
        if not HANDLE_RE.fullmatch(value):
            raise AccountError("登录名须为 2-32 位字母、数字、中文、下划线、点或短横线", 400, "invalid_handle")
        return value

    @staticmethod
    def _validate_password(password: str) -> str:
        value = str(password or "")
        if len(value) < 6:
            raise AccountError("密码至少 6 位", 400, "weak_password")
        if len(value) > 200:
            raise AccountError("密码过长", 400, "password_too_long")
        return value

    @staticmethod
    def _validate_avatar(avatar: Any) -> str:
        value = str(avatar or "").strip()[:64]
        return value

    @staticmethod
    def _validate_role(role: str) -> str:
        value = str(role or "member").strip().lower()
        if value not in ROLES:
            raise AccountError("未知角色", 400, "invalid_role")
        return value

    def _check_last_owner(self, conn: sqlite3.Connection, account_id: str, *, new_role: Optional[str] = None, new_status: Optional[str] = None) -> None:
        row = conn.execute("SELECT role, status FROM accounts WHERE id = ?", (account_id,)).fetchone()
        if not row:
            return
        was_owner = row["role"] == "owner" and row["status"] == "active"
        will_owner = (new_role if new_role is not None else row["role"]) == "owner" and (
            new_status if new_status is not None else row["status"]
        ) == "active"
        if was_owner and not will_owner:
            cnt = conn.execute("SELECT COUNT(*) FROM accounts WHERE role = 'owner' AND status = 'active'").fetchone()[0]
            if int(cnt) <= 1:
                raise AccountError("至少需要保留一个可用的 owner 账户", 409, "last_owner")

    def create_owner(self, handle: str, password: str, display_name: str = "", avatar: str = "") -> Dict[str, Any]:
        value_handle = self._normalize_handle(handle)
        value_password = self._validate_password(password)
        now = _now()
        with self._lock, self._connect() as conn:
            if conn.execute("SELECT COUNT(*) FROM accounts").fetchone()[0] > 0:
                raise AccountError("所有者已经初始化", 409, "owner_exists")
            account_id = "acct_" + secrets.token_hex(8)
            conn.execute(
                "INSERT INTO accounts (id, handle, display_name, avatar, password_hash, role, status, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, 'owner', 'active', ?, ?)",
                (account_id, value_handle, str(display_name or handle).strip()[:64] or value_handle,
                 self._validate_avatar(avatar), hash_password(value_password), now, now),
            )
            row = conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)).fetchone()
        return self._public_account(row)

    def create_account(
        self,
        handle: str,
        password: str,
        display_name: str = "",
        avatar: str = "",
        role: str = "member",
    ) -> Dict[str, Any]:
        value_handle = self._normalize_handle(handle)
        value_password = self._validate_password(password)
        value_role = self._validate_role(role)
        now = _now()
        with self._lock, self._connect() as conn:
            exists = conn.execute("SELECT 1 FROM accounts WHERE handle = ? COLLATE NOCASE", (value_handle,)).fetchone()
            if exists:
                raise AccountError("登录名已存在", 409, "handle_exists")
            account_id = "acct_" + secrets.token_hex(8)
            try:
                conn.execute(
                    "INSERT INTO accounts (id, handle, display_name, avatar, password_hash, role, status, created_at, updated_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)",
                    (account_id, value_handle, str(display_name or handle).strip()[:64] or value_handle,
                     self._validate_avatar(avatar), hash_password(value_password), value_role, now, now),
                )
            except sqlite3.IntegrityError as exc:
                raise AccountError("登录名已存在", 409, "handle_exists") from exc
            row = conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)).fetchone()
        return self._public_account(row)

    def update_account(self, account_id: str, fields: Dict[str, Any]) -> Dict[str, Any]:
        allowed = {"display_name", "avatar", "role", "status"}
        updates: Dict[str, Any] = {}
        for key in allowed:
            if key not in fields:
                continue
            val = fields[key]
            if key == "role":
                val = self._validate_role(val)
            elif key == "status":
                val = str(val or "active").strip().lower()
                if val not in ("active", "disabled"):
                    raise AccountError("未知账户状态", 400, "invalid_status")
            elif key == "display_name":
                val = str(val or "").strip()[:64]
                if not val:
                    raise AccountError("显示名不能为空", 400, "invalid_display_name")
            else:
                val = self._validate_avatar(val)
            updates[key] = val
        if not updates:
            current = self.get_account(account_id)
            if not current:
                raise AccountError("账户不存在", 404, "account_not_found")
            return current
        now = _now()
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)).fetchone()
            if not row:
                raise AccountError("账户不存在", 404, "account_not_found")
            self._check_last_owner(conn, account_id, new_role=updates.get("role"), new_status=updates.get("status"))
            assignments = ", ".join(f"{k} = ?" for k in updates)
            params = list(updates.values()) + [now, account_id]
            conn.execute(f"UPDATE accounts SET {assignments}, updated_at = ? WHERE id = ?", params)
            if updates.get("status") == "disabled":
                conn.execute("UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at = 0", (now, account_id))
            row = conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)).fetchone()
        return self._public_account(row)

    def verify_credentials(self, handle: str, password: str) -> Dict[str, Any]:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM accounts WHERE handle = ? COLLATE NOCASE", (str(handle or "").strip(),)).fetchone()
        if not row or not verify_password(str(password or ""), row["password_hash"]):
            raise AccountError("账号或密码错误", 401, "invalid_credentials")
        if row["status"] != "active":
            raise AccountError("账户已被禁用", 403, "account_disabled")
        return self._public_account(row)

    def set_password(self, account_id: str, new_password: str, old_password: Optional[str] = None) -> None:
        value = self._validate_password(new_password)
        now = _now()
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)).fetchone()
            if not row:
                raise AccountError("账户不存在", 404, "account_not_found")
            if old_password is not None and not verify_password(old_password, row["password_hash"]):
                raise AccountError("原密码错误", 403, "invalid_old_password")
            conn.execute(
                "UPDATE accounts SET password_hash = ?, updated_at = ? WHERE id = ?",
                (hash_password(value), now, account_id),
            )
            # 修改密码后撤销除当前会话之外的旧会话更安全；由于调用方未必提供会话，统一保留登录态由路由决定。
        self.revoke_account_sessions(account_id)

    def revoke_account_sessions(self, account_id: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                "UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at = 0",
                (_now(), account_id),
            )

    def revoke_account_device_sessions(self, account_id: str, device_id: str) -> int:
        with self._lock, self._connect() as conn:
            cur = conn.execute(
                "UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND device_id = ? AND revoked_at = 0",
                (_now(), account_id, device_id),
            )
            return int(cur.rowcount or 0)

    # ------------------------------------------------------------------ 设备
    @staticmethod
    def _public_device(row: sqlite3.Row, *, accounts: Optional[List[str]] = None, include_secret: str = "") -> Dict[str, Any]:
        d = {
            "id": row["id"],
            "name": row["name"],
            "platform": row["platform"],
            "client_version": row["client_version"],
            "created_at": _iso(row["created_at"]),
            "last_seen_at": _iso(row["last_seen_at"]),
            "revoked_at": _iso(row["revoked_at"]),
            "revoked": bool(row["revoked_at"]),
        }
        if accounts is not None:
            d["accounts"] = accounts
        if include_secret:
            d["secret"] = include_secret
        return d

    def create_device(self, name: str = "", platform: str = "", client_version: str = "") -> Tuple[Dict[str, Any], str]:
        now = _now()
        device_id = "dev_" + secrets.token_hex(8)
        secret = "ds_" + secrets.token_urlsafe(32)
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO devices (id, name, platform, client_version, secret_hash, created_at, last_seen_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    device_id,
                    str(name or platform or "未命名设备").strip()[:64] or "未命名设备",
                    str(platform or "").strip()[:32],
                    str(client_version or "").strip()[:32],
                    _hash_token(secret),
                    now,
                    now,
                ),
            )
            row = conn.execute("SELECT * FROM devices WHERE id = ?", (device_id,)).fetchone()
        return self._public_device(row, include_secret=secret), secret

    def authenticate_device(self, device_id: str, device_secret: str) -> Tuple[Dict[str, Any], str]:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM devices WHERE id = ?", (str(device_id or "").strip(),)).fetchone()
        if not row or row["revoked_at"] or not hmac.compare_digest(
            _hash_token(str(device_secret or "")), str(row["secret_hash"] or "")
        ):
            raise AccountError("设备凭据无效，请重新登录设备", 401, "invalid_device")
        return self._public_device(row), ""

    def touch_device(self, device_id: str, *, name: str = "", platform: str = "", client_version: str = "") -> None:
        if not device_id:
            return
        now = _now()
        fields = ["last_seen_at = ?"]
        params: List[Any] = [now]
        if name:
            fields.append("name = ?")
            params.append(str(name).strip()[:64])
        if platform:
            fields.append("platform = ?")
            params.append(str(platform).strip()[:32])
        if client_version:
            fields.append("client_version = ?")
            params.append(str(client_version).strip()[:32])
        params.append(device_id)
        with self._lock, self._connect() as conn:
            conn.execute(f"UPDATE devices SET {', '.join(fields)} WHERE id = ?", params)

    def get_device(self, device_id: str) -> Optional[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM devices WHERE id = ?", (device_id,)).fetchone()
        return self._public_device(row) if row else None

    def list_devices(self, account_id: Optional[str] = None) -> List[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            if account_id:
                dev_rows = conn.execute(
                    "SELECT DISTINCT d.* FROM devices d JOIN sessions s ON s.device_id = d.id "
                    "WHERE s.account_id = ? ORDER BY d.last_seen_at DESC",
                    (account_id,),
                ).fetchall()
            else:
                dev_rows = conn.execute("SELECT * FROM devices ORDER BY last_seen_at DESC").fetchall()
            out: List[Dict[str, Any]] = []
            for row in dev_rows:
                if account_id:
                    acc_rows = conn.execute(
                        "SELECT DISTINCT a.handle FROM sessions s JOIN accounts a ON a.id = s.account_id "
                        "WHERE s.device_id = ? AND s.account_id = ? ORDER BY a.handle COLLATE NOCASE",
                        (row["id"], account_id),
                    ).fetchall()
                else:
                    acc_rows = conn.execute(
                        "SELECT DISTINCT a.handle FROM sessions s JOIN accounts a ON a.id = s.account_id "
                        "WHERE s.device_id = ? ORDER BY a.handle COLLATE NOCASE",
                        (row["id"],),
                    ).fetchall()
                handles = [r["handle"] for r in acc_rows]
                out.append(self._public_device(row, accounts=handles))
        return out

    def revoke_device(self, device_id: str) -> bool:
        now = _now()
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT 1 FROM devices WHERE id = ?", (device_id,)).fetchone()
            if not row:
                return False
            conn.execute("UPDATE devices SET revoked_at = ? WHERE id = ?", (now, device_id))
            conn.execute("UPDATE sessions SET revoked_at = ? WHERE device_id = ? AND revoked_at = 0", (now, device_id))
        return True

    def rename_device(self, device_id: str, name: str, *, account_id: Optional[str] = None) -> Dict[str, Any]:
        clean = str(name or "").strip()[:64]
        if not clean:
            raise AccountError("设备名称不能为空", 400, "invalid_device_name")
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM devices WHERE id = ?", (device_id,)).fetchone()
            if not row:
                raise AccountError("设备不存在", 404, "device_not_found")
            if account_id:
                linked = conn.execute(
                    "SELECT 1 FROM sessions WHERE account_id = ? AND device_id = ? AND revoked_at = 0 LIMIT 1",
                    (account_id, device_id),
                ).fetchone()
                if not linked:
                    raise AccountError("设备不存在", 404, "device_not_found")
            conn.execute("UPDATE devices SET name = ? WHERE id = ?", (clean, device_id))
            row = conn.execute("SELECT * FROM devices WHERE id = ?", (device_id,)).fetchone()
        return self._public_device(row)

    # ------------------------------------------------------------------ 会话
    def _new_session_tokens(self) -> Tuple[str, str, str, int, int]:
        now = _now()
        access = "rgl_at_" + secrets.token_urlsafe(32)
        refresh = "rgl_rt_" + secrets.token_urlsafe(48)
        return access, refresh, _hash_token(access), now + ACCESS_TTL_SECONDS, now + REFRESH_TTL_SECONDS

    def issue_session(self, account_id: str, device_id: str) -> Dict[str, Any]:
        now = _now()
        session_id = "sess_" + secrets.token_hex(12)
        access, refresh, access_hash, access_exp, refresh_exp = self._new_session_tokens()
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO sessions (id, account_id, device_id, access_hash, refresh_hash, access_expires_at, "
                "refresh_expires_at, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (session_id, account_id, device_id, access_hash, _hash_token(refresh), access_exp, refresh_exp, now, now),
            )
            conn.execute("UPDATE accounts SET last_login_at = ? WHERE id = ?", (now, account_id))
            conn.execute("UPDATE devices SET last_seen_at = ? WHERE id = ?", (now, device_id))
        return {
            "session_id": session_id,
            "access_token": access,
            "refresh_token": refresh,
            "token_type": "Bearer",
            "expires_in": ACCESS_TTL_SECONDS,
            "access_expires_at": _iso(access_exp),
            "refresh_expires_at": _iso(refresh_exp),
        }

    def login(
        self,
        handle: str,
        password: str,
        *,
        device_id: str = "",
        device_secret: str = "",
        device_name: str = "",
        platform: str = "",
        client_version: str = "",
    ) -> Dict[str, Any]:
        account = self.verify_credentials(handle, password)
        new_device = False
        secret = ""
        if device_id:
            try:
                device, _ = self.authenticate_device(device_id, device_secret)
            except AccountError:
                # 设备丢失或已被吊销时，禁止绕过设备凭据直接重新接管旧设备记录。
                raise
            # 设备名以设备注册或管理端重命名为准，登录时不用客户端缓存的名字覆盖。
            self.touch_device(device_id, platform=platform, client_version=client_version)
            device = self.get_device(device_id) or device
        else:
            device, secret = self.create_device(device_name, platform, client_version)
            new_device = True
        session = self.issue_session(account["id"], device["id"])
        device_payload = dict(device)
        if secret:
            device_payload["secret"] = secret
        return {
            "account": account,
            "device": device_payload,
            "new_device": new_device,
            **session,
        }

    def authenticate_access(self, token: str) -> Optional[Dict[str, Any]]:
        raw = str(token or "").strip()
        if not raw:
            return None
        now = _now()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT s.*, a.handle, a.display_name, a.avatar, a.role, a.status AS account_status, "
                "d.name AS device_name, d.platform AS device_platform, d.revoked_at AS device_revoked_at "
                "FROM sessions s JOIN accounts a ON a.id = s.account_id JOIN devices d ON d.id = s.device_id "
                "WHERE s.access_hash = ?",
                (_hash_token(raw),),
            ).fetchone()
            if not row:
                return None
            if row["revoked_at"] or row["account_status"] != "active" or row["device_revoked_at"]:
                return None
            if int(row["access_expires_at"] or 0) <= now:
                return None
            if now - int(row["last_used_at"] or 0) >= 60:
                conn.execute("UPDATE sessions SET last_used_at = ? WHERE id = ?", (now, row["id"]))
                conn.execute("UPDATE devices SET last_seen_at = ? WHERE id = ?", (now, row["device_id"]))
        account = {
            "id": row["account_id"],
            "handle": row["handle"],
            "display_name": row["display_name"],
            "avatar": row["avatar"],
            "role": row["role"],
            "status": row["account_status"],
        }
        return {
            "account": account,
            "device": {"id": row["device_id"], "name": row["device_name"], "platform": row["device_platform"]},
            "session": {"id": row["id"], "access_expires_at": _iso(row["access_expires_at"])},
        }

    def refresh_session(self, refresh_token: str) -> Dict[str, Any]:
        raw = str(refresh_token or "").strip()
        now = _now()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT s.*, a.status AS account_status, d.revoked_at AS device_revoked_at "
                "FROM sessions s JOIN accounts a ON a.id = s.account_id JOIN devices d ON d.id = s.device_id "
                "WHERE s.refresh_hash = ?",
                (_hash_token(raw),),
            ).fetchone()
            if (
                not row
                or row["revoked_at"]
                or row["account_status"] != "active"
                or row["device_revoked_at"]
                or int(row["refresh_expires_at"] or 0) <= now
            ):
                raise AccountError("登录已失效，请重新登录", 401, "session_expired")
            access = "rgl_at_" + secrets.token_urlsafe(32)
            access_exp = now + ACCESS_TTL_SECONDS
            refresh_exp = now + REFRESH_TTL_SECONDS
            conn.execute(
                "UPDATE sessions SET access_hash = ?, access_expires_at = ?, refresh_expires_at = ?, "
                "last_used_at = ?, revoked_at = 0 WHERE id = ?",
                (_hash_token(access), access_exp, refresh_exp, now, row["id"]),
            )
            conn.execute("UPDATE devices SET last_seen_at = ? WHERE id = ?", (now, row["device_id"]))
        return {
            "session_id": row["id"],
            "access_token": access,
            "refresh_token": raw,
            "token_type": "Bearer",
            "expires_in": ACCESS_TTL_SECONDS,
            "access_expires_at": _iso(access_exp),
            "refresh_expires_at": _iso(refresh_exp),
        }

    def revoke_session_by_refresh(self, refresh_token: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                "UPDATE sessions SET revoked_at = ? WHERE refresh_hash = ? AND revoked_at = 0",
                (_now(), _hash_token(str(refresh_token or "").strip())),
            )

    def revoke_session_by_token(self, access_token: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                "UPDATE sessions SET revoked_at = ? WHERE access_hash = ? AND revoked_at = 0",
                (_now(), _hash_token(str(access_token or "").strip())),
            )

    def revoke_session_id(self, session_id: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute("UPDATE sessions SET revoked_at = ? WHERE id = ?", (_now(), session_id))

    def list_sessions(self, account_id: str) -> List[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT s.id, s.device_id, s.created_at, s.last_used_at, s.revoked_at, d.name AS device_name, "
                "d.platform AS device_platform FROM sessions s JOIN devices d ON d.id = s.device_id "
                "WHERE s.account_id = ? ORDER BY s.last_used_at DESC",
                (account_id,),
            ).fetchall()
        return [
            {
                "id": r["id"],
                "device_id": r["device_id"],
                "device_name": r["device_name"] or r["device_platform"] or "未命名设备",
                "platform": r["device_platform"],
                "created_at": _iso(r["created_at"]),
                "last_used_at": _iso(r["last_used_at"]),
                "revoked": bool(r["revoked_at"]),
            }
            for r in rows
        ]

    def purge_expired_sessions(self) -> None:
        now = _now()
        try:
            with self._lock, self._connect() as conn:
                conn.execute(
                    "UPDATE sessions SET revoked_at = ? WHERE revoked_at = 0 AND refresh_expires_at <= ?",
                    (now, now),
                )
        except Exception:
            pass

    # ------------------------------------------------------------------ 游玩记录
    @staticmethod
    def _public_play(row: sqlite3.Row) -> Dict[str, Any]:
        return {
            "id": row["id"],
            "client_play_id": row["client_play_id"],
            "account_id": row["account_id"],
            "device_id": row["device_id"],
            "game_uid": row["game_uid"],
            "work_key": row["work_key"] or row["game_uid"],
            "release_key": row["release_key"],
            "started_at": _iso(row["started_at"]),
            "ended_at": _iso(row["ended_at"]),
            "active_seconds": int(row["active_seconds"] or 0),
            "status": row["status"],
            "source": row["source"],
            "lease_expires_at": _iso(row["lease_expires_at"]),
        }

    @staticmethod
    def _validate_client_play_id(client_play_id: str) -> str:
        value = str(client_play_id or "").strip()
        if not value or len(value) > 128:
            raise AccountError("client_play_id 不合法", 400, "invalid_client_play_id")
        return value

    def start_play(
        self,
        *,
        account_id: str,
        device_id: str,
        client_play_id: str,
        work_key: str,
        release_key: str = "",
        game_uid: str = "",
        source: str = "online",
        started_at: Optional[int] = None,
    ) -> Tuple[Dict[str, Any], bool]:
        cid = self._validate_client_play_id(client_play_id)
        gid = str(game_uid or work_key or "").strip()
        if not gid:
            raise AccountError("缺少游戏标识", 400, "missing_game")
        now = _now()
        start = int(started_at or now)
        with self._lock, self._connect() as conn:
            existing = conn.execute(
                "SELECT * FROM play_sessions WHERE account_id = ? AND client_play_id = ?",
                (account_id, cid),
            ).fetchone()
            if existing:
                if existing["status"] == "active":
                    conn.execute(
                        "UPDATE play_sessions SET lease_expires_at = ?, updated_at = ? WHERE id = ?",
                        (now + PLAY_LEASE_SECONDS, now, existing["id"]),
                    )
                    existing = conn.execute("SELECT * FROM play_sessions WHERE id = ?", (existing["id"],)).fetchone()
                return self._public_play(existing), False
            lease = conn.execute(
                "SELECT * FROM play_sessions WHERE account_id = ? AND game_uid = ? AND status = 'active' "
                "AND lease_expires_at > ? ORDER BY lease_expires_at DESC LIMIT 1",
                (account_id, gid, now),
            ).fetchone()
            if lease:
                raise AccountError(
                    "该账户正在另一台设备上运行此游戏，请先在原设备结束游戏",
                    409,
                    "play_lease_conflict",
                    {"holder": self._public_play(lease)},
                )
            play_id = "play_" + secrets.token_hex(12)
            conn.execute(
                "INSERT INTO play_sessions (id, account_id, device_id, client_play_id, game_uid, work_key, release_key, "
                "started_at, status, source, created_at, updated_at, lease_expires_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)",
                (
                    play_id,
                    account_id,
                    device_id,
                    cid,
                    gid,
                    str(work_key or gid),
                    str(release_key or ""),
                    start,
                    str(source or "online"),
                    now,
                    now,
                    now + PLAY_LEASE_SECONDS,
                ),
            )
            row = conn.execute("SELECT * FROM play_sessions WHERE id = ?", (play_id,)).fetchone()
        return self._public_play(row), True

    def heartbeat_play(self, account_id: str, device_id: str, client_play_id: str) -> Dict[str, Any]:
        cid = self._validate_client_play_id(client_play_id)
        now = _now()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM play_sessions WHERE account_id = ? AND client_play_id = ?",
                (account_id, cid),
            ).fetchone()
            if not row:
                raise AccountError("游玩会话不存在", 404, "play_not_found")
            if row["device_id"] != device_id:
                raise AccountError("游玩会话不属于当前设备", 409, "play_device_mismatch")
            if row["status"] == "active":
                conn.execute(
                    "UPDATE play_sessions SET lease_expires_at = ?, updated_at = ? WHERE id = ?",
                    (now + PLAY_LEASE_SECONDS, now, row["id"]),
                )
                row = conn.execute("SELECT * FROM play_sessions WHERE id = ?", (row["id"],)).fetchone()
        return self._public_play(row)

    @staticmethod
    def _effective_play_seconds(value: Any) -> int:
        try:
            seconds = int(float(value or 0))
        except (TypeError, ValueError):
            seconds = 0
        seconds = max(0, min(MAX_PLAY_SECONDS, seconds))
        return seconds if seconds >= MIN_PLAY_SECONDS else 0

    def _finish_play_in_conn(
        self,
        conn: sqlite3.Connection,
        *,
        account_id: str,
        device_id: str,
        client_play_id: str,
        ended_at: int,
        active_seconds: Any,
        work_key: str = "",
        release_key: str = "",
        game_uid: str = "",
        started_at: Optional[int] = None,
        source: str = "online",
        allow_create: bool = False,
    ) -> Tuple[Dict[str, Any], bool]:
        now = _now()
        cid = self._validate_client_play_id(client_play_id)
        seconds = self._effective_play_seconds(active_seconds)
        row = conn.execute(
            "SELECT * FROM play_sessions WHERE account_id = ? AND client_play_id = ?",
            (account_id, cid),
        ).fetchone()
        if row and row["status"] == "finished":
            return self._public_play(row), False
        if row and row["device_id"] != device_id:
            raise AccountError("游玩会话不属于当前设备", 409, "play_device_mismatch")
        if not row:
            if not allow_create:
                raise AccountError("游玩会话不存在", 404, "play_not_found")
            gid = str(game_uid or work_key or "").strip()
            if not gid:
                raise AccountError("缺少游戏标识", 400, "missing_game")
            play_id = "play_" + secrets.token_hex(12)
            conn.execute(
                "INSERT INTO play_sessions (id, account_id, device_id, client_play_id, game_uid, work_key, release_key, "
                "started_at, status, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)",
                (
                    play_id,
                    account_id,
                    device_id,
                    cid,
                    gid,
                    str(work_key or gid),
                    str(release_key or ""),
                    int(started_at or ended_at or now),
                    str(source or "online"),
                    now,
                    now,
                ),
            )
            row = conn.execute("SELECT * FROM play_sessions WHERE id = ?", (play_id,)).fetchone()
        # 只有在 active -> finished 时才累加，避免重试重复计时。
        ended = int(ended_at or now)
        started = int(row["started_at"] or now)
        if ended < started:
            ended = started
        conn.execute(
            "UPDATE play_sessions SET status = 'finished', ended_at = ?, active_seconds = ?, "
            "lease_expires_at = 0, updated_at = ?, source = ? WHERE id = ?",
            (ended, seconds, now, str(source or row["source"] or "online"), row["id"]),
        )
        if seconds > 0:
            conn.execute(
                "INSERT INTO account_game_stats (account_id, game_uid, total_seconds, last_played_at, "
                "last_device_id, updated_at) VALUES (?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(account_id, game_uid) DO UPDATE SET "
                "total_seconds = total_seconds + excluded.total_seconds, "
                "last_played_at = MAX(last_played_at, excluded.last_played_at), "
                "last_device_id = CASE WHEN excluded.last_played_at >= last_played_at "
                "THEN excluded.last_device_id ELSE last_device_id END, "
                "updated_at = excluded.updated_at",
                (account_id, row["game_uid"], seconds, ended, device_id, now),
            )
        row = conn.execute("SELECT * FROM play_sessions WHERE id = ?", (row["id"],)).fetchone()
        return self._public_play(row), True

    def finish_play(
        self,
        *,
        account_id: str,
        device_id: str,
        client_play_id: str,
        ended_at: Optional[int] = None,
        active_seconds: Any = 0,
    ) -> Tuple[Dict[str, Any], bool]:
        with self._lock, self._connect() as conn:
            return self._finish_play_in_conn(
                conn,
                account_id=account_id,
                device_id=device_id,
                client_play_id=client_play_id,
                ended_at=int(ended_at or _now()),
                active_seconds=active_seconds,
            )

    def sync_play(
        self,
        *,
        account_id: str,
        device_id: str,
        client_play_id: str,
        work_key: str,
        release_key: str = "",
        game_uid: str = "",
        started_at: Optional[int] = None,
        ended_at: Optional[int] = None,
        active_seconds: Any = 0,
        source: str = "offline",
    ) -> Tuple[Dict[str, Any], bool]:
        with self._lock, self._connect() as conn:
            return self._finish_play_in_conn(
                conn,
                account_id=account_id,
                device_id=device_id,
                client_play_id=client_play_id,
                ended_at=int(ended_at or _now()),
                active_seconds=active_seconds,
                work_key=work_key,
                release_key=release_key,
                game_uid=game_uid,
                started_at=started_at,
                source=source,
                allow_create=True,
            )

    def get_play_stats(self, account_id: str, work_keys: Optional[Iterable[str]] = None) -> List[Dict[str, Any]]:
        keys = [str(k) for k in (work_keys or []) if k]
        with self._lock, self._connect() as conn:
            if keys:
                placeholders = ",".join("?" for _ in keys)
                rows = conn.execute(
                    f"SELECT * FROM account_game_stats WHERE account_id = ? AND game_uid IN ({placeholders})",
                    [account_id, *keys],
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM account_game_stats WHERE account_id = ? ORDER BY last_played_at DESC",
                    (account_id,),
                ).fetchall()
        return [self._public_stat(r) for r in rows]

    @staticmethod
    def _public_stat(row: sqlite3.Row) -> Dict[str, Any]:
        return {
            "account_id": row["account_id"],
            "game_uid": row["game_uid"],
            "work_key": row["game_uid"],
            "play_seconds": int(row["total_seconds"] or 0),
            "last_played_at": _iso(row["last_played_at"]),
            "last_device_id": row["last_device_id"],
            "updated_at": _iso(row["updated_at"]),
        }

    def get_play_stats_map(self, account_id: str, work_keys: Iterable[str]) -> Dict[str, Dict[str, Any]]:
        return {row["game_uid"]: row for row in self.get_play_stats(account_id, work_keys)}

    def play_total(self, account_id: str) -> int:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT COALESCE(SUM(total_seconds), 0) FROM account_game_stats WHERE account_id = ?",
                (account_id,),
            ).fetchone()
        return int(row[0] or 0)

    def recent_plays(self, account_id: str, limit: int = 30) -> List[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM account_game_stats WHERE account_id = ? ORDER BY last_played_at DESC LIMIT ?",
                (account_id, max(1, min(int(limit or 30), 200))),
            ).fetchall()
        return [self._public_stat(r) for r in rows]

    # ------------------------------------------------------------------ 存档索引
    @staticmethod
    def _public_save(row: sqlite3.Row) -> Dict[str, Any]:
        d = dict(row)
        return d

    def find_save(
        self,
        account_id: str,
        platform_id: str,
        *,
        rom_rel_path: str = "",
        rom_crc32: str = "",
    ) -> Optional[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            if rom_rel_path:
                row = conn.execute(
                    "SELECT * FROM save_records WHERE account_id = ? AND platform_id = ? AND rom_rel_path = ? "
                    "ORDER BY version DESC LIMIT 1",
                    (account_id, platform_id, rom_rel_path),
                ).fetchone()
                if row:
                    return self._public_save(row)
            if rom_crc32:
                row = conn.execute(
                    "SELECT * FROM save_records WHERE account_id = ? AND platform_id = ? "
                    "AND LOWER(rom_crc32) = LOWER(?) ORDER BY version DESC LIMIT 1",
                    (account_id, platform_id, rom_crc32),
                ).fetchone()
                if row:
                    return self._public_save(row)
        return None

    def get_save(self, save_key: str) -> Optional[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM save_records WHERE save_key = ?", (save_key,)).fetchone()
        return self._public_save(row) if row else None

    def upsert_save(self, rec: Dict[str, Any]) -> None:
        if not rec.get("account_id"):
            raise AccountError("缺少账户归属", 400, "missing_account")
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO save_records (
                    save_key, account_id, platform_id, game_uid, work_key, release_key,
                    rom_rel_path, rom_crc32, version, sha256, size_bytes, last_device_id, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(save_key) DO UPDATE SET
                    platform_id = excluded.platform_id,
                    game_uid = excluded.game_uid,
                    work_key = excluded.work_key,
                    release_key = excluded.release_key,
                    rom_rel_path = excluded.rom_rel_path,
                    rom_crc32 = excluded.rom_crc32,
                    version = excluded.version,
                    sha256 = excluded.sha256,
                    size_bytes = excluded.size_bytes,
                    last_device_id = excluded.last_device_id,
                    updated_at = excluded.updated_at
                """,
                (
                    rec["save_key"],
                    rec["account_id"],
                    rec.get("platform_id") or "",
                    rec.get("game_uid") or rec.get("work_key") or "",
                    rec.get("work_key") or "",
                    rec.get("release_key") or "",
                    rec.get("rom_rel_path") or "",
                    rec.get("rom_crc32") or "",
                    int(rec.get("version") or 1),
                    rec.get("sha256") or "",
                    int(rec.get("size_bytes") or 0),
                    rec.get("last_device_id") or "",
                    rec.get("updated_at") or "",
                ),
            )

    def delete_save(self, save_key: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM save_records WHERE save_key = ?", (save_key,))

    def list_saves_for_work(self, account_id: str, work_key: str) -> List[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM save_records WHERE account_id = ? AND (work_key = ? OR game_uid = ?) "
                "ORDER BY updated_at DESC",
                (account_id, work_key, work_key),
            ).fetchall()
        return [self._public_save(r) for r in rows]

    def list_saves_by_work(self, account_id: str, work_keys: Iterable[str]) -> Dict[str, List[Dict[str, Any]]]:
        keys = [str(k) for k in work_keys if k]
        if not keys:
            return {}
        placeholders = ",".join("?" for _ in keys)
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                f"SELECT * FROM save_records WHERE account_id = ? AND work_key IN ({placeholders}) "
                "ORDER BY updated_at DESC",
                [account_id, *keys],
            ).fetchall()
        out: Dict[str, List[Dict[str, Any]]] = {}
        for row in rows:
            out.setdefault(row["work_key"], []).append(self._public_save(row))
        return out

    def list_save_records(self, account_id: str) -> List[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM save_records WHERE account_id = ? ORDER BY updated_at DESC", (account_id,)
            ).fetchall()
        return [self._public_save(r) for r in rows]

    def save_counts_by_platform(self, account_id: str) -> Dict[str, int]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT platform_id, COUNT(*) AS cnt FROM save_records WHERE account_id = ? GROUP BY platform_id",
                (account_id,),
            ).fetchall()
        return {r["platform_id"]: int(r["cnt"]) for r in rows}

    def import_legacy_playtime(self, account_id: str, records: Iterable[Dict[str, Any]]) -> int:
        now = _now()
        imported = 0
        with self._lock, self._connect() as conn:
            for rec in records:
                seconds = int(rec.get("play_seconds") or 0)
                work_key = str(rec.get("work_key") or rec.get("game_uid") or "").strip()
                if seconds <= 0 or not work_key:
                    continue
                last_played = int(rec.get("last_played_epoch") or 0)
                existing = conn.execute(
                    "SELECT 1 FROM account_game_stats WHERE account_id = ? AND game_uid = ?",
                    (account_id, work_key),
                ).fetchone()
                if existing:
                    continue
                conn.execute(
                    "INSERT INTO account_game_stats (account_id, game_uid, total_seconds, last_played_at, "
                    "last_device_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (account_id, work_key, seconds, last_played, "", now),
                )
                imported += 1
        return imported

    def migrate_legacy_save_records(self, account_id: str, records: Iterable[Dict[str, Any]]) -> int:
        """将旧 saves_index 记录复制为账户存档记录（文件复制由 SaveService 完成）。"""
        imported = 0
        for rec in records:
            if self.get_save(rec.get("save_key") or ""):
                continue
            self.upsert_save({**rec, "account_id": account_id})
            imported += 1
        return imported

    # ------------------------------------------------------------------ 兜底
    def delete_account(self, account_id: str) -> Dict[str, Any]:
        """仅删除账户记录与其会话；业务数据清理由路由/服务层负责。"""
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)).fetchone()
            if not row:
                raise AccountError("账户不存在", 404, "account_not_found")
            self._check_last_owner(conn, account_id, new_status="disabled")
            conn.execute("DELETE FROM accounts WHERE id = ?", (account_id,))
        return self._public_account(row)


def _cli() -> int:
    import argparse
    import getpass
    import json
    import sys

    from server.app import ServerContext
    from server.config import resolve_paths

    parser = argparse.ArgumentParser(description="RetroGameLib 服务端账户管理 CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p_owner = sub.add_parser("create-owner", help="初始化第一个 owner，并认领旧存档与游玩时间")
    p_owner.add_argument("--handle", required=True)
    p_owner.add_argument("--password", help="密码（省略时交互输入）")
    p_owner.add_argument("--display-name", default="")
    p_owner.add_argument("--avatar", default="")

    p_create = sub.add_parser("create-account", help="创建普通账户")
    p_create.add_argument("--handle", required=True)
    p_create.add_argument("--password", help="密码（省略时交互输入）")
    p_create.add_argument("--display-name", default="")
    p_create.add_argument("--role", default="member", choices=ROLES)
    p_create.add_argument("--avatar", default="")

    p_reset = sub.add_parser("reset-password", help="重置账户密码并撤销其所有会话")
    p_reset.add_argument("--handle", required=True)
    p_reset.add_argument("--password", help="新密码（省略时交互输入）")

    sub.add_parser("list-accounts", help="列出账户")
    sub.add_parser("list-devices", help="列出已登记设备")

    args = parser.parse_args()
    roms_root, data_root = resolve_paths()
    ctx = ServerContext(roms_root=roms_root, data_root=data_root)

    def _read_password(value: Optional[str]) -> str:
        if value:
            return value
        first = getpass.getpass("密码（至少 6 位）: ")
        second = getpass.getpass("确认密码: ")
        if first != second:
            raise SystemExit("两次输入的密码不一致")
        return first

    try:
        if args.command == "create-owner":
            if ctx.accounts.has_accounts():
                raise SystemExit("服务器已经初始化过账户；如需新增账户请使用 create-account")
            owner = ctx.bootstrap_owner(args.handle, _read_password(args.password), args.display_name, args.avatar)
            print(json.dumps({"ok": True, "account": owner, "legacy_claimed": owner.get("legacy_claimed")}, ensure_ascii=False, indent=2))
        elif args.command == "create-account":
            acc = ctx.accounts.create_account(
                args.handle, _read_password(args.password), args.display_name, args.avatar, args.role
            )
            print(json.dumps({"ok": True, "account": acc}, ensure_ascii=False, indent=2))
        elif args.command == "reset-password":
            acc = ctx.accounts.get_account_by_handle(args.handle)
            if not acc:
                raise SystemExit("账户不存在")
            ctx.accounts.set_password(acc["id"], _read_password(args.password))
            print(json.dumps({"ok": True, "account": acc["handle"]}, ensure_ascii=False, indent=2))
        elif args.command == "list-accounts":
            print(json.dumps(ctx.accounts.list_accounts(), ensure_ascii=False, indent=2))
        elif args.command == "list-devices":
            print(json.dumps(ctx.accounts.list_devices(), ensure_ascii=False, indent=2))
    except AccountError as exc:
        print(f"错误：{exc.message}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    # 以 server.accounts 正常模块名重新导入后执行，避免 __main__ 与 server.accounts
    # 两份模块副本导致异常类型不一致。
    from server.accounts import _cli as _module_cli

    raise SystemExit(_module_cli())
