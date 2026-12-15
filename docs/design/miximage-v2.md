# Miximage 规则、配置与缓存 v2

> 状态：已实现（2026-12-15）。代码入口：`apps/server/server/miximage.py`、`apps/server/server/app.py`、`apps/server/server/static/app.js`。

## 目标

- 服务端是唯一渲染器：素材选择、规则匹配、布局合并、缓存指纹都由 `resolve_miximage_recipe()` 统一完成。
- 规则按正交维度拆分：截图方向、盒型、缺图层、平台遮罩、截图比例互不覆盖。
- 配置只保存稀疏差异，未修改字段继续继承基准布局与后续默认值。
- 前端画布使用服务端渲染结果与每层实测矩形，只保留交互手柄和辅助线。

## 配置存储

`_server/server_config.json` 中：

- `miximage_layout`：基准布局（完整、规范化）。
- `miximage_profiles`：`version: 2` 的稀疏配置。

```json
{
  "version": 2,
  "enabled": true,
  "profile_diffs": {
    "wide_box_landscape": {"layers": {"box": {"x": 28}}}
  },
  "platform_layout_diffs": {
    "dreamcast": {"layers": {"box": {"x": 88}}}
  },
  "platform_aspects": {"famicom": "4:3"},
  "rules": [],
  "traits": {"bezel": {}, "aspect": {}}
}
```

- `profile_diffs` 只保存自定义 profile 相对基准布局的差异；未写入的 profile 使用 `DEFAULT_PROFILE_DIFFS`。
- `platform_layout_diffs` 只保存平台专属差异。
- `rules` 省略时使用 `DEFAULT_LAYOUT_RULES`；`traits` 省略时使用内置平台特性。
- 保存时会自动移除与内置默认相同的 profile，避免把默认值固化为自定义。

## 生效顺序

1. 基准布局 `miximage_layout`。
2. 若 `enabled`：应用命中的 layout 规则对应的 profile 差异。
3. 若 `enabled`：应用平台特性（遮罩仅在截图遮罩为 `none/auto` 时，比例仅在 `aspect_mode=auto` 时）。
4. 应用平台专属布局差异。
5. 未锁定比例的截图再应用手动 `platform_aspects`（优先于内置比例特性）。
6. 显式预览布局 / 临时草稿配置在各自的调用入口覆盖以上结果。

## 布局规则

规则列表按 `priority` 降序评估，取第一条命中作为 layout profile；所有命中规则都会出现在诊断里。

支持的条件键：

- `platforms`: 平台 ID 列表。
- `missing_any`: 缺失层列表（`screenshot/box/support/wheel`）。
- `screenshot_ar_lt` / `screenshot_ar_gte`: 截图原始宽高比。
- `box_ar_lt` / `box_ar_gte`: 优先用 `box2dfront`（并裁透明留白）的盒型宽高比。

内置规则：

- 竖屏截图 → `vertical_tate_dual`
- 缺盒装 → `minimal_missing`
- 数字平台缺卡带 → `minimal_missing`
- 横盒（AR ≥ 1.25）→ `wide_box_landscape`
- 复古方屏掌机 → `handheld_gb_gbc`
- 宽屏掌机 → `handheld_3_2_16_9`
- 兜底 → `console_4_3`

平台遮罩与内置截图比例存放在 `traits`，独立于上述规则，因此 GBA 横盒仍会叠加 GBA 遮罩与 3:2 比例。

## 素材解析与缓存

- `resolve_miximage_sources_detailed()` 返回每层的文件、类型、区域、回退标记与候选来源。
- 层区域优先使用每游戏 `miximage_regions`，其次默认区域回退链。
- 缓存文件仍为 `miximage_<region>.webp`，旁边增加隐藏指纹文件 `.miximage_<region>.json`。
- 指纹包含：缓存版本、生效配置、规则/特性、显式布局、选中源文件的 mtime/size、用于盒型判定的 `box2dfront`、遮罩目录文件状态。
- `ensure_miximage()` 命中指纹则直接复用；指纹变化时自动重建，不再依赖手动清缓存。
- 任一区域媒体变化会失效该作品全部混图；删除区域同样失效全部。
- 遮罩窗口缓存 key 包含文件 mtime/size，同名覆盖不会读到旧窗口。
- 后台重建任务：`POST /api/v2/miximages/rebuild` 带 `async: true`，支持进度、取消与 `force`（默认跳过未变化指纹）。

## API 摘要

- `GET /api/v2/miximages/layout`：兼容字段 `layout/profiles_cfg/default_profiles`，新增 `config_v2`（稀疏差异、规则、特性）。
- `POST /api/v2/miximages/layout`：
  - `config_patch`：按范围保存 `layout / enabled / profile_diffs / platform_layout_diffs / platform_aspects / rules / traits`。
  - 旧版 `layout + profiles_cfg + platform_layout_id` 仍兼容。
- `POST /api/v2/miximages/preview`：支持 `config_draft`、`profile_override`（或 `__base__`）、`active_platform_layout`、`layer_regions`、`apply_traits`；返回 `data_url`、生效 `layout`、`layer_boxes`、`recipe`。
- `GET /api/v2/miximages/sample-assets`：支持 `layer_regions`，返回 `source_info`、`regions`、`matched_profile`、`recipe`。
- `GET /api/v2/miximages/recipe`：只解析不渲染。
- `POST /api/v2/miximages/preferences`：保存每游戏默认区域与四层区域，并可选立即合成。
- `POST /api/v2/miximages/rules/preview`：不落盘预演规则/布局变更，返回命中分布与变化样例。

## 编辑界面

- 画布显示服务端返回的合成图；拖动时本地先移动外框，停止后由服务端刷新图片与手柄矩形。
- 保存前比较快照，只提交改动范围；如其他范围也有改动会明确确认，取消则不写入。
- 已提供：撤销/重做（40 步）、恢复当前字段继承值、重置当前层、未保存关闭提示、规则/特性 JSON 编辑与影响预演、样本搜索、图层面板区域保存。
- 截图比例支持 `stretch / crop / letterbox`。
