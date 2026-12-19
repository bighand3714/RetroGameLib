# RetroGameLib 产品路线图

> 审计日期：2026-12-19 · 基线：`main` `dac503d`（最新 VITRINE Web 与 RP Duo Android APK 已一致）
>
> 范围：Android 宿主、VITRINE Web、Server/管理台、App（Web 的「应用」入口 AppsPanel + Electron 桌面壳）。

## 0. 一句话结论

扫描 → 整理 → 浏览 → 启动 → 账户 这条基础链路已经打通，展示层和 RP Duo 适配也进入收尾。
**当前最大的缺口不是更多页面，而是"玩完之后"的数据闭环：**

1. RP Duo 外部模拟器启动的游戏 **不记录游玩时间、不自动同步云存档、不检测退出**；
2. 用户数据仍以 `work_key` 作身份，重新绑定/合并作品时可能丢归属；
3. 云存档后端已有版本与历史，但 Web 只有"上传/下载当前版本"，没有时间线、回滚与冲突处理；
4. Android 还是 debug APK 手工 adb 安装，没有版本号/更新通道；前端和 Android 都不在 CI 的功能测试里；
5. 「应用」页只是手工填名称/包名/颜色的磁贴列表；Electron 桌面壳仍是未接账户体系的旧原型。

建议先做 **P0 的 4 件事**，不要再把精力放在视觉微调上。

---

## 1. 四端现状

| 端 | 已经可用 | 主要短板 |
|---|---|---|
| **Server / 管理台** | ROM 扫描、作品/版本、SS/GameFAQs 刮削、媒体与 Miximage v2、任务/日志/文件管理、账户/设备/会话、游玩统计、云存档版本历史与冲突检测 | `game_uid` 未落地；没有产品化的备份/恢复；无登录限流；设置没有服务端存储；多库管理是占位；测试集中在一个大文件 |
| **VITRINE Web** | 启动页、游戏库、全部启动项、作品详情、全局搜索、键盘/手柄空间导航、主题设置、150%/200% 与 RP Duo 双屏响应式、内嵌 FC/RetroArch Wasm 核心、账户自动恢复、右下 D1 Dock、云存档手动上传/下载 | 云存档只有当前版本；没有时间线/回滚/冲突 UI；自动同步文案大于实际能力；设置只存浏览器本地；没有 URL 深链、PWA/Service Worker/更新提示；token 存 localStorage；无前端自动化测试 |
| **Android 宿主** | 内嵌最新 Web 资源（已验证 `index-DdLrRuUy.js`）、上/下双屏 Presentation、账户共享、WebView DevTools、服务端地址设置、本地 ROM 扫描、外部模拟器下载与启动（RetroArch + WatermelonDS / Azahar / PPSSPP / Dolphin 等）、开机自启、可设为主屏幕桌面 | 外部模拟器不记录游玩时间/不接云存档/不检测退出；无模拟器选择 UI；PS2/Switch/Saturn/Dreamcast/3DO 等未接；只支持 VITRINE 下载目录，不支持任意 SAF 目录；下载目录无过期清理；debug APK 仅 `0.1.0` / versionCode 1；无更新通道；token 未进 Android Keystore |
| **App**（应用页 AppsPanel / Electron） | AppsPanel：添加/删除磁贴、名称/包名或 URL/颜色/四字 glyph、Android 通过桥接打开已安装 App、默认预置 Kodi；Electron：可开窗口、旧本地 SQLite 扫描 | AppsPanel 纯手工输入，没有已安装应用扫描、图标、编辑/排序、分类、错误反馈，也不能跨设备同步；Electron 仍是旧本地库原型，preload 调用的 `launcher:launch` 主进程未注册，未接 `/api/v2` 账户体系，已明显落后于主线 |

---

## 2. 缺口清单（按端）

### 2.1 Android

| 优先级 | 缺口 | 现状 / 证据 | 完成标准 |
|---|---|---|---|
| **P0** | 外部模拟器会话闭环 | 启动后上屏进入后台；没有调用 `/api/v2/plays/start`、`heartbeat`、`finish`，也没有退出检测 | 外部启动也能在「最近游玩 / 累计游玩」中计入时长；冷启动可补传/合并 |
| **P0** | 外部模拟器云存档闭环 | Web 端只有内嵌核心会拉取 SRAM；Android 外部模拟器没有部署/回收存档 | 启动前按版本拉取并部署；退出后等待写盘并上传；冲突不覆盖（保留本地副本） |
| **P0** | 发布与更新 | 只有 debug APK，手工 adb 安装；`install-android.ps1` 在 PowerShell 7 下中文编码解析报错；versionCode=1 | 一条脚本完成构建→同步→签名→安装；有可展示的版本号与更新检测/安装入口 |
| **P1** | 模拟器覆盖面与选择 | 目前 standalone 已接 NDS / 3DS / PSP / GC / Wii；PS2/Switch/Saturn/Dreamcast/3DO 等未接；无每平台模拟器选择 UI | 允许"自动 / 指定模拟器 / 指定核心"；缺失时给出可操作的安装提示 |
| **P1** | RetroArch 核心探测 | 依赖于用户至少用 RetroArch 运行过一款游戏（读取 `.lpl` playlist） | 增加安装包/核心文件探测或明确的用户选择；不再出现"装了却检测不到" |
| **P1** | 存储目录与清理 | standalone 只认 `/sdcard/VITRINE/roms`；任意 SAF 目录不支持；多文件 ROM 解压目录不清理 | 支持多个 SAF 目录；解压目录有容量显示/过期清理；下载失败可重试 |
| **P1** | 凭证安全 | WebView `localStorage` 明文保存 access/refresh token；`authStorage.ts` 注释也说明桥接是后续项 | Android 侧系统 Keystore 加密存储，经 JS Bridge 暴露读取/写入接口 |
| **P2** | 掌机体验 | 未见手柄按键重映射、游戏内快捷菜单、休眠/后台策略 | 可配置输入映射；后台恢复不丢进度 |
| **质量线** | Android 构建无 CI、无真机 smoke | CI 只跑 server tests 和 VITRINE build | CI 至少 `assembleDebug`；关键页面脚本（启动/账号/双屏/资源 hash）常驻回归 |

### 2.2 VITRINE Web

| 优先级 | 缺口 | 现状 / 证据 | 完成标准 |
|---|---|---|---|
| **P0** | 云存档时间线 / 冲突 UI | Server 的 SaveService 已返回 `history`、带 `base_version` 冲突检测；前端只展示当前版本 + 上传/下载 | 版本列表、时间/设备/size、回滚；冲突时选"保留本地/使用云端"，保留双方快照 |
| **P0** | 自动同步闭环 | `WebRetroPlayer` 仅启动时自动拉 SRAM，上传是手动按钮；缺少退出时自动上传与离线队列；部分文案却写"退出时自动同步" | 退出后按 version 上传；离线入队重试；文案与实际一致 |
| **P1** | 设置跨设备同步 | `vitrineClient.getFrontendState/saveFrontendState` 直接 `return null`，设置实际只在 localStorage | 服务端提供按账户的 frontend-state（或至少可导出/导入并说明本地边界） |
| **P1** | 自动恢复的后续 | 已完成刷新自动恢复上次账号；但 token 仍是 localStorage，多端安全存储未统一 | 接入 Android/Keystore（和桌面宿主）安全存储桥；过期/切换流程有自动化回归 |
| **P1** | URL 深链与 PWA | 路由用 history.state，reload 会回到启动页；无 Service Worker / 更新提示 | `/game/...`、`/library/...` 可直接打开/分享；离线壳、版本更新提示 |
| **P1** | 重型平台 Web 启动 | 无 Wasm 核的平台落到 `pending_impl`，提示本机伴侣 `127.0.0.1:8781` / `vitrine://`，仓库内没有完整伴侣实现 | 要么提供伴侣服务/协议，要么隐藏不可用入口并明确引导宿主端 |
| **P2** | 输入与无障碍 | 已有键盘/手柄导航与输入模态提示；无按键重映射 UI；未做读屏/焦点语义专项 | 手柄映射可视化、可访问性验收清单 |
| **P2** | 国际化/主题 | 中文为主；主题有多个预设，但文案未做多语言 | 按需 |
| **质量线** | 无 renderer 单测/E2E | `package.json` 只有 dev/build/preview；只有 `_scratch` 手动 CDP 脚本 | Playwright 覆盖启动/资料库/缩放/账号/云存档；进入 CI |

### 2.3 Server / 管理台

| 优先级 | 缺口 | 现状 / 证据 | 完成标准 |
|---|---|---|---|
| **P0** | 稳定 `game_uid` | 账户文档明确列为限制 #1：用户数据仍以 `work_key` 归属，SS 绑定变化/作品合并拆分可能断开统计与存档 | 引入不可变 ID + 迁移；重新绑定后续上历史；写迁移测试 |
| **P1** | 备份 / 恢复 | 文档只有"accounts.db 不可重建，需要自行备份"；没有一键/定时备份与恢复验收 | 管理台可列出备份、立即备份、下载；恢复前校验/自动先备份；显示最近成功备份时间 |
| **P1** | 登录防护 | 只有 invalid_credentials；未见针对登录失败的重试/限速/锁定 | 失败退避/账户+IP 限速；审计记录；不误伤局域网正常使用 |
| **P1** | 账户级设置存储 | 没有 frontend-state/客户端设置接口 | 与 Web P1 同步实现，可清理/退出即清除 |
| **P1** | 版本与契约 | 无 API 版本/契约说明；客户端与 server 靠同仓库同步，Android 内嵌旧 Web 的风险高 | `/api/v2/health` 带版本/最低客户端要求；关键接口写入 API 文档 + 契约测试 |
| **P2** | 多库 / 多来源 | `saveLibrary/deleteLibrary/testLibrary` 在前端明确占位：当前单库挂载模式 | 若要做多 ROM 根、多来源，先设计库切换与扫描任务隔离 |
| **P2** | 更多安全与权限 | 角色只有 owner/admin/member；无家长 PIN / 档案锁定 / 细粒度权限；无 E2E 加密 | 按场景排期 |
| **质量线** | 测试结构 | `test_server.py` 219KB 单文件；本次新增云存档/外部播放相关时不易定位 | 按模块拆测试；CI 保留全套；关键迁移/冲突用例优先 |

### 2.4 App

**AppsPanel（应用入口）**

| 优先级 | 缺口 | 现状 / 证据 | 完成标准 |
|---|---|---|---|
| **P1** | 添加应用仍靠手填 | 要自己填名称、包名/URL、颜色；glyph 只是名称前 4 字；没有图标、没有校验 | Android 枚举已安装应用（PackageManager），支持搜索后一键添加，自动取应用图标/颜色；包名不可用时有错误提示 |
| **P1** | 应用管理 | 不能编辑、排序、分组；只有"移除" | 编辑、拖动/键盘重排、分组或置顶；删除前确认 |
| **P1** | 启动失败反馈 | Android 桥 `launchExternalEmulator` 返回 false 时会落到 URL/overlay 流程；Web 上填包名基本不可用 | 各宿主明确"不可用 + 原因 + 怎么做"；URL scheme/http 按宿主能力区分 |
| **P2** | 跨设备/跨账号同步 | apps 在 `frontendState` 里，只随本地 per-profile localStorage | 跟账户设置同步一起走服务端（或明确仅本机并导出/导入） |
| **P2** | 快捷方式/协议 | 没有快捷方式固定、分类、打开频率 | 按需 |

**Electron 桌面壳（`apps/vitrine/apps/desktop`）**

- 目前是旧版本地 SQLite 原型：`preload` 暴露的 `launcher:launch`、`display:topology-changed` 在主进程没有对应注册；渲染层也已不引用 `window.vitrine`，现在走 `/api/v2` + 账户体系。
- **建议 P1 做一次产品决策**：
  - 如果桌面不是近期目标：归档/移除这个壳，README 不再暗示它是现役宿主；
  - 如果仍要桌面体验：把它改成"薄壳"，加载远程/内嵌 VITRINE Web，复用 server 账户，只保留窗口 16:9、全屏、快捷键、托盘等桌面专属能力。不要再维护第二套本地库扫描/数据库。

---

## 3. 分阶段路线图

### P0 · 数据闭环（建议立即开始，约 2–3 周）

目标：**在 RP Duo 上用外部模拟器玩的游戏，也能像 Web 内嵌游戏一样被完整记录、存档不丢。**

1. **Android 外部模拟器生命周期**
   - 启动：记录 `plays/start`（或本地 pending）→ 启动外部 App；
   - 退出：回前台时识别目标 App 已结束（回前台检测 / UsageStats 需授权 / 用户确认兜底），等待 2s 后收集存档；
   - 心跳与结束：补传 `plays/heartbeat|finish`；无网络进本地队列。
2. **外部模拟器云存档**
   - 先做 RetroArch 适配器（单 game SRAM / state 目录映射），再做已接的 WatermelonDS / Azahar / PPSSPP / Dolphin；
   - 启动前 `resolveSave` → 需要时 `downloadSaveArchive` → 部署；
   - 退出后打包上传，带 `base_version`；冲突保留本地 + 远端，绝不 force 覆盖；
   - 有 SAF 目录限制的 PPSSPP/Dolphin 先走可用的下载目录范围，并给明确提示。
3. **Web 云存档 UI 闭环**
   - 详情页「云存档」从单行变成：当前版本 + 历史版本（time/device/size）+ 回滚 + 冲突选择；
   - 用现成的 server `history` / `base_version` API，不需要重做后端；
   - 修正"游玩退出时自动同步"文案或真正实现自动上传（Web 内嵌核心）。
4. **稳定 `game_uid` 与数据迁移**
   - 为 works 建立不可变 uid 映射；play_stats、save_records、save dirs、frontend config 全部迁移；
   - 绑定/合并/拆分时用户数据不断链；加迁移前备份 + 回滚测试。
5. **Android 发布基线**
   - 修复 `install-android.ps1` 编码问题 + `build-android.ps1` 的 PowerShell 7 兼容；
   - versionName/versionCode 递增规则、签名 release APK、更新通道（server 返回最新版本 + APK 下载）；
   - CI 加 assembleDebug；设备端至少手动 smoke 记录。

**P0 退出标准**：在 RP Duo 上选中一个外部模拟器游戏 → 退出 → 服务端能看到本次游玩时长 + 新存档版本；换一台设备拉取同一账户能恢复进度；冲突场景不会丢任何一方的存档。

### P1 · 可管理、可分发、可恢复（约 3–5 周）

- **Android 模拟器管理**：按平台选择模拟器带 UI；补 PS2 / Saturn / Dreamcast 等常用 standalone/核心；RetroArch 核心探测改进；缺失时给安装链接/引导。
- **Android 存储**：多个 SAF 目录、下载任务状态/重试、解压目录过期清理与容量显示。
- **安全**：token 从 WebView localStorage 迁移到 Android Keystore（Web/Android 共享 bridge）；服务端登录限速；如果暴露公网，HTTPS 反代说明。
- **Web 设置与离线**：frontend-state 服务端化（按账户）；PWA service worker + 离线壳 + 新版本提示；URL 深链（作品/库/全部页）；导入/导出配置迁移到同套结构。
- **Server 运维**：备份/恢复中心（accounts.db+data）、最近备份状态、恢复演练；`/api/v2/health` 带版本；关键 API 契约文档与测试。
- **App 入口**：已安装 App 扫描 + 图标 + 搜索添加；编辑/排序；启动失败反馈；预置应用清单（Kodi/RetroArch/对应模拟器）。
- **桌面壳决策**：归档 Electron 旧原型，或改薄壳接回主线。
- **质量线**：renderer Playwright 冒烟（启动页、游戏库 150/200、账号自动恢复、Dock 位置、云存档上传/冲突、深链）；server 按模块拆测试；Android build 入 CI。

### P2 · 平台深化（6 周以后，按需）

- 更多存档适配器与共享内存卡（RetroArch per-core / standalone 存档目录），保存状态可选；
- 离线库缓存 + 后台同步队列 + 手动暂停/重试；
- 家长 PIN / 档案锁定 / 细粒度权限；
- 多库/多来源、WebDAV 等外部存储后端（设计文档里的远期项）；
- 手柄按键重映射 UI、i18n、无障碍；
- 智能/自动存档冲突合并辅助（目前保留双份即可）。

---

## 4. 建议的 Sprint 1（如果只做一周）

按投入产出排序：

1. **Android 安装脚本修复 + versionCode/签名规则 + CI assemble**（小，但立刻消除每次发布的手工坑）。
2. **Web 云存档历史/回滚/冲突 UI**（后端已具备，主要是前端展示与防呆）。
3. **Android 外部模拟器游玩时长记录**（先不碰存档文件：启动/回前台检测 → `plays/start|finish`；即使退出检测只能"回前台时结算"，先把数据跑通）。
4. 开始 `game_uid` 字段设计与迁移脚本（先写设计/回滚方案，不改线上）。

之后 Sprint 2 再做真正的"启动前部署存档 / 退出后上传存档"多适配器闭环。

## 5. 依赖关系 / 风险

- `game_uid` 是云存档、统计、配置的基础，**越晚改迁移成本越高**。
- 外部模拟器的退出检测没有统一系统回调：建议"回前台 + 最近使用记录 + 用户确认"三级兜底；UI 状态允许"待确认"。
- 存档回收必须保守：模拟器可能延迟写盘（等 2s）、包校验 sha256、保留上一版，冲突默认双份，不自动 force 覆盖。
- Android 侧 SAF 目录与 standalone 写入路径不统一；PPSSPP/Dolphin 需用户授权 SAF tree，第一版应明确边界并在 UI 显示当前存储权限状态。
- 前端设置现在完全本地；做服务端同步前要先定"账户级 / 设备级"边界，避免把设备特定项（如 Android 缩放、本机路径）同步错。
- Server 测试目前一个 219KB 大文件；P0 改动多，建议同时拆出 saves/accounts/plays 测试，否则回归成本会上升。

## 6. 跨端质量线（持续）

- 更新 README 与 `docs/design/account-system.md` 的过期描述（文档仍写"启动时显示谁在玩"，实际已自动恢复上次账号）。
- API 契约测试：server 与 renderer 的 `/api/v2` 字段变化需要同一 PR 验证。
- Android 发布检查单：web build hash → android assets hash → APK 内 hash → adb install → WebView scripts/CSS 校验 → 上/下屏 smoke。
- 不把 `apps/vitrine/packages/renderer/dist` 或 Android assets 作为唯一校验；设备上跑起来的资源 hash 才作数。
