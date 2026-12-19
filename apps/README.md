# apps/ · 可发布应用

> 状态：**ACTIVE** · 2026-12-19

| 目录 | 说明 | 部署 |
| --- | --- | --- |
| `server/` | Python 服务端、管理台、账户中心与 API | Docker / Unraid，默认 8780 |
| `vitrine/` | VITRINE Web App（React + Vite）；另含 Electron / Android 宿主 | nginx Docker，默认 4173 / pnpm |

约束：

1. `apps/` 下只放“要运行/要发布”的应用；前端共享代码放 `apps/vitrine/packages/`。
2. 运行时必需的静态资产（如 `server/server/static`、`server/server/bezels`、`vitrine/packages/renderer/dist`）必须留在应用目录内。
3. 新增应用先补 README，说明启动、测试、部署三条命令。
