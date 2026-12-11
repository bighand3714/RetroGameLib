"""安全文件路径校验、原子写盘与凭据脱敏工具。"""
from __future__ import annotations

import json
import os
import re
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional, Union

SECRET_PARAM_RE = re.compile(
    r"([?&](?:devid|devpassword|ssid|sspassword)=)([^&\s\"']+)",
    re.IGNORECASE,
)


def atomic_write_text(path: Union[str, Path], text: str, encoding: str = "utf-8") -> None:
    """原子写文本：先写同目录临时文件，fsync 后再 os.replace。"""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=str(target.parent))
    try:
        with os.fdopen(fd, "w", encoding=encoding, newline="\n") as fh:
            fh.write(text)
            fh.flush()
            try:
                os.fsync(fh.fileno())
            except OSError:
                pass
        try:
            os.replace(tmp_name, target)
        except OSError:
            with open(target, "w", encoding=encoding, newline="\n") as fh:
                fh.write(text)
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def atomic_write_json(path: Union[str, Path], data: Any, indent: int = 2) -> None:
    atomic_write_text(path, json.dumps(data, ensure_ascii=False, indent=indent))


def read_json(path: Union[str, Path], default: Any = None) -> Any:
    p = Path(path)
    if not p.exists():
        return default
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return default


def safe_child(base: Union[str, Path], rel: str) -> Optional[Path]:
    """校验 rel 解析后仍在 base 目录之内，防止路径穿越。"""
    try:
        base_path = Path(base).resolve()
        cleaned = str(rel or "").lstrip("/\\")
        if not cleaned:
            return None
        target = (base_path / cleaned).resolve()
    except (OSError, RuntimeError, ValueError):
        return None
    if target == base_path:
        return None
    if base_path not in target.parents:
        return None
    return target


def safe_segment(value: str, max_len: int = 80) -> str:
    """将任意标识清洗为跨平台安全目录/文件名片段。"""
    s = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", str(value or "")).strip(" .")
    if not s or s in (".", ".."):
        return "unnamed"
    if s.upper() in {"CON", "PRN", "AUX", "NUL"} | {f"COM{i}" for i in range(1, 10)} | {f"LPT{i}" for i in range(1, 10)}:
        s = f"{s}_item"
    return s[:max_len]


def redact_secrets(obj: Any) -> Any:
    if isinstance(obj, str):
        return SECRET_PARAM_RE.sub(r"\1***", obj)
    if isinstance(obj, list):
        return [redact_secrets(x) for x in obj]
    if isinstance(obj, dict):
        return {k: redact_secrets(v) for k, v in obj.items()}
    return obj


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()
