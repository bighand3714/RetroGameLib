"""ES-DE Artbook 风格 miximage 代码组合与 WebP 磁盘缓存生成器。"""
from __future__ import annotations

import os
import tempfile
import threading
from pathlib import Path
from typing import Dict, List, Optional
from PIL import Image, ImageDraw, ImageFilter

from server.config import ServerPaths, media_region_candidates, normalize_region
from server.fsutil import read_json

MIXIMAGE_SIZE = (960, 720)
_GEN_LOCKS: Dict[str, threading.Lock] = {}
_GEN_LOCKS_GUARD = threading.Lock()


def _lock_for(key: str) -> threading.Lock:
    with _GEN_LOCKS_GUARD:
        if key not in _GEN_LOCKS:
            _GEN_LOCKS[key] = threading.Lock()
        return _GEN_LOCKS[key]


def _pick_media_file(gdir: Path, inventory: List[Dict], mtype: str, candidates: List[str]) -> Optional[Path]:
    by_reg: Dict[str, Path] = {}
    for item in inventory:
        if item.get("type") == mtype and item.get("filename"):
            p = gdir / str(item["filename"])
            if p.exists() and p.is_file() and p.stat().st_size > 0:
                by_reg.setdefault(normalize_region(item.get("region")), p)
    for r in candidates:
        if r in by_reg:
            return by_reg[r]
    if by_reg:
        return next(iter(by_reg.values()))
    for p in sorted(gdir.glob(f"{mtype}_*")):
        if p.is_file() and p.stat().st_size > 0 and not p.name.endswith(".part"):
            return p
    return None


def _fit_contain(img: Image.Image, max_w: int, max_h: int) -> Image.Image:
    w, h = img.size
    if w <= 0 or h <= 0:
        return img
    scale = min(max_w / w, max_h / h)
    nw = max(1, int(round(w * scale)))
    nh = max(1, int(round(h * scale)))
    return img.resize((nw, nh), Image.Resampling.LANCZOS)


def _paste_with_shadow(
    canvas: Image.Image,
    fg: Image.Image,
    pos_x: int,
    pos_y: int,
    *,
    shadow_offset: tuple[int, int] = (0, 14),
    blur_radius: int = 18,
    shadow_alpha: int = 155,
) -> None:
    fg_rgba = fg.convert("RGBA")
    alpha = fg_rgba.getchannel("A")
    shadow_mask = alpha.point(lambda a: int(a * (shadow_alpha / 255.0)))
    pad = blur_radius * 2
    sh_canvas = Image.new("RGBA", (fg_rgba.width + pad * 2, fg_rgba.height + pad * 2), (0, 0, 0, 0))
    black_block = Image.new("RGBA", fg_rgba.size, (0, 0, 0, 255))
    black_block.putalpha(shadow_mask)
    sh_canvas.paste(black_block, (pad, pad))
    sh_canvas = sh_canvas.filter(ImageFilter.GaussianBlur(blur_radius))

    canvas.alpha_composite(sh_canvas, (pos_x - pad + shadow_offset[0], pos_y - pad + shadow_offset[1]))
    canvas.alpha_composite(fg_rgba, (pos_x, pos_y))


def _round_corners(img: Image.Image, radius: int = 16) -> Image.Image:
    rgba = img.convert("RGBA")
    mask = Image.new("L", rgba.size, 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle([(0, 0), (rgba.width - 1, rgba.height - 1)], radius=radius, fill=255)
    rgba.putalpha(mask)
    return rgba


def ensure_miximage(
    paths: ServerPaths,
    platform_id: str,
    ss_game_id: str,
    region: str = "wor",
    *,
    force: bool = False,
) -> Optional[Path]:
    """懒生成并缓存 `miximage_{region}.webp`（960x720 透明背景 Artbook 合成图）。"""
    reg = normalize_region(region)
    gdir = paths.media_dir / platform_id / str(ss_game_id)
    if not gdir.exists():
        return None
    out_path = gdir / f"miximage_{reg}.webp"
    if out_path.exists() and out_path.stat().st_size > 0 and not force:
        return out_path

    lock = _lock_for(f"{platform_id}/{ss_game_id}/{reg}")
    with lock:
        if out_path.exists() and out_path.stat().st_size > 0 and not force:
            return out_path

        meta = read_json(gdir / "metadata.json", {}) or {}
        inv = meta.get("media_inventory") or []
        cands = media_region_candidates(reg)

        ss_path = _pick_media_file(gdir, inv, "screenshot", cands) or _pick_media_file(gdir, inv, "screenshottitle", cands)
        box_path = _pick_media_file(gdir, inv, "box3d", cands) or _pick_media_file(gdir, inv, "box2dfront", cands)
        support_path = _pick_media_file(gdir, inv, "support", cands)
        wheel_path = _pick_media_file(gdir, inv, "wheel", cands)

        if not any((ss_path, box_path, support_path, wheel_path)):
            return None

        canvas = Image.new("RGBA", MIXIMAGE_SIZE, (0, 0, 0, 0))

        # 1. 底层实机截图（偏右上居大）
        if ss_path:
            try:
                with Image.open(ss_path) as im:
                    shot = _fit_contain(im.convert("RGBA"), 680, 490)
                    shot = _round_corners(shot, 18)
                    # 细边框增强画册感（横向居中展示）
                    border_layer = Image.new("RGBA", (shot.width + 4, shot.height + 4), (255, 255, 255, 50))
                    border_layer = _round_corners(border_layer, 20)
                    border_layer.alpha_composite(shot, (2, 2))
                    sx = (MIXIMAGE_SIZE[0] - border_layer.width) // 2
                    sy = 128
                    _paste_with_shadow(canvas, border_layer, sx, sy, shadow_offset=(0, 16), blur_radius=20, shadow_alpha=150)
            except Exception:
                pass

        # 2. 左下盒装（3D 盒或 2D 封面）
        if box_path:
            try:
                with Image.open(box_path) as im:
                    box = _fit_contain(im.convert("RGBA"), 360, 440)
                    bx = 36
                    by = MIXIMAGE_SIZE[1] - box.height - 32
                    _paste_with_shadow(canvas, box, bx, by, shadow_offset=(8, 18), blur_radius=22, shadow_alpha=175)
            except Exception:
                pass

        # 3. 实体卡带 / 光盘（右下压角点缀，向内收拢保持左右视觉平衡）
        if support_path:
            try:
                with Image.open(support_path) as im:
                    sup = _fit_contain(im.convert("RGBA"), 235, 215)
                    cx = max(48, MIXIMAGE_SIZE[0] - sup.width - 84)
                    cy = MIXIMAGE_SIZE[1] - sup.height - 24
                    _paste_with_shadow(canvas, sup, cx, cy, shadow_offset=(4, 12), blur_radius=14, shadow_alpha=160)
            except Exception:
                pass

        # 4. 顶部居中/偏左透明标题 Logo (wheel)
        if wheel_path:
            try:
                with Image.open(wheel_path) as im:
                    wheel = _fit_contain(im.convert("RGBA"), 520, 155)
                    wx = 48
                    wy = 22
                    _paste_with_shadow(canvas, wheel, wx, wy, shadow_offset=(0, 8), blur_radius=12, shadow_alpha=140)
            except Exception:
                pass

        # 原子写入 WebP
        fd, tmp_name = tempfile.mkstemp(prefix=f".{out_path.name}.", suffix=".tmp.webp", dir=str(gdir))
        os.close(fd)
        try:
            canvas.save(tmp_name, format="WEBP", quality=88, method=4)
            os.replace(tmp_name, out_path)
        except BaseException:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise

        return out_path


def invalidate_miximages(
    paths: ServerPaths,
    platform_id: str,
    ss_game_id: str,
    region: str = "",
) -> int:
    """删除已缓存的 miximage_*.webp，便于媒体替换或区域补抓后重新合成。"""
    gdir = paths.media_dir / platform_id / str(ss_game_id)
    if not gdir.exists():
        return 0
    removed = 0
    reg = normalize_region(region) if region else ""
    targets = [gdir / f"miximage_{reg}.webp"] if reg else list(gdir.glob("miximage_*.webp"))
    for path in targets:
        if path.exists() and path.is_file():
            try:
                path.unlink()
                removed += 1
            except OSError:
                pass
    return removed


def rebuild_existing_miximages(
    paths: ServerPaths,
    *,
    platform_id: Optional[str] = None,
) -> Dict[str, int]:
    """按最新合成布局强制重建硬盘上现存的 miximage_*.webp 文件。"""
    base = (paths.media_dir / platform_id) if platform_id else paths.media_dir
    if not base.exists():
        return {"rebuilt": 0, "failed": 0}
    rebuilt = 0
    failed = 0
    for mix_path in sorted(base.rglob("miximage_*.webp")):
        try:
            rel = mix_path.relative_to(paths.media_dir)
            if len(rel.parts) != 3:
                continue
            pid, ss_id, fname = rel.parts
            reg = fname[len("miximage_"):-len(".webp")]
            if ensure_miximage(paths, pid, ss_id, reg, force=True):
                rebuilt += 1
            else:
                failed += 1
        except Exception:
            failed += 1
    return {"rebuilt": rebuilt, "failed": failed}
