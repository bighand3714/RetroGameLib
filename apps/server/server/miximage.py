"""ES-DE Artbook 风格 miximage 代码组合与 WebP 磁盘缓存生成器。"""
from __future__ import annotations

import copy
import io
import os
import tempfile
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from PIL import Image, ImageChops, ImageDraw, ImageFilter

from server.config import (
    ServerPaths,
    load_server_config,
    media_region_candidates,
    normalize_region,
    save_server_config,
)
from server.fsutil import read_json

MIXIMAGE_SIZE = (960, 720)
MIXIMAGE_LAYER_ORDER = ("screenshot", "box", "support", "wheel")
SERVER_BEZELS_DIR = Path(__file__).resolve().parent / "bezels"
VALID_ANCHORS = (
    "top-left", "top-center", "top-right",
    "middle-left", "center", "middle-right",
    "bottom-left", "bottom-center", "bottom-right",
)
VALID_CROP_MODES = ("off", "smart", "all")
ASPECT_RATIOS: Dict[str, Optional[float]] = {
    "auto": None,
    "4:3": 4.0 / 3.0,
    "8:7": 8.0 / 7.0,
    "3:2": 3.0 / 2.0,
    "10:9": 10.0 / 9.0,
    "16:9": 16.0 / 9.0,
    "3:4": 3.0 / 4.0,
    "1:1": 1.0,
}
BUILTIN_BEZEL_LABELS: Dict[str, str] = {
    "gb": "Game Boy (ScreenScraper 实机遮罩)",
    "gbc": "Game Boy Color (ScreenScraper 实机遮罩)",
    "gba": "Game Boy Advance (ScreenScraper 实机遮罩)",
    "gamegear": "Game Gear (ScreenScraper 实机遮罩)",
    "wonderswancolor": "WonderSwan Color (ScreenScraper 实机遮罩)",
    "ngpc": "Neo-Geo Pocket Color (ScreenScraper 实机遮罩)",
    "crt": "CRT 显像管扫描线框 (RetroArch)",
}

AUTO_BEZEL_BY_PLATFORM: Dict[str, str] = {
    "gb": "gb",
    "gbc": "gbc",
    "gba": "gba",
    "gamegear": "gamegear",
    "wonderswan": "wonderswancolor",
    "wonderswancolor": "wonderswancolor",
    "ngp": "ngpc",
    "ngpc": "ngpc",
}

DEFAULT_MIXIMAGE_LAYOUT: Dict[str, Any] = {
    "canvas_width": 960,
    "canvas_height": 720,
    "layers": {
        "screenshot": {
            "visible": True,
            "z": 1,
            "anchor": "top-center",
            "x": 0,
            "y": 128,
            "max_w": 680,
            "max_h": 490,
            "radius": 18,
            "border_width": 2,
            "border_alpha": 50,
            "border_color": "#ffffff",
            "mask_preset": "none",
            "mask_scale": 100,
            "crop_mode": "smart",
            "crop_threshold": 16,
            "aspect_mode": "auto",
            "shadow_x": 0,
            "shadow_y": 16,
            "shadow_blur": 20,
            "shadow_alpha": 150,
        },
        "box": {
            "visible": True,
            "z": 2,
            "anchor": "bottom-left",
            "x": 36,
            "y": 32,
            "max_w": 360,
            "max_h": 440,
            "radius": 0,
            "border_width": 0,
            "border_alpha": 0,
            "border_color": "#ffffff",
            "mask_scale": 100,
            "shadow_x": 8,
            "shadow_y": 18,
            "shadow_blur": 22,
            "shadow_alpha": 175,
        },
        "support": {
            "visible": True,
            "z": 3,
            "anchor": "bottom-right",
            "x": 84,
            "y": 24,
            "max_w": 235,
            "max_h": 215,
            "radius": 0,
            "border_width": 0,
            "border_alpha": 0,
            "border_color": "#ffffff",
            "mask_scale": 100,
            "shadow_x": 4,
            "shadow_y": 12,
            "shadow_blur": 14,
            "shadow_alpha": 160,
        },
        "wheel": {
            "visible": True,
            "z": 4,
            "anchor": "top-left",
            "x": 48,
            "y": 22,
            "max_w": 520,
            "max_h": 155,
            "radius": 0,
            "border_width": 0,
            "border_alpha": 0,
            "border_color": "#ffffff",
            "mask_scale": 100,
            "shadow_x": 0,
            "shadow_y": 8,
            "shadow_blur": 12,
            "shadow_alpha": 140,
        },
    },
}

MIXIMAGE_PROFILE_ORDER = (
    "console_4_3",
    "wide_box_landscape",
    "handheld_gb_gbc",
    "handheld_3_2_16_9",
    "vertical_tate_dual",
    "minimal_missing",
)

MIXIMAGE_PROFILES_META: Dict[str, Dict[str, str]] = {
    "console_4_3": {
        "name": "1. 主机横屏通用",
        "desc": "FC / SFC / N64 / MD / PCE / PS1 / PS2 / GC / Wii / SS / DC / Xbox / MSX 等标准横屏与竖/方盒装",
    },
    "wide_box_landscape": {
        "name": "2. 横扁大盒装",
        "desc": "盒装宽高比 ≥ 1.25（如 GBA 日版横盒、N64 欧/美横盒、SFC 美版横盒）自动加宽左下盒区",
    },
    "handheld_gb_gbc": {
        "name": "3. 复古方屏掌机（含 GB/GBC 遮罩）",
        "desc": "GB / GBC / GG / NGPC / PKM 等近方形掌机屏，自动叠加对应掌机边框遮罩",
    },
    "handheld_3_2_16_9": {
        "name": "4. 宽屏掌机与现代（含 GBA 遮罩）",
        "desc": "GBA / PSP / PSV / Switch / Steam / PC88 等宽屏游戏，GBA 自动叠加掌机边框遮罩",
    },
    "vertical_tate_dual": {
        "name": "5. 竖屏街机 / 双屏掌机",
        "desc": "Arcade/FBNeo 竖屏（如 1942 街机版）、NDS/3DS 双屏竖排、WSC 竖屏，截图右移避开左侧盒装",
    },
    "minimal_missing": {
        "name": "6. 缺盒 / 缺载体简洁兜底",
        "desc": "EasyRPG / PICO-8 / Steam 或缺失盒装的条目，突出放大截图与顶部居中 Logo",
    },
}

_BEZEL_WINDOW_CACHE: Dict[str, Tuple[int, int, int, int]] = {}
_GEN_LOCKS: Dict[str, threading.Lock] = {}
_GEN_LOCKS_GUARD = threading.Lock()


def _build_default_profiles() -> Dict[str, Dict[str, Any]]:
    p1 = copy.deepcopy(DEFAULT_MIXIMAGE_LAYOUT)

    p2 = copy.deepcopy(DEFAULT_MIXIMAGE_LAYOUT)
    p2["layers"]["screenshot"].update({"x": 46, "y": 116, "max_w": 635, "max_h": 455})
    p2["layers"]["box"].update({"x": 28, "y": 28, "max_w": 430, "max_h": 325})
    p2["layers"]["support"].update({"x": 54, "y": 24, "max_w": 220, "max_h": 195})
    p2["layers"]["wheel"].update({"x": 40, "y": 18, "max_w": 500, "max_h": 140})

    p3 = copy.deepcopy(DEFAULT_MIXIMAGE_LAYOUT)
    p3["layers"]["screenshot"].update({
        "x": 38, "y": 116, "max_w": 620, "max_h": 500,
        "radius": 12, "mask_preset": "auto", "mask_scale": 100,
    })
    p3["layers"]["box"].update({"x": 34, "y": 30, "max_w": 330, "max_h": 400})
    p3["layers"]["support"].update({"x": 68, "y": 28, "max_w": 205, "max_h": 195})
    p3["layers"]["wheel"].update({"x": 42, "y": 20, "max_w": 500, "max_h": 140})

    p4 = copy.deepcopy(DEFAULT_MIXIMAGE_LAYOUT)
    p4["layers"]["screenshot"].update({
        "x": 28, "y": 122, "max_w": 690, "max_h": 465,
        "radius": 14, "mask_preset": "auto", "mask_scale": 100,
    })
    p4["layers"]["box"].update({"x": 32, "y": 30, "max_w": 340, "max_h": 415})
    p4["layers"]["support"].update({"x": 68, "y": 24, "max_w": 225, "max_h": 200})
    p4["layers"]["wheel"].update({"x": 42, "y": 20, "max_w": 520, "max_h": 145})

    p5 = copy.deepcopy(DEFAULT_MIXIMAGE_LAYOUT)
    p5["layers"]["screenshot"].update({
        "anchor": "middle-right", "x": 86, "y": 30, "max_w": 450, "max_h": 540,
    })
    p5["layers"]["box"].update({"anchor": "bottom-left", "x": 52, "y": 34, "max_w": 335, "max_h": 430})
    p5["layers"]["support"].update({"anchor": "bottom-center", "x": -18, "y": 28, "max_w": 195, "max_h": 185})
    p5["layers"]["wheel"].update({"anchor": "top-left", "x": 44, "y": 22, "max_w": 460, "max_h": 145})

    p6 = copy.deepcopy(DEFAULT_MIXIMAGE_LAYOUT)
    p6["layers"]["screenshot"].update({"x": 0, "y": 134, "max_w": 750, "max_h": 520})
    p6["layers"]["box"].update({"x": 44, "y": 32, "max_w": 340, "max_h": 420})
    p6["layers"]["support"].update({"x": 72, "y": 26, "max_w": 220, "max_h": 200})
    p6["layers"]["wheel"].update({"anchor": "top-center", "x": 0, "y": 18, "max_w": 560, "max_h": 150})

    return {
        "console_4_3": p1,
        "wide_box_landscape": p2,
        "handheld_gb_gbc": p3,
        "handheld_3_2_16_9": p4,
        "vertical_tate_dual": p5,
        "minimal_missing": p6,
    }


DEFAULT_MIXIMAGE_PROFILES: Dict[str, Dict[str, Any]] = _build_default_profiles()


def _clamp_int(val: Any, default: int, lo: int, hi: int) -> int:
    try:
        num = int(round(float(val)))
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, num))


def _norm_hex_color(val: Any, default: str = "#ffffff") -> str:
    s = str(val or "").strip()
    if len(s) == 7 and s.startswith("#"):
        try:
            int(s[1:], 16)
            return s.lower()
        except ValueError:
            pass
    return default


def _hex_to_rgb(hex_str: str) -> Tuple[int, int, int]:
    c = _norm_hex_color(hex_str, "#ffffff")
    return int(c[1:3], 16), int(c[3:5], 16), int(c[5:7], 16)


def normalize_miximage_layout(raw: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """规范化 miximage 布局配置，确保所有字段完整且在安全范围内。"""
    base = copy.deepcopy(DEFAULT_MIXIMAGE_LAYOUT)
    if not isinstance(raw, dict):
        return base

    cw = _clamp_int(raw.get("canvas_width"), 960, 480, 1920)
    ch = _clamp_int(raw.get("canvas_height"), 720, 360, 1440)
    base["canvas_width"] = cw
    base["canvas_height"] = ch

    raw_layers = raw.get("layers") if isinstance(raw.get("layers"), dict) else {}
    for layer_name, d_cfg in base["layers"].items():
        u = raw_layers.get(layer_name)
        if not isinstance(u, dict):
            continue
        if "visible" in u:
            d_cfg["visible"] = bool(u["visible"])
        d_cfg["z"] = _clamp_int(u.get("z"), d_cfg["z"], 1, 20)
        anc = str(u.get("anchor") or d_cfg["anchor"]).strip().lower()
        if anc in VALID_ANCHORS:
            d_cfg["anchor"] = anc
        d_cfg["x"] = _clamp_int(u.get("x"), d_cfg["x"], -cw, cw)
        d_cfg["y"] = _clamp_int(u.get("y"), d_cfg["y"], -ch, ch)
        d_cfg["max_w"] = _clamp_int(u.get("max_w"), d_cfg["max_w"], 24, cw)
        d_cfg["max_h"] = _clamp_int(u.get("max_h"), d_cfg["max_h"], 24, ch)
        d_cfg["radius"] = _clamp_int(u.get("radius"), d_cfg["radius"], 0, 120)
        d_cfg["border_width"] = _clamp_int(u.get("border_width"), d_cfg["border_width"], 0, 32)
        d_cfg["border_alpha"] = _clamp_int(u.get("border_alpha"), d_cfg["border_alpha"], 0, 255)
        d_cfg["border_color"] = _norm_hex_color(u.get("border_color"), d_cfg["border_color"])
        d_cfg["mask_scale"] = _clamp_int(u.get("mask_scale"), d_cfg.get("mask_scale", 100), 60, 160)
        d_cfg["shadow_x"] = _clamp_int(u.get("shadow_x"), d_cfg["shadow_x"], -64, 64)
        d_cfg["shadow_y"] = _clamp_int(u.get("shadow_y"), d_cfg["shadow_y"], -64, 64)
        d_cfg["shadow_blur"] = _clamp_int(u.get("shadow_blur"), d_cfg["shadow_blur"], 0, 48)
        d_cfg["shadow_alpha"] = _clamp_int(u.get("shadow_alpha"), d_cfg["shadow_alpha"], 0, 255)

        if layer_name == "screenshot":
            cm = str(u.get("crop_mode") or d_cfg["crop_mode"]).strip().lower()
            if cm in VALID_CROP_MODES:
                d_cfg["crop_mode"] = cm
            d_cfg["crop_threshold"] = _clamp_int(u.get("crop_threshold"), d_cfg["crop_threshold"], 0, 64)
            am = str(u.get("aspect_mode") or d_cfg["aspect_mode"]).strip().lower()
            if am in ASPECT_RATIOS:
                d_cfg["aspect_mode"] = am
            mp = str(u.get("mask_preset") or d_cfg["mask_preset"]).strip()
            if mp:
                d_cfg["mask_preset"] = mp
    return base


def normalize_miximage_profiles_cfg(raw: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """规范化多场景分流规则、分平台专属布局与分平台截图比例配置。"""
    out_profiles = copy.deepcopy(DEFAULT_MIXIMAGE_PROFILES)
    enabled = False
    platform_aspects: Dict[str, str] = {}
    platform_layouts: Dict[str, Dict[str, Any]] = {}
    if isinstance(raw, dict):
        enabled = bool(raw.get("enabled", False))
        raw_p = raw.get("profiles") if isinstance(raw.get("profiles"), dict) else {}
        for pkey in MIXIMAGE_PROFILE_ORDER:
            if isinstance(raw_p.get(pkey), dict):
                out_profiles[pkey] = normalize_miximage_layout(raw_p[pkey])
        raw_pa = raw.get("platform_aspects") if isinstance(raw.get("platform_aspects"), dict) else {}
        for pid, am in raw_pa.items():
            am_clean = str(am or "").strip().lower()
            if pid and am_clean in ASPECT_RATIOS and am_clean != "auto":
                platform_aspects[str(pid).strip().lower()] = am_clean
        raw_pl = raw.get("platform_layouts") if isinstance(raw.get("platform_layouts"), dict) else {}
        for pid, lay in raw_pl.items():
            pid_clean = str(pid or "").strip().lower()
            if pid_clean and isinstance(lay, dict):
                platform_layouts[pid_clean] = normalize_miximage_layout(lay)
    return {
        "enabled": enabled,
        "profiles": out_profiles,
        "platform_aspects": platform_aspects,
        "platform_layouts": platform_layouts,
    }


def get_miximage_layout(paths: ServerPaths) -> Dict[str, Any]:
    cfg = load_server_config(paths)
    return normalize_miximage_layout(cfg.get("miximage_layout"))


def get_miximage_profiles_cfg(paths: ServerPaths) -> Dict[str, Any]:
    cfg = load_server_config(paths)
    return normalize_miximage_profiles_cfg(cfg.get("miximage_profiles"))


def save_miximage_layout(
    paths: ServerPaths,
    raw_layout: Optional[Dict[str, Any]],
    *,
    reset: bool = False,
    profiles_cfg: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    if reset:
        patch: Dict[str, Any] = {"miximage_layout": None}
        if profiles_cfg is not None:
            patch["miximage_profiles"] = None
        save_server_config(paths, patch)
        return copy.deepcopy(DEFAULT_MIXIMAGE_LAYOUT)
    norm = normalize_miximage_layout(raw_layout)
    patch = {"miximage_layout": norm}
    if profiles_cfg is not None:
        patch["miximage_profiles"] = normalize_miximage_profiles_cfg(profiles_cfg)
    save_server_config(paths, patch)
    return norm


def compute_anchored_pos(
    canvas_w: int,
    canvas_h: int,
    item_w: int,
    item_h: int,
    anchor: str,
    x: int,
    y: int,
) -> Tuple[int, int]:
    """根据九宫格锚点与偏移量计算左上角像素坐标。"""
    anc = anchor if anchor in VALID_ANCHORS else "top-left"
    v_part, h_part = ("middle", "center") if anc == "center" else tuple(anc.split("-", 1))

    if h_part == "left":
        px = x
    elif h_part == "center":
        px = (canvas_w - item_w) // 2 + x
    else:  # right
        px = canvas_w - item_w - x

    if v_part == "top":
        py = y
    elif v_part == "middle":
        py = (canvas_h - item_h) // 2 + y
    else:  # bottom
        py = canvas_h - item_h - y
    return int(px), int(py)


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


def _fit_with_aspect(img: Image.Image, max_w: int, max_h: int, aspect_mode: str = "auto") -> Image.Image:
    """按目标宽高比（如 4:3 / 8:7）或原图比例缩放到 (max_w, max_h) 内。"""
    target_ar = ASPECT_RATIOS.get(str(aspect_mode or "auto").lower())
    if not target_ar or target_ar <= 0:
        return _fit_contain(img, max_w, max_h)
    if max_w / max(1, max_h) > target_ar:
        nh = max(1, max_h)
        nw = max(1, int(round(nh * target_ar)))
    else:
        nw = max(1, max_w)
        nh = max(1, int(round(nw / target_ar)))
    return img.resize((nw, nh), Image.Resampling.LANCZOS)


def crop_screenshot_black_bars(
    img: Image.Image,
    *,
    mode: str = "smart",
    threshold: int = 16,
) -> Tuple[Image.Image, Dict[str, Any]]:
    """智能裁去黑边，同时保护「4:3 屏幕内嵌 16:9 宽银幕黑边」。"""
    m = str(mode or "smart").lower()
    w, h = img.size
    if m == "off" or w < 16 or h < 16:
        return img, {"cropped": False, "preserved_letterbox": False, "box": (0, 0, w, h)}

    r, g, b = img.convert("RGB").split()
    val = ImageChops.lighter(ImageChops.lighter(r, g), b)
    thr = max(0, min(64, int(threshold)))
    binary = val.point(lambda p: 1 if p > thr else 0).tobytes()

    row_limit = int(w * 0.015)
    y0 = 0
    while y0 < h:
        row = binary[y0 * w:(y0 + 1) * w]
        if sum(row) > row_limit:
            break
        y0 += 1
    y1 = h - 1
    while y1 >= y0:
        row = binary[y1 * w:(y1 + 1) * w]
        if sum(row) > row_limit:
            break
        y1 -= 1

    if (y1 - y0 + 1) < h * 0.20:
        return img, {"cropped": False, "preserved_letterbox": False, "box": (0, 0, w, h)}

    active_h = y1 - y0 + 1
    col_limit = int(active_h * 0.015)
    x0 = 0
    while x0 < w:
        s = sum(binary[y * w + x0] for y in range(y0, y1 + 1))
        if s > col_limit:
            break
        x0 += 1
    x1 = w - 1
    while x1 >= x0:
        s = sum(binary[y * w + x1] for y in range(y0, y1 + 1))
        if s > col_limit:
            break
        x1 -= 1

    if (x1 - x0 + 1) < w * 0.20:
        return img, {"cropped": False, "preserved_letterbox": False, "box": (0, 0, w, h)}

    preserved_letterbox = False
    if m == "smart":
        orig_ar = w / max(1, h)
        top_frac = y0 / h
        bot_frac = (h - 1 - y1) / h
        left_frac = x0 / w
        right_frac = (w - 1 - x1) / w
        inner_ar = (x1 - x0 + 1) / max(1, y1 - y0 + 1)
        if (
            1.18 <= orig_ar <= 1.48
            and left_frac <= 0.04
            and right_frac <= 0.04
            and top_frac >= 0.06
            and bot_frac >= 0.06
            and abs(top_frac - bot_frac) <= 0.06
            and inner_ar >= 1.60
        ):
            y0, y1 = 0, h - 1
            preserved_letterbox = True
            col_limit_full = int(h * 0.015)
            x0 = 0
            while x0 < w and sum(binary[y * w + x0] for y in range(h)) <= col_limit_full:
                x0 += 1
            x1 = w - 1
            while x1 >= x0 and sum(binary[y * w + x1] for y in range(h)) <= col_limit_full:
                x1 -= 1

    if x0 <= 0 and y0 <= 0 and x1 >= w - 1 and y1 >= h - 1:
        return img, {"cropped": False, "preserved_letterbox": preserved_letterbox, "box": (0, 0, w, h)}

    cropped_im = img.crop((x0, y0, x1 + 1, y1 + 1))
    return cropped_im, {
        "cropped": True,
        "preserved_letterbox": preserved_letterbox,
        "box": (x0, y0, x1 + 1, y1 + 1),
    }


def _custom_bezels_dir(paths: Optional[ServerPaths]) -> Optional[Path]:
    if paths is None:
        return None
    return paths.server_dir / "bezels"


def resolve_bezel_path(
    preset: str,
    *,
    platform_id: str = "",
    paths: Optional[ServerPaths] = None,
) -> Optional[Path]:
    p = str(preset or "none").strip()
    if p == "none" or not p:
        return None
    if p == "auto":
        pid = str(platform_id or "").strip().lower()
        p = AUTO_BEZEL_BY_PLATFORM.get(pid, "none")
        if p == "none":
            return None
    if p in BUILTIN_BEZEL_LABELS:
        fp = SERVER_BEZELS_DIR / f"{p}.png"
        return fp if fp.exists() else None
    if p.startswith("custom:"):
        fname = Path(p[len("custom:"):]).name
        cdir = _custom_bezels_dir(paths)
        if cdir:
            fp = cdir / fname
            if fp.exists() and fp.is_file():
                return fp
    return None


def detect_bezel_window(bezel_img: Image.Image, cache_key: str = "") -> Tuple[int, int, int, int]:
    """从中心向外探测遮罩图片透明开窗区域 (wx, wy, ww, wh)。"""
    if cache_key and cache_key in _BEZEL_WINDOW_CACHE:
        return _BEZEL_WINDOW_CACHE[cache_key]
    bw, bh = bezel_img.size
    alpha = bezel_img.convert("RGBA").getchannel("A")
    px = alpha.load()
    cx, cy = bw // 2, bh // 2
    thr = 190
    if px[cx, cy] < thr:
        wx0 = cx
        while wx0 > 0 and px[wx0 - 1, cy] < thr:
            wx0 -= 1
        wx1 = cx
        while wx1 < bw - 1 and px[wx1 + 1, cy] < thr:
            wx1 += 1
        wy0 = cy
        while wy0 > 0 and px[cx, wy0 - 1] < thr:
            wy0 -= 1
        wy1 = cy
        while wy1 < bh - 1 and px[cx, wy1 + 1] < thr:
            wy1 += 1
        res = (wx0, wy0, max(1, wx1 - wx0 + 1), max(1, wy1 - wy0 + 1))
    else:
        res = (int(bw * 0.10), int(bh * 0.10), max(1, int(bw * 0.80)), max(1, int(bh * 0.80)))
    if cache_key:
        _BEZEL_WINDOW_CACHE[cache_key] = res
    return res


def list_available_bezels(paths: Optional[ServerPaths] = None) -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    for key, label in BUILTIN_BEZEL_LABELS.items():
        fp = SERVER_BEZELS_DIR / f"{key}.png"
        if fp.exists():
            with Image.open(fp) as im:
                wx, wy, ww, wh = detect_bezel_window(im, cache_key=f"builtin:{key}")
                bw, bh = im.size
            items.append({
                "id": key,
                "label": label,
                "builtin": True,
                "url": f"/api/v2/miximages/bezel/{key}",
                "size": [bw, bh],
                "window": [wx, wy, ww, wh],
            })
    cdir = _custom_bezels_dir(paths)
    if cdir and cdir.exists():
        for fp in sorted(cdir.glob("*.png")):
            try:
                with Image.open(fp) as im:
                    wx, wy, ww, wh = detect_bezel_window(im, cache_key=f"custom:{fp.name}:{fp.stat().st_mtime_ns}")
                    bw, bh = im.size
                items.append({
                    "id": f"custom:{fp.name}",
                    "label": f"自定义: {fp.stem}",
                    "builtin": False,
                    "url": f"/api/v2/miximages/bezel/custom:{fp.name}",
                    "size": [bw, bh],
                    "window": [wx, wy, ww, wh],
                })
            except Exception:
                continue
    return items


def classify_game_profile(
    platform_id: str,
    images: Dict[str, Optional[Image.Image]],
) -> Dict[str, Any]:
    """根据平台特性与实际媒体尺寸，把游戏归入 6 种合并规则之一。"""
    pid = str(platform_id or "").strip().lower()
    ss_im = images.get("screenshot")
    box_im = images.get("box")
    sup_im = images.get("support")

    ss_ar = round(ss_im.width / max(1, ss_im.height), 3) if ss_im else None
    box_ar = round(box_im.width / max(1, box_im.height), 3) if box_im else None

    if ss_ar is not None and ss_ar < 0.88:
        profile = "vertical_tate_dual"
        reason = f"竖屏/双屏截图 (宽高比 {ss_ar})"
    elif pid in ("nds", "n3ds"):
        profile = "vertical_tate_dual"
        reason = f"双屏掌机平台 ({pid})"
    elif box_im is None or (sup_im is None and pid in ("easyrpg", "pico8", "steam", "windows", "windows9x", "dos")):
        profile = "minimal_missing"
        reason = "缺失盒装或载体，启用居中简化规则"
    elif box_ar is not None and box_ar >= 1.25:
        profile = "wide_box_landscape"
        reason = f"横扁大盒装 (盒宽高比 {box_ar})"
    elif pid in ("gb", "gbc", "gamegear", "ngp", "ngpc", "pokemini", "gameandwatch"):
        profile = "handheld_gb_gbc"
        reason = f"复古方屏掌机 ({pid})"
    elif pid in ("gba", "psp", "psvita", "switch", "wonderswan", "wonderswancolor"):
        profile = "handheld_3_2_16_9"
        reason = f"宽屏掌机/现代掌机 ({pid})"
    else:
        profile = "console_4_3"
        reason = "标准主机横屏与常规盒装"

    return {
        "profile_id": profile,
        "profile_name": MIXIMAGE_PROFILES_META[profile]["name"],
        "reason": reason,
        "ss_ar": ss_ar,
        "box_ar": box_ar,
    }


def resolve_effective_layout_for_game(
    paths: ServerPaths,
    platform_id: str,
    images: Dict[str, Optional[Image.Image]],
    *,
    explicit_layout: Optional[Dict[str, Any]] = None,
) -> Tuple[Dict[str, Any], Optional[Dict[str, Any]]]:
    """解析最终用于渲染的布局配置及命中场景信息。"""
    pid_lower = str(platform_id or "").strip().lower()
    p_cfg = get_miximage_profiles_cfg(paths)
    matched = classify_game_profile(platform_id, images)
    plat_layouts = p_cfg.get("platform_layouts") or {}
    has_plat_layout = pid_lower in plat_layouts
    matched["has_platform_layout"] = has_plat_layout
    if explicit_layout is not None:
        eff = normalize_miximage_layout(explicit_layout)
    elif has_plat_layout:
        eff = normalize_miximage_layout(plat_layouts[pid_lower])
    elif p_cfg.get("enabled"):
        pid_prof = matched["profile_id"]
        eff = normalize_miximage_layout(p_cfg["profiles"].get(pid_prof))
    else:
        eff = get_miximage_layout(paths)

    # 若平台存在截图比例覆写且当前截图层未手动锁定其它比例，则应用平台比例
    plat_am = p_cfg.get("platform_aspects", {}).get(pid_lower)
    if plat_am and eff["layers"]["screenshot"].get("aspect_mode", "auto") == "auto" and explicit_layout is None:
        eff["layers"]["screenshot"]["aspect_mode"] = plat_am
    return eff, matched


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
    if shadow_alpha > 0:
        alpha = fg_rgba.getchannel("A")
        shadow_mask = alpha.point(lambda a: int(a * (shadow_alpha / 255.0)))
        pad = max(1, blur_radius * 2)
        sh_canvas = Image.new("RGBA", (fg_rgba.width + pad * 2, fg_rgba.height + pad * 2), (0, 0, 0, 0))
        black_block = Image.new("RGBA", fg_rgba.size, (0, 0, 0, 255))
        black_block.putalpha(shadow_mask)
        sh_canvas.paste(black_block, (pad, pad))
        if blur_radius > 0:
            sh_canvas = sh_canvas.filter(ImageFilter.GaussianBlur(blur_radius))
        # 当阴影深浅调高时适当增强模糊后浓淡，确保深阴影质感明显
        if shadow_alpha > 160:
            gain = 1.0 + (shadow_alpha - 160) / 115.0
            sh_a = sh_canvas.getchannel("A").point(lambda a: min(255, int(a * gain)))
            sh_canvas.putalpha(sh_a)
        canvas.alpha_composite(sh_canvas, (pos_x - pad + shadow_offset[0], pos_y - pad + shadow_offset[1]))

    canvas.alpha_composite(fg_rgba, (pos_x, pos_y))


def _round_corners(img: Image.Image, radius: int = 16) -> Image.Image:
    rgba = img.convert("RGBA")
    if radius <= 0:
        return rgba
    mask = Image.new("L", rgba.size, 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle([(0, 0), (rgba.width - 1, rgba.height - 1)], radius=radius, fill=255)
    orig_alpha = rgba.getchannel("A")
    merged = ImageChops.darker(orig_alpha, mask)
    rgba.putalpha(merged)
    return rgba


def resolve_miximage_sources(
    gdir: Path,
    region: str = "wor",
    layer_regions: Optional[Dict[str, str]] = None,
) -> Dict[str, Optional[Path]]:
    """根据元数据清单、整体区域与每层区域覆盖解析 4 个图层。"""
    reg = normalize_region(region)
    meta = read_json(gdir / "metadata.json", {}) or {}
    inv = meta.get("media_inventory") or []
    overrides = layer_regions or {}

    def _cands(layer: str) -> List[str]:
        override = normalize_region(overrides.get(layer) or "")
        return media_region_candidates(override) if override else media_region_candidates(reg)

    shot_cands = _cands("screenshot")
    box_cands = _cands("box")
    support_cands = _cands("support")
    wheel_cands = _cands("wheel")
    return {
        "screenshot": _pick_media_file(gdir, inv, "screenshot", shot_cands) or _pick_media_file(gdir, inv, "screenshottitle", shot_cands),
        "box": _pick_media_file(gdir, inv, "box3d", box_cands) or _pick_media_file(gdir, inv, "box2dfront", box_cands),
        "support": _pick_media_file(gdir, inv, "support", support_cands),
        "wheel": _pick_media_file(gdir, inv, "wheel", wheel_cands),
    }


def _apply_screenshot_frame(
    shot_src: Image.Image,
    cfg: Dict[str, Any],
    *,
    platform_id: str = "",
    paths: Optional[ServerPaths] = None,
) -> Image.Image:
    """对截图应用智能去黑边、目标宽高比、边框遮罩/默认边框及圆角。"""
    cropped, _ = crop_screenshot_black_bars(
        shot_src,
        mode=str(cfg.get("crop_mode") or "smart"),
        threshold=int(cfg.get("crop_threshold") or 16),
    )

    m_scale = max(0.60, min(1.60, float(cfg.get("mask_scale") or 100) / 100.0))
    eff_max_w = max(24, int(round(int(cfg["max_w"]) * m_scale)))
    eff_max_h = max(24, int(round(int(cfg["max_h"]) * m_scale)))
    rad = int(cfg.get("radius") or 0)
    aspect_mode = str(cfg.get("aspect_mode") or "auto")

    bezel_path = resolve_bezel_path(str(cfg.get("mask_preset") or "none"), platform_id=platform_id, paths=paths)
    if bezel_path is not None:
        with Image.open(bezel_path) as b_im_raw:
            b_im = b_im_raw.convert("RGBA")
        wx, wy, ww, wh = detect_bezel_window(b_im, cache_key=str(bezel_path))
        bezel_scaled = _fit_contain(b_im, eff_max_w, eff_max_h)
        sx_ratio = bezel_scaled.width / max(1, b_im.width)
        sy_ratio = bezel_scaled.height / max(1, b_im.height)
        twx = int(round(wx * sx_ratio))
        twy = int(round(wy * sy_ratio))
        tww = max(1, int(round(ww * sx_ratio)))
        twh = max(1, int(round(wh * sy_ratio)))

        # 先在镂空视窗背面填充深色屏幕底，再按目标比例将截图适配进去
        framed = Image.new("RGBA", bezel_scaled.size, (0, 0, 0, 0))
        screen_bg = Image.new("RGBA", (tww + 4, twh + 4), (10, 12, 14, 255))
        framed.alpha_composite(screen_bg, (max(0, twx - 2), max(0, twy - 2)))

        inner_shot = _fit_with_aspect(cropped.convert("RGBA"), tww, twh, aspect_mode=aspect_mode)
        ix = twx + (tww - inner_shot.width) // 2
        iy = twy + (twh - inner_shot.height) // 2
        framed.alpha_composite(inner_shot, (ix, iy))
        framed.alpha_composite(bezel_scaled, (0, 0))
        if rad > 0:
            framed = _round_corners(framed, rad)
        return framed

    # 默认边框遮罩（可调粗细、大小缩放、边缘弧度、颜色与透明度）
    item = _fit_with_aspect(cropped.convert("RGBA"), eff_max_w, eff_max_h, aspect_mode=aspect_mode)
    if rad > 0:
        item = _round_corners(item, rad)
    bw = int(cfg.get("border_width") or 0)
    ba = int(cfg.get("border_alpha") or 0)
    if bw > 0 and ba > 0:
        br, bg, bb = _hex_to_rgb(str(cfg.get("border_color") or "#ffffff"))
        border_layer = Image.new("RGBA", (item.width + bw * 2, item.height + bw * 2), (br, bg, bb, ba))
        if rad > 0:
            border_layer = _round_corners(border_layer, rad + bw)
        border_layer.alpha_composite(item, (bw, bw))
        item = border_layer
    return item


def render_miximage_from_images(
    images: Dict[str, Optional[Image.Image]],
    layout: Optional[Dict[str, Any]] = None,
    *,
    platform_id: str = "",
    paths: Optional[ServerPaths] = None,
) -> Optional[Image.Image]:
    """根据给定图层图片与布局配置渲染透明背景 Artbook miximage。"""
    if not any(images.get(k) is not None for k in MIXIMAGE_LAYER_ORDER):
        return None
    norm = normalize_miximage_layout(layout)
    cw, ch = int(norm["canvas_width"]), int(norm["canvas_height"])
    canvas = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))

    layers_cfg = norm["layers"]
    ordered = sorted(
        MIXIMAGE_LAYER_ORDER,
        key=lambda k: (int(layers_cfg[k]["z"]), MIXIMAGE_LAYER_ORDER.index(k)),
    )

    for key in ordered:
        cfg = layers_cfg[key]
        if not cfg.get("visible", True):
            continue
        src = images.get(key)
        if src is None:
            continue
        try:
            if key == "screenshot":
                item = _apply_screenshot_frame(src, cfg, platform_id=platform_id, paths=paths)
            else:
                m_scale = max(0.60, min(1.60, float(cfg.get("mask_scale") or 100) / 100.0))
                item = _fit_contain(
                    src.convert("RGBA"),
                    max(24, int(round(int(cfg["max_w"]) * m_scale))),
                    max(24, int(round(int(cfg["max_h"]) * m_scale))),
                )
                rad = int(cfg.get("radius") or 0)
                if rad > 0:
                    item = _round_corners(item, rad)
                bw = int(cfg.get("border_width") or 0)
                ba = int(cfg.get("border_alpha") or 0)
                if bw > 0 and ba > 0:
                    br, bg, bb = _hex_to_rgb(str(cfg.get("border_color") or "#ffffff"))
                    border_layer = Image.new("RGBA", (item.width + bw * 2, item.height + bw * 2), (br, bg, bb, ba))
                    if rad > 0:
                        border_layer = _round_corners(border_layer, rad + bw)
                    border_layer.alpha_composite(item, (bw, bw))
                    item = border_layer
            px, py = compute_anchored_pos(cw, ch, item.width, item.height, str(cfg["anchor"]), int(cfg["x"]), int(cfg["y"]))
            _paste_with_shadow(
                canvas,
                item,
                px,
                py,
                shadow_offset=(int(cfg["shadow_x"]), int(cfg["shadow_y"])),
                blur_radius=int(cfg["shadow_blur"]),
                shadow_alpha=int(cfg["shadow_alpha"]),
            )
        except Exception:
            continue
    return canvas


def render_miximage_from_dir(
    gdir: Path,
    region: str = "wor",
    *,
    layout: Optional[Dict[str, Any]] = None,
    platform_id: str = "",
    paths: Optional[ServerPaths] = None,
    layer_regions: Optional[Dict[str, str]] = None,
) -> Optional[Image.Image]:
    if layer_regions is None:
        meta = read_json(gdir / "metadata.json", {}) or {}
        layer_regions = meta.get("miximage_regions") if isinstance(meta.get("miximage_regions"), dict) else {}
    sources = resolve_miximage_sources(gdir, region, layer_regions)
    loaded: Dict[str, Optional[Image.Image]] = {}
    try:
        for k, p in sources.items():
            if p and p.exists():
                im = Image.open(p)
                im.load()
                loaded[k] = im
        eff_layout = layout
        if eff_layout is None and paths is not None:
            eff_layout, _ = resolve_effective_layout_for_game(paths, platform_id or gdir.parent.name, loaded)
        return render_miximage_from_images(loaded, layout=eff_layout, platform_id=platform_id or gdir.parent.name, paths=paths)
    finally:
        for im in loaded.values():
            if im is not None:
                try:
                    im.close()
                except Exception:
                    pass


def render_miximage_preview_bytes(
    paths: ServerPaths,
    *,
    platform_id: str = "",
    ss_game_id: str = "",
    region: str = "wor",
    layout: Optional[Dict[str, Any]] = None,
    custom_images: Optional[Dict[str, Image.Image]] = None,
) -> Optional[bytes]:
    """在内存中实时渲染 WebP 预览图（不覆盖磁盘缓存）。"""
    img: Optional[Image.Image] = None
    if custom_images:
        img = render_miximage_from_images(custom_images, layout=layout, platform_id=platform_id, paths=paths)
    elif platform_id and ss_game_id:
        gdir = paths.media_dir / platform_id / str(ss_game_id)
        if gdir.exists():
            img = render_miximage_from_dir(gdir, region, layout=layout, platform_id=platform_id, paths=paths)
    if img is None:
        return None
    buf = io.BytesIO()
    img.save(buf, format="WEBP", quality=86, method=4)
    return buf.getvalue()


def ensure_miximage(
    paths: ServerPaths,
    platform_id: str,
    ss_game_id: str,
    region: str = "wor",
    *,
    force: bool = False,
    layout: Optional[Dict[str, Any]] = None,
    layer_regions: Optional[Dict[str, str]] = None,
) -> Optional[Path]:
    """懒生成并缓存 `miximage_{region}.webp`（透明背景 Artbook 合成图）。"""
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

        canvas = render_miximage_from_dir(gdir, reg, layout=layout, platform_id=platform_id, paths=paths, layer_regions=layer_regions)
        if canvas is None:
            return None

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
    layout: Optional[Dict[str, Any]] = None,
    include_missing: bool = False,
) -> Dict[str, int]:
    """按最新合成布局强制重建硬盘上现存的 miximage_*.webp 文件；可选补全尚未生成过的默认区域 miximage。"""
    base = (paths.media_dir / platform_id) if platform_id else paths.media_dir
    if not base.exists():
        return {"rebuilt": 0, "failed": 0}
    rebuilt = 0
    failed = 0
    visited_dirs = set()
    for mix_path in sorted(base.rglob("miximage_*.webp")):
        try:
            rel = mix_path.relative_to(paths.media_dir)
            if len(rel.parts) != 3:
                continue
            pid, ss_id, fname = rel.parts
            visited_dirs.add((pid, ss_id))
            reg = fname[len("miximage_"):-len(".webp")]
            if ensure_miximage(paths, pid, ss_id, reg, force=True, layout=layout):
                rebuilt += 1
            else:
                failed += 1
        except Exception:
            failed += 1
    if include_missing:
        for meta_path in sorted(base.rglob("metadata.json")):
            try:
                rel = meta_path.relative_to(paths.media_dir)
                if len(rel.parts) != 3:
                    continue
                pid, ss_id, _ = rel.parts
                if (pid, ss_id) in visited_dirs:
                    continue
                meta = read_json(meta_path, {}) or {}
                regs_avail = meta.get("regions_available") or []
                reg = normalize_region(meta.get("default_region") or (regs_avail[0] if regs_avail else "wor")) or "wor"
                if ensure_miximage(paths, pid, ss_id, reg, force=True, layout=layout):
                    rebuilt += 1
            except Exception:
                failed += 1
    return {"rebuilt": rebuilt, "failed": failed}


def clear_miximage_caches(paths: ServerPaths, *, clear_files: bool = False) -> Dict[str, Any]:
    """清理内存遮罩缓存；可选删除硬盘上所有 miximage_*.webp 以便懒加载重建。"""
    _BEZEL_WINDOW_CACHE.clear()
    removed = 0
    if clear_files and paths.media_dir.exists():
        for mix_path in list(paths.media_dir.rglob("miximage_*.webp")):
            try:
                if mix_path.is_file():
                    mix_path.unlink()
                    removed += 1
            except OSError:
                pass
    return {"cleared_bezel_cache": True, "removed_miximages": removed}
