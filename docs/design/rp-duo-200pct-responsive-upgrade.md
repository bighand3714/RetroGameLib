# RP Duo 双屏 200% 缩放自适应升级方案

> **适用对象**：人类阅读决策 + **DeepSeek V4 Flash 1214** 分步精确执行  
> **覆盖范围**：App 前端（`apps/vitrine/packages/renderer`）+ Server 管理端（`apps/server/server/static`）  
> **核心铁律**：**1080p+ 默认桌面端（≥ `1280×720` / `1920×1080 @ 100%`）视觉与交互 100% 保持不变**

---

## 1. TL;DR 一句话看懂

项目当前的响应式断点大多写在 **`max-width: 900px` / `760px` / `700px`**，但 RP Duo 在默认 **200% 缩放**下，1080p 上屏的实际 CSS 视口宽度是 **`960px`**，比 `900px` 刚好宽出 `60px`——导致几乎所有小屏适配规则**全部失灵**；与此同时，4:3 下屏（980p @ 200% ≈ **`653×490`**）在高度上极度紧凑，且缺少 `@container` 容器查询支持 PC 端 `F10` 虚拟双屏预览。

本方案采用 **「零改动 1080p+ 桌面默认规则 + 新增两级精准视口/容器断点」** 的保守策略，通过 10 个原子任务（`T1`–`T10`）完成 App 与 Server 全链路适配。

---

## 2. 目标视口换算表（为什么会不适配）

> 浏览器 **200% 缩放** 与 Android WebView **DPR 2 / `androidScale.ts` 默认 200%** 等价：CSS 像素尺寸 = 物理分辨率 ÷ 2。

| 场景 | 物理分辨率 | 缩放倍率 | 实际 CSS 视口 (`W × H`) | 扣浏览器栏后常见高度 | 现状评估 |
| --- | --- | --- | --- | --- | --- |
| **桌面基准（禁止改动）** | `1920×1080`+ | 100% | **`1920×1080`**（最低 `1280×720`） | `~1000px` / `~650px` | ✅ 保持原样 |
| **RP Duo 上屏（5.5"）** | `1920×1080` | 200% | **`960×540`** | `~470–510px` | ❌ `900px` 断点未触发；垂直空间爆仓 |
| **RP Duo 下屏（980p 4:3）** | `~1307×980`（或 `1280×960` / `1240×1080`） | 200% | **`620–654 × 480–540`** | `~430–500px` | ❌ `560px` 断点未触发；工具栏/卡片挤压 |
| **PC `F10` 虚拟双屏下屏** | 桌面 `1920×1080` 内嵌 | 100% / 200% | 视口仍大，但**容器宽度仅 `~420–620px`** | `~320–450px` | ❌ `@media` 不看容器宽度 |

> [!TIP]
> **怎么用浏览器测试？**
> - 测 **RP Duo 上屏**：Chrome/Edge 窗口设为 **`1920×1080`** 后按 `Ctrl` + `+` 放大到 **200%**（此时 CSS 视口正好 **`960×540`**）；或 DevTools 切换为 `960 × 540` / `960 × 490`。
> - 测 **RP Duo 下屏**：DevTools 切换为 **`654 × 490`** 或 **`640 × 480`**（也可同时打开 `?screen=auxiliary` 测试真实副屏布局）。
> - 回归 **桌面默认端**：恢复 **100%** 缩放，在 `1920×1080` 和 `1280×720` 下确认与改造前完全一致。

```mermaid
flowchart LR
    A["1920×1080 @ 200%<br/>实际 960×540 CSS px"] --> B{"现有断点检查"}
    B -->|"tactile.css @media max-width:900px"| C["未触发! (960 > 900)"]
    B -->|"styles.css @media max-width:900px"| C
    B -->|"account.html @media max-width:700px"| C
    B -->|"tactile.css @media max-width:560px (下屏)"| D["未触发! (654 > 560)"]
    C --> E["结果: 桌面宽版强行塞进 5.5 寸屏<br/>顶栏溢出、双栏挤压、文字截断、高度裁切"]
    D --> E
```

---

## 3. 统一断点设计（严守 1080p+ 零改动）

所有新规则只允许落入以下 **两级断点 + 一个容器查询** 内，任何 `min-width: 1280px`（含 `1920×1080 @ 100%`）的桌面屏幕**绝不会命中**：

| 层级 | CSS 条件 | 命中目标 | 桌面 1080p+ (`≥1280×720`) 是否命中 |
| --- | --- | --- | --- |
| **Tier 1 · 掌机紧凑横屏** | `@media (max-width: 1024px), ((max-width: 1200px) and (max-height: 600px))` | RP Duo 上屏 **`960×540`**（含地址栏矮屏 `960×470`）、下屏、以及后续 175% 近似测试窗口 | ❌ 绝不命中 |
| **Tier 1-H · 矮屏垂直压缩** | `@media (max-height: 580px) and (max-width: 1200px)` | 所有高度 `≤ 580px` 的 200% 缩放横屏/方屏（上屏 `540px` / 下屏 `480–540px`） | ❌ 绝不命中 |
| **Tier 2 · 4:3 下屏/窄屏** | `@media (max-width: 720px)` | RP Duo 下屏 **`620–654 × 480–540`**、手机竖屏 | ❌ 绝不命中 |
| **Container · 副屏组件自身** | `@container rpduo-aux (max-width: 720px)` | `DualAuxShell` 无论在真实 4:3 副屏还是 `F10` PC 模拟下屏都自动适配 | ❌ 只影响下屏组件 |

> [!IMPORTANT]
> **为什么用 `(max-width: 1200px) and (max-height: 600px)` 而不是单独 `(max-height: 600px)`？**  
> 防止桌面端用户把 1920px 宽浏览器拉矮（例如 `1920×580` 分屏）时意外触发展柜的掌机布局。

---

## 4. 现存代码问题清单（按实际文件核查）

### 4.1 App 前端（`apps/vitrine/packages/renderer`）

| 模块 / 文件 | 行号锚点 | 实测问题 | 优先级 |
| --- | --- | --- | --- |
| [androidScale.ts](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/vitrine/packages/renderer/src/utils/androidScale.ts) / [index.html](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/vitrine/packages/renderer/index.html) | `index.html:9-49` | Android 端默认 200%（上屏 `1920/2=960`，下屏 `physicalWidth/2≈620-654`），逻辑正常，**无需改动**，作为本次 CSS 适配基准。 | 只读基准 |
| [tactile.css](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/vitrine/packages/renderer/src/styles/tactile.css) 顶栏/全局 | `204-260`, `2351-2373`, `2619-2653` | 现有紧凑规则卡在 `max-width: 900px`，`960×540` 下 `.top-nav`（左右 `36px` padding + `VITRINE` + 22px 间距）、`.bottom-legend`（34px 高）与各页面左右 `36–48px` padding 全部吃掉宝贵空间。 | **P0** |
| [tactile.css](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/vitrine/packages/renderer/src/styles/tactile.css) 启动页 Hero/视频 | `133-150`, `568-615`, `2655-2677`, `3518-3528` | `.frameless-hero` 左右 `48px` padding、`.hero-logo-wrap` 最小 `96px` 高、`.backdrop-video-stage` `calc(100dvh - 245px)` 在 `470–510px` 高度下仅剩 `225px`；`max-height: 540px` 规则还不够激进（缺少 `margin-bottom`/按钮/字体收紧）。 | **P0** |
| [LauncherView.tsx](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/vitrine/packages/renderer/src/components/LauncherView.tsx) | `175-228` | JS 写死 `stageH = Math.max(360, ...)`、`tier0TopPad = Math.max(58, ...)`、`tier1BottomPad = Math.max(56, ...)` 与 `+46`/`+28` 留白；在 `540px`（带浏览器栏 `470px`）或 `F10` 上屏（`~300px`）会造成队列与 Hero 挤撞/溢出。 | **P0** |
| [tileSizing.ts](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/vitrine/packages/renderer/src/utils/tileSizing.ts) | `19-38` | `preferredShortEdge` 下限：`large` 为 `120px`、`medium` 为 `92px`，在 `540px` / `480px` 矮屏下队列卡片偏高，加上 `focusScale`（`1.12–1.38`）后占据屏幕超过一半。 | **P1** |
| [tactile.css](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/vitrine/packages/renderer/src/styles/tactile.css) 游戏库 | `1393-1419`, `1582-1694`, `1705-1710`, `1806-1825` | `.library-topbar` 单行塞下「平台下拉 + 横向平台条 + 全部/已匹配/未绑定 + 190px 搜索框 + 列表/图块切换」，在 `960px` 下极度拥挤溢出；`.artbook-split` 保持 `minmax(290px, 38%) / 62%` 双栏，`.artbook-stage` `min-height: 220px` 在 `480px` 高时压爆右侧元数据卡片。 | **P0** |
| [tactile.css](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/vitrine/packages/renderer/src/styles/tactile.css) 详情页/内嵌详情 | `2186-2275`, `3890-3955`, `4021-4055`, `4193` | `.detail-hub-hero`（`minmax(300px, 0.92fr)` / `min-height: 290px`）、`.detail-hub-stage`（`min-height: 310px`）、`.detail-hub-strip`（3 列）与 `.launcher-detail-sheet`（左右 `48px` padding）在 `960×540` 下垂直信息密度过低、卡片过窄。 | **P1** |
| [tactile.css](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/vitrine/packages/renderer/src/styles/tactile.css) 双屏下屏 | `2690-2785`, `2817-2855`, `2962-3122` | `.ds-lib-meta-grid` 的断点写成 **`@media (max-width: 560px)`**，在 RP Duo 4:3 下屏（`620–654px`）**不会折成单列**；`.rpduo-aux-shell` 未启用 `container-type: inline-size`；`.ds-lib-media-box` (`height: 192px`) 与 `.ds-lib-video-stage` (`min-height: 210px`) 在 `480px` 矮屏且减去头栏/把手后偏高；`rpduo-apps-handle` 等触控区偏小（`34px`）。 | **P0** |
| [tactile.css](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/vitrine/packages/renderer/src/styles/tactile.css) 弹窗/设置 | `2376-2470`, `2471-2555` | `.modal-backdrop` `padding: 20px`、`.modal-panel` `max-height: 88dvh`、`.settings-layout` `200px` 侧栏在 `960px` 下未转为顶部横向标签条（因旧断点是 `900px`），导致设置主体内容区过窄。 | **P0** |
| [AccountGate.css](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/vitrine/packages/renderer/src/components/AccountGate.css) | `1-362` | **完全没有任何 `@media` 规则！** `.account-gate-panel` `padding: 32px`、`min-height: 154px` 卡片在 `540px` / `480px` 高度下需滚动才能看到操作按钮。 | **P1** |
| 弹窗内联高度 TSX | `GameDetailView.tsx:282`, `CardBundleModal.tsx:152`, `ManualModal.tsx:153` | 写死 `height: 320`、`height: 364`（3D 卡包）、`maxWidth: 960, height: '88dvh'`，在矮屏下占据 60%–80% 屏幕高度。 | **P2** |

### 4.2 Server 管理端（`apps/server/server/static`）

| 模块 / 文件 | 行号锚点 | 实测问题 | 优先级 |
| --- | --- | --- | --- |
| [styles.css](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/server/server/static/styles.css) 顶栏与全局 | `26-67`, `3222-3292` | `max-width: 900px` 未覆盖 `960px`！`.topbar` 含 `← 返回` + 品牌 + 面包屑 + 搜索 + 主题 + 健康胶囊 + 账户 + 文件管理 + 设置，在 `960px` 下横向溢出/折行崩坏。 | **P0** |
| [styles.css](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/server/server/static/styles.css) 列表/预览双栏 | `351-370`, `610-675`, `702-723`, `3222-3284` | `.artbook-layout` 在 `960px` 仍为 `40% 60%` 左右分栏（左侧仅 `384px`），`.list-toolbar` 三列挤扁搜索框；`.alpha-bar` 竖排 27 个按钮在 `~420px` 高时极难点击/需滚动且按钮过小。 | **P0** |
| [styles.css](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/server/server/static/styles.css) 详情页 | `866-955`, `1037`, `3285-3291` | `.detail-hero-inner` 在 `960px` 仍保持 `340px 1fr`（`340px` 正方形封面几乎撑满 `540px` 整屏高）；`.detail-panels` 仍 2 列；`.gf-credit-grid` 断点为 `760px`。 | **P0** |
| [styles.css](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/server/server/static/styles.css) 弹窗/设置/刮削/原始数据 | `1508-1539`, `1744-1790`, `1865`, `1996`, `2103`, `2795`, `2921`, `3480`, `3545` | `.modal-wide` 固定 `min(980px, 100%); height: min(82vh, 760px)`；`.raw-kpi-grid`（4列）、`.raw-two-col`（2列）、`.sw-layout`（1.25fr 1fr）、`.gs-mix-region-grid`（5列）、`.scrape-mode-grid`（2列）均卡在 `900px` / `700px` / `640px`，`960px` 下全挤成一团。 | **P1** |
| [styles.css](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/server/server/static/styles.css) Miximage 工作室 | `2117-2275`, `2995-3017` | 虽然 `980px` 断点已命中 `960px`，但 `.mix-toolbar-slim` 为 `nowrap` 横滑、`.mix-stage-box` `min-height: 280px`、`.mix-popover` `width: 320px` 在 `960×540` 与 `640×480` 下容易裁切弹出层，需补充紧凑 padding 与弹层限宽。 | **P1** |
| [styles.css](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/server/server/static/styles.css) 平台卡片网格 | `308-344` | `.systems-grid` 为 `minmax(230px, 1fr)`，在 `960px` 下最多 3–4 列尚可，在 `640px` 下仅 2 列且 padding `16px` 偏大，需收紧为 `minmax(150px, 1fr)`（Tier 2）。 | **P2** |
| [account.html](file:///c:/Users/DREAM/文档/Project/RetroGameLib/apps/server/server/static/account.html) 账户中心 | `143-159`, `209-215`, `344-354`, `368-375` | 断点仅 `max-width: 700px`；`.acc-steps` 三栏和 `.acc-topbar`（含面包屑）在 `960×540` 下拥挤，`padding` 偏大。 | **P1** |

---

## 5. 分阶段实施任务清单（给 DeepSeek V4 Flash 1214）

> [!CAUTION]
> **给 DeepSeek V4 Flash 1214 的 5 条硬性执行纪律（务必先读再改）**
> 1. **禁止重写整个 CSS/TSX 文件**，只做精准的最小差异编辑（或将新增 `@media` 块集中追加到对应 CSS 文件末尾的 `/* === RP DUO 200% 适配 === */` 区域）。
> 2. **禁止改动任何位于 `@media` / `@container` 之外的默认桌面 CSS 规则**（确保 `1280×720+` 与 `1920×1080 @ 100%` 像素级不变）。
> 3. **禁止删除或破坏任何现有功能、快捷键、手柄焦点框（`[data-knav-focus="true"]`）与主题（`ps5-3d`/`artbook`/`ns`/`ps5`/`ps4`）**。
> 4. **JS 逻辑改动必须有视口守卫**：例如 `isCompactViewport = vw <= 1024 || (vw <= 1200 && vh <= 600)`，桌面默认分支返回原计算值一字不变。
> 5. **每完成一个阶段运行对应校验**，全部完成后再同步至 Unraid。

---

### 阶段 A：App 前端（`apps/vitrine/packages/renderer`）

#### `T1` — `tactile.css` Tier 1 紧凑横屏层（覆盖 `960×540` 上屏） · **P0**
- **文件**：`apps/vitrine/packages/renderer/src/styles/tactile.css`
- **锚点**：现有 `L2619` (`@media (max-width: 900px)`)、`L2655` (`@media (max-height: 540px)`)、`L3501` (`@media (max-width: 900px)`)、`L4193` (`@media (max-width: 960px)`)
- **改动要点**：
  1. 将 `L2619` 与 `L3501` 的触发条件从 `@media (max-width: 900px)` 提升为 **`@media (max-width: 1024px), ((max-width: 1200px) and (max-height: 600px))`**。
  2. 在 `tactile.css` 末尾追加 RP Duo Tier 1 紧凑覆盖块（不影响 ≥1280×720 桌面端），重点覆盖：
     - `.top-nav` 高度 `58px → 46px`，左右 padding `20px → 14px`，`.nav-tabs-group` gap `22px → 14px`，`.nav-tab` 字号微调，`.nav-icon-btn`/`.nav-avatar-btn` 保证 ≥ `34px` 触控热区。
     - `.library-topbar` 改为可换行两段（`flex-wrap: wrap`）：第一行「平台下拉 + 横向平台简称条（`flex: 1 1 100%`）」；第二行「筛选胶囊 + 搜索框（`flex: 1 1 160px; width: auto`）+ 列表/图块切换」。
     - `.library-shell` gap `12px → 8px`，padding 缩至 `4px 14px 8px`；`.artbook-split` 在 `960px` 仍维持左右分栏时优化为 `minmax(240px, 38%) minmax(0, 62%)`（并在 `≤720px` 时上下堆叠）；`.artbook-stage` `min-height: 220px → 148px`（高度 `≤580px` 时）。
     - `.frameless-hero` 左右 padding `48px → 20px`，`.frameless-left` `max-width: min(560px, 60vw)`，`.hero-logo-wrap` 矮屏下限降至 `46px–62px`。
     - `.modal-backdrop` padding `20px → 10px`，`.modal-panel` `max-height: 94dvh`，`.modal-head`/`.modal-body`/`.modal-foot` padding 紧凑化。
     - `.launcher-detail-sheet` 左右 padding `48px → 16px`，`.ld-header-card` padding `12px 14px`。
- **参考 CSS 片段（追加在 `tactile.css` 末尾）**：
```css
/* ==================== RP Duo 200% 适配 (1080p@200%=960×540 / 980p 4:3@200%≈653×490) ==================== */
@media (max-width: 1024px), ((max-width: 1200px) and (max-height: 600px)) {
  .top-nav {
    height: 46px;
    padding: 4px 14px 0;
    padding-top: calc(4px + env(safe-area-inset-top));
    gap: 10px;
  }
  .nav-left { gap: 12px; }
  .nav-tabs-group { gap: 14px; }
  .nav-tab { font-size: 13.5px; }
  .nav-icon-btn,
  .nav-avatar-btn {
    width: 34px;
    height: 34px;
  }

  .library-shell {
    padding: 4px 14px 8px;
    gap: 8px;
  }
  .library-topbar {
    flex-wrap: wrap;
    gap: 6px 10px;
  }
  .library-platform-bar {
    flex: 1 1 100%;
  }
  .library-controls-right {
    flex: 1 1 100%;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 6px;
  }
  .lib-search-box {
    flex: 1 1 150px;
    width: auto;
    min-width: 120px;
  }
  .artbook-split {
    grid-template-columns: minmax(230px, 37%) minmax(0, 63%);
    gap: 10px;
  }
  .artbook-preview { padding: 10px; gap: 8px; }
  .artbook-stage { min-height: 150px; padding: 8px; }
  .artbook-stage-wheel { max-width: 130px; max-height: 44px; }
  .artbook-meta-card { padding: 10px 12px; gap: 6px; }

  .frameless-hero {
    padding: 0 20px 2px;
    margin-bottom: 10px;
  }
  .frameless-left {
    width: min(560px, 62vw);
    max-width: min(560px, 62vw);
    gap: 5px;
  }
  .hero-launch-split {
    min-width: 176px;
    max-width: min(300px, 62vw);
  }
  .hero-launch-main { padding: 5px 12px 5px 14px; }

  .detail-hub { padding: 8px 16px 20px; gap: 14px; }
  .detail-hub-hero { min-height: 0; gap: 14px; }
  .detail-hub-stage { min-height: 200px; }
  .detail-card { padding: 12px 14px; gap: 8px; }

  .launcher-detail-sheet { padding-left: 16px; padding-right: 16px; padding-bottom: 28px; }
  .ld-header-card { padding: 12px 14px; gap: 10px; }
  .ld-header-left { flex-basis: 260px; gap: 8px; }
  .ld-wheel-mini { max-width: 112px; max-height: 44px; }
  .ld-visual-stage { height: 185px; }

  .modal-backdrop { padding: 10px; }
  .modal-panel { max-height: 94dvh; border-radius: 12px; }
  .modal-head { padding: 11px 14px; }
  .modal-body { padding: 12px 14px; gap: 10px; }
  .modal-foot { padding: 10px 14px; }
  .settings-nav-btn { width: auto; white-space: nowrap; padding: 6px 10px; font-size: 12px; }

  .apps-view,
  .scroll-page { padding: 10px 14px 18px; gap: 12px; }
  .metro-grid { grid-template-columns: repeat(auto-fill, minmax(168px, 1fr)); gap: 10px; }
  .metro-tile { padding: 12px; }
}

@media (max-width: 1200px) and (max-height: 580px) {
  .hero-logo-wrap { height: clamp(46px, 12vh, 66px); margin-bottom: 0; }
  .hero-wheel-logo { height: 100%; max-height: 66px; }
  .hero-sub { font-size: 12px; line-height: 1.4; -webkit-line-clamp: 2; }
  .backdrop-video-stage {
    top: 46px;
    right: 2vw;
    width: min(48vw, calc((100dvh - 150px) * 1.3333));
    max-height: calc(100dvh - 150px);
  }
  .artbook-stage { min-height: 130px; }
  .artbook-alpha-btn { width: 20px; height: 18px; font-size: 10px; }
}

@media (max-width: 720px) {
  .artbook-split {
    grid-template-columns: 1fr;
    grid-template-rows: 46% 54%;
  }
  .frameless-left {
    width: 100%;
    max-width: 100%;
  }
  .preset-grid,
  .form-grid-2 {
    grid-template-columns: 1fr;
  }
  .nav-tabs-group { gap: 10px; }
  .nav-tab { font-size: 13px; }
}
```
- **验收标准**：`960×540` 与 `960×480` 下无水平滚动条；顶栏、游戏库工具栏、设置侧栏、Hero Logo 均完整可见无遮挡；`1920×1080 @ 100%` 零变化。

#### `T2` — `DualAuxShell` 4:3 下屏容器查询（`@container`）· **P0**
- **文件**：`apps/vitrine/packages/renderer/src/styles/tactile.css`（`L2783`, `L2817-2855`, `L2962-3122`）
- **改动要点**：
  1. 给 `.rpduo-aux-shell` 添加 `container-type: inline-size; container-name: rpduo-aux;`。
  2. 将 `L3019` 的 `@media (max-width: 560px)` 改为 **同时支持容器宽度 ≤ `720px`**（`@container rpduo-aux (max-width: 720px)` + `@media (max-width: 720px)`），让 `.ds-lib-meta-grid` 在 `620–654×480–540` 下屏与 PC `F10` 模拟下屏都自动适配为紧凑单列或合理比例！
  3. 矮屏（`@media (max-height: 540px)` / `@container`）下压低 `.ds-lib-media-box` (`height: 192px → 145px`)、`.ds-lib-video-stage` / `.ds-lib-video-empty` (`min-height: 210px → 150px`)、`.launcher-detail-inner.is-dual-aux .ld-visual-stage` (`height: 185px → 145px`)，并让 `.rpduo-apps-handle` 高度提升到 **`38px`** 便于拇指上滑触控。
  4. **重要**：`.ds-lib-aux-head` 在 `653px` 下把标题与「元数据 | 演示视频 + 启动按钮」改为可换行紧凑排列，避免挤压标题成竖排单字。
- **验收标准**：`640×480`、`654×490` 真实副屏视口及 `F10` PC 模拟下屏，切换启动页/游戏库（元数据、演示视频）/上滑应用抽屉均无重叠与内容被挡。

#### `T3` — `LauncherView.tsx` 与 `tileSizing.ts` 矮屏 JS 守卫 · **P0**
- **文件**：
  - `apps/vitrine/packages/renderer/src/utils/tileSizing.ts`（`L19-38`）
  - `apps/vitrine/packages/renderer/src/components/LauncherView.tsx`（`L175-228`）
- **改动要点**：
  1. 在 `tileSizing.ts` 的 `resolveTileMetrics` 中，**仅当 `isCompactHeight`（`viewportHeight <= 600 && innerWidth <= 1160`）时**适当降低 `preferredShortEdge` 下限与间距（不改变桌面 `1080p+` 返回值！）：
     - `large`: `min 88px`（原 `120px`），`viewportHeight * 0.21`
     - `medium`: `min 68px`（原 `92px`），`viewportHeight * 0.145`
     - `small`: `min 48px`（原 `54px`），`viewportHeight * 0.095`
     - `gap`: 紧凑时 `8 / 10 / 12`（原 `10 / 14 / 18`）
     - **回归守卫**：桌面 `1280×720+` 完全走原有公式，返回结果逐像素相同。
  2. 在 `LauncherView.tsx` `recalc`（`L197-212`）中，**仅当 `isCompactStage = (stageRef.current?.clientHeight || vh - 96) <= 520` 时**：
     - 放开 `stageH` 硬下限 `Math.max(360, ...)` → `Math.max(240, ...)`（修复 `F10` 模拟上屏和浏览器栏占用后矮屏溢出！）
     - 将 `tier0TopPad` 下限 `58 → 28`、`tier1BottomPad` 下限 `56 → 28`、`nextHeroPadBottom` 余量 `46 → 24`、`nextDetailPadTop` 余量 `28 → 16`。
     - 桌面（`stageH > 520`）继续 100% 沿用现有数值！
- **验收标准**：`960×540` 与 `960×470` 下启动页「Logo + 简介 + 开始按钮 + 游戏队列」一屏舒展完整，按下键切到内嵌详情/极小队列无跳变、无裁切；`1920×1080` 下队列尺寸与位移跟改动前一模一样。

#### `T4` — `LibraryView.tsx` 与 `LauncherAllView.tsx` 字母栏与触控细节 · **P1**
- **文件**：
  - `apps/vitrine/packages/renderer/src/components/LibraryView.tsx`（`L302-326`：仅确认消费 `resolveTileMetrics` 结果，无需改逻辑，验证 `T3` 效果即可）
  - `apps/vitrine/packages/renderer/src/components/LauncherAllView.tsx`（`L60-83`：同样自动受益于 `T3`）
  - `apps/vitrine/packages/renderer/src/styles/tactile.css`（`.library-grid-body` 与 `.artbook-alpha-bar`）
- **改动要点**：确保矮屏（`max-height: 580px` 且 `max-width: 1200px`）下 `.artbook-alpha-bar` 可平滑纵向滚动且隐藏多余滚动条（或保持 28px 窄条 + 紧凑字母高度 `18px`），并保证图块卡片标题单行省略不撑破卡片。
- **验收标准**：`960×540` 下切换图块模式和列表模式都整齐贴边不留右侧大片空白，字母栏不溢出屏幕。

#### `T5` — `AccountGate.css` 与弹窗内联高度适配 · **P1 / P2**
- **文件**：
  - `apps/vitrine/packages/renderer/src/components/AccountGate.css`（末尾追加 `@media`）
  - `apps/vitrine/packages/renderer/src/components/GameDetailView.tsx`（`L282`：`height: 320` → `height: 'clamp(170px, 38dvh, 320px)'`；在 1080p 下 `38dvh = 410px → clamp 取 320px`，桌面**零变化**！）
  - `apps/vitrine/packages/renderer/src/components/CardBundleModal.tsx`（`L152`：`height: 364` → `height: 'min(364px, 50dvh)'`；在 1080p 下 `50dvh = 540px → 取 364px`，桌面**零变化**！）
  - `apps/vitrine/packages/renderer/src/components/ManualModal.tsx`（`L153`：`maxWidth: 960, height: '88dvh'` → `maxWidth: 'min(960px, 96vw)', height: '92dvh'` 或在 CSS 矮屏覆盖）
- **`AccountGate.css` 参考片段**：
```css
@media (max-width: 1024px), ((max-width: 1200px) and (max-height: 600px)) {
  .account-gate { padding: 12px; }
  .account-gate-panel {
    max-height: calc(100dvh - 24px);
    padding: 18px;
    border-radius: 14px;
  }
  .account-gate h2 { font-size: 19px; }
  .account-gate p { margin: 8px 0 12px; font-size: 12.5px; }
  .account-gate-grid {
    grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
    gap: 10px;
    margin: 12px 0;
  }
  .account-profile-card,
  .account-profile-main,
  .account-profile-add {
    min-height: 118px;
  }
  .account-profile-avatar { width: 48px; height: 48px; font-size: 18px; }
}
```
- **验收标准**：`960×540` 与 `640×480` 下账户选择/登录门禁无需滚很久就能直接点到用户头像和主按钮。

---

### 阶段 B：Server 管理端（`apps/server/server/static`）

#### `T6` — `styles.css` 提升现有断点至覆盖 `960px` · **P0**
- **文件**：`apps/server/server/static/styles.css`
- **改动要点（仅修改 `@media` 条件，内部规则不动或按需微调，桌面 ≥1280px 零影响）**：
  | 行号 | 当前条件 | 目标条件 | 覆盖模块 |
  | --- | --- | --- | --- |
  | `L1037` | `@media (max-width: 760px)` | `@media (max-width: 1024px)` | `.gf-credit-grid` |
  | `L1865` | `@media (max-width: 900px)` | `@media (max-width: 1024px)` | `.raw-kpi-grid`, `.raw-two-col` |
  | `L2103` | `@media (max-width: 900px)` | `@media (max-width: 1024px)` | `.sw-layout` |
  | `L2921` | `@media (max-width: 900px)` | `@media (max-width: 1024px)` | `.gs-mix-region-grid` |
  | `L3222` | `@media (max-width: 900px)` | `@media (max-width: 1024px)` | `.topbar`, `.artbook-layout`, `.list-toolbar`, `.detail-hero-inner`, `.detail-panels`, `.meta-grid`, `.form-grid`, `.scrape-mode-grid`, `.job-dash` |
  | `L3480` | `@media (max-width: 700px)` | `@media (max-width: 720px)` | `.global-search-card`, `.gs-result` |
  | `L3545` | `@media (max-width: 700px)` | `@media (max-width: 720px)` | `.release-docs-card` |
- **验收标准**：`960×540` 下 Server 顶栏不溢出，列表/预览、详情页、原始数据、设置弹窗立即切换为适配的紧凑排版；`1280×720+` 与 `1920×1080 @ 100%` 零变化。

> [!WARNING]
> **给 DeepSeek V4 Flash 的特别提醒（关于 `.artbook-layout` 在 `960×540` 的取舍）**  
> 在 `L3222` 提升为 `1024px` 后，`960×540` 下 `.artbook-layout` 会变为**上下分栏（`46% / 54%`）**，对于 `540px` 高度来说，上列表下预览可能会偏扁。  
> **更优做法（推荐）**：在 `T7` 中对 **`960×540`（`721px–1024px` 宽）的 `.artbook-layout`** 覆盖为 **紧凑左右分栏 `minmax(260px, 42%) minmax(0, 58%)`**（可同时看多条游戏 + 大尺寸 Miximage），仅在 **`≤ 720px`（RP Duo 4:3 下屏/手机）** 时才切为上下分栏！

#### `T7` — `styles.css` RP Duo 紧凑横屏 & 矮屏精修（含 Miximage 工作室）· **P1**
- **文件**：`apps/server/server/static/styles.css`（末尾追加）
- **参考 CSS 片段**：
```css
/* ==================== RP Duo 200% 适配 (Server 管理端) ==================== */
@media (max-width: 1024px), ((max-width: 1200px) and (max-height: 600px)) {
  .topbar {
    min-height: 46px;
    padding: 6px 12px;
    gap: 6px 10px;
  }
  .breadcrumb { display: none; }
  .topbar-right .btn { padding: 5px 9px; font-size: 12px; }

  /* 960×540 宽矮横屏保留紧凑左右双栏，避免上下切分后每块只有 200px 高 */
  .artbook-layout {
    grid-template-columns: minmax(260px, 42%) minmax(0, 58%);
    grid-template-rows: 1fr;
  }
  .list-pane {
    border-right: 1px solid var(--border);
    border-bottom: none;
  }
  .preview-pane { padding: 10px 12px; }
  .preview-stage { min-height: 150px; }

  /* 详情页封面限高，防止 340px 封面霸占整屏 */
  .detail-hero-inner {
    grid-template-columns: minmax(150px, 210px) minmax(0, 1fr);
    gap: 14px;
    padding: 14px;
  }
  .detail-title-row h1,
  .detail-info-col h1 { font-size: 19px; }

  /* 通用弹窗适配 540px 矮屏 */
  .modal { padding: 8px; }
  .modal-card {
    max-height: 94dvh;
    padding: 12px 14px;
  }
  .modal-wide {
    width: min(960px, 100%);
    height: min(94dvh, 760px);
  }
  .modal-xl {
    width: 98vw;
    max-height: 96dvh;
  }
  .mix-studio-body { padding: 8px 10px; gap: 6px; }
  .mix-stage-box { min-height: 220px; }
  .mix-popover { width: min(300px, 90vw); }
}

@media (max-width: 720px) {
  .artbook-layout {
    grid-template-columns: 1fr;
    grid-template-rows: 46% 54%;
  }
  .list-pane {
    border-right: none;
    border-bottom: 1px solid var(--border);
  }
  .detail-hero-inner {
    grid-template-columns: 1fr;
    padding: 12px;
  }
  .detail-miximage,
  .detail-fallback-box {
    max-width: 220px;
    margin: 0 auto;
  }
  .systems-grid {
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 10px;
  }
  .system-card { padding: 12px; }
  .bar-row { grid-template-columns: 82px 1fr 48px; }
}
```
- **验收标准**：`960×540` 下 Server 游戏列表/预览左右清晰、详情页首屏同时可见封面 + 标题 + 主操作按钮、Miximage 工作室与设置弹窗不溢出不裁切；`640×480` 下自动转为上下分栏和单列卡片。

#### `T8` — `account.html` 账户中心适配 · **P1**
- **文件**：`apps/server/server/static/account.html`（`L344`）
- **改动要点**：
  1. 将 `L344` 的 `@media (max-width: 700px)` 提升为 `@media (max-width: 1024px)`。
  2. 补充隐藏 `.acc-topbar .breadcrumb`（仅在 `≤1024px` 隐藏）、收紧 `.acc-topbar` 高度与 `.acc-main` / `.acc-card` padding；`.acc-steps` 在 `≤720px` 折为单列，在 `721px–1024px` 维持紧凑 3 列或 `repeat(3, minmax(0, 1fr))` 更省垂直高度。
- **验收标准**：`960×540` 与 `640×480` 下 `/account` 顶栏不换行崩坏，表单步骤条清晰可读。

---

### 阶段 C：构建验证、同步与 200% 回归清单

#### `T9` — 静态与构建校验
在仓库根目录执行：
```powershell
# 1. Vitrine 前端 TypeScript + 全量构建
Set-Location apps\vitrine
pnpm --filter @vitrine/renderer exec tsc --noEmit
pnpm -r build

# 2. 回到根目录校验 Server 端语法（若需）
Set-Location ..\..
python -m py_compile apps\server\server\app.py
```

#### `T10` — 同步到 Unraid 并完成 200% 缩放人工验收
```powershell
# App 前端热更新
powershell -ExecutionPolicy Bypass -File apps/vitrine/scripts/deploy_unraid.ps1 -UnraidHost 192.168.31.200

# Server 端同步（如改动了 static/styles.css 或 account.html）
powershell -ExecutionPolicy Bypass -File apps/server/scripts/deploy_unraid.ps1 -UnraidHost 192.168.31.200
```

> 注：请以执行 `apps/server/scripts/deploy_unraid.ps1` 时脚本实际参数为准（必要时先查看其参数定义）。

---

## 6. 人类验收清单（打钩即通过）

### A. 桌面 1080p+ 零回归（`1920×1080 @ 100%` 与 `1280×720 @ 100%`）
- [ ] **App 启动页**：Logo、文字、开始按钮、队列大小与位置与改造前完全一致
- [ ] **App 游戏库**：平台栏保持单行，列表/图块无变化
- [ ] **App 详情/设置**：左侧 200px 侧栏与三卡布局不变
- [ ] **Server 管理端**：顶栏含面包屑、列表 40%/60%、详情 340px 封面与 Miximage 工作室不变

### B. RP Duo 上屏测试（浏览器 `1920×1080` 放大 **200%** = `960×540`）
- [ ] **App 启动页**：无横向滚动条；Logo + 简介 + 融合启动按钮 + 队列同屏不叠压
- [ ] **App 启动页内嵌详情**：按方向键下进入后队列上移正常，极小队列不抖动不裁切
- [ ] **App 游戏库**：工具栏两行整齐无溢出；列表模式右侧可完整看到 Miximage + 操作按钮；图块模式贴边铺满
- [ ] **App 设置/账户门禁**：设置导航自动转横排；账户卡片无需大段滚动即可点击进入
- [ ] **Server 管理端**：顶栏按钮不挤爆；平台卡片整齐；列表/预览左右分栏可用；详情页首屏同时看到封面、标题与按钮；Miximage 弹层不裁切
- [ ] **Server `/account`**：无溢出，步骤条与输入框清晰

### C. RP Duo 4:3 下屏测试（DevTools **`654×490`** / **`640×480`** 或实机 `?screen=auxiliary`）
- [ ] **App 启动页下屏**：无队列详情视图紧凑单列可读，所有按钮热区方便拇指点击
- [ ] **App 游戏库下屏**：「元数据 ⇄ 演示视频」切换顺畅；元数据卡片不挤成竖排；演示视频 + 底部控制栏完整不挡
- [ ] **App 下屏上滑应用抽屉**：把手高度足够易滑，展开后应用磁贴整齐排列
- [ ] **PC `F10` 虚拟双屏**：下屏容器触发 `@container rpduo-aux`，布局与真实 4:3 副屏一致
- [ ] **Server 管理端 @ `640×480`**：列表/预览自动切换为上下分栏，详情页封面居中限宽

---

## 7. 直接复制给 DeepSeek V4 Flash 1214 的执行指令模板

你可以按阶段分 2 次投喂，成功率最高、上下文最干净：

```text
请严格按照文档 docs/design/rp-duo-200pct-responsive-upgrade.md 执行【阶段 A：T1~T5】（App 前端）。
要求：
1. 不要重写整个文件，只做最小精准修改；
2. 不要改动任何位于 @media / @container 之外的默认 1080p+ 桌面样式；
3. JS 逻辑必须保留桌面默认分支原返回值不变；
4. 完成后运行 `Set-Location apps\vitrine; pnpm --filter @vitrine/renderer exec tsc --noEmit; pnpm -r build` 并回报结果与修改摘要。
```

```text
请严格按照文档 docs/design/rp-duo-200pct-responsive-upgrade.md 执行【阶段 B：T6~T8】（Server 管理端）。
要求：
1. 不要重写整个 styles.css 或 account.html，只修改指定 @media 条件并在 styles.css 末尾追加紧凑覆盖块；
2. 1080p+ 默认桌面规则（≥1280×720）绝不能有任何改动；
3. 注意按 T6 警告保留 960×540 下 .artbook-layout 的紧凑左右分栏，仅 ≤720px 时转为上下分栏；
4. 完成后回报每处修改的文件路径与行号。
```
