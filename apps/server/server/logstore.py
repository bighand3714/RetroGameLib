from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional


class LogStore:
    """简单的 JSONL 运行日志：带大小轮转，线程安全。"""

    def __init__(self, log_dir: Path, max_bytes: int = 5 * 1024 * 1024, keep: int = 3):
        self.dir = Path(log_dir)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.path = self.dir / "server.log"
        self.max_bytes = max_bytes
        self.keep = keep
        self._lock = threading.Lock()

    def _rotate(self) -> None:
        try:
            if not self.path.exists() or self.path.stat().st_size < self.max_bytes:
                return
            for i in range(self.keep - 1, 0, -1):
                src = self.dir / f"server.log.{i}"
                dst = self.dir / f"server.log.{i + 1}"
                if src.exists():
                    os.replace(src, dst)
            os.replace(self.path, self.dir / "server.log.1")
        except Exception:
            pass

    def log(self, level: str, source: str, message: str, **fields: Any) -> None:
        entry: Dict[str, Any] = {
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "epoch": time.time(),
            "level": level,
            "source": source,
            "message": message,
        }
        if fields:
            entry["fields"] = fields
        line = json.dumps(entry, ensure_ascii=False)
        with self._lock:
            self._rotate()
            try:
                with open(self.path, "a", encoding="utf-8") as f:
                    f.write(line + "\n")
            except Exception:
                pass

    def read(self, limit: int = 200, level: Optional[str] = None) -> List[Dict[str, Any]]:
        if not self.path.exists():
            return []
        try:
            lines = self.path.read_text(encoding="utf-8", errors="replace").splitlines()
        except Exception:
            return []
        out: List[Dict[str, Any]] = []
        for line in lines[-max(1, limit * 4):]:
            try:
                e = json.loads(line)
            except Exception:
                continue
            if level and e.get("level") != level:
                continue
            out.append(e)
        return out[-limit:]

    def clear(self) -> None:
        with self._lock:
            try:
                self.path.write_text("", encoding="utf-8")
            except Exception:
                pass
