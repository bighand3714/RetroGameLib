# apps/ · 可发布应用

> 状态：**ACTIVE** · 2026-12-11

| 目录 | 说明 | 部署 |
| --- | --- | --- |
| `server/` | Python 服务端与 Web UI，唯一进入 Docker 镜像的单元 | Docker / Unraid |
| `vitrine/` | Electron 桌面端与 Android 双屏客户端（pnpm monorepo） | 本地打包 / APK |

约束：

1. `apps/` 下只放“要运行/要发布”的应用；共享库放 `packages/`，研发工具放 `tools/`。
2. 运行时必需的静态资产（如 `server/server/static`、`server/server/bezels`）必须留在应用目录内，不能放 `assets/`。
3. 新增应用先补 README，说明启动、测试、部署三条命令。
