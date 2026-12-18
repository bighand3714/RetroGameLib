# apps/server · RetroGameLib 服务端

> 状态：**ACTIVE** · 2026-12-18 · 唯一部署单元

## 结构

```text
apps/server/
├─ server/              # Python 包（import 名仍为 server）
│  ├─ app.py            # HTTP 服务与 API 路由
│  ├─ accounts.py       # 账户/设备/会话/游玩记录/账户级存档索引（accounts.db）
│  ├─ static/           # Web UI（含 /account 账户中心）
│  ├─ bezels/           # Miximage 实体遮罩
│  └─ tests/            # 单元/接口测试
├─ scripts/             # start / deploy / firewall
├─ Dockerfile           # 构建上下文 = apps/server
└─ docker-compose.unraid.yml
```

## 本地运行

```powershell
pip install -r requirements.txt          # 在仓库根执行
powershell -File apps/server/scripts/start.ps1 -LocalOnly
```

默认只读 `fixtures/roms_example/`，数据中心为 `data/RetroGameLib/`；真实库用环境变量覆盖：

```powershell
$env:ROMS_ROOT = "D:\roms"
$env:DATA_ROOT = "D:\RetroGameLib"
```

## 账户系统

账户与设备数据保存在 `_server/accounts.db`，不能像 `library.db` 一样从 ROM 库重建；请与 `data/` 一起备份。

首次 owner 初始化（服务端本机）：

```powershell
cd apps/server
python -m server.accounts create-owner --handle owner --password "至少6位密码"
```

本机也可以直接打开 `http://127.0.0.1:8780/account` 完成初始化。初始化后：

- 账户、角色、禁用/启用、密码重置与设备管理在 `/account` 或管理员 API 中完成；
- 客户端只登录，启动时从本机档案中选择用户；服务端会登记每台设备及账户关联；
- 玩家数据（游玩时间、最近游玩、云存档）按账户隔离，跨账户访问返回 404/409；
- 首个 owner 创建时会把旧的全局存档与游玩时间复制到该账户，旧文件保留作回滚。

Unraid 容器内初始化：

```powershell
docker exec -it retrogamelib-server python -m server.accounts create-owner --handle owner --password "至少6位密码"
```

设计文档见 [账户系统](../../docs/design/account-system.md) 与 [ADR-0003](../../docs/decisions/0003-account-system.md)。

## 测试

```powershell
powershell -File scripts/test.ps1        # 在仓库根执行
# 等价于：
cd apps/server
python -m unittest server.tests.test_server
```

## 部署（Unraid）

```powershell
powershell -File apps/server/scripts/deploy_unraid.ps1 -UnraidHost <IP>
```

部署脚本会把 `apps/server/` 同步到 `<share>/_src/apps/server`，Compose 的构建上下文为 `./apps/server`，源码热挂载到容器 `/app/server`。
