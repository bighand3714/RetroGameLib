# VITRINE · 展柜 / RetroGameLib

> **复古游戏前端与本地库管理系统**
> 跨平台（Windows / Linux / macOS / Android）· 本地优先 · 拟真 3D 展馆 · ES-DE Artbook 风格游戏库 · 服务端刮削与媒体合成

---

## 仓库结构

| 路径 | 内容 | 状态 |
| --- | --- | --- |
| [`apps/server/`](apps/server/) | Python 服务端：扫描、刮削、Miximage、云存档、Web UI（唯一部署单元） | ACTIVE |
| [`apps/vitrine/`](apps/vitrine/) | Electron / Android 客户端（pnpm monorepo） | ACTIVE |
| [`packages/scraper/`](packages/scraper/) | ScreenScraper 抓取库与 CLI | LIB |
| [`tools/`](tools/) | 研发工具：资产生成、旧工作台、GameFAQs 油猴脚本 | TOOL |
| [`docs/`](docs/) | 设计、调研、规范、ADR 与历史存档 | DOC |
| [`assets/`](assets/) | 品牌、3D 源模型、参考照片、演示媒体 | ASSET |
| [`fixtures/roms_example/`](fixtures/roms_example/) | 59 平台 ROM 命名样例（测试夹具） | FIXTURE |
| [`data/`](data/) | 运行时数据中心（元数据/媒体/存档，仅骨架入库） | RUNTIME |

完整目录约定与归属规则见 [docs/REPO_LAYOUT.md](docs/REPO_LAYOUT.md)。

## 快速开始

### 服务端（本地）

```powershell
# 安装依赖（Python 3.10+）
pip install -r requirements.txt

# 启动（默认 http://127.0.0.1:8780，仅本机）
powershell -File apps/server/scripts/start.ps1 -LocalOnly
```

首次运行会以 `fixtures/roms_example/` 作为 ROM 根目录、`data/RetroGameLib/` 作为数据中心；真实环境用环境变量覆盖：

```powershell
$env:ROMS_ROOT = "D:\roms"
$env:DATA_ROOT = "D:\RetroGameLib"
```

### 测试

```powershell
powershell -File scripts/test.ps1
```

### 部署到 Unraid

```powershell
powershell -File apps/server/scripts/deploy_unraid.ps1 -UnraidHost <IP>
```

## 视觉演示

| 01 · 门厅 | 02 · 展馆 |
| :---: | :---: |
| ![01-home](docs/design/mockups/01-home.jpg) | ![02-hall](docs/design/mockups/02-hall.jpg) |
| **03 · 库房** | **04 · 3D 开盒选版** |
| ![03-archive-wall](docs/design/mockups/03-archive-wall.jpg) | ![04-variant](docs/design/mockups/04-variant.jpg) |
| **05 · 库房近景** | **06 · 作品详情** |
| ![05-archive-salon](docs/design/mockups/05-archive-salon.jpg) | ![06-detail-manual](docs/design/mockups/06-detail-manual.jpg) |

## 核心文档

- [仓库布局与归属规则](docs/REPO_LAYOUT.md)
- [架构决策（ADR）](docs/decisions/)
- [VITRINE 完整方案（历史版）](docs/archive/legacy-design/VITRINE-完整方案.md)
- [服务端游戏库设计](docs/design/backlog/服务端游戏库设计方案.md)
- [文档总入口](docs/README.md)

## 说明

- `roms/`、`cache/`、`data/` 内的运行时内容不入库。
- 大型源资产后续按 [ADR-0002](docs/decisions/0002-history-slimming.md) 迁移到 Git LFS 或独立资产仓。
