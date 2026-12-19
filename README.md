# RetroGameLib

> 自托管复古游戏库：Python 服务端 + VITRINE Web 前端。

RetroGameLib 当前由两个 Web 部分组成：

- **服务端 / 管理台**（`apps/server`）：扫描 ROM、整理作品与版本、抓取元数据和媒体、生成 Miximage、管理账户/设备/云存档，并提供 `/api/v2` HTTP API 与内置管理页面。
- **VITRINE Web App**（`apps/vitrine/packages/renderer`）：给日常浏览、检索、查看资料和启动游戏用的前端；入口是启动页，另有应用页和游戏库视图。

两者通过 API 解耦：服务端负责数据与写入，VITRINE 负责交互与展示；生产部署时由 VITRINE 的 nginx 反向代理到服务端。

## 架构

```text
浏览器
  ├─ http://<server>:8780/          服务端 Web 管理台 + /account 账户中心
  └─ http://<server>:4173/          VITRINE Web App（静态前端）
          │  /api/ · /media/ · /account
          ▼
    apps/server（Python HTTP 服务）
      ├─ scanner / ss_client / gamefaqs_service   扫描、刮削与媒体整理
      ├─ miximage                                  Miximage v2 合成与缓存
      ├─ accounts / saves / file_manager           账户、云存档与文件管理
      ├─ library.db + DATA_ROOT                    运行时索引和数据
      └─ ROMS_ROOT（只读）                         ROM 文件
```

开发模式下，Vite（5173）使用同一组代理路径把请求转发给服务端；独立直连时也可以在 VITRINE 设置里指定服务端 API 地址。

## 两个 Web 端

### 服务端管理台 · `/`

服务端自带的管理页面，入口流程是 **平台馆藏 → 平台作品列表 → 作品详情**：

- **馆藏与扫描**：平台排序、空平台显示、平台内搜索/筛选、ROM 绑定；作品详情中查看多版本/多碟合并列表。
- **刮削与资料**：ScreenScraper 绑定、候选搜索与刮削；GameFAQs 数据总览、档案导入、绑定和封面缓存。
- **媒体管理**：分区域媒体画廊、上传/替换/追加、跨平台或跨区域借用、说明书与汉化文档；同区多张不同媒体使用 `_2` 后缀保存，重复内容去重。
- **Miximage**：预览与演示视频切换、Miximage 工作室、规则预览、平台/全局偏好、缓存清理和全库重建。
- **任务与维护**：后台任务进度、单任务并发保护、运行日志、文件管理、原始数据查看、ScreenScraper/GameFAQs 档案管理与离线回填。
- **账户中心 · `/account`**：初始化 owner、账户与角色、密码、设备和会话管理；首次启动还可使用页面设置向导。

服务端 Web UI 用于**管理**；日常玩游戏的启动页和游戏库是下面的 VITRINE Web App。

### VITRINE Web App · `apps/vitrine/packages/renderer`

VITRINE 是一个 React + Vite 前端，当前主视图为：

- **游戏**：启动页（Launcher），展示常用游戏、背景/视频和快捷启动；
- **应用**：应用入口页；
- **游戏库**：平台与作品浏览、搜索、筛选和列表/图标视图；
- **作品详情**：多版本/多碟选择、版本说明、媒体展示、说明书阅读、云存档状态和版本启动。

它通过服务端 API 获取作品库，并复用同一个账户会话；游玩开始、心跳与结束记录会写回账户的游玩数据。前端支持键鼠和手柄导航、全局搜索、主题/布局设置及浏览器内嵌模拟器。当前已配置的浏览器运行核心覆盖 FC/NES、SFC、GB/GBC/GBA、MD/SMS/GG、PC Engine、Atari 2600、WonderSwan、Neo Geo Pocket、街机/CPS/Neo Geo、PS1、N64 等平台；无法在浏览器内运行的形式会走对应宿主或外部启动路径。

同一套渲染层也被 Electron 和 Android 宿主复用；本 README 的主线是浏览器版。Android 宿主说明见 [`apps/vitrine/apps/android/README.md`](apps/vitrine/apps/android/README.md)。

## 快速开始

### 环境要求

- Python 3.10+（Docker 镜像使用 Python 3.12）
- Web 前端开发：Node.js 22、pnpm 12.16.1

### 启动服务端

```powershell
git clone https://github.com/bighand3714/RetroGameLib.git
cd RetroGameLib

python -m pip install -r requirements.txt
powershell -ExecutionPolicy Bypass -File apps/server/scripts/start.ps1 -LocalOnly
```

打开 `http://127.0.0.1:8780/`，按首次设置向导完成初始化。也可以直接在服务端目录创建第一个 owner：

```powershell
cd apps/server
python -m server.accounts create-owner --handle owner --password "your-strong-password"
```

默认以 `fixtures/roms_example/` 为 ROM 根目录、`data/RetroGameLib/` 为数据中心；真实库用环境变量覆盖：

```powershell
$env:ROMS_ROOT = "D:\roms"
$env:DATA_ROOT = "D:\RetroGameLib"
```

联网刮削与媒体下载需要 ScreenScraper 凭据，可在服务端管理台的设置向导中配置；真实凭据只放在本地未跟踪的 `_server/.env` 或服务端设置中，不要提交到仓库。

### 启动 VITRINE Web App

```powershell
# 在仓库根目录执行
pnpm --dir apps/vitrine install
pnpm --dir apps/vitrine dev:renderer
```

打开 `http://127.0.0.1:5173/`。开发服务器默认把 `/api`、`/media`、`/account` 等代理到 `http://127.0.0.1:8780`；服务端在其他地址时设置：

```powershell
$env:VITE_API_PROXY_TARGET = "http://192.168.1.10:8780"
pnpm --dir apps/vitrine dev:renderer
```

生产构建：

```powershell
pnpm --dir apps/vitrine -r build
```

### 测试与 CI

```powershell
python -m pip install -r requirements-dev.txt
python -m pip install -e packages/scraper
powershell -ExecutionPolicy Bypass -File scripts/test.ps1
```

前端构建检查：

```powershell
pnpm --dir apps/vitrine install --frozen-lockfile
pnpm --dir apps/vitrine -r build
```

CI 配置见 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)。

## 部署

服务端与 VITRINE Web App 分别部署：

```powershell
# 服务端：默认端口 8780
powershell -ExecutionPolicy Bypass -File apps/server/scripts/deploy_unraid.ps1 -UnraidHost <IP>

# 前端：默认端口 4173，nginx 反向代理到服务端
powershell -ExecutionPolicy Bypass -File apps/vitrine/scripts/deploy_unraid.ps1 -UnraidHost <IP>
```

- 服务端镜像：[`apps/server/Dockerfile`](apps/server/Dockerfile)，挂载 `ROMS_ROOT`、`DATA_ROOT`。
- 前端镜像：[`apps/vitrine/Dockerfile`](apps/vitrine/Dockerfile) 与 [`nginx.conf.template`](apps/vitrine/nginx.conf.template)；nginx 提供静态页面，并代理 `/api`、`/media`、`/gamefaqs-cover`、`/also-playing-covers` 与 `/account`。
- 默认端口：服务端 `8780`，VITRINE `4173`（见 [`apps/vitrine/docker-compose.unraid.yml`](apps/vitrine/docker-compose.unraid.yml)）。

## 仓库结构

| 路径 | 当前用途 |
| --- | --- |
| [`apps/server/`](apps/server/) | 服务端代码、内置管理台、账户中心、API、Docker 镜像与部署脚本 |
| [`apps/vitrine/packages/renderer/`](apps/vitrine/packages/renderer/) | VITRINE Web 前端（React + Vite） |
| [`apps/vitrine/packages/core/`](apps/vitrine/packages/core/) | 前端共享类型与核心工具 |
| [`apps/vitrine/apps/`](apps/vitrine/apps/) | Electron / Android 宿主（Web 主线之外的壳层） |
| [`packages/scraper/`](packages/scraper/) | 可独立安装的 ScreenScraper 抓取库 |
| [`docs/`](docs/) | 设计、调研、ADR 与文档入口 |
| [`data/`](data/) | 运行时数据中心，只保留骨架与 `.env.example` |
| [`fixtures/`](fixtures/) | 测试夹具与演示 ROM 清单 |
| [`tools/`](tools/)、[`assets/`](assets/) | 研发工具与静态源资产 |

## 数据与安全

- `ROMS_ROOT` 作为只读 ROM 来源；`DATA_ROOT` 存放元数据、媒体、Miximage、存档、日志与运行时数据库。
- `data/RetroGameLib/_server/accounts.db` 保存账户/设备等不可从 ROM 重建的数据，应与数据中心一起备份。
- `roms/`、`cache/`、运行时的 `data/RetroGameLib/*`、`_scratch/` 不进入 Git。
- 第三方凭据只保存在服务端 `.env` 或服务端设置中；客户端不保存或分发 ScreenScraper 凭据。

## 文档

- [文档总入口](docs/README.md)
- [服务端说明](apps/server/README.md)
- [仓库布局](docs/REPO_LAYOUT.md)
- [账户系统设计](docs/design/account-system.md)
- [Miximage v2](docs/design/miximage-v2.md)
- [Android 宿主说明](apps/vitrine/apps/android/README.md)
