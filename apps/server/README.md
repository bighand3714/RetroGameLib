# apps/server · RetroGameLib 服务端

> 状态：**ACTIVE** · 2026-12-11 · 唯一部署单元

## 结构

```text
apps/server/
├─ server/              # Python 包（import 名仍为 server）
│  ├─ app.py            # HTTP 服务与 API 路由
│  ├─ static/           # Web UI（HTML/CSS/JS）
│  ├─ bezels/           # Miximage 实体遮罩
│  └─ tests/            # 21 项单元/接口测试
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
