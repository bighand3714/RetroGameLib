# RetroGameLib Web 端 RP DUO 双屏自适应升级方案

> **适用仓库**：`RetroGameLib`（`apps/vitrine/packages/renderer` + `apps/server/server/static`）
>
> **目标设备**：RP DUO 双屏掌机（200% 缩放优先，兼顾 150% 与桌面端 1080p+ 零回归）
>
> **执行模型**：DeepSeek V4 Flash 1214（已拆分为原子化、低上下文负担的任务单）
>
> **阅读导引**：**第 1–3 章** 面向开发者本人，讲清问题根因、视口数学模型与视觉改造策略；**第 4–6 章** 面向 DeepSeek V4 Flash 1214，提供修改红线、分文件原子任务单（`T01`–`T11`）、直接可用的提示词与四视口验收矩阵。

## 一、给开发者看的诊断总览：为什么放大 200% 会大面积错位？

### 1.1 真实逻辑视口测算（问题根源）

根据 `apps/vitrine/packages/renderer/index.html` 现有的缩放脚本，Android 宿主默认按 **200%** 缩放计算 `<meta name="viewport">`，而普通浏览器在 RP DUO 上以 200% 缩放或高 DPR 打开 Web 端时，也会落入几乎完全一致的逻辑像素区间：

| 屏幕 / 场景 | 物理分辨率 | 屏幕比例 | 200% 缩放逻辑视口 (CSS px) | 150% 缩放逻辑视口 (CSS px) | 桌面端基准 (CSS px) | 
| ----- | ----- | ----- | ----- | ----- | ----- | 
| **RP DUO 上屏（5.5" 主屏）** | `1920 × 1080` | `16:9` 横屏 | **`960 × 540`** | `1280 × 720` | `1920 × 1080` | 
| **RP DUO 下屏（980p 副屏）** | `≈ 1306 × 980`（含 `1280×960` / `1240×1080` 兼容） | `4:3` 横屏 | **`≈ 653 × 490`**（区间 `620–660 × 460–500`） | `≈ 870 × 653` | — | 

**核心矛盾一句话总结**：RP DUO 在 200% 下并不是"竖屏手机"，而是 **"极矮的横屏（Short-Landscape）"**：

* 上屏 **`960 × 540`**：宽度刚好卡在 `960px`，**高度只有 540px**；

* 下屏 **`653 × 490`**：依然是横屏（`width > height`），**宽高同时受限**。

```
桌面端 1920×1080                RP DUO 上屏 960×540 (200%)        RP DUO 下屏 ~653×490 (200%)
+------------------------+     +--------------------+            +--------------+
| TopNav 58px            |     | TopNav 58px (过厚) |            | Head ~68px   |
|                        |     | Hero + Video 挤压  |            | 2列Grid过窄  |
| 宽裕的 988px 主舞台     |     | 队列轨道 250px 撞车 |            | Media 192px  |
|                        |     | BottomLegend 34px  |            | AppsHandle34 |
+------------------------+     +--------------------+            +--------------+
                                 ↑ 现有 max-width:900px 没触发！     ↑ 现有 portrait / 560px 都没触发！

```

### 1.2 源码审计发现的 7 类致命断点/尺寸盲区

按严重程度从高到低梳理（均已核对仓库真实代码位置）：

| 编号 | 所在模块与文件 | 现有代码现状 | 在 `960×540` / `653×490` 下的实际表现 | 
| ----- | ----- | ----- | ----- | 
| **B1** | **VITRINE 断点错位** |  |  | 

`apps/vitrine/packages/renderer/src/styles/tactile.css`（4,201 行，仅 6 个 `@media`） | 主断点写在 `max-width: 900px`（L2619、L3501），下屏断点写在 `max-width: 600px and (orientation: portrait)`（L2679）与 `max-width: 560px`（L3019） | **上屏 `960px` 完全躲过了 `900px` 断点**，导致顶栏、3 列详情卡、设置双栏、底栏提示条全按桌面端渲染；**下屏 `653×490` 是横屏且宽于 `560px`**，所有移动断点全部失效 |
| **B2** | **VITRINE 垂直高度窒息**

`tactile.css`、`LauncherView.tsx`（L171–212）、`tileSizing.ts` | `.top-nav`（58px）+ `.bottom-legend`（34px）固定占去 92px；`LauncherView` 三阶轨道硬算 `tier0TopPad >= 58`、`tier1BottomPad >= 56`，且 `padding: 0 48px` 偏大；`max-height: 540px`（L2655）仅覆盖 5 个选择器 | 上屏可用舞台高度仅剩 **448px**，Logo、标题、演示视频与底部横向队列互相叠压，滚入内嵌详情（Tier 1/2）后内容视野极窄 |
| **B3** | **VITRINE 弹窗与登录门禁溢出**

`AccountGate.css`（362 行，0 个 `@media`）、`SettingsModal.tsx`、`ManualModal.tsx`、`App.tsx` | `AccountGate` 面板 `padding: 32px` + 卡片 `min-height: 154px`；`SettingsModal.tsx` 存在 7 处内联写死宽度（`width: 260 / 210 / 200 / 180 / 150`，L381–617）；`App.tsx` 搜索结果列表写死 `maxHeight: 360`（L1207）；`ManualModal` 写死 `maxWidth: 960` | 540px/490px 高度下登录页、设置项与搜索结果框容易出现双滚动条、底部操作栏被裁切或下拉框挤出容器 |
| **B4** | **VITRINE 下屏（4:3）组件未压缩**

`DualAuxShell.tsx`、`tactile.css`（L2816–3125） | `.ds-lib-meta-grid` 要到 `560px` 才变单列；`.ds-lib-media-box` 固定 `height: 192px`；`.ds-lib-video-stage` 固定 `min-height: 210px`；`.ld-visual-stage` 固定 `height: 185px` | 在 `653×490`（扣掉 34px 底部上滑条与头部后仅剩 \~360px 高度）里，两列元信息被压得极窄，图片/视频盒占满整个可视区 |
| **B5** | **VITRINE 详情页固定尺寸**

`GameDetailView.tsx`（L212、L282）、`tactile.css`（L2186–2275） | `.detail-hub-hero` 设 `minmax(300px, 0.92fr)` + `min-height: clamp(290px, 44dvh, 420px)`；媒体图内联 `height: 320`；`.detail-hub-strip` 在 960px 仍强行排 3 列 | 960×540 下单首屏根本看不到操作按钮，3 卡枢纽文字换行严重 |
| **B6** | **Server 桌面管理台缺乏矮屏与 653px 适配**

`apps/server/server/static/styles.css`（3,680 行，0 个 `max-height`）、`index.html` | `.app-shell` 用 `100vh` 非 `100dvh`；`.topbar` 塞了品牌+面包屑+6 个按钮无折叠；`#page-gamelist` 左右分栏无矮宽/4:3 切换；`.settings-grid` 两列无窄屏折叠；`.mix-stage-box` `min-height: 280px` | 在 RP DUO 浏览器（或下屏）打开管理台时顶栏挤爆、列表与预览区双双不可读、Miximage 工作室与设置弹窗底部按钮不可点 |
| **B7** | **Server `/account` 与 `/m/` 适配不足**

`account.html`（1,313 行）、`m/mobile.css`（1,085 行，0 个 `@media`） | `account.html` 仅 1 处 `max-width: 700px` 且使用 3 列网格；`/m/` 专为竖屏手机（\~390px）设计，横屏下无任何响应式规则 | `/account` 在 960×540 下表单垂直溢出；`/m/` 在 16:9 / 4:3 横屏下卡片被拉成超宽单列、顶底栏吃掉过多高度 |

## 二、统一自适应架构设计（人机共识层）

为了做到 **"最小侵入、桌面端 1080p+ 零破坏、DeepSeek V4 Flash 1214 不容易改乱"**，本方案不重写现有 4,201 行 `tactile.css` 与 3,680 行 `styles.css`，而是采用 **"三档视口层级 + 独立响应式覆盖样式表 + 少量 JS/TSX 最小补丁"** 架构。

### 2.1 统一三档视口标准（全项目唯一口径）

所有新写 CSS 媒体查询和 JS 视口判断统一对齐下面 3 个命名档位，**严禁再出现零散的 `900px` / `760px` / `560px` 魔数**：

| 档位代号 | 触发条件（CSS Media Query） | 精准覆盖目标 | 核心布局策略 | 
| ----- | ----- | ----- | ----- | 
| **`tier-desktop`**（默认） | `min-width: 1025px` 且 `min-height: 601px` | 桌面 1080p / 2K / 4K、RP DUO 100%/150% | **完全保持现有样式不变**，零回归 | 
| **`tier-handheld-wide`**（掌机宽屏/矮屏） | `(max-width: 1024px), (max-height: 600px)` | **RP DUO 上屏 200% (`960×540`)**、小窗浏览器、其他 720p/1080p 掌机 | 压缩顶栏/外边距、隐藏非必要底栏提示、详情/设置改紧凑 2 列或自适应折叠、降低 Hero/Logo/Modal 高度、允许内嵌紧凑滚动 | 
| **`tier-handheld-43`**（掌机 4:3 窄矮屏） | `(max-width: 720px), (max-height: 510px) and (max-width: 760px)` | **RP DUO 下屏 200% (`~653×490`)**、4:3 掌机主屏 | 强制单列流式布局、顶栏精简为图标/单行、弹窗全屏化（`width: calc(100vw - 16px); max-height: calc(100dvh - 16px)`）、媒体预览盒高度压至 `130–160px` | 

> **为什么上屏断点定在 `1024px / 600px` 而不是 `960px / 540px`？**
>
> 留出 `60px` 安全冗余。RP DUO 在系统状态栏/导航栏微调、浏览器地址栏显隐或非整数 DPR 下，实际视口可能在 `960×520` \~ `980×560` 浮动；下屏在 `1240×1080` / `1280×960` / `1306×980` 不同批次屏幕下，200% 宽度在 `620–660px`、高度在 `460–540px`。定在 `1024/600` 和 `720/510` 能确保 **100% 稳定命中**，同时绝对不会误伤 `1280×720`（150%）和 `1920×1080`（100%）。

### 2.2 为什么拆出独立响应式 CSS 文件（专为 Flash 模型优化）

* `tactile.css` 已有 **4,201 行**，`styles.css` 已有 **3,680 行**；直接让 DeepSeek V4 Flash 1214 在数千行 CSS 中穿插修改极易出现上下文截断、误删原有选择器或覆盖权重混乱。

* **最佳实践**：

  1. VITRINE 端新建 **`apps/vitrine/packages/renderer/src/styles/responsive-handheld.css`**，在 `src/main.tsx` 中紧随 `tactile.css` 和 `AccountGate.css` 之后引入（保证级联优先级）；

  2. Server 桌面端新建 **`apps/server/server/static/styles-handheld.css`**，在 `index.html` 中紧随 `/styles.css` 引入；

  3. Server `/m/` 端在 `m/mobile.css` 末尾追加独立响应式区块（原文件仅 1,085 行且目前 0 个 `@media`，追加最安全）；

  4. 仅对必须由 JS/TSX 计算或内联写死的少数位置做精准点改（共 8 处）。

### 2.3 Web 端专属增强：RP DUO 预览与一键调试能力

由于需要先让 **Web 端自适应**，后续再同步到 Android APK（运行 `build-android.ps1` 自动打包 `renderer/dist`），本方案在 **Phase 0** 就为 Web 端加入零成本调试工具：

* 增强 `F10` 双屏模拟器（`.rpduo-sim-shell`），支持在普通 PC 浏览器直接以真实逻辑像素预览 **`960×540` 上屏 + `653×490` 下屏**（支持缩放适配桌面窗口），不用每次改一行 CSS 就编译安装 APK 到真机看效果。

## 三、分阶段实施路线图（进度管理视图）

建议按以下 4 个阶段推进，**每完成一个 Phase 就执行一次构建与 DevTools 视口抽检**，确保随时可回滚：

* **Phase 0｜基础设施与视口调试环境（Task `T01`）**

  * 建立 VITRINE 与 Server 的独立响应式 CSS 入口；增强 Web 端 RP DUO 视口仿真规格；统一 CSS 变量体系（`--vh-safe`、顶栏高度、水平内边距 Token）。

* **Phase 1｜VITRINE 核心浏览流：上屏 `960×540` 全面适配（Task `T02`–`T05`）**

  * `T02`：顶栏、底部提示条、全局按钮/字体/间距紧凑化 + `AccountGate` 登录/选人页矮屏适配。

  * `T03`：启动页（`LauncherView.tsx` + `tileSizing.ts` + 5 套主题 `ps5-3d / ns / ps5 / ps4 / artbook`）三阶轨道与 Hero/视频不叠压改造。

  * `T04`：游戏库（`LibraryView.tsx` 列表/网格/平台条）、启动页全部页（`LauncherAllView`）、应用页（`AppsPanel`）与详情页（`GameDetailView.tsx`、`LauncherInlineDetail`）。

  * `T05`：所有弹窗去固定宽度与矮屏防溢出（`SettingsModal`、`App.tsx` 搜索框、`ManualModal`、`GameMenuModal`、`VersionAndLaunchModals`、`RetroInputConfigModal`、`CardBundleModal`、`WebNesPlayer`/`WebRetroPlayer` 控制栏）。

* **Phase 2｜VITRINE 下屏 `653×490`（4:3）专项打磨（Task `T06`）**

  * `DualAuxShell.tsx` 及其专属样式：下屏元信息左图右文/单列流、媒体/视频区自适应高度、紧凑内嵌详情、上滑应用抽屉与触控热区放大（最小 `36×36px`）。

* **Phase 3｜Server Web 管理台适配（Task `T07`–`T10`）**

  * `T07`：Server 管理台主框架（`index.html`、`styles-handheld.css`）：`100dvh`、顶栏折叠/紧凑化、平台馆藏网格。

  * `T08`：作品列表分栏（`#page-gamelist`）与作品详情（`#page-detail`）在 `960×540` 与 `653×490` 下的双栏比例压缩 / 抽屉切换策略。

  * `T09`：Server 高频弹窗与 Miximage 工作室矮屏防裁切（设置、全局搜索、文件管理、上传媒体、刮削进度、Miximage 调校）。

  * `T10`：账户中心（`account.html`）与移动端入口（`/m/mobile.css`）横屏掌机适配。

* **Phase 4｜Web-Android 联动核验与回归（Task `T11`）**

  * 检查 `apps/vitrine/packages/renderer/index.html` 缩放脚本与新断点的协同、全量构建检查（`pnpm -r build` + Python 单元测试）与四视口清单验收。

## 四、给 DeepSeek V4 Flash 1214 的执行红线（Hard Constraints）

> **每次向 DeepSeek V4 Flash 1214 下发任务单时，请连同本节规则一起粘贴，防止模型擅自重构或破坏桌面端。**

1. **桌面端零回归原则**：不得修改桌面端（`width >= 1025px && height >= 601px`）的任何现有默认布局、字号、配色或交互逻辑；所有掌机适配规则必须包裹在指定 `@media` 查询或专用 class 下。

2. **禁止大面积重写旧 CSS**：禁止整文件重写 `tactile.css`（4,201 行）或 `styles.css`（3,680 行）。新增样式一律写入独立文件 `responsive-handheld.css`（VITRINE）和 `styles-handheld.css`（Server）；旧 CSS 文件仅允许做极少量的明确指定修改（如必要）。

3. **禁止破坏现有功能与状态**：不得改动任何 API 路径、Store 字段、手柄方向键导航属性（`data-nav-item="true"` / `spatialNav.ts`）、`BroadcastChannel` / `VitrineAndroidBridge` 协议或后端 Python 接口。

4. **移除内联写死尺寸时保留语义**：将 TSX 中的内联固定宽度/高度（如 `style={{ width: 260 }}`、`style={{ height: 320 }}`、`style={{ maxHeight: 360 }}`）迁移为 CSS class，确保桌面端默认值与原内联值保持一致，掌机断点下可被覆盖。

5. **视口单位统一用 `dvh`**：所有新增全屏/最大高度规则优先使用 `100dvh`（可保留 `100vh` 作为前一行兜底），禁止出现仅用 `100vh` 导致移动端/掌机浏览器底部被裁切的情况。

6. **触控与手柄双友好**：掌机断点下所有可点击按钮/Tab 最小点击高度不低于 `32px`（主操作按钮不低于 `36px`），水平滚动容器保留 `-webkit-overflow-scrolling: touch` 且不出现页面级横向溢出（`document.documentElement.scrollWidth <= window.innerWidth`）。

7. **每次只执行 1 个 Task Card**：严格按任务单列出的「涉及文件」修改，完成后立即运行该任务单末尾的构建/检查命令。

## 五、原子化实施任务单（DeepSeek V4 Flash 1214 直接执行）

### Task `T01`：建立响应式 CSS 架构与 Web 端 RP DUO 视口仿真

* **目标**：创建独立响应式样式文件入口，建立统一布局 CSS 变量，并让 Web 端 `F10` 双屏模拟器支持按真实比例预览 RP DUO 200%（`960×540` + `653×490`）。

* **涉及文件**：

  1. 新建 `apps/vitrine/packages/renderer/src/styles/responsive-handheld.css`

  2. 修改 `apps/vitrine/packages/renderer/src/main.tsx`（在 `tactile.css` 之后 `import './styles/responsive-handheld.css'`）

  3. 新建 `apps/server/server/static/styles-handheld.css`

  4. 修改 `apps/server/server/static/index.html`（在 `<link rel="stylesheet" href="/styles.css" />` 后增加 `<link rel="stylesheet" href="/styles-handheld.css" />`）

* **具体实现要求**：

  1. 在 `responsive-handheld.css` 顶部定义清晰的 3 层结构注释骨架：

     * `@media (max-width: 1024px), (max-height: 600px)` → 覆盖 RP DUO 上屏 `960×540`

     * `@media (max-width: 720px), (max-height: 510px) and (max-width: 760px)` → 覆盖 RP DUO 下屏 `653×490`

     * `body.is-aux-screen` / `.vitrine-shell.is-aux-screen` 配合上述下屏断点

  2. 在 `responsive-handheld.css` 中定义响应式布局 Token（挂在 `:root`）：

     * 桌面默认：`--ui-pad-x: 36px; --ui-stage-pad-x: 48px; --ui-topnav-h: 58px; --ui-modal-pad: 20px;`

     * 上屏断点（`max-width: 1024px` 或 `max-height: 600px`）：`--ui-pad-x: 16px; --ui-stage-pad-x: 20px; --ui-topnav-h: 44px; --ui-modal-pad: 10px;`

     * 下屏断点（`max-width: 720px`）：`--ui-pad-x: 10px; --ui-stage-pad-x: 12px; --ui-topnav-h: 40px; --ui-modal-pad: 8px;`

  3. 在 `responsive-handheld.css` 中增加 `.rpduo-sim-shell` 的紧凑保护，确保在 PC 端按 `F10` 打开双屏模拟时，上下屏分别为 `aspect-ratio: 16 / 9` 和 `aspect-ratio: 4 / 3` 居中完整可见，不被父容器裁切。

* **验收标准**：`pnpm --dir apps/vitrine -r build` 通过；桌面端 `1920×1080` 外观无任何变化。

### Task `T02`：VITRINE 全局壳层、顶栏、底栏与登录门禁（`AccountGate`）矮屏适配

* **目标**：释放 `960×540` 与 `653×490` 的垂直空间，修复 `AccountGate.css` 无任何 `@media` 导致登录/选人页在 540px/490px 高度下溢出的问题。

* **涉及文件**：

  1. 修改 `apps/vitrine/packages/renderer/src/styles/responsive-handheld.css`

  2. 修改 `apps/vitrine/packages/renderer/src/components/AccountGate.css`（或在 `responsive-handheld.css` 末尾追加 `.account-gate*` 覆盖，确保在 `AccountGate.tsx` 引入顺序之后生效）

* **具体实现要求**：

  1. **顶栏与底栏**（`@media (max-width: 1024px), (max-height: 600px)`）：

     * `.top-nav`：`height: var(--ui-topnav-h)`（44px），`padding: 4px var(--ui-pad-x) 0`，`gap: 10px`。

     * `.nav-brand`、`.nav-brand-divider`：在 `max-width: 1024px` 下隐藏（原代码仅在 `900px` 隐藏），把宽度留给导航 Tab 与右侧按钮。

     * `.nav-tabs-group`：`gap: 14px`；`.nav-tab`：`font-size: 13.5px; padding: 6px 2px;`。

     * `.nav-icon-btn`、`.nav-avatar-btn`：`width: 30px; height: 30px; flex-basis: 30px;`。

     * `.bottom-legend`：在 `(max-width: 1024px), (max-height: 600px)` 下默认 `display: none`（原代码仅 `900px` 隐藏，960×540 下白白占走 34px 黄金高度）。

  2. **账户门禁 `AccountGate` 矮屏适配**（在 `AccountGate.css` 底部新增 2 段 `@media`）：

     * `@media (max-width: 1024px), (max-height: 600px)`：

       * `.account-gate`：`padding: 12px;`

       * `.account-gate-panel`：`padding: 18px 20px; max-height: calc(100dvh - 24px); overflow-y: auto;`

       * `.account-gate h2`：`font-size: 19px;`

       * `.account-gate-grid`：`grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 10px;`

       * `.account-profile-card`、`.account-profile-add`：`min-height: 112px; padding: 12px 10px;`

       * `.account-profile-avatar`：`width: 44px; height: 44px; font-size: 17px;`

       * `.account-gate-form input`：`padding: 8px 11px; font-size: 13px;`

     * `@media (max-width: 720px), (max-height: 500px)`：

       * `.account-gate-panel`：`padding: 14px 14px; border-radius: 12px;`

       * `.account-gate-grid`：`grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px;`

       * `.account-profile-card`、`.account-profile-add`：`min-height: 92px;`

* **验收标准**：在 Chrome DevTools `960×540` 与 `653×490` 下，顶栏单行无换行无溢出；登录框和用户档案选择页无需拉长页面即可看到提交按钮。

### Task `T03`：VITRINE 启动页核心舞台（三阶轨道 + `tileSizing` + 全主题预设）

* **目标**：彻底解决启动页在 `960×540`（可用高度约 `496px`）下 Hero 标题、游戏 Logo、演示视频与底部横向队列撞车的问题，并兼顾 5 套主题（`ps5-3d` 默认、`ns`、`ps5`、`ps4`、`artbook`）。

* **涉及文件**：

  1. 修改 `apps/vitrine/packages/renderer/src/utils/tileSizing.ts`

  2. 修改 `apps/vitrine/packages/renderer/src/components/LauncherView.tsx`（仅修改 `L171–L215` 轨道尺寸计算）

  3. 修改 `apps/vitrine/packages/renderer/src/styles/responsive-handheld.css`

* **具体实现要求**：

  1. **`tileSizing.ts`（`resolveTileMetrics`）增加矮屏系数**：

     * 检测 `const isShortViewport = viewportHeight <= 600;` 与 `const isCompactWidth = innerWidth <= 980;`。

     * 当 `isShortViewport` 为 `true` 时，收紧 `preferredShortEdge` 上限与下限，避免方块过大挤压 Hero：

       * `large`：`Math.min(168, Math.max(96, Math.round(viewportHeight * 0.22)))`

       * `medium`：`Math.min(118, Math.max(76, Math.round(viewportHeight * 0.17)))`

       * `small`：`Math.min(78, Math.max(52, Math.round(viewportHeight * 0.11)))`

     * `gap` 在 `isShortViewport` 下压缩 2–4px（`small: 8`, `medium: 10`, `large: 12`），`focusScale` 略微收紧（`large: 1.10`, `medium: 1.18`, `small: 1.28`），避免选中态上冲撞击 Hero 按钮。

     * 当 `viewportHeight > 600` 时，保持原有公式 **100% 不变**。

  2. **`LauncherView.tsx`（L171–L215 三阶轨道参数矮屏适配）**：

     * 根据 `const isShort = vh <= 600;` 调整硬编码常量：

       * `tier0TopPad`：矮屏下 `Math.max(30, Math.ceil(-nextFocusedTileYOffset) + 10)`（桌面保持 `58` + `18`）

       * `tier1TopPad`：矮屏下 `8`（桌面保持 `12`）

       * `tier1BottomPad`：矮屏下 `Math.max(34, Math.ceil((rawScale - 1) * rawFittedTileW) + 22)`（桌面保持 `56` + `38`）

       * `nextDetailPadTop`：矮屏下 `tier1TopPad + Math.ceil(rawFittedTileW * rawScale) + 16`（桌面保持 `+ 28`）

     * 确保 `heroPadBottom` 与轨道高度联动无重叠。

  3. **`responsive-handheld.css` 启动页全主题规则**（`@media (max-width: 1024px), (max-height: 600px)`）：

     * `.frameless-hero`：`padding: 0 var(--ui-stage-pad-x) 2px; margin-bottom: 8px;`

     * `.hero-logo-wrap`、`.hero-wheel-logo`：`height: clamp(46px, 11dvh, 72px); max-height: 72px;`

     * `.hero-title-lg`：`font-size: clamp(20px, 2.8vw, 28px);`

     * `.hero-sub`：`font-size: 12px; -webkit-line-clamp: 2;`

     * `.hero-launch-split`：`min-width: 176px; max-width: min(290px, 54vw);`；`.hero-launch-main`：`padding: 5px 10px 5px 14px;`

     * `.backdrop-video-stage`：`top: 48px; right: 16px; width: min(46vw, calc((100dvh - 185px) * 1.3333)); max-height: calc(100dvh - 185px);`

     * `.console-queue-strip`、`.console-queue-wrap.is-floating .console-queue-strip`、`.is-docked-top .console-queue-strip`、`.is-mini .console-queue-strip`：左右 `padding` 全部由 `48px` 改为 `var(--ui-stage-pad-x)`（20px）。

     * `.launcher-detail-sheet`：`padding-left: var(--ui-stage-pad-x); padding-right: var(--ui-stage-pad-x); padding-bottom: 28px;`

     * 兼容另外 4 套主题（`.stage-ns`、`.stage-ps5`、`.stage-ps4`、`body.preset-artbook`）：统一左右内边距为 `var(--ui-pad-x)`，压缩垂直 `padding` 与 `gap` 至 `8px–10px`；`.ps4-lower` 在 `max-width: 720px` 下改单列。

* **验收标准**：在 `960×540` 下切换「小/中/大」三种图标档位及 5 套主题，启动页首屏 Logo + 标题 + 开始游玩按钮 + 演示视频 + 游戏队列清晰分离无叠压；滚动进入内嵌详情 Tier 1 / Tier 2 顺滑无遮挡。

### Task `T04`：VITRINE 游戏库、全部页、应用页与详情页适配

* **目标**：解决 `960×540`（及窄屏 `653×490`）下游戏库工具栏拥挤、详情页 3 卡挤压与媒体图高度固定 `320px` 撑爆屏幕的问题。

* **涉及文件**：

  1. 修改 `apps/vitrine/packages/renderer/src/components/GameDetailView.tsx`（将 L212 的 `hero-logo-wrap` 内联 height 与 L282 的 `height: 320` 改为 CSS class `.detail-hub-logo` 与 `.detail-hub-media-img`，桌面默认保持原值）

  2. 修改 `apps/vitrine/packages/renderer/src/styles/responsive-handheld.css`

* **具体实现要求**：

  1. **游戏库（`.library-shell`、`LibraryView`）**：

     * `@media (max-width: 1024px), (max-height: 600px)`：

       * `.library-shell`：`padding: 4px var(--ui-pad-x) 8px; gap: 8px;`

       * `.library-topbar`：`gap: 8px; flex-wrap: wrap;`

       * `.lib-plat-dropdown-btn`：`padding: 5px 10px; font-size: 12px;`

       * `.lib-plat-tab`：`padding: 4px 10px; font-size: 12px;`

       * `.lib-plat-dropdown-menu`：`max-height: calc(100dvh - 88px); width: min(340px, 88vw);`

       * 列表视图（Artbook 双栏或列表+预览）：在 `max-width: 1024px` 下收窄左右内边距与行高；在 `max-width: 720px` 下隐藏次要日期/冗余元数据列，优先保证封面缩略图与游戏标题可读。

  2. **启动页全部页（`.launcher-all-grid`）与应用页（`.apps-view`）**：

     * `@media (max-width: 1024px), (max-height: 600px)`：

       * `.apps-view, .scroll-page`：`padding: 10px var(--ui-pad-x) 18px; gap: 12px;`

       * `.launcher-all-grid`：`grid-template-columns: repeat(auto-fill, minmax(144px, 1fr)); gap: 10px;`

       * `.launcher-all-body`：`padding: 8px 10px;`

     * `@media (max-width: 720px)`：

       * `.launcher-all-grid`：`grid-template-columns: repeat(auto-fill, minmax(126px, 1fr)); gap: 8px;`

  3. **详情页（`.detail-hub`）与内嵌详情（`.ld-*`）**：

     * 桌面默认补充：`.detail-hub-media-img { width: 100%; height: 320px; object-fit: contain; border-radius: 12px; }`

     * `@media (max-width: 1024px), (max-height: 600px)`：

       * `.detail-hub`：`padding: 8px var(--ui-pad-x) 18px; gap: 14px;`

       * `.detail-hub-hero`：`grid-template-columns: minmax(0, 1.1fr) minmax(240px, 0.9fr); gap: 16px; min-height: auto;`

       * `.detail-hub-stage`：`min-height: 210px;`；`.detail-hub-media-img`：`height: clamp(170px, 38dvh, 240px);`

       * `.detail-hub-title`：`font-size: clamp(20px, 2.8vw, 28px);`

       * `.detail-hub-synopsis`：`font-size: 12.5px; -webkit-line-clamp: 3;`

       * `.detail-hub-strip`：在 `max-width: 1024px` 改为 `grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px;`（不再强排 3 列）；`max-width: 720px` 改为 `1fr`。

       * `.ld-header-card`：`padding: 12px 14px; gap: 12px;`；`.ld-visual-stage`：`height: clamp(160px, 34dvh, 210px);`

       * `body.preset-artbook .detail-hub-hero`：在 `max-width: 720px` 下变单列，在 `960×540` 下保持紧凑双列。

* **验收标准**：`960×540` 下进入任意作品详情页，首屏能同时看到标题、操作按钮（开始游玩/版本切换）和右侧展台图，下方版本/存档/资料卡不挤压变形。

### Task `T05`：VITRINE 全量弹窗、设置页、说明书与内置模拟器控制栏适配

* **目标**：消除所有弹窗在 `540px` / `490px` 高度下的裁切、固定内联宽度溢出与侧栏挤占问题。

* **涉及文件**：

  1. 修改 `apps/vitrine/packages/renderer/src/components/SettingsModal.tsx`（将 L381、L460、L474、L489、L537、L551、L567、L591、L617 的内联 `style={{ width: ... }}` 替换为统一语义类 `.settings-control-select` / `.settings-control-sm`，桌面保持原宽度，掌机断点下可自适应 `width: min(100%, 180px)` 或 `flex-wrap`）

  2. 修改 `apps/vitrine/packages/renderer/src/App.tsx`（将 L1175 的搜索弹窗与 L1207 的 `maxHeight: 360` 改为 CSS class `.search-modal-panel` 与 `.search-results-list`）

  3. 修改 `apps/vitrine/packages/renderer/src/components/ManualModal.tsx`（将 L153 `style={{ maxWidth: 960, height: '88dvh' }}` 改为 CSS class `.manual-modal-panel`，并在首次渲染时根据容器可用宽度计算默认 `scale`，避免 540px 高度下说明书默认过大需要左右拖）

  4. 修改 `apps/vitrine/packages/renderer/src/styles/responsive-handheld.css`

* **具体实现要求**：

  1. **通用弹窗系统**（`@media (max-width: 1024px), (max-height: 600px)`）：

     * `.modal-backdrop`：`padding: var(--ui-modal-pad);`（10px）

     * `.modal-panel`：`max-height: calc(100dvh - 20px); border-radius: 12px;`

     * `.modal-head`：`padding: 10px 14px;`；`.modal-body`：`padding: 12px 14px; gap: 10px;`；`.modal-foot`：`padding: 10px 14px;`

  2. **设置弹窗（`.settings-layout`）**：

     * `@media (max-width: 1024px), (max-height: 600px)`：保留左右分栏但把侧栏收窄至 `grid-template-columns: 156px minmax(0, 1fr);`（比强行变顶部横条更省 540px 的垂直高度），`.settings-sidebar` `padding: 8px; overflow-y: auto;`，`.settings-nav-btn` `padding: 7px 10px; font-size: 12px;`。

     * `@media (max-width: 720px)`：在 4:3 下屏才改为顶部横向可滚动 Tab 条（`grid-template-columns: 1fr; flex-direction: row; overflow-x: auto;`），`.preset-grid` 与 `.form-grid-2` 改为单列。

     * 所有 `.settings-row` / 控件行在空间不足时允许 `flex-wrap: wrap`，防止长 `<select>` 顶出容器。

  3. **全局搜索弹窗（`.search-results-list`）**：

     * 桌面保持 `max-height: 360px`；掌机矮屏改为 `max-height: calc(100dvh - 170px)`，保证列表内部滚动而弹窗自身不超屏。

  4. **说明书弹窗（`ManualModal`）与内置模拟器（`WebNesPlayer`、`WebRetroPlayer`）**：

     * `.manual-modal-panel` 在掌机下使用 `width: calc(100vw - 16px); height: calc(100dvh - 16px);`，头部翻页/缩放按钮允许紧凑换行。

     * 检查 `WebNesPlayer.tsx` / `WebRetroPlayer.tsx` 顶部 HUD 控制条：在 `max-height: 600px` 下压缩高度与按钮内边距，最大化游戏画布可视面积。

* **验收标准**：在 `960×540` 与 `653×490` 下逐个打开「设置、全局搜索、游戏菜单、版本启动、手柄按键映射、说明书、卡片包」弹窗，均无底部按钮被截断或水平滚动条。

### Task `T06`：VITRINE 下屏 4:3（`~653×490`）专项优化（`DualAuxShell`）

* **目标**：针对 RP DUO 980p 4:3 下屏（200% 缩放 `≈ 653×490px`）把 `DualAuxShell.tsx` 从"勉强能看"升级为"掌机副屏原生控制台体验"。

* **涉及文件**：

  1. 修改 `apps/vitrine/packages/renderer/src/styles/responsive-handheld.css`

  2. 可选微调 `apps/vitrine/packages/renderer/src/components/DualAuxShell.tsx`（仅处理内联过小字号或控制按钮换行，不改双屏通信逻辑）

* **具体实现要求**：

  1. **修复断点失效**（针对 `.vitrine-shell.is-aux-screen` 及 `@media (max-width: 720px), (max-height: 510px)`）：

     * `.ds-lib-aux`：`padding: 8px 10px; gap: 8px;`

     * `.ds-lib-aux-head`：`padding: 8px 10px; gap: 8px;`；`.ds-lib-aux-title`：`font-size: 14px;`

     * `.ds-lib-meta-grid`：在 `max-width: 720px`（而非原 `560px`）切换为更合理的紧凑结构——当高度 `<= 510px` 且宽度 `>= 580px`（正是 `653×490` 4:3 黄金比例）时，采用 **`grid-template-columns: 180px minmax(0, 1fr)`**（左侧固定精致封面盒、右侧流畅元信息与简介），比 50/50 均分和单列纵向长滚动都更贴合 4:3 屏幕；宽度 `< 560px` 再退回 `1fr` 单列。

     * `.ds-lib-media-box`：`height: clamp(136px, 32dvh, 172px);`（原固定 `192px`）

     * `.ds-lib-video-stage`、`.ds-lib-video-empty`：`min-height: 150px;`（原 `210px`），确保在 `490px` 高度下演示视频区完整呈现且控制条 `.ds-lib-video-bar` 不遮挡画面主体。

  2. **下屏内嵌详情（`.launcher-detail-inner.is-dual-aux`）**：

     * `padding: 8px 10px 14px; gap: 8px;`

     * `.ld-header-card`：`padding: 10px 12px; gap: 8px;`；`.ld-header-left`：`flex-basis: 100%;`

     * `.ld-title`：`font-size: 16px;`；`.ld-visual-stage`：`height: clamp(130px, 30dvh, 165px);`（原 `185px`）

     * `.ld-also-card`：`flex: 0 0 104px; padding: 6px;`

     * 版本行与操作按钮保证最小触控高度 `34px`。

  3. **底部上滑应用抽屉（`.rpduo-apps-handle` & `.metro-grid.is-compact`）**：

     * `.rpduo-apps-handle`：`flex-basis: 30px;`（为正文多腾出 4px，仍保留良好手指上滑热区）

     * `.metro-grid.is-compact`：`grid-template-columns: repeat(auto-fill, minmax(136px, 1fr)); gap: 8px;`（在 653px 下刚好整齐 4 列，不留右白边）；`.metro-tile`：`min-height: 76px; padding: 10px;`

* **验收标准**：在 `653×490`（`?screen=auxiliary`）下，启动页详情模式、游戏库元信息模式、游戏库视频模式、上滑应用抽屉四种状态均清晰无拥挤，无需横向滚动。

### Task `T07`：Server Web 管理台主壳层、顶栏与平台馆藏页适配

* **目标**：让服务端管理台 `http://<server>:8780/` 在 RP DUO 上屏（`960×540`）和下屏（`653×490`）都能顺畅管理，不再出现顶栏挤爆与 `100vh` 底部裁切。

* **涉及文件**：

  1. 修改 `apps/server/server/static/styles-handheld.css`

  2. 如需给顶栏次要按钮加轻量 class（如 `.topbar-label` 控制窄屏下只显示图标），可极小改动 `apps/server/server/static/index.html`（L25–L54）

* **具体实现要求**：

  1. **壳层视口修复**：

     * `.app-shell` 在 `styles-handheld.css` 统一使用 `height: 100dvh;`。

  2. **顶栏（`.topbar`）两级响应式压缩**：

     * `@media (max-width: 1024px), (max-height: 600px)`：

       * `.topbar`：`height: 44px; padding: 0 12px; gap: 8px;`

       * `.brand-name`：`font-size: 13px;`；`.breadcrumb`：`max-width: 24vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;`

       * `.topbar-right`：`gap: 6px;`；按钮改紧凑内边距（`padding: 5px 9px; font-size: 12px;`）。

     * `@media (max-width: 720px)`（4:3 下屏 `653px`）：

       * 隐藏 `.brand-name`（保留 `.brand-icon` + `.breadcrumb`），隐藏非关键状态胶囊 `#health-pill` 文字或收窄为状态圆点，顶栏「文件管理」「设置」保留图标并精简文字间距，确保单行绝不溢出或换行。

  3. **平台馆藏页（`#page-platforms` / `.page`）**：

     * `@media (max-width: 1024px), (max-height: 600px)`：`.page` `padding: 12px 14px;`；平台卡片网格调整 `minmax(150px, 1fr)`、缩小卡片内边距和封面高度，使 `960×540` 一屏可浏览至少 2 行 × 4–5 列平台卡片。

     * `@media (max-width: 720px)`：平台卡片网格 `minmax(135px, 1fr)`，一屏展示 4 列或 3 列紧凑卡片。

* **验收标准**：在 `960×540` 和 `653×490` 打开 `http://127.0.0.1:8780/`，顶栏所有操作按钮单行清晰可点，平台页无横向滚动。

### Task `T08`：Server 管理台作品列表（分栏视图）与作品详情页适配

* **目标**：解决 `#page-gamelist` 左右分栏与 `#page-detail` 通栏 Hero 在 `960×540` 与 `653×490` 下难以浏览与操作的问题。

* **涉及文件**：

  1. 修改 `apps/server/server/static/styles-handheld.css`

  2. 如在 `653×490` 需要"列表/预览"切换按钮（或点击列表项直接进详情/预览），按最小改动原则修改 `apps/server/server/static/index.html` 与 `apps/server/server/static/app.js`

* **具体实现要求**：

  1. **作品列表页（`#page-gamelist`）**：

     * **上屏 `960×540`**（`@media (max-width: 1024px), (max-height: 600px)`）：

       * 保持经典左列表 + 右预览双栏（最符合 16:9 横屏效率），但收紧 `.list-pane` 宽度占比（如 `flex: 0 0 46%; min-width: 340px;`），`.preview-pane` `padding: 10px 14px; gap: 8px;`。

       * `.list-toolbar`：`padding: 6px 8px; gap: 6px;`，搜索框与排序控件紧凑排布（提前在 `1024px` 生效而非原 `900px`）。

       * `.work-row`：`padding: 6px 8px; grid-template-columns: minmax(0, 1fr) auto 58px; font-size: 12.5px;`；`.work-row-date`：`width: 58px; font-size: 11px;`。

       * `.alpha-bar`：`width: 22px; flex-basis: 22px; gap: 2px;`，字母按钮 `18×18px`。

     * **下屏 `653×490`**（`@media (max-width: 720px)`）：

       * 653px 宽无法同时容纳列表 + 大图预览：默认以 **全宽列表** 展示（隐藏 `.preview-pane` 或在顶部提供「列表 / 预览」切换开关），同时隐藏 `.work-row-date` 列，把全部宽度让给游戏标题、区域标签与快捷进入详情按钮。

  2. **作品详情页（`#page-detail`）**：

     * `@media (max-width: 1024px), (max-height: 600px)`：

       * `.detail-hero`：收紧内边距与最小高度（不再占据整个 540px 首屏），左侧展台图高度限制为 `clamp(160px, 38dvh, 240px)`，右侧标题/元信息/操作按钮紧凑排布。

       * `.meta-grid`：2 列紧凑网格；`.media-gallery` 在 `960px` 为 4 列，在 `720px` 下为 3 列（小屏 2 列）。

     * `@media (max-width: 720px)`：

       * `.detail-hero` 改为单列纵向排列，操作按钮组 `.detail-actions` 自动换行且按钮最小高度 `34px`。

* **验收标准**：`960×540` 下列表左侧可读完整中文名、右侧完整预览 Miximage；`653×490` 下列表全宽易点，详情页操作按钮全部触手可及。

### Task `T09`：Server 管理台高频弹窗与 Miximage 工作室矮屏防裁切

* **目标**：确保 Server 端十余个管理弹窗（设置、全局搜索、文件管理、媒体上传/借用、刮削候选、任务进度、日志、Miximage 工作室）在 `540px` / `490px` 高度下都能正常滚动并点到确认/关闭按钮。

* **涉及文件**：

  1. 修改 `apps/server/server/static/styles-handheld.css`

* **具体实现要求**：

  1. **通用 `.modal` 矮屏规则**（`@media (max-width: 1024px), (max-height: 600px)`）：

     * `.modal` 容器内边距缩至 `8px`。

     * 所有 `.modal-card` / `.modal-xl` / `.global-search-card` / `.release-docs-card` / `.doc-upload-card` 统一约束：`width: min(100%, calc(100vw - 16px)); max-height: calc(100dvh - 16px); height: auto;`（避免 `min(86vh, 720px)` 在矮屏下定死高度导致内部溢出），并强制 `display: flex; flex-direction: column;` 让 `.modal-body` 成为唯一弹性滚动区（`flex: 1 1 auto; min-height: 0; overflow-y: auto;`）。

     * 弹窗头/尾（`.modal-header` / `.modal-footer`）`flex-shrink: 0; padding: 8px 12px;`。

  2. **专项网格折叠**：

     * `.settings-grid`、`#asset-upload-modal` 借用结果网格、`.raw-kpi-grid`、`.sw-layout`：将原本分散在 `900px / 640px` 的折叠逻辑补齐到 `1024px / 720px`，确保 `653px` 下 `.settings-grid` 变 1 列。

     * **Miximage 工作室（`#mix-studio-modal`）**：

       * 在 `max-width: 1024px` 或 `max-height: 600px` 下，`.mix-modal-shell` 设 `height: calc(100dvh - 16px);`，`.mix-studio-body` 允许内部滚动，`.mix-stage-box` 压缩 `min-height: 200px; max-height: 46dvh;`（原 `280px` 在 490px 下直接撑爆屏幕），右侧滑块参数栏紧凑间距。

* **验收标准**：在 `960×540` 与 `653×490` 下打开设置、全局搜索、文件管理、上传媒体、Miximage 工作室，头部关闭键与底部保存键始终停留在屏幕内可见。

### Task `T10`：Server 账户中心（`/account`）与移动端（`/m/`）横屏掌机适配

* **目标**：补齐 `account.html` 矮屏/4:3 适配，以及 `/m/mobile.css` 的横屏多列适配（让用户在掌机上访问 `/m/` 也像原生掌机 UI，而不是拉伸的手机网页）。

* **涉及文件**：

  1. 修改 `apps/server/server/static/account.html`（仅修改 `<style>` 区块末尾）

  2. 修改 `apps/server/server/static/m/mobile.css`（仅在文件末尾追加 `@media` 区块）

* **具体实现要求**：

  1. **`account.html`**：

     * `@media (max-width: 1024px), (max-height: 600px)`：压缩页面外边距与卡片 `padding`，3 列统计/信息网格改为 2 列，表格/设备列表外层保证 `overflow-x: auto` 不撑破页面宽度。

     * `@media (max-width: 720px)`：卡片与表单网格全部改为单列，登录卡片 `max-width: 100%; padding: 14px;`。

  2. **`/m/mobile.css` 横屏掌机增强**（原文件 0 个 `@media`，在末尾追加）：

     * `@media (min-width: 600px) and (orientation: landscape)`（精准命中 `653×490` 和 `960×540` 横屏）：

       * 压缩 `.m-topbar` 高度至 `42px`，底部导航 `--nav-h` 压缩至 `46px`，为内容区多腾出 `20px+` 高度。

       * 平台列表与游戏卡片列表从单列切换为 **2 列（600–840px） / 3 列（>=841px）网格**，避免横屏下单张卡片拉成超长横条。

       * 详情页顶部改为「左图右文」横向排列，媒体画廊自动多列展示。

* **验收标准**：`/account` 在 `960×540` 与 `653×490` 下无水平溢出；`/m/` 在竖屏手机（`390×844`）保持原样，在 RP DUO 横屏下自动呈现多列网格。

### Task `T11`：Web–Android 缩放协同核验与全量回归测试

* **目标**：确认 Web 端与 Android WebView（`index.html` 的 100%/150%/200% 缩放逻辑）完全对齐，执行自动化构建与单元测试，并完成四视口验收。

* **涉及文件**：

  1. 只读检查（按需微调）`apps/vitrine/packages/renderer/index.html` 与 `apps/vitrine/packages/renderer/src/utils/androidScale.ts`

  2. 检查 `apps/vitrine/packages/renderer/src/components/SettingsModal.tsx` 中「Android 界面放大」选项说明文案是否准确

* **具体实现要求**：

  1. 核对 `index.html` 副屏逻辑：`baseWidth = isAuxiliary && physicalWidth > 0 ? physicalWidth : 1920`，在 RP DUO 上：

     * 200%：上屏 `960×540`（命中 `tier-handheld-wide`），下屏 `~653×490`（命中 `tier-handheld-43`）；

     * 150%：上屏 `1280×720`（命中 `tier-desktop`），下屏 `~870×653`（命中 `tier-handheld-wide`）；

     * 100%：上屏 `1920×1080`（命中 `tier-desktop`），下屏 `~1306×980`（命中 `tier-desktop`）。
       确认三档倍率全部无缝落入新断点区间，无“夹缝断点”死角。

  2. 运行全量验证命令：

```
# 1. 前端 TypeScript 类型检查 + 生产构建
pnpm --dir apps/vitrine -r build

# 2. 服务端 Python 单元测试（确保未破坏静态路由与接口）
powershell -ExecutionPolicy Bypass -File scripts/test.ps1

```

3. （真机联调阶段）执行 `.\apps\vitrine\apps\android\build-android.ps1` 同步新版 `dist` 到 Android APK 上机验证。

## 六、给 DeepSeek V4 Flash 1214 的推荐执行工作流与验收清单

### 6.1 可直接复制的喂料 Prompt 模板

建议 **每次只让 DeepSeek V4 Flash 1214 做一个 Task Card**，避免上下文超载导致跳步或漏改：

```
请严格阅读 `docs/design/rp-duo-web-responsive-upgrade.md` 中的：
1. 第四章「执行红线（Hard Constraints）」
2. 第五章中的 Task `T0X`（本次仅执行这一个任务单）

要求：
- 修改前先读取该任务单「涉及文件」中的相关代码片段，确认精确选择器名和行号，严禁凭空猜测类名。
- 严禁修改桌面端（>=1025px 且 >=601px）原有默认视觉。
- 完成后输出：1）修改文件清单与改动摘要；2）是否引入任何内联硬编码像素；3）构建检查命令执行结果。

```

### 6.2 四视口必测验收矩阵（Chrome DevTools 模拟）

在浏览器同时启动服务端（`:8780`）与 VITRINE（`:5173`），在 DevTools Device Toolbar 新建以下 4 个自定义设备逐一核对：

| 验收视口 | 对应场景 | 检查页面 | 必须全部通过的检查项 | 
| ----- | ----- | ----- | ----- | 
| **`960 × 540`** | **RP DUO 上屏 200%** | VITRINE 主屏 + Server `/` + `/account` | 无横向滚动条（`scrollWidth <= innerWidth`）；顶栏单行不溢出；启动页 Hero/Logo/视频/队列不重叠；设置与搜索弹窗底部按钮可见；Server 列表+预览双栏清晰 | 
| **`653 × 490`** | **RP DUO 下屏 980p 4:3 200%** | VITRINE `?screen=auxiliary` + Server `/` + `/m/` | `DualAuxShell` 4 种状态无挤压；元信息左图右文或单列清晰；视频区完整显示；上滑应用抽屉 4 列整齐；Server 列表全宽可读；`/m/` 呈横屏多列网格 | 
| **`1280 × 720`** | RP DUO 上屏 150% / 常规 720p 掌机 | VITRINE + Server `/` | 正常落入常规宽屏布局，无元素过度缩小或突然折叠 | 
| **`1920 × 1080`** | 桌面端基准（零回归检查） | VITRINE 全主题 + Server `/` + Miximage 工作室 | 与升级前视觉完全一致，无间距错乱、无意外隐藏元素 | 

### 6.3 控制台 1 秒溢出自检脚本（开发时可直接在 DevTools Console 跑）

在每个视口切换页面后，直接把下面这行命令粘到浏览器 Console 里，立刻抓出任何超出屏幕宽度的"罪魁祸首" DOM 节点：

```
[...document.querySelectorAll('*')].filter(el => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.right > window.innerWidth + 1;
}).slice(0, 15).map(el => ({
  tag: el.tagName,
  cls: el.className,
  right: Math.round(el.getBoundingClientRect().right),
  vw: window.innerWidth
}));

```