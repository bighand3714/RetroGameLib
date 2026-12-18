"""ES-DE Artbook 风格 miximage 代码组合与 WebP 磁盘缓存生成器。"""
from __future__ import annotations

import copy
import hashlib
import io
import json
import os
import re
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter

from server.config import (
    PLATFORM_CATALOG,
    ServerPaths,
    load_server_config,
    media_region_candidates,
    normalize_region,
    save_server_config,
)
from server.fsutil import atomic_write_json, read_json

MIXIMAGE_SIZE = (960, 720)
MIXIMAGE_LAYER_ORDER = ("screenshot", "box", "support", "wheel")
SERVER_BEZELS_DIR = Path(__file__).resolve().parent / "bezels"
VALID_ANCHORS = (
    "top-left", "top-center", "top-right",
    "middle-left", "center", "middle-right",
    "bottom-left", "bottom-center", "bottom-right",
)
VALID_CROP_MODES = ("off", "smart", "all")
VALID_ASPECT_FITS = ("stretch", "crop", "letterbox")
VALID_STACK_MODES = ("horizontal", "single")
VALID_STACK_DIRECTIONS = ("rtl", "ltr")
VALID_STACK_Z_ORDERS = ("disc1_top", "disc1_bottom")
VALID_ALIGN_X = ("left", "center", "right")
VALID_ALIGN_Y = ("top", "middle", "bottom")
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
            "align_x": "center",
            "align_y": "middle",
            "radius": 18,
            "border_width": 2,
            "border_alpha": 50,
            "border_color": "#ffffff",
            "mask_preset": "none",
            "mask_scale": 100,
            "crop_mode": "smart",
            "crop_threshold": 16,
            "aspect_mode": "auto",
            "aspect_fit": "stretch",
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
            "align_x": "left",
            "align_y": "bottom",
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
            "align_x": "right",
            "align_y": "bottom",
            "radius": 0,
            "border_width": 0,
            "border_alpha": 0,
            "border_color": "#ffffff",
            "mask_scale": 100,
            "stack_mode": "horizontal",
            "stack_direction": "rtl",
            "stack_step_ratio": 38,
            "stack_max_items": 4,
            "stack_max_group_w": 420,
            "stack_z_order": "disc1_top",
            "stack_depth_dim": 10,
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
            "align_x": "left",
            "align_y": "top",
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
        "name": "3. 复古方屏掌机",
        "desc": "GB / GBC / GG / NGPC / PKM 等近方形掌机屏，遮罩由平台特性自动叠加",
    },
    "handheld_3_2_16_9": {
        "name": "4. 宽屏掌机与现代",
        "desc": "GBA / PSP / PSV / Switch / Steam / PC88 等宽屏游戏，遮罩由平台特性自动叠加",
    },
    "vertical_tate_dual": {
        "name": "5. 竖屏街机 / 双屏掌机",
        "desc": "Arcade/FBNeo 竖屏（如 1942 街机版）、NDS/3DS 双屏竖排、WSC 竖屏，截图右移避开左侧盒装",
    },
    "minimal_missing": {
        "name": "6. 缺盒 / 缺载体简洁兜底",
        "desc": "缺失盒装，或数字发行平台缺失卡带/光盘的条目，突出放大截图与顶部居中 Logo",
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
        "radius": 12, "mask_scale": 100,
    })
    p3["layers"]["box"].update({"x": 34, "y": 30, "max_w": 330, "max_h": 400})
    p3["layers"]["support"].update({"x": 68, "y": 28, "max_w": 205, "max_h": 195})
    p3["layers"]["wheel"].update({"x": 42, "y": 20, "max_w": 500, "max_h": 140})

    p4 = copy.deepcopy(DEFAULT_MIXIMAGE_LAYOUT)
    p4["layers"]["screenshot"].update({
        "x": 28, "y": 122, "max_w": 690, "max_h": 465,
        "radius": 14, "mask_scale": 100,
    })
    p4["layers"]["box"].update({"x": 32, "y": 30, "max_w": 340, "max_h": 415})
    p4["layers"]["support"].update({"x": 68, "y": 24, "max_w": 225, "max_h": 200})
    p4["layers"]["wheel"].update({"x": 42, "y": 20, "max_w": 520, "max_h": 145})

    p5 = copy.deepcopy(DEFAULT_MIXIMAGE_LAYOUT)
    p5["layers"]["screenshot"].update({
        "anchor": "middle-right", "x": 86, "y": 30, "max_w": 450, "max_h": 540, "align_x": "right", "align_y": "middle",
    })
    p5["layers"]["box"].update({"anchor": "bottom-left", "x": 52, "y": 34, "max_w": 335, "max_h": 430})
    p5["layers"]["support"].update({"anchor": "bottom-center", "x": -18, "y": 28, "max_w": 195, "max_h": 185, "align_x": "center", "align_y": "bottom"})
    p5["layers"]["wheel"].update({"anchor": "top-left", "x": 44, "y": 22, "max_w": 460, "max_h": 145})

    p6 = copy.deepcopy(DEFAULT_MIXIMAGE_LAYOUT)
    p6["layers"]["screenshot"].update({"x": 0, "y": 134, "max_w": 750, "max_h": 520})
    p6["layers"]["box"].update({"x": 44, "y": 32, "max_w": 340, "max_h": 420})
    p6["layers"]["support"].update({"x": 72, "y": 26, "max_w": 220, "max_h": 200})
    p6["layers"]["wheel"].update({"anchor": "top-center", "x": 0, "y": 18, "max_w": 560, "max_h": 150, "align_x": "center", "align_y": "top"})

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
        ax = str(u.get("align_x") or d_cfg.get("align_x") or "center").strip().lower()
        if ax in VALID_ALIGN_X:
            d_cfg["align_x"] = ax
        ay = str(u.get("align_y") or d_cfg.get("align_y") or "middle").strip().lower()
        if ay in VALID_ALIGN_Y:
            d_cfg["align_y"] = ay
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
            af = str(u.get("aspect_fit") or d_cfg.get("aspect_fit") or "stretch").strip().lower()
            if af in VALID_ASPECT_FITS:
                d_cfg["aspect_fit"] = af
            mp = str(u.get("mask_preset") or d_cfg["mask_preset"]).strip()
            if mp:
                d_cfg["mask_preset"] = mp
        elif layer_name == "support":
            sm = str(u.get("stack_mode") or d_cfg["stack_mode"]).strip().lower()
            if sm in VALID_STACK_MODES:
                d_cfg["stack_mode"] = sm
            sd = str(u.get("stack_direction") or d_cfg["stack_direction"]).strip().lower()
            if sd in VALID_STACK_DIRECTIONS:
                d_cfg["stack_direction"] = sd
            sz = str(u.get("stack_z_order") or d_cfg["stack_z_order"]).strip().lower()
            if sz in VALID_STACK_Z_ORDERS:
                d_cfg["stack_z_order"] = sz
            d_cfg["stack_step_ratio"] = _clamp_int(u.get("stack_step_ratio"), d_cfg["stack_step_ratio"], 15, 85)
            d_cfg["stack_max_items"] = _clamp_int(u.get("stack_max_items"), d_cfg["stack_max_items"], 1, 8)
            d_cfg["stack_max_group_w"] = _clamp_int(u.get("stack_max_group_w"), d_cfg["stack_max_group_w"], 80, cw)
            d_cfg["stack_depth_dim"] = _clamp_int(u.get("stack_depth_dim"), d_cfg["stack_depth_dim"], 0, 40)
    return base


MIXIMAGE_CONFIG_VERSION = 2

DEFAULT_PLATFORM_BEZEL_TRAITS: Dict[str, str] = dict(AUTO_BEZEL_BY_PLATFORM)
DEFAULT_PLATFORM_ASPECT_TRAITS: Dict[str, str] = {
    "gb": "10:9",
    "gbc": "10:9",
    "gba": "3:2",
    "gamegear": "10:9",
    "pokemini": "3:2",
    "psp": "16:9",
    "psvita": "16:9",
    "switch": "16:9",
}
DEFAULT_MIXIMAGE_TRAITS: Dict[str, Dict[str, str]] = {
    "bezel": DEFAULT_PLATFORM_BEZEL_TRAITS,
    "aspect": DEFAULT_PLATFORM_ASPECT_TRAITS,
}
DEFAULT_LAYOUT_RULES: List[Dict[str, Any]] = [
    {
        "id": "vertical_tate_dual",
        "name": "竖屏 / 双屏",
        "facet": "layout",
        "priority": 100,
        "profile": "vertical_tate_dual",
        "when": {"screenshot_ar_lt": 0.88},
    },
    {
        "id": "minimal_missing_box",
        "name": "缺盒装兜底",
        "facet": "layout",
        "priority": 92,
        "profile": "minimal_missing",
        "when": {"missing_any": ["box"]},
    },
    {
        "id": "minimal_missing_support_digital",
        "name": "数字平台缺载体兜底",
        "facet": "layout",
        "priority": 91,
        "profile": "minimal_missing",
        "when": {
            "missing_any": ["support"],
            "platforms": ["easyrpg", "pico8", "steam", "windows", "windows9x", "dos"],
        },
    },
    {
        "id": "wide_box_landscape",
        "name": "横扁大盒装",
        "facet": "layout",
        "priority": 80,
        "profile": "wide_box_landscape",
        "when": {"box_ar_gte": 1.25},
    },
    {
        "id": "handheld_gb_gbc",
        "name": "复古方屏掌机",
        "facet": "layout",
        "priority": 70,
        "profile": "handheld_gb_gbc",
        "when": {"platforms": ["gb", "gbc", "gamegear", "ngpc", "pokemini", "gameandwatch"]},
    },
    {
        "id": "handheld_3_2_16_9",
        "name": "宽屏掌机与现代",
        "facet": "layout",
        "priority": 60,
        "profile": "handheld_3_2_16_9",
        "when": {"platforms": ["gba", "psp", "psvita", "switch", "wonderswan", "wonderswancolor"]},
    },
    {
        "id": "console_4_3",
        "name": "主机标准",
        "facet": "layout",
        "priority": 10,
        "profile": "console_4_3",
        "when": {},
    },
]


def _deep_merge_dict(base: Dict[str, Any], patch: Dict[str, Any]) -> Dict[str, Any]:
    out = copy.deepcopy(base)
    for key, value in patch.items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _deep_merge_dict(out[key], value)
        else:
            out[key] = copy.deepcopy(value)
    return out


def merge_miximage_layout_patch(base: Dict[str, Any], patch: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """把稀疏布局补丁合并到基准布局并规范化；空补丁即基准布局。"""
    base_norm = normalize_miximage_layout(base)
    if not isinstance(patch, dict) or not patch:
        return base_norm
    return normalize_miximage_layout(_deep_merge_dict(base_norm, patch))


def miximage_layout_diff(layout: Dict[str, Any], base: Dict[str, Any]) -> Dict[str, Any]:
    """计算完整布局相对基准布局的稀疏差异，用于只保存用户改动过的字段。"""
    full = normalize_miximage_layout(layout)
    base_norm = normalize_miximage_layout(base)
    out: Dict[str, Any] = {}
    for key in ("canvas_width", "canvas_height"):
        if full.get(key) != base_norm.get(key):
            out[key] = full.get(key)
    layers: Dict[str, Dict[str, Any]] = {}
    for layer_name, bcfg in base_norm["layers"].items():
        fcfg = full["layers"].get(layer_name) or {}
        diff = {k: fcfg.get(k) for k in bcfg if fcfg.get(k) != bcfg.get(k)}
        if diff:
            layers[layer_name] = diff
    if layers:
        out["layers"] = layers
    return out


def _build_default_profile_diffs() -> Dict[str, Dict[str, Any]]:
    base = normalize_miximage_layout(DEFAULT_MIXIMAGE_LAYOUT)
    out: Dict[str, Dict[str, Any]] = {}
    for pkey, full in DEFAULT_MIXIMAGE_PROFILES.items():
        out[pkey] = miximage_layout_diff(full, base)
    return out


DEFAULT_PROFILE_DIFFS: Dict[str, Dict[str, Any]] = _build_default_profile_diffs()


def _normalize_rule_when(raw: Any) -> Dict[str, Any]:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise ValueError("rule when must be an object")
    out: Dict[str, Any] = {}
    for key, value in raw.items():
        if key == "platforms":
            if not isinstance(value, list):
                raise ValueError("platforms must be a list")
            out[key] = [str(v).strip().lower() for v in value if str(v).strip()]
        elif key == "missing_any":
            if not isinstance(value, list):
                raise ValueError("missing_any must be a list")
            layers = [str(v).strip().lower() for v in value if str(v).strip().lower() in MIXIMAGE_LAYER_ORDER]
            if not layers:
                raise ValueError("missing_any must contain known layers")
            out[key] = layers
        elif key in ("screenshot_ar_lt", "screenshot_ar_gte", "box_ar_lt", "box_ar_gte"):
            try:
                out[key] = float(value)
            except (TypeError, ValueError) as exc:
                raise ValueError(f"{key} must be numeric") from exc
        else:
            raise ValueError(f"unknown rule condition: {key}")
    return out


def normalize_miximage_rules(raw: Optional[Any]) -> List[Dict[str, Any]]:
    """校验并规范化布局规则列表；缺少时返回内置默认规则。"""
    if raw is None:
        return copy.deepcopy(DEFAULT_LAYOUT_RULES)
    if not isinstance(raw, list) or not raw:
        raise ValueError("rules must be a non-empty list")
    out: List[Dict[str, Any]] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError("each rule must be an object")
        rid = str(item.get("id") or "").strip()
        profile = str(item.get("profile") or "").strip()
        facet = str(item.get("facet") or "layout").strip().lower()
        if not rid or rid in seen:
            raise ValueError("rule id missing or duplicated")
        if profile not in MIXIMAGE_PROFILE_ORDER:
            raise ValueError(f"unknown rule profile: {profile}")
        if facet != "layout":
            raise ValueError(f"unknown rule facet: {facet}")
        seen.add(rid)
        out.append({
            "id": rid,
            "name": str(item.get("name") or rid),
            "facet": "layout",
            "priority": _clamp_int(item.get("priority"), 10, 0, 1000),
            "profile": profile,
            "when": _normalize_rule_when(item.get("when") or {}),
        })
    return out


def normalize_miximage_traits(raw: Optional[Any]) -> Dict[str, Dict[str, str]]:
    """规范化平台特性默认值（遮罩与截图比例），缺省项继续继承内置值。"""
    out = copy.deepcopy(DEFAULT_MIXIMAGE_TRAITS)
    if not isinstance(raw, dict):
        return out
    raw_bezel = raw.get("bezel")
    if isinstance(raw_bezel, dict):
        for pid, preset in raw_bezel.items():
            pid_clean = str(pid or "").strip().lower()
            if not pid_clean:
                continue
            val = str(preset or "").strip()
            if val in ("none", "auto") or val in BUILTIN_BEZEL_LABELS or val.startswith("custom:"):
                out["bezel"][pid_clean] = val
    raw_aspect = raw.get("aspect")
    if isinstance(raw_aspect, dict):
        for pid, am in raw_aspect.items():
            pid_clean = str(pid or "").strip().lower()
            am_clean = str(am or "").strip().lower()
            if pid_clean and am_clean in ASPECT_RATIOS:
                out["aspect"][pid_clean] = am_clean
    return out


def _normalize_platform_aspects(raw: Any) -> Dict[str, str]:
    out: Dict[str, str] = {}
    if isinstance(raw, dict):
        for pid, am in raw.items():
            pid_clean = str(pid or "").strip().lower()
            am_clean = str(am or "").strip().lower()
            if pid_clean and am_clean in ASPECT_RATIOS and am_clean != "auto":
                out[pid_clean] = am_clean
    return out


def normalize_platform_layout_key(raw_key: Any) -> str:
    """规范化平台 / 平台+地区布局键：支持 `<pid>` 与 `<pid>:<region>`（如 `famicom:jp`）。"""
    text = str(raw_key or "").strip().lower()
    if not text:
        return ""
    if ":" in text:
        pid, reg = text.split(":", 1)
        pid = pid.strip()
        reg = normalize_region(reg) if reg.strip() else ""
        if pid in PLATFORM_CATALOG and reg and re.match(r"^[a-z0-9_-]{2,8}$", reg):
            return f"{pid}:{reg}"
        return ""
    return text if text in PLATFORM_CATALOG else ""


def _normalize_saved_presets(raw: Any) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}
    if not isinstance(raw, dict):
        return out
    for idx, (raw_name, val) in enumerate(raw.items()):
        if idx >= 50:
            break
        name = str(raw_name or "").strip()[:60]
        if not name or not isinstance(val, dict):
            continue
        out[name] = normalize_miximage_layout(val)
    return out


def _normalize_patch_map(
    raw: Any,
    base: Dict[str, Any],
    valid_keys: Optional[Tuple[str, ...]] = None,
    *,
    keep_empty: bool = False,
    key_normalizer: Optional[Any] = None,
) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}
    if not isinstance(raw, dict):
        return out
    valid_set = set(valid_keys) if valid_keys else None
    for key, patch in raw.items():
        clean = key_normalizer(key) if key_normalizer else str(key or "").strip().lower()
        if not clean or not isinstance(patch, dict):
            continue
        if valid_set is not None and clean not in valid_set:
            continue
        full = merge_miximage_layout_patch(base, patch)
        diff = miximage_layout_diff(full, base)
        if diff or keep_empty:
            out[clean] = diff
    return out


def _legacy_profile_diff(profile_id: str, full_layout: Dict[str, Any], base: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """返回旧版完整 profile 布局对应的稀疏自定义补丁；与默认相同时返回 None。"""
    full = normalize_miximage_layout(full_layout)
    screenshot = full["layers"]["screenshot"]
    if screenshot.get("mask_preset") == "auto":
        # 旧版把 auto 写在场景里，新版改由平台特性提供
        screenshot["mask_preset"] = "none"
    legacy_default = normalize_miximage_layout(DEFAULT_MIXIMAGE_PROFILES.get(profile_id))
    if full == legacy_default:
        return None
    builtin_full = merge_miximage_layout_patch(base, DEFAULT_PROFILE_DIFFS.get(profile_id))
    if full == builtin_full:
        return None
    return miximage_layout_diff(full, base)


def _empty_internal_config(base: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "version": MIXIMAGE_CONFIG_VERSION,
        "enabled": False,
        "base_layout": normalize_miximage_layout(base),
        "custom_profile_diffs": {},
        "platform_layout_diffs": {},
        "platform_aspects": {},
        "saved_presets": {},
        "rules": copy.deepcopy(DEFAULT_LAYOUT_RULES),
        "traits": copy.deepcopy(DEFAULT_MIXIMAGE_TRAITS),
    }


def _internal_from_store(raw: Optional[Dict[str, Any]], base: Dict[str, Any]) -> Dict[str, Any]:
    cfg = _empty_internal_config(base)
    if not isinstance(raw, dict):
        return cfg
    cfg["enabled"] = bool(raw.get("enabled", False))
    version = int(raw.get("version") or 1)
    if version >= MIXIMAGE_CONFIG_VERSION:
        cfg["custom_profile_diffs"] = _normalize_patch_map(
            raw.get("profile_diffs"), base, MIXIMAGE_PROFILE_ORDER, keep_empty=True
        )
        cfg["platform_layout_diffs"] = _normalize_patch_map(
            raw.get("platform_layout_diffs"), base, key_normalizer=normalize_platform_layout_key
        )
        cfg["platform_aspects"] = _normalize_platform_aspects(raw.get("platform_aspects"))
        cfg["saved_presets"] = _normalize_saved_presets(raw.get("saved_presets"))
        try:
            cfg["rules"] = normalize_miximage_rules(raw.get("rules"))
        except ValueError:
            cfg["rules"] = copy.deepcopy(DEFAULT_LAYOUT_RULES)
        if isinstance(raw.get("traits"), dict):
            cfg["traits"] = normalize_miximage_traits(raw.get("traits"))
        return cfg

    # v1：旧版 profiles 是完整布局快照，转换为相对基准的稀疏补丁；未改动的默认项不落盘。
    raw_profiles = raw.get("profiles") if isinstance(raw.get("profiles"), dict) else {}
    custom: Dict[str, Dict[str, Any]] = {}
    for pkey in MIXIMAGE_PROFILE_ORDER:
        full = raw_profiles.get(pkey)
        if not isinstance(full, dict):
            continue
        diff = _legacy_profile_diff(pkey, full, base)
        if diff is not None:
            custom[pkey] = diff
    cfg["custom_profile_diffs"] = custom
    raw_platform_layouts = raw.get("platform_layouts") if isinstance(raw.get("platform_layouts"), dict) else {}
    platform_diffs: Dict[str, Dict[str, Any]] = {}
    for pid, lay in raw_platform_layouts.items():
        pid_clean = str(pid or "").strip().lower()
        if not pid_clean or not isinstance(lay, dict):
            continue
        full = normalize_miximage_layout(lay)
        diff = miximage_layout_diff(full, base)
        if diff:
            platform_diffs[pid_clean] = diff
    cfg["platform_layout_diffs"] = platform_diffs
    cfg["platform_aspects"] = _normalize_platform_aspects(raw.get("platform_aspects"))
    return cfg


def _store_from_internal(cfg: Dict[str, Any]) -> Dict[str, Any]:
    store: Dict[str, Any] = {
        "version": MIXIMAGE_CONFIG_VERSION,
        "enabled": bool(cfg.get("enabled", False)),
    }
    custom = cfg.get("custom_profile_diffs") or {}
    if custom:
        store["profile_diffs"] = copy.deepcopy(custom)
    platform_diffs = cfg.get("platform_layout_diffs") or {}
    if platform_diffs:
        store["platform_layout_diffs"] = copy.deepcopy(platform_diffs)
    aspects = cfg.get("platform_aspects") or {}
    if aspects:
        store["platform_aspects"] = copy.deepcopy(aspects)
    saved_presets = cfg.get("saved_presets") or {}
    if saved_presets:
        store["saved_presets"] = copy.deepcopy(saved_presets)
    if cfg.get("rules") != DEFAULT_LAYOUT_RULES:
        store["rules"] = copy.deepcopy(cfg.get("rules"))
    if cfg.get("traits") != DEFAULT_MIXIMAGE_TRAITS:
        store["traits"] = copy.deepcopy(cfg.get("traits"))
    return store


def get_miximage_config_internal(paths: ServerPaths) -> Dict[str, Any]:
    cfg = load_server_config(paths)
    base = normalize_miximage_layout(cfg.get("miximage_layout"))
    return _internal_from_store(cfg.get("miximage_profiles"), base)


def get_miximage_layout(paths: ServerPaths) -> Dict[str, Any]:
    return get_miximage_config_internal(paths)["base_layout"]


def _effective_profile_diffs(cfg: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    custom = cfg.get("custom_profile_diffs") or {}
    out: Dict[str, Dict[str, Any]] = {}
    for pkey in MIXIMAGE_PROFILE_ORDER:
        out[pkey] = copy.deepcopy(custom[pkey] if pkey in custom else DEFAULT_PROFILE_DIFFS.get(pkey, {}))
    return out


def get_miximage_profiles_cfg(paths: ServerPaths) -> Dict[str, Any]:
    """兼容旧界面/客户端的多场景配置视图（profiles 为合并后的完整布局）。"""
    cfg = get_miximage_config_internal(paths)
    base = cfg["base_layout"]
    diffs = _effective_profile_diffs(cfg)
    profiles = {pkey: merge_miximage_layout_patch(base, diff) for pkey, diff in diffs.items()}
    platform_layouts = {
        pid: merge_miximage_layout_patch(base, pdiff)
        for pid, pdiff in (cfg.get("platform_layout_diffs") or {}).items()
    }
    return {
        "enabled": bool(cfg.get("enabled")),
        "profiles": profiles,
        "platform_aspects": copy.deepcopy(cfg.get("platform_aspects") or {}),
        "platform_layouts": platform_layouts,
    }


def get_miximage_config_payload(paths: ServerPaths) -> Dict[str, Any]:
    """供新编辑界面使用的完整配置：稀疏差异 + 内置默认 + 规则/特性诊断。"""
    cfg = get_miximage_config_internal(paths)
    base = cfg["base_layout"]
    custom_profiles = cfg.get("custom_profile_diffs") or {}
    rules = cfg.get("rules") or copy.deepcopy(DEFAULT_LAYOUT_RULES)
    traits = cfg.get("traits") or copy.deepcopy(DEFAULT_MIXIMAGE_TRAITS)
    return {
        "version": MIXIMAGE_CONFIG_VERSION,
        "base_layout": copy.deepcopy(base),
        "enabled": bool(cfg.get("enabled")),
        "profile_diffs": _effective_profile_diffs(cfg),
        "custom_profile_diffs": copy.deepcopy(custom_profiles),
        "builtin_profile_diffs": copy.deepcopy(DEFAULT_PROFILE_DIFFS),
        "platform_layout_diffs": copy.deepcopy(cfg.get("platform_layout_diffs") or {}),
        "platform_layouts": {
            pid: merge_miximage_layout_patch(base, pdiff)
            for pid, pdiff in (cfg.get("platform_layout_diffs") or {}).items()
        },
        "platform_aspects": copy.deepcopy(cfg.get("platform_aspects") or {}),
        "saved_presets": copy.deepcopy(cfg.get("saved_presets") or {}),
        "rules": copy.deepcopy(rules),
        "default_rules": copy.deepcopy(DEFAULT_LAYOUT_RULES),
        "rules_customized": rules != DEFAULT_LAYOUT_RULES,
        "traits": copy.deepcopy(traits),
        "default_traits": copy.deepcopy(DEFAULT_MIXIMAGE_TRAITS),
        "traits_customized": traits != DEFAULT_MIXIMAGE_TRAITS,
        "profiles_meta": copy.deepcopy(MIXIMAGE_PROFILES_META),
        "profile_order": list(MIXIMAGE_PROFILE_ORDER),
    }


def _apply_legacy_profiles_cfg_to_internal(
    internal: Dict[str, Any],
    raw: Dict[str, Any],
    base: Dict[str, Any],
) -> Dict[str, Any]:
    cfg = copy.deepcopy(internal)
    cfg["base_layout"] = base
    if not isinstance(raw, dict):
        return cfg
    if "enabled" in raw:
        cfg["enabled"] = bool(raw.get("enabled"))
    if "platform_aspects" in raw:
        cfg["platform_aspects"] = _normalize_platform_aspects(raw.get("platform_aspects"))
    raw_profiles = raw.get("profiles")
    if isinstance(raw_profiles, dict):
        custom = dict(cfg.get("custom_profile_diffs") or {})
        for pkey in MIXIMAGE_PROFILE_ORDER:
            full = raw_profiles.get(pkey)
            if not isinstance(full, dict):
                continue
            diff = _legacy_profile_diff(pkey, full, base)
            if diff is None:
                custom.pop(pkey, None)
            else:
                custom[pkey] = diff
        cfg["custom_profile_diffs"] = custom
    raw_platform_layouts = raw.get("platform_layouts")
    if isinstance(raw_platform_layouts, dict):
        platform_diffs: Dict[str, Dict[str, Any]] = {}
        for pid, lay in raw_platform_layouts.items():
            pid_clean = str(pid or "").strip().lower()
            if not pid_clean or not isinstance(lay, dict):
                continue
            diff = miximage_layout_diff(normalize_miximage_layout(lay), base)
            if diff:
                platform_diffs[pid_clean] = diff
        cfg["platform_layout_diffs"] = platform_diffs
    return cfg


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
    current = get_miximage_config_internal(paths)
    previous_base = normalize_miximage_layout(current["base_layout"])
    base = normalize_miximage_layout(raw_layout if raw_layout is not None else previous_base)
    internal = copy.deepcopy(current)
    if profiles_cfg is not None:
        # 旧客户端提交的是完整布局：以保存前的基准解释，让未修改字段继承新的基准布局
        internal = _apply_legacy_profiles_cfg_to_internal(internal, profiles_cfg, previous_base)
    internal["base_layout"] = base
    # 基准布局变化后重新按新基准规范化稀疏补丁
    internal["custom_profile_diffs"] = _normalize_patch_map(
        internal.get("custom_profile_diffs"), base, MIXIMAGE_PROFILE_ORDER, keep_empty=True
    )
    internal["platform_layout_diffs"] = _normalize_patch_map(
        internal.get("platform_layout_diffs"), base
    )
    save_server_config(paths, {
        "miximage_layout": base,
        "miximage_profiles": _store_from_internal(internal),
    })
    return base


def apply_miximage_config_patch(paths: ServerPaths, patch: Dict[str, Any]) -> Dict[str, Any]:
    """按范围合并保存 Miximage 配置；未提交的范围保持不变。"""
    if not isinstance(patch, dict):
        raise ValueError("config patch must be an object")
    current = get_miximage_config_internal(paths)
    internal = copy.deepcopy(current)
    previous_base = normalize_miximage_layout(current["base_layout"])
    base = previous_base
    if "layout" in patch:
        if patch.get("layout") is None:
            base = copy.deepcopy(DEFAULT_MIXIMAGE_LAYOUT)
        elif isinstance(patch.get("layout"), dict):
            base = normalize_miximage_layout(patch.get("layout"))
    internal["base_layout"] = base
    if "enabled" in patch:
        internal["enabled"] = bool(patch.get("enabled"))

    if "profile_diffs" in patch:
        raw_profile_diffs = patch.get("profile_diffs")
        if raw_profile_diffs is None or isinstance(raw_profile_diffs, dict):
            custom = dict(internal.get("custom_profile_diffs") or {})
            for pkey, val in (raw_profile_diffs or {}).items():
                clean = str(pkey or "").strip().lower()
                if clean not in MIXIMAGE_PROFILE_ORDER:
                    continue
                if val is None:
                    custom.pop(clean, None)
                elif isinstance(val, dict):
                    # 以修改前基准解释完整布局，未改字段才能继续继承新的基准
                    full = merge_miximage_layout_patch(previous_base, val)
                    builtin_full = merge_miximage_layout_patch(previous_base, DEFAULT_PROFILE_DIFFS.get(clean, {}))
                    if full == builtin_full:
                        custom.pop(clean, None)
                    else:
                        custom[clean] = miximage_layout_diff(full, previous_base)
            internal["custom_profile_diffs"] = custom

    if "platform_layout_diffs" in patch:
        raw_platform_diffs = patch.get("platform_layout_diffs")
        if raw_platform_diffs is None or isinstance(raw_platform_diffs, dict):
            platform_diffs = dict(internal.get("platform_layout_diffs") or {})
            for pid, val in (raw_platform_diffs or {}).items():
                clean = normalize_platform_layout_key(pid)
                if not clean:
                    continue
                if val is None:
                    platform_diffs.pop(clean, None)
                elif isinstance(val, dict):
                    full = merge_miximage_layout_patch(previous_base, val)
                    diff = miximage_layout_diff(full, previous_base)
                    if diff:
                        platform_diffs[clean] = diff
                    else:
                        platform_diffs.pop(clean, None)
            internal["platform_layout_diffs"] = platform_diffs

    if "platform_aspects" in patch:
        internal["platform_aspects"] = _normalize_platform_aspects(patch.get("platform_aspects"))
    if "saved_presets" in patch:
        raw_presets = patch.get("saved_presets")
        if raw_presets is None:
            internal["saved_presets"] = {}
        elif isinstance(raw_presets, dict):
            presets = dict(internal.get("saved_presets") or {})
            for p_name, val in raw_presets.items():
                clean_name = str(p_name or "").strip()[:60]
                if not clean_name:
                    continue
                if val is None:
                    presets.pop(clean_name, None)
                elif isinstance(val, dict):
                    presets[clean_name] = normalize_miximage_layout(val)
            internal["saved_presets"] = _normalize_saved_presets(presets)
    if "rules" in patch:
        if patch.get("rules") is None:
            internal["rules"] = copy.deepcopy(DEFAULT_LAYOUT_RULES)
        else:
            internal["rules"] = normalize_miximage_rules(patch.get("rules"))
    if "traits" in patch:
        if patch.get("traits") is None:
            internal["traits"] = copy.deepcopy(DEFAULT_MIXIMAGE_TRAITS)
        else:
            internal["traits"] = normalize_miximage_traits(patch.get("traits"))

    internal["custom_profile_diffs"] = _normalize_patch_map(
        internal.get("custom_profile_diffs"), base, MIXIMAGE_PROFILE_ORDER, keep_empty=True
    )
    internal["platform_layout_diffs"] = _normalize_patch_map(
        internal.get("platform_layout_diffs"), base, key_normalizer=normalize_platform_layout_key
    )
    save_server_config(paths, {
        "miximage_layout": base,
        "miximage_profiles": _store_from_internal(internal),
    })
    return get_miximage_config_payload(paths)


def build_miximage_config_from_draft(
    raw: Optional[Dict[str, Any]],
    fallback: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """把编辑界面提交的临时配置（稀疏差异）转换为内部解析配置；不写盘。"""
    base_cfg = copy.deepcopy(fallback) if isinstance(fallback, dict) else _internal_from_store(None, DEFAULT_MIXIMAGE_LAYOUT)
    if not isinstance(raw, dict):
        return base_cfg
    conversion_base = normalize_miximage_layout(base_cfg.get("base_layout"))
    base = normalize_miximage_layout(raw.get("base_layout") or raw.get("layout") or conversion_base)
    cfg = _empty_internal_config(base)
    cfg["enabled"] = bool(raw.get("enabled", base_cfg.get("enabled", False)))
    profile_src = raw.get("custom_profile_diffs")
    if profile_src is None and "profile_diffs" in raw:
        profile_src = raw.get("profile_diffs")
    if profile_src is None:
        profile_src = base_cfg.get("custom_profile_diffs")
    cfg["custom_profile_diffs"] = _normalize_patch_map(
        profile_src, conversion_base, MIXIMAGE_PROFILE_ORDER, keep_empty=True
    )
    platform_src = raw.get("platform_layout_diffs")
    if platform_src is None:
        platform_src = base_cfg.get("platform_layout_diffs")
    cfg["platform_layout_diffs"] = _normalize_patch_map(
        platform_src, conversion_base, key_normalizer=normalize_platform_layout_key
    )
    aspects = raw.get("platform_aspects") if "platform_aspects" in raw else base_cfg.get("platform_aspects")
    cfg["platform_aspects"] = _normalize_platform_aspects(aspects)
    if "saved_presets" in raw:
        cfg["saved_presets"] = _normalize_saved_presets(raw.get("saved_presets"))
    else:
        cfg["saved_presets"] = copy.deepcopy(base_cfg.get("saved_presets") or {})
    rules_src = raw.get("rules") if "rules" in raw else base_cfg.get("rules")
    cfg["rules"] = normalize_miximage_rules(rules_src)
    traits_src = raw.get("traits") if "traits" in raw else base_cfg.get("traits")
    cfg["traits"] = normalize_miximage_traits(traits_src)
    return cfg


def normalize_miximage_profiles_cfg(raw: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """兼容旧调用：把存储配置转换为旧版完整布局视图（使用默认基准布局）。"""
    base = normalize_miximage_layout(DEFAULT_MIXIMAGE_LAYOUT)
    internal = _internal_from_store(raw, base)
    diffs = _effective_profile_diffs(internal)
    return {
        "enabled": bool(internal.get("enabled")),
        "profiles": {pkey: merge_miximage_layout_patch(base, diff) for pkey, diff in diffs.items()},
        "platform_aspects": copy.deepcopy(internal.get("platform_aspects") or {}),
        "platform_layouts": {
            pid: merge_miximage_layout_patch(base, pdiff)
            for pid, pdiff in (internal.get("platform_layout_diffs") or {}).items()
        },
    }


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


MIXIMAGE_LAYER_SOURCE_TYPES: Dict[str, Tuple[str, ...]] = {
    "screenshot": ("screenshot", "screenshottitle"),
    "box": ("box3d", "box2dfront"),
    "support": ("support",),
    "wheel": ("wheel",),
}


def _pick_media_file_detailed(
    gdir: Path,
    inventory: List[Dict],
    mtype: str,
    candidates: List[str],
    *,
    requested_region: str = "",
) -> Optional[Dict[str, Any]]:
    """选出一层媒体并返回文件、类型、区域、回退原因等诊断信息。"""
    by_reg: Dict[str, Dict[str, Any]] = {}
    for item in inventory:
        if item.get("type") != mtype or not item.get("filename"):
            continue
        p = gdir / str(item["filename"])
        if p.exists() and p.is_file() and p.stat().st_size > 0:
            reg = normalize_region(item.get("region"))
            by_reg.setdefault(reg, {
                "path": p,
                "filename": p.name,
                "type": mtype,
                "region": reg,
                "source": "inventory",
            })
    first_region = candidates[0] if candidates else ""
    for rank, reg in enumerate(candidates):
        if reg in by_reg:
            info = dict(by_reg[reg])
            info["fallback"] = rank > 0
            info["requested_region"] = requested_region or first_region
            return info
    if by_reg:
        reg, info = next(iter(by_reg.items()))
        info = dict(info)
        info["fallback"] = True
        info["requested_region"] = requested_region or first_region
        return info
    for p in sorted(gdir.glob(f"{mtype}_*")):
        if p.is_file() and p.stat().st_size > 0 and not p.name.endswith(".part"):
            parts = p.stem.split("_")
            reg = normalize_region(parts[1]) if len(parts) >= 2 and parts[1] else (first_region or "wor")
            return {
                "path": p,
                "filename": p.name,
                "type": mtype,
                "region": reg,
                "source": "glob",
                "fallback": True,
                "requested_region": requested_region or first_region,
            }
    return None


def _extract_filename_seq(fname: str) -> int:
    stem = Path(str(fname or "")).stem
    m = re.search(r"_(\d+)$", stem)
    if m:
        try:
            return max(1, int(m.group(1)))
        except ValueError:
            return 1
    return 1


def _pick_support_files_detailed(
    gdir: Path,
    inventory: List[Dict],
    candidates: List[str],
    *,
    requested_region: str = "",
    disc_count: Optional[int] = None,
) -> Optional[Dict[str, Any]]:
    """按单区优先级收集 support 载体；同一最佳区域存在多碟时保留全部分碟（按碟号升序）。"""
    by_reg: Dict[str, List[Tuple[int, int, Path]]] = {}
    for inv_idx, item in enumerate(inventory):
        if item.get("type") != "support" or not item.get("filename"):
            continue
        p = gdir / str(item["filename"])
        if not (p.exists() and p.is_file() and p.stat().st_size > 0):
            continue
        reg = normalize_region(item.get("region"))
        raw_disc = item.get("disc_index")
        try:
            disc_ord = int(raw_disc) if raw_disc is not None else _extract_filename_seq(p.name)
        except (TypeError, ValueError):
            disc_ord = _extract_filename_seq(p.name)
        by_reg.setdefault(reg, []).append((disc_ord, inv_idx, p))

    first_region = candidates[0] if candidates else ""
    chosen_reg: Optional[str] = None
    rank = 0
    for r_idx, reg in enumerate(candidates):
        if reg in by_reg:
            chosen_reg = reg
            rank = r_idx
            break
    if chosen_reg is None and by_reg:
        chosen_reg = next(iter(by_reg.keys()))
        rank = max(1, len(candidates))

    if chosen_reg and chosen_reg in by_reg:
        seen_paths: set[Path] = set()
        seen_hashes: set[str] = set()
        ordered_paths: List[Path] = []
        for disc_ord, _, p in sorted(by_reg[chosen_reg], key=lambda t: (t[0], t[1])):
            if p in seen_paths:
                continue
            if disc_count and disc_ord > disc_count:
                continue
            try:
                digest = hashlib.sha256(p.read_bytes()).hexdigest()
            except OSError:
                digest = ""
            if digest and digest in seen_hashes:
                continue
            seen_paths.add(p)
            if digest:
                seen_hashes.add(digest)
            ordered_paths.append(p)
        if ordered_paths:
            return {
                "path": ordered_paths[0],
                "paths": ordered_paths,
                "filename": ordered_paths[0].name,
                "filenames": [p.name for p in ordered_paths],
                "type": "support",
                "region": chosen_reg,
                "source": "inventory",
                "fallback": rank > 0,
                "requested_region": requested_region or first_region,
            }

    glob_by_reg: Dict[str, List[Tuple[int, str, Path]]] = {}
    for p in sorted(gdir.glob("support_*")):
        if p.is_file() and p.stat().st_size > 0 and not p.name.endswith(".part"):
            parts = p.stem.split("_")
            reg = normalize_region(parts[1]) if len(parts) >= 2 and parts[1] else (first_region or "wor")
            glob_by_reg.setdefault(reg, []).append((_extract_filename_seq(p.name), p.name, p))
    for r_idx, reg in enumerate(candidates):
        if reg in glob_by_reg:
            paths = [t[2] for t in sorted(glob_by_reg[reg], key=lambda t: (t[0], t[1]))]
            return {
                "path": paths[0],
                "paths": paths,
                "filename": paths[0].name,
                "filenames": [p.name for p in paths],
                "type": "support",
                "region": reg,
                "source": "glob",
                "fallback": r_idx > 0,
                "requested_region": requested_region or first_region,
            }
    if glob_by_reg:
        reg, entries = next(iter(glob_by_reg.items()))
        paths = [t[2] for t in sorted(entries, key=lambda t: (t[0], t[1]))]
        return {
            "path": paths[0],
            "paths": paths,
            "filename": paths[0].name,
            "filenames": [p.name for p in paths],
            "type": "support",
            "region": reg,
            "source": "glob",
            "fallback": True,
            "requested_region": requested_region or first_region,
        }
    return None


def resolve_miximage_support_files(
    gdir: Path,
    region: str = "wor",
    layer_regions: Optional[Dict[str, str]] = None,
) -> List[Path]:
    """解析给定区域（及单层覆盖）下应参与渲染的 support 文件列表（单张或同区多碟）。"""
    detailed = resolve_miximage_sources_detailed(gdir, region, layer_regions)
    sup = detailed.get("support") or {}
    paths = sup.get("paths") or []
    if paths:
        return list(paths)
    p = sup.get("path")
    return [p] if p else []


def _pick_media_file(gdir: Path, inventory: List[Dict], mtype: str, candidates: List[str]) -> Optional[Path]:
    info = _pick_media_file_detailed(gdir, inventory, mtype, candidates)
    return info["path"] if info else None


def resolve_miximage_sources_detailed(
    gdir: Path,
    region: str = "wor",
    layer_regions: Optional[Dict[str, str]] = None,
) -> Dict[str, Optional[Dict[str, Any]]]:
    """统一素材解析：同时返回每层最终文件与回退诊断。"""
    reg = normalize_region(region)
    meta = read_json(gdir / "metadata.json", {}) or {}
    inv = meta.get("media_inventory") or []
    overrides = layer_regions if isinstance(layer_regions, dict) else {}
    out: Dict[str, Optional[Dict[str, Any]]] = {}
    for layer in MIXIMAGE_LAYER_ORDER:
        raw_override = str(overrides.get(layer) or "").strip()
        override = normalize_region(raw_override) if raw_override else ""
        requested = override or reg
        candidates = media_region_candidates(requested)
        chosen: Optional[Dict[str, Any]] = None
        for type_rank, mtype in enumerate(MIXIMAGE_LAYER_SOURCE_TYPES[layer]):
            if layer == "support":
                raw_dc = meta.get("disc_count")
                try:
                    dc = max(1, int(raw_dc)) if raw_dc else None
                except (TypeError, ValueError):
                    dc = None
                info = _pick_support_files_detailed(
                    gdir, inv, candidates, requested_region=requested, disc_count=dc
                )
            else:
                info = _pick_media_file_detailed(
                    gdir, inv, mtype, candidates, requested_region=requested
                )
            if info:
                info = dict(info)
                info.update({
                    "layer": layer,
                    "layer_region_override": override,
                    "requested_region": requested,
                    "type_fallback": type_rank > 0,
                })
                chosen = info
                break
        out[layer] = chosen
    return out


def resolve_miximage_box_front_detailed(
    gdir: Path,
    region: str = "wor",
    layer_regions: Optional[Dict[str, str]] = None,
) -> Optional[Dict[str, Any]]:
    """单独解析 box2dfront 供盒型特征判定；避免 box3d 透视/透明留白干扰。"""
    reg = normalize_region(region)
    meta = read_json(gdir / "metadata.json", {}) or {}
    inv = meta.get("media_inventory") or []
    raw_override = str((layer_regions or {}).get("box") or "").strip()
    override = normalize_region(raw_override) if raw_override else ""
    requested = override or reg
    info = _pick_media_file_detailed(
        gdir, inv, "box2dfront", media_region_candidates(requested), requested_region=requested
    )
    if info:
        info = dict(info)
        info["layer"] = "box_front"
    return info


def _fit_contain(img: Image.Image, max_w: int, max_h: int) -> Image.Image:
    w, h = img.size
    if w <= 0 or h <= 0:
        return img
    scale = min(max_w / w, max_h / h)
    nw = max(1, int(round(w * scale)))
    nh = max(1, int(round(h * scale)))
    return img.resize((nw, nh), Image.Resampling.LANCZOS)


def _fit_with_aspect(
    img: Image.Image,
    max_w: int,
    max_h: int,
    aspect_mode: str = "auto",
    aspect_fit: str = "stretch",
) -> Image.Image:
    """按目标宽高比缩放；支持拉伸、裁切、留边三种适配方式。"""
    target_ar = ASPECT_RATIOS.get(str(aspect_mode or "auto").lower())
    if not target_ar or target_ar <= 0:
        return _fit_contain(img, max_w, max_h)
    if max_w / max(1, max_h) > target_ar:
        nh = max(1, max_h)
        nw = max(1, int(round(nh * target_ar)))
    else:
        nw = max(1, max_w)
        nh = max(1, int(round(nw / target_ar)))
    fit_mode = str(aspect_fit or "stretch").lower()
    w, h = img.size
    if fit_mode == "crop" and w > 0 and h > 0:
        src_ar = w / h
        if src_ar > target_ar:
            scaled_w = max(nw, int(round(h * (nw / nh))))
            scaled = img.resize((scaled_w, nh), Image.Resampling.LANCZOS)
            left = max(0, (scaled.width - nw) // 2)
            return scaled.crop((left, 0, left + nw, nh))
        scaled_h = max(nh, int(round(w * (nh / nw))))
        scaled = img.resize((nw, scaled_h), Image.Resampling.LANCZOS)
        top = max(0, (scaled.height - nh) // 2)
        return scaled.crop((0, top, nw, top + nh))
    if fit_mode == "letterbox" and w > 0 and h > 0:
        scale = min(nw / w, nh / h)
        rw = max(1, int(round(w * scale)))
        rh = max(1, int(round(h * scale)))
        resized = img.convert("RGBA").resize((rw, rh), Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (nw, nh), (0, 0, 0, 0))
        canvas.alpha_composite(resized, ((nw - rw) // 2, (nh - rh) // 2))
        return canvas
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

    # 任何超过亮黑阈值 (thr) 的像素都不允许被当作黑边切掉，避免把边缘细字（如 HI-SCORE 最右侧的 E）误裁
    row_limit = 0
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

    col_limit = 0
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
    guarded_edges: list[str] = []
    rejected_reason = ""
    if m == "smart":
        MAX_EDGE_FRAC = 0.14
        ASYM_LARGE_FRAC = 0.08
        ASYM_TINY_OPP = 0.015
        ASYM_DIFF_FRAC = 0.08
        AR_MIN_RATIO = 0.78
        AR_MAX_RATIO = 1.25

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
            col_limit_full = 0
            x0 = 0
            while x0 < w and sum(binary[y * w + x0] for y in range(h)) <= col_limit_full:
                x0 += 1
            x1 = w - 1
            while x1 >= x0 and sum(binary[y * w + x1] for y in range(h)) <= col_limit_full:
                x1 -= 1
            left_frac = x0 / w
            right_frac = (w - 1 - x1) / w
        else:
            # 1) 单边超限过滤 + 2) 单侧极端不对称黑边守卫（保护暗黑构图不被误切）
            if top_frac > MAX_EDGE_FRAC or (top_frac > ASYM_LARGE_FRAC and bot_frac < ASYM_TINY_OPP and (top_frac - bot_frac) > ASYM_DIFF_FRAC):
                y0 = 0
                guarded_edges.append("top")
            if bot_frac > MAX_EDGE_FRAC or (bot_frac > ASYM_LARGE_FRAC and top_frac < ASYM_TINY_OPP and (bot_frac - top_frac) > ASYM_DIFF_FRAC):
                y1 = h - 1
                guarded_edges.append("bottom")

        if left_frac > MAX_EDGE_FRAC or (left_frac > ASYM_LARGE_FRAC and right_frac < ASYM_TINY_OPP and (left_frac - right_frac) > ASYM_DIFF_FRAC):
            x0 = 0
            guarded_edges.append("left")
        if right_frac > MAX_EDGE_FRAC or (right_frac > ASYM_LARGE_FRAC and left_frac < ASYM_TINY_OPP and (right_frac - left_frac) > ASYM_DIFF_FRAC):
            x1 = w - 1
            guarded_edges.append("right")

        # 3) 纵横比畸变守卫：常规去黑边不应导致有效比例偏离原图超过 ~22%-25%
        if not preserved_letterbox and (x0 > 0 or y0 > 0 or x1 < w - 1 or y1 < h - 1):
            final_ar = (x1 - x0 + 1) / max(1, y1 - y0 + 1)
            ar_ratio = final_ar / max(0.01, orig_ar)
            if ar_ratio < AR_MIN_RATIO or ar_ratio > AR_MAX_RATIO:
                x0, y0, x1, y1 = 0, 0, w - 1, h - 1
                rejected_reason = "aspect_shift_guard"

    if x0 <= 0 and y0 <= 0 and x1 >= w - 1 and y1 >= h - 1:
        return img, {
            "cropped": False,
            "preserved_letterbox": preserved_letterbox,
            "guarded_edges": guarded_edges,
            "rejected_reason": rejected_reason,
            "box": (0, 0, w, h),
        }

    cropped_im = img.crop((x0, y0, x1 + 1, y1 + 1))
    return cropped_im, {
        "cropped": True,
        "preserved_letterbox": preserved_letterbox,
        "guarded_edges": guarded_edges,
        "rejected_reason": rejected_reason,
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


def file_signature(path: Optional[Path]) -> Dict[str, Any]:
    if path is None:
        return {}
    try:
        st = path.stat()
        return {"name": path.name, "size": int(st.st_size), "mtime_ns": int(st.st_mtime_ns)}
    except OSError:
        return {"name": path.name, "size": 0, "mtime_ns": 0}


def bezel_cache_key(path: Path) -> str:
    sig = file_signature(path)
    return f"{path}:{sig.get('size', 0)}:{sig.get('mtime_ns', 0)}"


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
                wx, wy, ww, wh = detect_bezel_window(im, cache_key=f"builtin:{key}:{file_signature(fp).get('mtime_ns', 0)}")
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
                    wx, wy, ww, wh = detect_bezel_window(im, cache_key=f"custom:{fp.name}:{file_signature(fp).get('mtime_ns', 0)}:{file_signature(fp).get('size', 0)}")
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


def _image_content_aspect(image: Image.Image, *, trim_alpha: bool = False) -> Optional[float]:
    w, h = image.size
    if trim_alpha:
        try:
            rgba = image.convert("RGBA")
            bbox = rgba.getchannel("A").getbbox()
            if bbox and bbox[2] > bbox[0] and bbox[3] > bbox[1]:
                w = bbox[2] - bbox[0]
                h = bbox[3] - bbox[1]
        except Exception:
            pass
    if w <= 0 or h <= 0:
        return None
    return round(w / h, 3)


def build_miximage_features(
    platform_id: str,
    images: Dict[str, Optional[Image.Image]],
) -> Dict[str, Any]:
    """提取规则匹配特征；盒型优先用 box2dfront 并裁掉透明留白。"""
    pid = str(platform_id or "").strip().lower()
    ss_im = images.get("screenshot")
    box_im = images.get("box2dfront") or images.get("box")
    missing = [k for k in MIXIMAGE_LAYER_ORDER if images.get(k) is None]
    return {
        "platform_id": pid,
        "platform_family": str((PLATFORM_CATALOG.get(pid) or {}).get("family") or ""),
        "missing": missing,
        "screenshot_ar": _image_content_aspect(ss_im) if ss_im is not None else None,
        "box_ar": _image_content_aspect(box_im, trim_alpha=True) if box_im is not None else None,
        "has_screenshot": ss_im is not None,
        "has_box": images.get("box") is not None,
        "has_support": images.get("support") is not None,
        "has_wheel": images.get("wheel") is not None,
    }


def _rule_matches(rule: Dict[str, Any], features: Dict[str, Any]) -> bool:
    when = rule.get("when") or {}
    pid = features.get("platform_id") or ""
    if "platforms" in when and pid not in (when.get("platforms") or []):
        return False
    if "missing_any" in when:
        missing = set(features.get("missing") or [])
        if not missing.intersection(when.get("missing_any") or []):
            return False
    ss_ar = features.get("screenshot_ar")
    box_ar = features.get("box_ar")
    for key, value in when.items():
        if key == "screenshot_ar_lt":
            if ss_ar is None or not (ss_ar < float(value)):
                return False
        elif key == "screenshot_ar_gte":
            if ss_ar is None or not (ss_ar >= float(value)):
                return False
        elif key == "box_ar_lt":
            if box_ar is None or not (box_ar < float(value)):
                return False
        elif key == "box_ar_gte":
            if box_ar is None or not (box_ar >= float(value)):
                return False
    return True


def _rule_reason(rule: Dict[str, Any], features: Dict[str, Any]) -> str:
    when = rule.get("when") or {}
    parts: List[str] = []
    if when.get("platforms"):
        parts.append(f"平台 {features.get('platform_id') or '-'}")
    if when.get("missing_any"):
        missing = [m for m in when.get("missing_any") or [] if m in (features.get("missing") or [])]
        parts.append(f"缺少 {', '.join(missing)}" if missing else f"缺少 {', '.join(when.get('missing_any') or [])}")
    if "screenshot_ar_lt" in when or "screenshot_ar_gte" in when:
        parts.append(f"截图宽高比 {features.get('screenshot_ar')}")
    if "box_ar_lt" in when or "box_ar_gte" in when:
        parts.append(f"盒装宽高比 {features.get('box_ar')}")
    if not parts:
        return "默认规则"
    return "；".join(parts)


def classify_features(
    platform_id: str,
    features: Dict[str, Any],
    *,
    rules: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """按优先级评估正交布局规则，返回命中规则与实际采用场景。"""
    pid = str(platform_id or "").strip().lower()
    feats = dict(features or {})
    feats["platform_id"] = pid
    effective_rules = rules if isinstance(rules, list) and rules else DEFAULT_LAYOUT_RULES
    ordered = sorted(
        enumerate(effective_rules),
        key=lambda pair: (-int(pair[1].get("priority") or 0), pair[0]),
    )
    matched_rules: List[Dict[str, Any]] = []
    for idx, rule in ordered:
        if not _rule_matches(rule, feats):
            continue
        matched_rules.append({
            "id": rule.get("id") or f"rule_{idx}",
            "name": rule.get("name") or rule.get("id") or "规则",
            "facet": rule.get("facet") or "layout",
            "priority": int(rule.get("priority") or 0),
            "profile": rule.get("profile") or "console_4_3",
            "reason": _rule_reason(rule, feats),
        })
    chosen = matched_rules[0] if matched_rules else {
        "id": "fallback",
        "name": "默认规则",
        "facet": "layout",
        "priority": 0,
        "profile": "console_4_3",
        "reason": "无规则命中，使用标准主机布局",
    }
    profile = str(chosen.get("profile") or "console_4_3")
    if profile not in MIXIMAGE_PROFILES_META:
        profile = "console_4_3"
    return {
        "profile_id": profile,
        "profile_name": MIXIMAGE_PROFILES_META[profile]["name"],
        "profile_desc": MIXIMAGE_PROFILES_META[profile].get("desc") or "",
        "reason": chosen.get("reason") or "默认规则",
        "rule_id": chosen.get("id") or "fallback",
        "rule_name": chosen.get("name") or "默认规则",
        "ss_ar": feats.get("screenshot_ar"),
        "box_ar": feats.get("box_ar"),
        "matched_rules": matched_rules,
        "features": feats,
    }


def classify_game_profile(
    platform_id: str,
    images: Dict[str, Optional[Image.Image]],
    *,
    rules: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """兼容旧调用：从图片提取特征并按当前规则分类。"""
    features = build_miximage_features(platform_id, images)
    return classify_features(platform_id, features, rules=rules)


def resolve_effective_layout_from_config(
    cfg: Dict[str, Any],
    platform_id: str,
    features: Dict[str, Any],
    *,
    explicit_layout: Optional[Dict[str, Any]] = None,
    profile_override: Optional[str] = None,
    active_platform_layout: bool = True,
    apply_traits: bool = True,
    box_region: str = "",
    game_layout: Optional[Dict[str, Any]] = None,
    active_game_layout: bool = True,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """在给定配置与特征上解析生效布局；依次叠加 全局/规则 → 平台 → 平台+盒地区 → 游戏本作。"""
    pid = str(platform_id or "").strip().lower()
    norm_box_reg = normalize_region(box_region) if str(box_region or "").strip() else ""
    plat_reg_key = f"{pid}:{norm_box_reg}" if pid and norm_box_reg else ""
    matched = classify_features(pid, features, rules=cfg.get("rules"))
    base = normalize_miximage_layout(cfg.get("base_layout"))
    platform_diffs = cfg.get("platform_layout_diffs") or {}
    has_plat = pid in platform_diffs
    has_plat_reg = bool(plat_reg_key and plat_reg_key in platform_diffs)
    has_game = isinstance(game_layout, dict) and bool(game_layout)
    matched["box_region"] = norm_box_reg
    matched["platform_region_key"] = plat_reg_key
    matched["has_platform_layout"] = has_plat
    matched["has_platform_region_layout"] = has_plat_reg
    matched["has_game_layout"] = has_game
    matched["applied_game_layout"] = False
    matched["applied_platform_layout"] = False
    matched["applied_platform_region_layout"] = False
    if explicit_layout is not None:
        eff = normalize_miximage_layout(explicit_layout)
        matched["applied_profile"] = None
        matched["profile_override"] = profile_override
        matched["applied_traits"] = {}
        matched["active_source_tier"] = "custom"
        return eff, matched

    eff = base
    proc_override = profile_override
    if proc_override == "__base__":
        applied_profile = None
    else:
        applied_profile = proc_override or (matched["profile_id"] if cfg.get("enabled") else None)

    platform_diff = platform_diffs.get(pid) if has_plat and active_platform_layout else None
    plat_reg_diff = platform_diffs.get(plat_reg_key) if has_plat_reg and active_platform_layout else None
    has_any_platform_override = bool(platform_diff or plat_reg_diff)
    platform_diff_sets_aspect = bool(
        (platform_diff and "screenshot" in (platform_diff.get("layers") or {})
         and "aspect_mode" in ((platform_diff.get("layers") or {}).get("screenshot") or {}))
        or (plat_reg_diff and "screenshot" in (plat_reg_diff.get("layers") or {})
            and "aspect_mode" in ((plat_reg_diff.get("layers") or {}).get("screenshot") or {}))
    )

    applied_traits: Dict[str, str] = {}
    if has_any_platform_override:
        # 平台 / 平台+地区预设是相对于 base_layout 规范化的完整布局差异；
        # 必须以 base_layout 为基底叠加，不能先套用规则场景模板（如 vertical_tate_dual），
        # 否则平台预设中与 base_layout 相同的字段（如 anchor / align / max_w）会被规则模板覆盖。
        if plat_reg_diff:
            eff = merge_miximage_layout_patch(base, plat_reg_diff)
            matched["applied_platform_region_layout"] = True
            if platform_diff:
                matched["applied_platform_layout"] = True
        elif platform_diff:
            eff = merge_miximage_layout_patch(base, platform_diff)
            matched["applied_platform_layout"] = True
        aspect_before_traits = eff["layers"]["screenshot"].get("aspect_mode") == "auto"
    else:
        if applied_profile:
            custom = cfg.get("custom_profile_diffs") or {}
            diff = custom.get(applied_profile) if applied_profile in custom else DEFAULT_PROFILE_DIFFS.get(applied_profile, {})
            eff = merge_miximage_layout_patch(base, diff)

        aspect_before_traits = eff["layers"]["screenshot"].get("aspect_mode") == "auto"
        if apply_traits and applied_profile:
            traits = cfg.get("traits") or {}
            bezel = (traits.get("bezel") or {}).get(pid)
            if bezel and eff["layers"]["screenshot"].get("mask_preset") in ("", "none", "auto"):
                eff["layers"]["screenshot"]["mask_preset"] = bezel
                applied_traits["bezel"] = bezel
            aspect = (traits.get("aspect") or {}).get(pid)
            if aspect and aspect_before_traits:
                eff["layers"]["screenshot"]["aspect_mode"] = aspect
                applied_traits["aspect"] = aspect

    plat_aspect = (cfg.get("platform_aspects") or {}).get(pid)
    if (
        plat_aspect
        and aspect_before_traits
        and (not platform_diff_sets_aspect or eff["layers"]["screenshot"].get("aspect_mode") == "auto")
    ):
        eff["layers"]["screenshot"]["aspect_mode"] = plat_aspect
        applied_traits["platform_aspect"] = plat_aspect

    if has_game and active_game_layout:
        eff = merge_miximage_layout_patch(eff, game_layout)
        matched["applied_game_layout"] = True

    matched["applied_profile"] = applied_profile
    matched["profile_override"] = proc_override
    matched["applied_traits"] = applied_traits
    if matched["applied_game_layout"]:
        matched["active_source_tier"] = "game"
    elif matched["applied_platform_region_layout"]:
        matched["active_source_tier"] = "platform_region"
    elif matched["applied_platform_layout"]:
        matched["active_source_tier"] = "platform"
    elif applied_profile:
        matched["active_source_tier"] = "profile"
    else:
        matched["active_source_tier"] = "base"
    return eff, matched


def resolve_effective_layout_for_game(
    paths: ServerPaths,
    platform_id: str,
    images: Dict[str, Optional[Image.Image]],
    *,
    explicit_layout: Optional[Dict[str, Any]] = None,
    config: Optional[Dict[str, Any]] = None,
    features: Optional[Dict[str, Any]] = None,
) -> Tuple[Dict[str, Any], Optional[Dict[str, Any]]]:
    """解析最终用于渲染的布局配置及命中场景/规则信息。"""
    cfg = config or get_miximage_config_internal(paths)
    feats = features or build_miximage_features(platform_id, images)
    return resolve_effective_layout_from_config(cfg, platform_id, feats, explicit_layout=explicit_layout)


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
    detailed = resolve_miximage_sources_detailed(gdir, region, layer_regions)
    return {layer: (info.get("path") if info else None) for layer, info in detailed.items()}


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
    aspect_fit = str(cfg.get("aspect_fit") or "stretch")

    bezel_path = resolve_bezel_path(str(cfg.get("mask_preset") or "none"), platform_id=platform_id, paths=paths)
    if bezel_path is not None:
        with Image.open(bezel_path) as b_im_raw:
            b_im = b_im_raw.convert("RGBA")
        wx, wy, ww, wh = detect_bezel_window(b_im, cache_key=bezel_cache_key(bezel_path))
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

        inner_shot = _fit_with_aspect(
            cropped.convert("RGBA"), tww, twh, aspect_mode=aspect_mode, aspect_fit=aspect_fit
        )
        ix = twx + (tww - inner_shot.width) // 2
        iy = twy + (twh - inner_shot.height) // 2
        framed.alpha_composite(inner_shot, (ix, iy))
        framed.alpha_composite(bezel_scaled, (0, 0))
        if rad > 0:
            framed = _round_corners(framed, rad)
        return framed

    # 默认边框遮罩（可调粗细、大小缩放、边缘弧度、颜色与透明度）
    item = _fit_with_aspect(
        cropped.convert("RGBA"), eff_max_w, eff_max_h, aspect_mode=aspect_mode, aspect_fit=aspect_fit
    )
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


def _compose_support_stack(src_items: List[Image.Image], cfg: Dict[str, Any]) -> Image.Image:
    """将单张载体或同区多碟光盘横向叠放合成为统一尺寸的透明图层，兼容后续通用锚点、圆角与投影。"""
    m_scale = max(0.60, min(1.60, float(cfg.get("mask_scale") or 100) / 100.0))
    eff_max_w = max(24, int(round(int(cfg["max_w"]) * m_scale)))
    eff_max_h = max(24, int(round(int(cfg["max_h"]) * m_scale)))

    stack_mode = str(cfg.get("stack_mode") or "horizontal").strip().lower()
    if len(src_items) <= 1 or stack_mode == "single":
        return _fit_contain(src_items[0].convert("RGBA"), eff_max_w, eff_max_h)

    max_items = _clamp_int(cfg.get("stack_max_items"), 4, 1, 8)
    discs = src_items[:max_items]
    n = len(discs)
    if n <= 1:
        return _fit_contain(discs[0].convert("RGBA"), eff_max_w, eff_max_h)

    scaled = [_fit_contain(im.convert("RGBA"), eff_max_w, eff_max_h) for im in discs]
    disc_w = max(im.width for im in scaled)
    disc_h = max(im.height for im in scaled)

    step_ratio = _clamp_int(cfg.get("stack_step_ratio"), 38, 15, 85) / 100.0
    step_px = max(8, int(round(disc_w * step_ratio)))
    max_group_w = max(eff_max_w, int(round(int(cfg.get("stack_max_group_w") or 420) * m_scale)))
    if disc_w + (n - 1) * step_px > max_group_w:
        min_step = max(8, int(round(disc_w * 0.16)))
        step_px = max(min_step, (max_group_w - disc_w) // max(1, n - 1))

    total_w = disc_w + (n - 1) * step_px
    total_h = disc_h
    group = Image.new("RGBA", (total_w, total_h), (0, 0, 0, 0))

    direction = str(cfg.get("stack_direction") or "rtl").strip().lower()
    z_order = str(cfg.get("stack_z_order") or "disc1_top").strip().lower()
    depth_dim = _clamp_int(cfg.get("stack_depth_dim"), 10, 0, 40)

    draw_indices = list(range(n - 1, -1, -1)) if z_order == "disc1_top" else list(range(0, n))
    for draw_step, i in enumerate(draw_indices):
        disc_im = scaled[i]
        slot_x = (n - 1 - i) * step_px if direction == "rtl" else i * step_px
        px = slot_x + (disc_w - disc_im.width) // 2
        py = (disc_h - disc_im.height) // 2

        depth_rank = i if z_order == "disc1_top" else (n - 1 - i)
        if depth_dim > 0 and depth_rank > 0:
            factor = max(0.55, 1.0 - (depth_dim / 100.0) * min(depth_rank, 3) / 2.0)
            r, g, b, a = disc_im.split()
            rgb = ImageEnhance.Brightness(Image.merge("RGB", (r, g, b))).enhance(factor)
            nr, ng, nb = rgb.split()
            disc_im = Image.merge("RGBA", (nr, ng, nb, a))

        # 在叠压上层的盘片下方加极浅分隔边影，保证同色盘面边界清晰又不产生外扩黑块
        if draw_step > 0:
            alpha_ch = disc_im.getchannel("A")
            inter_sh = Image.new("RGBA", disc_im.size, (0, 0, 0, 0))
            sh_fill = Image.new("RGBA", disc_im.size, (0, 0, 0, 72))
            inter_sh.paste(sh_fill, (0, 0), alpha_ch)
            inter_sh = inter_sh.filter(ImageFilter.GaussianBlur(4))
            sh_dx = -3 if direction == "rtl" else 3
            sh_px = max(0, min(total_w - inter_sh.width, px + sh_dx))
            sh_py = max(0, min(total_h - inter_sh.height, py + 2))
            group.alpha_composite(inter_sh, (sh_px, sh_py))

        group.alpha_composite(disc_im, (px, py))

    return group


def _fit_layer_item(
    src: Any,
    cfg: Dict[str, Any],
) -> Image.Image:
    """非截图层的等比缩放、圆角与边框，供渲染与预览共用（支持多碟列表横向叠放）。"""
    src_items = [x for x in src if x is not None] if isinstance(src, (list, tuple)) else ([src] if src is not None else [])
    if len(src_items) > 1:
        item = _compose_support_stack(src_items, cfg)
    else:
        m_scale = max(0.60, min(1.60, float(cfg.get("mask_scale") or 100) / 100.0))
        item = _fit_contain(
            src_items[0].convert("RGBA"),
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
    return item


def render_miximage_from_images_with_boxes(
    images: Dict[str, Any],
    layout: Optional[Dict[str, Any]] = None,
    *,
    platform_id: str = "",
    paths: Optional[ServerPaths] = None,
) -> Tuple[Optional[Image.Image], Dict[str, Dict[str, Any]]]:
    """渲染并返回每层实际矩形（画布坐标），供前端画布与手柄严格对齐。"""
    def _has_layer_img(val: Any) -> bool:
        if isinstance(val, (list, tuple)):
            return any(x is not None for x in val)
        return val is not None

    boxes: Dict[str, Dict[str, Any]] = {}
    norm = normalize_miximage_layout(layout)
    layers_cfg = norm["layers"]
    cw, ch = int(norm["canvas_width"]), int(norm["canvas_height"])
    for key in MIXIMAGE_LAYER_ORDER:
        cfg = layers_cfg[key]
        m_scale = max(0.60, min(1.60, float(cfg.get("mask_scale") or 100) / 100.0))
        reg_w = max(24, int(round(int(cfg["max_w"]) * m_scale)))
        reg_h = max(24, int(round(int(cfg["max_h"]) * m_scale)))
        rx, ry = compute_anchored_pos(
            cw, ch, reg_w, reg_h, str(cfg["anchor"]), int(cfg["x"]), int(cfg["y"])
        )
        boxes[key] = {
            "x": int(rx),
            "y": int(ry),
            "w": 0,
            "h": 0,
            "region_x": int(rx),
            "region_y": int(ry),
            "region_w": int(reg_w),
            "region_h": int(reg_h),
            "align_x": str(cfg.get("align_x") or "center"),
            "align_y": str(cfg.get("align_y") or "middle"),
            "z": int(cfg.get("z") or 1),
            "visible": bool(cfg.get("visible", True)),
            "has_image": _has_layer_img(images.get(key)),
        }
    if not any(_has_layer_img(images.get(k)) for k in MIXIMAGE_LAYER_ORDER):
        return None, boxes
    canvas = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    ordered = sorted(
        MIXIMAGE_LAYER_ORDER,
        key=lambda k: (int(layers_cfg[k]["z"]), MIXIMAGE_LAYER_ORDER.index(k)),
    )
    for key in ordered:
        cfg = layers_cfg[key]
        if not cfg.get("visible", True):
            continue
        src = images.get(key)
        if not _has_layer_img(src):
            continue
        try:
            if key == "screenshot":
                shot_img = src[0] if isinstance(src, (list, tuple)) else src
                item = _apply_screenshot_frame(shot_img, cfg, platform_id=platform_id, paths=paths)
            else:
                item = _fit_layer_item(src, cfg)
            rx = boxes[key]["region_x"]
            ry = boxes[key]["region_y"]
            reg_w = boxes[key]["region_w"]
            reg_h = boxes[key]["region_h"]
            if key == "support" and isinstance(src, (list, tuple)) and len([x for x in src if x is not None]) > 1:
                if item.width > reg_w or item.height > reg_h:
                    reg_w = max(reg_w, item.width)
                    reg_h = max(reg_h, item.height)
                    rx, ry = compute_anchored_pos(
                        cw, ch, reg_w, reg_h, str(cfg["anchor"]), int(cfg["x"]), int(cfg["y"])
                    )
                    boxes[key]["region_x"] = int(rx)
                    boxes[key]["region_y"] = int(ry)
                    boxes[key]["region_w"] = int(reg_w)
                    boxes[key]["region_h"] = int(reg_h)
            ax = str(cfg.get("align_x") or "center").strip().lower()
            ay = str(cfg.get("align_y") or "middle").strip().lower()
            if ax == "left":
                px = rx
            elif ax == "right":
                px = rx + reg_w - item.width
            else:
                px = rx + (reg_w - item.width) // 2
            if ay == "top":
                py = ry
            elif ay == "bottom":
                py = ry + reg_h - item.height
            else:
                py = ry + (reg_h - item.height) // 2
            boxes[key].update({
                "x": int(px),
                "y": int(py),
                "w": int(item.width),
                "h": int(item.height),
                "visible": True,
                "has_image": True,
            })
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
    return canvas, boxes


def render_miximage_from_images(
    images: Dict[str, Any],
    layout: Optional[Dict[str, Any]] = None,
    *,
    platform_id: str = "",
    paths: Optional[ServerPaths] = None,
) -> Optional[Image.Image]:
    """根据给定图层图片与布局配置渲染透明背景 Artbook miximage（support 支持单图或多碟列表）。"""
    canvas, _ = render_miximage_from_images_with_boxes(
        images, layout, platform_id=platform_id, paths=paths
    )
    return canvas


MIXIMAGE_CACHE_VERSION = 8


def _effective_layer_regions(
    meta: Dict[str, Any],
    layer_regions: Optional[Dict[str, str]],
    target_region: Optional[str] = None,
) -> Dict[str, str]:
    if layer_regions is None:
        raw_def = str(meta.get("default_region") or "").strip()
        if raw_def and target_region and normalize_region(target_region) != normalize_region(raw_def):
            return {}
        raw = meta.get("miximage_regions")
    else:
        raw = layer_regions
    out: Dict[str, str] = {}
    if isinstance(raw, dict):
        for layer in MIXIMAGE_LAYER_ORDER:
            val = raw.get(layer)
            if val is not None and str(val).strip():
                out[layer] = normalize_region(str(val))
    return out


def _bezel_dir_signature(paths: ServerPaths) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for label, directory in (("builtin", SERVER_BEZELS_DIR), ("custom", paths.server_dir / "bezels")):
        if not directory.exists():
            continue
        for fp in sorted(directory.glob("*.png")):
            sig = file_signature(fp)
            sig["dir"] = label
            out.append(sig)
    return out


def _effective_game_layout(
    meta: Dict[str, Any],
    game_layout_override: Any = "__unset__",
) -> Optional[Dict[str, Any]]:
    raw = meta.get("miximage_layout") if game_layout_override == "__unset__" else game_layout_override
    if isinstance(raw, dict) and raw:
        return copy.deepcopy(raw)
    return None


def _miximage_signature_payload(
    paths: ServerPaths,
    platform_id: str,
    ss_game_id: str,
    region: str,
    effective_regions: Dict[str, str],
    detailed: Dict[str, Optional[Dict[str, Any]]],
    box_front: Optional[Dict[str, Any]],
    config: Dict[str, Any],
    explicit_layout: Optional[Dict[str, Any]],
    game_layout: Optional[Dict[str, Any]] = None,
    box_region: str = "",
) -> Dict[str, Any]:
    source_states: Dict[str, Any] = {}
    for layer in MIXIMAGE_LAYER_ORDER:
        info = detailed.get(layer)
        if not info:
            source_states[layer] = None
            continue
        state: Dict[str, Any] = {
            "file": file_signature(info.get("path")),
            "type": info.get("type"),
            "region": info.get("region"),
            "fallback": bool(info.get("fallback")),
            "type_fallback": bool(info.get("type_fallback")),
        }
        multi_paths = info.get("paths")
        if isinstance(multi_paths, list) and len(multi_paths) > 1:
            state["files"] = [file_signature(fp) for fp in multi_paths]
        source_states[layer] = state
    out: Dict[str, Any] = {
        "cache_version": MIXIMAGE_CACHE_VERSION,
        "platform_id": str(platform_id or "").strip().lower(),
        "ss_game_id": str(ss_game_id or ""),
        "region": normalize_region(region),
        "layer_regions": effective_regions,
        "config": {
            "enabled": bool(config.get("enabled")),
            "base_layout": config.get("base_layout"),
            "custom_profile_diffs": config.get("custom_profile_diffs"),
            "platform_layout_diffs": config.get("platform_layout_diffs"),
            "platform_aspects": config.get("platform_aspects"),
            "rules": config.get("rules"),
            "traits": config.get("traits"),
            "builtin_profile_diffs": DEFAULT_PROFILE_DIFFS,
            "default_rules": DEFAULT_LAYOUT_RULES,
            "default_traits": DEFAULT_MIXIMAGE_TRAITS,
        },
        "explicit_layout": normalize_miximage_layout(explicit_layout) if explicit_layout is not None else None,
        "sources": source_states,
        "box_front": None if not box_front else {
            "file": file_signature(box_front.get("path")),
            "type": box_front.get("type"),
            "region": box_front.get("region"),
        },
        "bezels": _bezel_dir_signature(paths),
    }
    if box_region:
        out["box_region"] = box_region
    if isinstance(game_layout, dict) and game_layout:
        out["game_layout"] = game_layout
    return out


def _hash_payload(payload: Any) -> str:
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, ensure_ascii=False, default=str).encode("utf-8")
    ).hexdigest()


def miximage_cache_signature(
    paths: ServerPaths,
    platform_id: str,
    ss_game_id: str,
    region: str = "wor",
    *,
    layer_regions: Optional[Dict[str, str]] = None,
    explicit_layout: Optional[Dict[str, Any]] = None,
    config: Optional[Dict[str, Any]] = None,
    game_layout: Any = "__unset__",
) -> str:
    """不含图片解码的廉价缓存签名：配置 + 选中源文件状态 + 盒地区 + 单游戏覆盖 + 遮罩文件状态。"""
    pid = str(platform_id or "").strip().lower()
    gdir = paths.media_dir / pid / str(ss_game_id)
    meta = read_json(gdir / "metadata.json", {}) or {}
    effective_regions = _effective_layer_regions(meta, layer_regions, target_region=region)
    effective_game_layout = _effective_game_layout(meta, game_layout)
    detailed = resolve_miximage_sources_detailed(gdir, region, effective_regions)
    box_front = resolve_miximage_box_front_detailed(gdir, region, effective_regions)
    box_reg = normalize_region(
        (box_front or {}).get("region") or (detailed.get("box") or {}).get("region") or region
    )
    cfg = config or get_miximage_config_internal(paths)
    payload = _miximage_signature_payload(
        paths,
        pid,
        ss_game_id,
        region,
        effective_regions,
        detailed,
        box_front,
        cfg,
        explicit_layout,
        effective_game_layout,
        box_region=box_reg,
    )
    return _hash_payload(payload)


def _probe_source_features(
    platform_id: str,
    source_paths: Dict[str, Optional[Path]],
    box_front_path: Optional[Path],
) -> Dict[str, Any]:
    loaded: Dict[str, Optional[Image.Image]] = {}
    try:
        for layer in MIXIMAGE_LAYER_ORDER:
            fp = source_paths.get(layer)
            if fp and fp.exists():
                try:
                    im = Image.open(fp)
                    im.load()
                    loaded[layer] = im
                except Exception:
                    pass
        if box_front_path and box_front_path.exists():
            try:
                im = Image.open(box_front_path)
                im.load()
                loaded["box2dfront"] = im
            except Exception:
                pass
        return build_miximage_features(platform_id, loaded)
    finally:
        for im in loaded.values():
            if im is not None:
                try:
                    im.close()
                except Exception:
                    pass


def _public_source_info(info: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not info:
        return None
    out: Dict[str, Any] = {
        "filename": info.get("filename") or "",
        "type": info.get("type") or "",
        "region": info.get("region") or "",
        "requested_region": info.get("requested_region") or "",
        "fallback": bool(info.get("fallback")),
        "type_fallback": bool(info.get("type_fallback")),
        "has_layer_region_override": bool(info.get("layer_region_override")),
        "layer_region_override": info.get("layer_region_override") or "",
        "source": info.get("source") or "",
    }
    filenames = info.get("filenames")
    if isinstance(filenames, list) and filenames:
        out["filenames"] = list(filenames)
        out["disc_count"] = len(filenames)
    return out


def resolve_miximage_recipe(
    paths: ServerPaths,
    platform_id: str,
    ss_game_id: str,
    region: str = "wor",
    *,
    layer_regions: Optional[Dict[str, str]] = None,
    config: Optional[Dict[str, Any]] = None,
    explicit_layout: Optional[Dict[str, Any]] = None,
    profile_override: Optional[str] = None,
    active_platform_layout: bool = True,
    apply_traits: bool = True,
    game_layout: Any = "__unset__",
    active_game_layout: bool = True,
) -> Optional[Dict[str, Any]]:
    """统一解析 Miximage 素材、特征、命中规则、生效布局与缓存指纹。"""
    pid = str(platform_id or "").strip().lower()
    reg = normalize_region(region)
    gdir = paths.media_dir / pid / str(ss_game_id)
    if not gdir.exists() or not gdir.is_dir():
        return None
    meta = read_json(gdir / "metadata.json", {}) or {}
    effective_regions = _effective_layer_regions(meta, layer_regions, target_region=reg)
    effective_game_layout = _effective_game_layout(meta, game_layout)
    detailed = resolve_miximage_sources_detailed(gdir, reg, effective_regions)
    box_front = resolve_miximage_box_front_detailed(gdir, reg, effective_regions)
    box_reg = normalize_region(
        (box_front or {}).get("region") or (detailed.get("box") or {}).get("region") or reg
    )
    source_paths = {
        layer: (info.get("path") if info else None)
        for layer, info in detailed.items()
    }
    sup_info = detailed.get("support") or {}
    support_paths = list(sup_info.get("paths") or ([] if not source_paths.get("support") else [source_paths["support"]]))
    features = _probe_source_features(pid, source_paths, box_front.get("path") if box_front else None)
    cfg = config or get_miximage_config_internal(paths)
    layout, matched = resolve_effective_layout_from_config(
        cfg,
        pid,
        features,
        explicit_layout=explicit_layout,
        profile_override=profile_override,
        active_platform_layout=active_platform_layout,
        apply_traits=apply_traits,
        box_region=box_reg,
        game_layout=effective_game_layout,
        active_game_layout=active_game_layout,
    )
    signature_payload = _miximage_signature_payload(
        paths,
        pid,
        ss_game_id,
        reg,
        effective_regions,
        detailed,
        box_front,
        cfg,
        explicit_layout,
        effective_game_layout if active_game_layout else None,
        box_region=box_reg,
    )
    signature = _hash_payload(signature_payload)
    fingerprint = _hash_payload({
        "signature": signature,
        "layout": layout,
        "rule_id": matched.get("rule_id"),
        "profile_id": matched.get("profile_id"),
    })
    return {
        "platform_id": pid,
        "ss_game_id": str(ss_game_id),
        "region": reg,
        "box_region": box_reg,
        "gdir": gdir,
        "source_paths": source_paths,
        "source_support_paths": support_paths,
        "sources": {layer: _public_source_info(info) for layer, info in detailed.items()},
        "box_front": _public_source_info(box_front),
        "layer_regions": effective_regions,
        "game_layout": effective_game_layout,
        "features": features,
        "matched": matched,
        "layout": layout,
        "signature": signature,
        "fingerprint": fingerprint,
        "has_any_image": any(p is not None for p in source_paths.values()),
    }


def recipe_public_view(recipe: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not recipe:
        return None
    return {
        "platform_id": recipe.get("platform_id") or "",
        "ss_game_id": recipe.get("ss_game_id") or "",
        "region": recipe.get("region") or "",
        "box_region": recipe.get("box_region") or "",
        "sources": recipe.get("sources") or {},
        "box_front": recipe.get("box_front"),
        "layer_regions": recipe.get("layer_regions") or {},
        "game_layout": recipe.get("game_layout"),
        "features": recipe.get("features") or {},
        "matched": recipe.get("matched") or {},
        "layout": recipe.get("layout") or {},
        "fingerprint": recipe.get("fingerprint") or "",
        "has_any_image": bool(recipe.get("has_any_image")),
    }


def _close_loaded_images(images: Dict[str, Any]) -> None:
    for val in images.values():
        items = val if isinstance(val, (list, tuple)) else [val]
        for im in items:
            if im is not None:
                try:
                    im.close()
                except Exception:
                    pass


def _load_recipe_images(recipe: Dict[str, Any]) -> Dict[str, Any]:
    loaded: Dict[str, Any] = {}
    for layer, fp in (recipe.get("source_paths") or {}).items():
        if layer == "support":
            sup_paths = [p for p in (recipe.get("source_support_paths") or []) if p and p.exists()]
            if not sup_paths and fp and fp.exists():
                sup_paths = [fp]
            sup_imgs: List[Image.Image] = []
            for sp in sup_paths[:8]:
                try:
                    im = Image.open(sp)
                    im.load()
                    sup_imgs.append(im)
                except Exception:
                    pass
            if len(sup_imgs) > 1:
                loaded["support"] = sup_imgs
            elif len(sup_imgs) == 1:
                loaded["support"] = sup_imgs[0]
            continue
        if fp and fp.exists():
            try:
                im = Image.open(fp)
                im.load()
                loaded[layer] = im
            except Exception:
                pass
    return loaded


def render_miximage_recipe(
    recipe: Dict[str, Any],
    paths: ServerPaths,
) -> Tuple[Optional[Image.Image], Dict[str, Dict[str, Any]]]:
    images = _load_recipe_images(recipe)
    try:
        return render_miximage_from_images_with_boxes(
            images,
            layout=recipe.get("layout"),
            platform_id=str(recipe.get("platform_id") or ""),
            paths=paths,
        )
    finally:
        _close_loaded_images(images)


def render_miximage_from_dir(
    gdir: Path,
    region: str = "wor",
    *,
    layout: Optional[Dict[str, Any]] = None,
    platform_id: str = "",
    paths: Optional[ServerPaths] = None,
    layer_regions: Optional[Dict[str, str]] = None,
) -> Optional[Image.Image]:
    pid = str(platform_id or "").strip().lower() or gdir.parent.name
    if paths is not None:
        recipe = resolve_miximage_recipe(
            paths,
            pid,
            gdir.name,
            region,
            layer_regions=layer_regions,
            explicit_layout=layout,
        )
        if not recipe:
            return None
        canvas, _ = render_miximage_recipe(recipe, paths)
        return canvas
    meta = read_json(gdir / "metadata.json", {}) or {}
    regions = _effective_layer_regions(meta, layer_regions, target_region=region)
    detailed = resolve_miximage_sources_detailed(gdir, region, regions)
    loaded: Dict[str, Any] = {}
    try:
        for layer, info in detailed.items():
            if layer == "support" and info and info.get("paths"):
                sup_imgs: List[Image.Image] = []
                for sp in list(info["paths"])[:8]:
                    if sp and sp.exists():
                        try:
                            im = Image.open(sp)
                            im.load()
                            sup_imgs.append(im)
                        except Exception:
                            pass
                if len(sup_imgs) > 1:
                    loaded["support"] = sup_imgs
                elif len(sup_imgs) == 1:
                    loaded["support"] = sup_imgs[0]
                continue
            fp = info.get("path") if info else None
            if fp and fp.exists():
                im = Image.open(fp)
                im.load()
                loaded[layer] = im
        return render_miximage_from_images(loaded, layout=layout or DEFAULT_MIXIMAGE_LAYOUT, platform_id=pid, paths=None)
    finally:
        _close_loaded_images(loaded)


def render_miximage_preview_result(
    paths: ServerPaths,
    *,
    platform_id: str = "",
    ss_game_id: str = "",
    region: str = "wor",
    layout: Optional[Dict[str, Any]] = None,
    custom_images: Optional[Dict[str, Any]] = None,
    layer_regions: Optional[Dict[str, str]] = None,
    config: Optional[Dict[str, Any]] = None,
    profile_override: Optional[str] = None,
    active_platform_layout: bool = True,
    apply_traits: bool = True,
    game_layout: Any = "__unset__",
    active_game_layout: bool = True,
) -> Optional[Dict[str, Any]]:
    """内存中渲染预览，返回图片字节、每层矩形与解析诊断（不写磁盘缓存）。"""
    canvas: Optional[Image.Image] = None
    boxes: Dict[str, Dict[str, Any]] = {}
    recipe: Optional[Dict[str, Any]] = None
    effective_layout: Dict[str, Any] = normalize_miximage_layout(layout)
    if custom_images and not (platform_id and ss_game_id):
        canvas, boxes = render_miximage_from_images_with_boxes(
            custom_images,
            layout=layout or DEFAULT_MIXIMAGE_LAYOUT,
            platform_id=platform_id,
            paths=paths,
        )
    elif platform_id and ss_game_id:
        recipe = resolve_miximage_recipe(
            paths,
            platform_id,
            ss_game_id,
            region,
            layer_regions=layer_regions,
            config=config,
            explicit_layout=layout,
            profile_override=profile_override,
            active_platform_layout=active_platform_layout,
            apply_traits=apply_traits,
            game_layout=game_layout,
            active_game_layout=active_game_layout,
        )
        if recipe:
            effective_layout = recipe["layout"]
            if custom_images:
                disk_images = _load_recipe_images(recipe)
                try:
                    merged = dict(disk_images)
                    merged.update(custom_images)
                    canvas, boxes = render_miximage_from_images_with_boxes(
                        merged,
                        layout=effective_layout,
                        platform_id=str(recipe.get("platform_id") or ""),
                        paths=paths,
                    )
                finally:
                    _close_loaded_images(disk_images)
            else:
                canvas, boxes = render_miximage_recipe(recipe, paths)
        elif custom_images:
            canvas, boxes = render_miximage_from_images_with_boxes(
                custom_images,
                layout=layout or DEFAULT_MIXIMAGE_LAYOUT,
                platform_id=platform_id,
                paths=paths,
            )
    if canvas is None:
        return None
    buf = io.BytesIO()
    canvas.save(buf, format="WEBP", quality=86, method=4)
    return {
        "bytes": buf.getvalue(),
        "layout": effective_layout,
        "layer_boxes": boxes,
        "recipe": recipe_public_view(recipe),
        "width": int(effective_layout["canvas_width"]),
        "height": int(effective_layout["canvas_height"]),
    }


def render_miximage_preview_bytes(
    paths: ServerPaths,
    *,
    platform_id: str = "",
    ss_game_id: str = "",
    region: str = "wor",
    layout: Optional[Dict[str, Any]] = None,
    custom_images: Optional[Dict[str, Image.Image]] = None,
    layer_regions: Optional[Dict[str, str]] = None,
    config: Optional[Dict[str, Any]] = None,
    profile_override: Optional[str] = None,
    active_platform_layout: bool = True,
    apply_traits: bool = True,
) -> Optional[bytes]:
    """在内存中实时渲染 WebP 预览图（不覆盖磁盘缓存）。"""
    result = render_miximage_preview_result(
        paths,
        platform_id=platform_id,
        ss_game_id=ss_game_id,
        region=region,
        layout=layout,
        custom_images=custom_images,
        layer_regions=layer_regions,
        config=config,
        profile_override=profile_override,
        active_platform_layout=active_platform_layout,
        apply_traits=apply_traits,
    )
    return result["bytes"] if result else None


def _sidecar_path(gdir: Path, reg: str) -> Path:
    return gdir / f".miximage_{reg}.json"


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
    """懒生成并按指纹校验 `miximage_{region}.webp` 缓存。"""
    reg = normalize_region(region)
    gdir = paths.media_dir / platform_id / str(ss_game_id)
    if not gdir.exists():
        return None
    out_path = gdir / f"miximage_{reg}.webp"
    sidecar_path = _sidecar_path(gdir, reg)

    def _cache_valid() -> bool:
        if not out_path.exists() or out_path.stat().st_size <= 0:
            return False
        try:
            sidecar = read_json(sidecar_path, {}) or {}
            if sidecar.get("cache_version") != MIXIMAGE_CACHE_VERSION:
                return False
            cfg = get_miximage_config_internal(paths)
            sig = miximage_cache_signature(
                paths, platform_id, ss_game_id, reg,
                layer_regions=layer_regions,
                explicit_layout=layout,
                config=cfg,
            )
            return str(sidecar.get("signature") or "") == sig
        except Exception:
            return False

    if not force and _cache_valid():
        return out_path

    lock = _lock_for(f"{platform_id}/{ss_game_id}/{reg}")
    with lock:
        if not force and _cache_valid():
            return out_path
        cfg = get_miximage_config_internal(paths)
        recipe = resolve_miximage_recipe(
            paths,
            platform_id,
            ss_game_id,
            reg,
            layer_regions=layer_regions,
            config=cfg,
            explicit_layout=layout,
        )
        if not recipe or not recipe.get("has_any_image"):
            return None
        canvas, _boxes = render_miximage_recipe(recipe, paths)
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
        atomic_write_json(sidecar_path, {
            "cache_version": MIXIMAGE_CACHE_VERSION,
            "signature": recipe.get("signature") or "",
            "fingerprint": recipe.get("fingerprint") or "",
            "generated_at": int(time.time()),
        })
        return out_path


def invalidate_miximages(
    paths: ServerPaths,
    platform_id: str,
    ss_game_id: str,
    region: str = "",
) -> int:
    """删除已缓存的 miximage_*.webp 与指纹 sidecar，便于媒体替换或区域补抓后重新合成。"""
    gdir = paths.media_dir / platform_id / str(ss_game_id)
    if not gdir.exists():
        return 0
    reg = normalize_region(region) if region else ""
    targets: List[Path] = []
    if reg:
        targets.extend([gdir / f"miximage_{reg}.webp", gdir / f".miximage_{reg}.json"])
    else:
        targets.extend(gdir.glob("miximage_*.webp"))
        targets.extend(gdir.glob(".miximage_*.json"))
    removed = 0
    for path in targets:
        if path.exists() and path.is_file():
            try:
                path.unlink()
                removed += 1
            except OSError:
                pass
    return removed


def _db_default_regions(db: Any, platform_id: Optional[str] = None) -> Dict[Tuple[str, str], str]:
    out: Dict[Tuple[str, str], str] = {}
    if db is None:
        return out
    try:
        if platform_id:
            pids = [platform_id]
        else:
            pids = list((db.platform_counts() or {}).keys())
        for pid in pids:
            for work in db.list_works(pid):
                sid = str(work.get("ss_game_id") or "").strip()
                if not sid:
                    continue
                out[(str(pid), sid)] = normalize_region(work.get("default_region") or "wor")
    except Exception:
        return out
    return out


def rebuild_existing_miximages(
    paths: ServerPaths,
    *,
    platform_id: Optional[str] = None,
    layout: Optional[Dict[str, Any]] = None,
    include_missing: bool = False,
    force: bool = True,
    progress_cb: Optional[Any] = None,
    should_stop: Optional[Any] = None,
    db: Optional[Any] = None,
) -> Dict[str, Any]:
    """重建现存 miximage 缓存，可选补全各作品当前默认区域；支持进度与取消。"""
    base = (paths.media_dir / platform_id) if platform_id else paths.media_dir
    if not base.exists():
        return {"rebuilt": 0, "failed": 0, "cancelled": False, "total": 0}
    targets: List[Tuple[str, str, str]] = []
    seen: set[Tuple[str, str, str]] = set()
    for mix_path in sorted(base.rglob("miximage_*.webp")):
        rel = mix_path.relative_to(paths.media_dir)
        if len(rel.parts) != 3:
            continue
        pid, ss_id, fname = rel.parts
        reg = fname[len("miximage_"):-len(".webp")]
        triple = (pid, ss_id, normalize_region(reg))
        if triple not in seen:
            seen.add(triple)
            targets.append(triple)
    if include_missing:
        db_regions = _db_default_regions(db, platform_id)
        for meta_path in sorted(base.rglob("metadata.json")):
            rel = meta_path.relative_to(paths.media_dir)
            if len(rel.parts) != 3:
                continue
            pid, ss_id, _ = rel.parts
            meta = read_json(meta_path, {}) or {}
            regions_avail = meta.get("regions_available") or []
            db_reg = db_regions.get((pid, ss_id))
            reg = normalize_region(
                db_reg
                or meta.get("default_region")
                or (regions_avail[0] if regions_avail else "wor")
            ) or "wor"
            triple = (pid, ss_id, reg)
            if triple not in seen:
                seen.add(triple)
                targets.append(triple)
    total = len(targets)
    rebuilt = 0
    failed = 0
    cancelled = False
    if progress_cb:
        try:
            progress_cb({"current": 0, "total": max(1, total), "label": "准备重建 Miximage", "stage": "准备中"})
        except Exception:
            pass
    for idx, (pid, ss_id, reg) in enumerate(targets, start=1):
        if should_stop and should_stop():
            cancelled = True
            break
        game_title = f"#{ss_id}"
        try:
            meta = read_json(paths.media_dir / pid / ss_id / "metadata.json", {}) or {}
            titles = meta.get("titles") if isinstance(meta.get("titles"), dict) else {}
            game_title = str(titles.get("zh") or titles.get("en") or titles.get("jp") or f"#{ss_id}").strip()
        except Exception:
            pass
        item_ok = False
        try:
            if ensure_miximage(paths, pid, ss_id, reg, force=force, layout=layout):
                rebuilt += 1
                item_ok = True
            else:
                failed += 1
        except Exception:
            failed += 1
        if progress_cb:
            try:
                progress_cb({
                    "current": idx,
                    "total": max(1, total),
                    "platform_id": pid,
                    "ss_game_id": ss_id,
                    "region": reg,
                    "title": f"[{pid.upper()}] {game_title}",
                    "filename": f"miximage_{reg}.webp",
                    "rebuilt": rebuilt,
                    "failed": failed,
                    "ok": item_ok,
                    "label": f"{'✅' if item_ok else '⚠️'} [{pid.upper()}] {game_title} ({reg})",
                    "stage": "合成 Miximage",
                })
            except Exception:
                pass
    return {"rebuilt": rebuilt, "failed": failed, "cancelled": cancelled, "total": total}


def preview_miximage_rule_changes(
    paths: ServerPaths,
    db: Any = None,
    draft_config: Optional[Dict[str, Any]] = None,
    platform_filter: str = "",
) -> Dict[str, Any]:
    """不落盘地评估规则/布局变更：统计命中分布与生效布局发生变化的作品。"""
    current = get_miximage_config_internal(paths)
    draft = draft_config or current
    pid_filter = str(platform_filter or "").strip().lower()
    db_regions = _db_default_regions(db, pid_filter or None)
    media_root = paths.media_dir
    total = 0
    changed_count = 0
    changed_samples: List[Dict[str, Any]] = []
    profile_counts: Dict[str, int] = {}
    rule_counts: Dict[str, int] = {}
    if not media_root.exists():
        return {
            "total": 0,
            "changed_count": 0,
            "changed_samples": [],
            "distribution": [],
            "rule_counts": [],
            "platform_id": pid_filter,
        }
    for pdir in sorted(media_root.iterdir()):
        if not pdir.is_dir():
            continue
        pid = pdir.name
        if pid not in PLATFORM_CATALOG:
            continue
        if pid_filter and pid != pid_filter:
            continue
        for gdir in sorted(pdir.iterdir()):
            if not gdir.is_dir() or not (gdir / "metadata.json").exists():
                continue
            gid = gdir.name
            meta = read_json(gdir / "metadata.json", {}) or {}
            regs_avail = meta.get("regions_available") or []
            reg = db_regions.get((pid, gid)) or normalize_region(
                meta.get("default_region") or (regs_avail[0] if regs_avail else "wor")
            )
            recipe = resolve_miximage_recipe(paths, pid, gid, reg, config=draft)
            if not recipe or not recipe.get("has_any_image"):
                continue
            total += 1
            matched = recipe.get("matched") or {}
            profile = str(matched.get("profile_id") or "console_4_3")
            profile_counts[profile] = profile_counts.get(profile, 0) + 1
            for rule in matched.get("matched_rules") or []:
                rid = str(rule.get("id") or "")
                if rid:
                    rule_counts[rid] = rule_counts.get(rid, 0) + 1
            current_layout, _current_matched = resolve_effective_layout_from_config(
                current,
                pid,
                recipe["features"],
                box_region=str(recipe.get("box_region") or ""),
                game_layout=recipe.get("game_layout"),
            )
            if current_layout != recipe["layout"]:
                changed_count += 1
                if len(changed_samples) < 100:
                    titles = meta.get("titles") or {}
                    title = titles.get("zh") or titles.get("ja") or titles.get("en") or gid
                    changed_samples.append({
                        "platform_id": pid,
                        "ss_game_id": gid,
                        "title": str(title),
                        "region": reg,
                        "profile_before": _current_matched.get("profile_id"),
                        "profile_after": profile,
                        "rule_after": matched.get("rule_id"),
                        "reason_after": matched.get("reason"),
                    })
    distribution = [
        {
            "profile_id": pkey,
            "profile_name": (MIXIMAGE_PROFILES_META.get(pkey) or {}).get("name") or pkey,
            "count": count,
        }
        for pkey, count in sorted(profile_counts.items(), key=lambda kv: (-kv[1], kv[0]))
    ]
    return {
        "total": total,
        "changed_count": changed_count,
        "changed_samples": changed_samples,
        "distribution": distribution,
        "rule_counts": [
            {"rule_id": rid, "count": count}
            for rid, count in sorted(rule_counts.items(), key=lambda kv: (-kv[1], kv[0]))
        ],
        "platform_id": pid_filter,
    }


def clear_miximage_caches(paths: ServerPaths, *, clear_files: bool = False) -> Dict[str, Any]:
    """清理内存遮罩缓存与指纹缓存；可选删除硬盘上的 miximage 与 sidecar。"""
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
        for sidecar in list(paths.media_dir.rglob(".miximage_*.json")):
            try:
                if sidecar.is_file():
                    sidecar.unlink()
            except OSError:
                pass
    return {"cleared_bezel_cache": True, "removed_miximages": removed}
