# VITRINE · RetroGameLib

> 把私人复古游戏收藏，放进一座可以走进去的展馆。

VITRINE 是一套可自托管的复古游戏库管理与展示前端：从 ROM 扫描、资料与媒体整理、Miximage 合成，到多端展示、账户隔离和云存档，都放在同一套本地优先的工作流里。

一个 Python 服务端负责数据与计算，Web、Electron 桌面端和 Android 客户端共用同一个展柜前端。默认连接局域网里的服务端，也可以部署到 Unraid 或任何能运行 Docker 的机器。

## 界面

| 藏品库房 · Archive | 展馆大厅 · Hall |
| :---: | :---: |
| ![藏品库房](docs/research/assets/actual/actual-01-archive-multi.png) | ![展馆大厅](docs/research/assets/actual/actual-04-hall.png) |
| **RP Duo 双屏** | **开盒选版** |
| ![RP Duo 双屏](docs/research/assets/actual/actual-03-dual-screen.png) | ![开盒选版](docs/research/assets/actual/actual-05-variant.png) |

## 核心能力

### 扫描、刮削与媒体整理

- 扫描 `ROMS_ROOT` 下的平铺 ROM，按平台识别作品并建立指纹绑定；支持 CRC32 / SHA1 校验与多版本归并。
- 整理多地区名称、发行日期、厂商、类型、游玩人数、评分等元数据，并支持 ScreenScraper、GameFAQs 等来源的补全与人工覆盖。
- 下载并管理封面（2D 正/背/侧、3D 盒）、卡带/光盘、Logo、Fanart、截图、地图、说明书等媒体；所有运行数据保存在 `DATA_ROOT`，与 ROM 分开。
- 同一地区存在多张不同媒体时分别保存，使用 `_2`、`_3` 后缀；相同 CRC/MD5 的重复内容自动去重；多碟 `support` 按碟序排列，不会互相覆盖。

### Miximage v2

在服务端将封面、盘面/卡带、Logo、截图与实体遮罩合成为平台风格的展示图。支持平台级与全局规则、多区域选择、多碟并排布局、在线预览、布局编辑和指纹缓存。

### 展柜前端 VITRINE

- 3D 展馆、藏品库房、Launcher 与游戏详情；支持主题、键盘和手柄操作。
- 开盒选版、原版说明书 PDF 阅读、版本档案与快捷启动。
- Android 宿主可拉起外部模拟器（RetroArch 与已接入的 standalone 模拟器）；在 RP Duo 类双屏掌机上，副屏可作为说明/控制台使用。

### 账户、设备与云存档

- 账户、角色和设备管理；首次由服务端初始化 owner，客户端只负责登录与本机账户切换。
- 游玩时间、最近游玩和云存档按账户隔离；服务端提供账户级存档索引与上传接口。
- 服务端自带管理 Web UI；详细边界见 [账户系统设计](docs/design/account-system.md)。

## 系统结构

```text
VITRINE Web · Electron · Android（共享 React 渲染层）
                         │  HTTP / JSON /api/v2
                         ▼
                apps/server（Python）
        扫描 · 刮削 · Miximage · 账户/设备 · 云存档
             │                             │
        ROMS_ROOT（只读）             DATA_ROOT（可备份）
        ROM / 多文件包               元数据 / 媒体 / 存档 / 数据库
```

客户端不保存厂商凭据；所有刮削、媒体下载、账户与存档都经过服务端。

## 仓库导航

| 路径 | 内容 | 状态 |
| --- | --- | --- |
| [`apps/server/`](apps/server/) | Python 服务端与 Web 管理界面，唯一部署单元 | ACTIVE |
| [`apps/vitrine/`](apps/vitrine/) | VITRINE 前端 monorepo：共享渲染层、Electron 桌面端与 Android WebView 宿主 | ACTIVE |
| [`packages/scraper/`](packages/scraper/) | 可独立安装的 ScreenScraper 抓取库与 CLI | LIB |
| [`docs/`](docs/) | 设计、调研、规范、ADR 与历史存档 | DOC |
| [`tools/`](tools/) | 资产生成、旧工作台、GameFAQs 用户脚本等研发工具 | TOOL |
| [`assets/`](assets/) | 品牌、3D 源模型、参考图片与演示媒体 | ASSET |
| [`fixtures/roms_example/`](fixtures/roms_example/) | 59 个平台的 ROM 命名与扫描夹具 | FIXTURE |
| [`data/`](data/) | 运行时数据中心，仅目录骨架与环境变量示例入库 | RUNTIME |
| [`scripts/`](scripts/) | 跨模块入口：测试等 | — |

完整职责与迁移规则见 [仓库布局](docs/REPO_LAYOUT.md)。

## 快速开始

### 环境要求

- Python 3.10+（Docker 镜像使用 Python 3.12）
- 客户端开发：Node.js 22、pnpm 12.16.1
- Android 构建另需 JDK 17 与 Android SDK 35，详见 [Android 宿主说明](apps/vitrine/apps/android/README.md)

### 启动服务端

```powershell
git clone https://github.com/bighand3714/RetroGameLib.git
cd RetroGameLib

python -m pip install -r requirements.txt
powershell -ExecutionPolicy Bypass -File apps/server/scripts/start.ps1 -LocalOnly
```

打开 `http://127.0.0.1:8780/`。首次运行默认把 `fixtures/roms_example/` 当作 ROM 根目录、`data/RetroGameLib/` 当作数据中心；真实库用环境变量覆盖：

```powershell
$env:ROMS_ROOT = "D:\roms"
$env:DATA_ROOT = "D:\RetroGameLib"
```

首次使用在 `http://127.0.0.1:8780/account` 创建 owner；也可以在服务端目录执行：

```powershell
cd apps/server
python -m server.accounts create-owner --handle owner --password "your-strong-password"
```

联网刮削前，请通过服务端设置向导或未跟踪的 `_server/.env` 配置自己的 ScreenScraper 凭据。**不要把真实账号、密码或 API URL 提交到仓库。** 没有凭据时仍可启动服务、扫描本地 ROM 和使用手工媒体/元数据。

### 运行 VITRINE 客户端

```powershell
# 在仓库根目录：安装依赖并启动渲染层 + Electron 桌面端
pnpm --dir apps/vitrine install
pnpm --dir apps/vitrine dev

# 仅构建全部前端包
pnpm --dir apps/vitrine -r build
```

浏览器端可通过 [`apps/vitrine/scripts/start-web-remote.ps1`](apps/vitrine/scripts/start-web-remote.ps1) 启动开发/预览模式，并指定服务端地址；Android 构建与安装见 [Android 宿主说明](apps/vitrine/apps/android/README.md)。

### 运行测试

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

### 部署到 Unraid

```powershell
powershell -ExecutionPolicy Bypass -File apps/server/scripts/deploy_unraid.ps1 -UnraidHost <IP>
```

服务端镜像定义在 [`apps/server/Dockerfile`](apps/server/Dockerfile)，Compose 文件在 [`apps/server/docker-compose.unraid.yml`](apps/server/docker-compose.unraid.yml)。生产数据通过 `ROMS_ROOT`、`DATA_ROOT` 挂载。

## 数据与安全

- `ROMS_ROOT` 视为只读来源；`DATA_ROOT` 是元数据、媒体、存档、日志和数据库的写入位置，应按实际需要备份。
- `data/RetroGameLib/_server/accounts.db` 保存账户/设备等不可从 ROM 重建的数据，应与数据中心一起备份。
- `roms/`、`cache/`、运行时的 `data/RetroGameLib/*`、`_scratch/` 不进入 Git；只保留目录骨架与 `.env.example`。
- 浏览器、桌面端和 Android 客户端都只连接服务端；第三方服务凭据放在服务端的本地 `.env` 或设置向导中，不随客户端分发。

## 文档入口

- [文档总入口](docs/README.md)
- [仓库布局与归属规则](docs/REPO_LAYOUT.md)
- [架构决策（ADR）](docs/decisions/)
- [账户系统设计](docs/design/account-system.md)
- [Miximage 规则、配置与缓存 v2](docs/design/miximage-v2.md)
- [VITRINE 前端重设计需求](docs/design/VITRINE-前端重设计需求.md)
- [Android 宿主与外部模拟器](apps/vitrine/apps/android/README.md)

> VITRINE 仍在持续开发，接口和界面可能变化；涉及目录、部署和接口的决策请先更新对应文档与 ADR。
