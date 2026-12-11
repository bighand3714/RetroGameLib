# RetroGameLib 服务端数据中心（本地测试根目录）

本目录在本地开发阶段对应 Unraid 上的 `/mnt/user/RetroGameLib`（容器内 `/data/RetroGameLib`），与只读 ROM 目录（本地 `roms_example/` / Unraid `/data/roms`）物理分离。

## 目录说明

- `raw/`：ScreenScraper 原始 API JSON（按 `{platform}_{ss_game_id}.json` 存放，含凭据字段，已加入 `.gitignore`）
- `gamefaqs/`：GameFAQs 导出 JSON 与封面（已加入 `.gitignore`）
- `gamefaqs_crosswalk.json`：ScreenScraper ↔ GameFAQs 对照表（运行时生成，已加入 `.gitignore`）
- `media/`：分区域媒体资产、`metadata.json` 与代码缓存合成的 `miximage_{region}.webp`（已加入 `.gitignore`）
- `saves/`：云存档中心与历史版本快照（已加入 `.gitignore`）
- `bios/`：各平台 BIOS 集中归档（已加入 `.gitignore`）
- `_server/`：服务端私有 SQLite 索引（`library.db`）、`bindings.json`、`.env` 等运行态文件

详细设计参见：[服务端游戏库设计方案.md](../../docs/design/backlog/服务端游戏库设计方案.md)。
