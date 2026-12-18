# 账户、设备与账户级数据（首版实现）

> 状态：**已实现（首版）** · 2026-12-18
> 关联：[ADR-0003](../decisions/0003-account-system.md) · [云存档功能设计](backlog/云存档功能设计.md) · [服务端现状分析报告](../research/server-status-review-2026-12-15.md)

本方案把“设备上的用户”拆成三层：

- **云账户 Account**：服务端身份与数据主人。游玩时间、最近游玩与云存档按账户隔离。
- **设备 Device**：一份客户端安装。服务端登记设备、最近访问和会话；设备不是数据主人。
- **本机档案 Profile**：客户端上的快捷登录位，绑定一个云账户并持有独立会话。切换档案不需要重新输密码。

游戏库（ROM、元数据、媒体、BIOS、刮削数据）仍然共享；`member` 只能只读浏览和游玩，`admin` 管理馆藏，`owner` 管理全部账户与设备。账户必须由服务端创建，客户端只负责登录。

## 服务端

### 存储

账户与用户数据放在独立的持久 SQLite 库 `data/RetroGameLib/_server/accounts.db`，不放在可重建的馆藏库 `library.db` 中。

| 表 | 内容 |
| --- | --- |
| `accounts` | 登录名、显示名、头像、密码哈希、角色、状态、最近登录 |
| `devices` | 设备名、平台、客户端版本、设备凭据哈希、首次/最近访问、撤销时间 |
| `sessions` | 账户 + 设备 + 访问/刷新 Token 哈希 + 过期与撤销 |
| `play_sessions` | 客户端 `client_play_id` 幂等键、账户、设备、游戏、起止与有效秒数 |
| `account_game_stats` | 账户 × 游戏的累计秒数、最近游玩、最近设备 |
| `save_records` | 账户 × 游戏的存档索引、版本、哈希、大小、上传设备 |

账户级存档文件放在 `data/RetroGameLib/saves/accounts/<account_id>/<platform>/<work_key>/<release_key>/`。

### 初始化与账户管理

- 首次创建 owner 只能从服务器本机完成：打开 `http://127.0.0.1:8780/account`，或执行：
  ```powershell
  cd apps/server
  python -m server.accounts create-owner --handle owner --password "至少6位密码"
  ```
- 经反向代理（Nginx / Vite 单端口代理 / UU 远程等带有 `X-Forwarded-*` 的请求）访问时，初始化表单会被拒绝，避免代理把远端请求伪装成本机；此时请用 CLI。账户中心的“本机初始化”入口在服务端直接访问，单端口 app 代理也可以打开 `/account` 查看说明与登录管理页。
- Docker / Unraid：
  ```powershell
  docker exec -it retrogamelib-server python -m server.accounts create-owner --handle owner --password "至少6位密码"
  ```
- 之后账户、角色、密码重置、禁用/启用、删除和全部设备由 `/account` 管理页或管理员 API 管理。
- 第一个 owner 创建时，会把旧的全局存档与游玩时间复制到该账户；旧记录留在原处作为回滚备份，不再被账户模式使用。

### 认证与设备

- 密码使用 `scrypt` 加盐哈希；访问 Token 与刷新 Token 都是高熵随机串，数据库只保存哈希。
- 服务端不保存“这台设备当前是谁”。每个客户端档案持有自己的账户会话；请求只由会话确定账户。
- 登录时登记设备并签发设备凭据（`id` + `secret`）。同一设备登录第二个账户时携带设备凭据，所以设备表能显示“客厅 PC 上有 owner / alice / bob”。
- 设备 ID 是随机安装标识，不是硬件指纹；浏览器清除站点数据后会登记为新设备。
- 浏览器使用 HttpOnly + SameSite Cookie（`rgl_access` / `rgl_refresh`）；原生客户端使用 `Authorization: Bearer` 并自行安全存储 Token。
- 切换档案不需要密码；管理台写操作要求 `admin`/`owner` 角色。发现或移除设备会撤销对应会话；离线设备的撤销在下次联网生效。
- 旧 `RETRO_ADMIN_TOKEN` / `RETRO_READ_TOKEN` 继续对馆藏自动化和兼容模式有效；只要服务端存在账户，玩家数据接口就必须使用账户会话，旧管理 Token 不能代替账户认领存档。
- `RETRO_ALLOW_INSECURE_LOCAL=1` 仅用于测试/临时本地开发：在没有任何账户和旧 Token 时允许本机旧模式。正常部署不需要设置。

### 设备、会话与角色 API

```text
GET    /api/v2/auth/status
POST   /api/v2/auth/setup-owner            仅本机、且尚无账户
POST   /api/v2/auth/login
POST   /api/v2/auth/refresh
POST   /api/v2/auth/logout
POST   /api/v2/auth/change-password
GET    /api/v2/auth/me
GET    /api/v2/me
PATCH  /api/v2/me
GET    /api/v2/me/devices
PATCH  /api/v2/me/devices/<device_id>
GET    /api/v2/me/play-stats
POST   /api/v2/me/sessions/<session_id>/revoke
DELETE /api/v2/me/devices/<device_id>
DELETE /api/v2/admin/devices/<device_id>
PATCH  /api/v2/admin/devices/<device_id>
GET    /api/v2/admin/accounts
POST   /api/v2/admin/accounts
PATCH  /api/v2/admin/accounts/<account_id>
POST   /api/v2/admin/accounts/<account_id>/password
POST   /api/v2/admin/accounts/<account_id>/revoke-sessions
DELETE /api/v2/admin/accounts/<account_id>
```

### 游玩时间

- 客户端在游戏开始时调用 `POST /api/v2/plays/start`（`client_play_id` 幂等），运行期间每 60 秒发一次 `POST /api/v2/plays/heartbeat`，退出时调用 `POST /api/v2/plays/finish`。
- 有效秒数由客户端按活跃游戏时间上报；服务端校验并累加，只统计大于等于 5 秒、单次不超过 24 小时的记录。
- 同一个 `client_play_id` 重试不会重复计时；离线记录进入客户端队列，联网后通过 `POST /api/v2/plays/sync` 补传。
- 同账户同游戏跨设备同时运行时创建租约并返回 `409 play_lease_conflict`，默认阻止第二台设备启动。
- 游玩时间不再依赖存档上传；存档接口里的 `play_seconds` 在账户模式下被忽略。
- 只有由 VITRINE 自己启动并结束的游戏能可靠归属账户；外部模拟器直接启动的进程没有账户上下文。

### 账户级存档

- 存档接口改为会话作用域；服务端忽略客户端提交的 `device_id`，上传设备来自会话。跨账户读取/覆盖统一 404/409，不会返回别人的存档。
- 新存档版本写入带 `base_version` 乐观锁；冲突保留双方版本并返回 409。
- 客户端按档案隔离本地浏览器即时存档与本地配置；Web 端退出游戏后同步游玩时间，云存档仍在游戏内手动上传/自动拉取（完整“启动前拉取、退出后自动上传”的桌面/Android 归档钩子留待下一阶段）。
- 作品详情与列表接口会按当前账户叠加 `play_seconds`、`last_played_at`、`has_save` 与 `save_count`，不再向玩家展示全局统计。

## 客户端

- 启动时显示“谁在玩？”档案选择（类似客厅主机），每个档案显示头像、本机称呼、登录名和角色。
- 添加用户即登录服务器端创建的账户；同一设备共享设备凭据，每个档案独立会话。
- 右上角头像打开切换菜单；切换时如果正在游戏内则必须先退出游戏。
- 移除本机档案只撤销该设备上的会话并清本地缓存；云端存档和游玩时间保留。账户删除只在服务器端管理页进行。
- Web 端当前将档案 Token 放在浏览器 `localStorage`（受 XSS 边界影响）；Electron/Android 的系统安全存储桥接是后续增强项。服务端账户管理页使用 HttpOnly Cookie，不把 Token 暴露给 JS。

## 已知限制与后续项

1. 当前用户数据仍以 `work_key` 作为游戏归属键。跨 ScreenScraper 绑定变化、作品合并/拆分时保持稳定 `game_uid` 的持久映射尚未完成。
2. 外部模拟器的启动/退出钩子未全部补齐，本阶段仅 Web 内嵌游玩会按档案自动记录游玩时间；桌面伴侣启动的游戏尚不能自动归属。
3. 完整离线档案配置/存档队列与后台同步只覆盖游玩时间队列；存档离线队列仍以游戏内手动上传为主。
4. 账户数据是应用层隔离，不是端到端加密；服务端文件系统管理员仍能访问底层文件。
5. 角色只有 `owner` / `admin` / `member`，尚未做家长 PIN、档案级锁定与更细粒度权限。
