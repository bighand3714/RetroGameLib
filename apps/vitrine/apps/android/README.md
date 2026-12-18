# VITRINE Android（`com.retrogamelib.vitrine`）

面向 16:9 / 4:3 安卓掌机与 RP Duo 类双屏掌机的 VITRINE 原生 WebView 宿主。  
应用名：**VITRINE** · 包名：`com.retrogamelib.vitrine` · minSdk 26 / targetSdk 35

## 当前形态

- React + Vite 前端内置在 APK `assets/vitrine/` 中，由虚拟 HTTPS 源 `https://appassets.vitrine.local/app/` 加载；
- **始终连接 RetroGameLib 服务端并使用服务端账户登录**，首次启动要求填写服务端地址；
- 上屏（主屏）负责完整交互与账户登录；
- RP Duo 等设备的第二块物理屏由 Android `Presentation` 承载 `?screen=auxiliary` 下屏控制台；
- 下屏只在上屏进入账户档案后由 Web 端拉起，并复用上屏的账户会话，不再各自出现登录界面；
- 副屏只发送启动/切换指令，真正的游戏启动由上屏独占执行；
- 保留开机自启、可选默认桌面、本地 ROM 扫描、外部模拟器 Intent 等原生桥；
- 调试构建允许通过 Chrome DevTools 调试 WebView。

## 外部模拟器（RetroArch + standalone）

参考 ES-DE Android 的 `es_find_rules.xml` / `es_systems.xml` 接入：

- **standalone 优先**：NDS → WatermelonDS/melonDS、N3DS → Azahar/Azahar RF、PSP → PPSSPP、
  GC/Wii → Dolphin；按已安装包探测，未安装时回退 RetroArch；
- **RetroArch 兜底**：通过 `RetroActivityFuture` 的 `ROM` / `LIBRETRO` / `CONFIGFILE` extras 启动；
  核心从 `/storage/emulated/0/RetroArch/playlists/**/*.lpl` 的实际使用记录中确认，再按 ES-DE 顺序选核心；
- Android 上 PSX / N64 / NDS / N3DS / PSP / GC / Wii 的服务端版本优先走外部模拟器：
  Web 先请求 `/api/v2/roms/{id}/files` 校验登录并刷新 Token，原生端下载到
  `/sdcard/VITRINE/roms/<platform>/` 后启动；
- 多文件 ROM 由服务端打包为 zip，原生端解压后再把主文件交给模拟器；
- melonDS、Azahar、Dolphin、PPSSPP 均支持 `content://` ROM 传递；其中 PPSSPP/Dolphin
  按 ES-DE 与官方文档使用 **SAF**：首次使用会打开系统文件夹选择器，请选择 `VITRINE` 文件夹，
  授权后重新点击启动；
- 需要授予 VITRINE「所有文件访问权限」（MANAGE_EXTERNAL_STORAGE），PPSSPP/Dolphin 还需要一次
  `ACTION_OPEN_DOCUMENT_TREE` 授权（持久复用）；
- 每次启动只允许一个下载/启动任务，避免重复下载和重复拉起。

已实测：

- SFC「魂斗罗精神」：RetroArch + `bsnes_libretro_android.so`（本地）
- N64：RetroArch + `mupen64plus_next_gles3_libretro_android.so`（本地/服务端）
- NDS「幽灵诡计」：WatermelonDS（ContentProvider URI，第二屏由 GamePanelActivity 接管）
- N3DS「超级马力欧 3D 乐园」：Azahar RF（ContentProvider URI）
- PSP「真女神转生 恶魔召唤师」：PPSSPP（SAF tree/document URI）
- GC「动物森友会+」：Dolphin（SAF 目录授权 + `AutoStartFile`）

参考：PPSSPP [Front end integration on Android](https://www.ppsspp.org/docs/reference/front-end-integration/)、
[WatermelonDS 第三方前端接入](https://github.com/SapphireRhodonite/WatermelonDS#integration-with-third-party-frontends)。

### 已知限制

- PS2 / Switch / Saturn / Dreamcast / 3DO 等 standalone 尚未接入，目前仍回退 RetroArch 核心或提示未实现；
- 已接入的 standalone 仅支持启动 VITRINE 下载目录（`/sdcard/VITRINE/roms`）中的 PPSSPP/Dolphin ROM；
  本地任意目录的 PSP/GC/Wii ROM 需要后续支持多个 SAF 目录；
- 暂未提供“每个平台选择哪个模拟器”的界面，当前规则是 standalone 已安装则优先，否则 RetroArch；
- RetroArch 核心安装判断依赖 playlist 记录；如果安装了核心但从未运行过，可能暂时检测不到；
- PPSSPP 的存档/即时存档目录由 PPSSPP 自己管理；如果它尚未配置存储位置，游戏可以启动，
  但 PPSSPP 日志里可能出现 `/PSP` 目录只读或写入失败，需要在 PPSSPP 内完成存储设置；
- 外部模拟器的游玩时长回传、退出检测与云存档联动尚未接入；
- 多文件 ROM 解压目录当前没有过期清理。

## 构建

前置条件：

- JDK 17
- Android SDK：`platforms;android-35`、`build-tools;35.0.0`、`platform-tools`

```powershell
.\apps\vitrine\apps\android\build-android.ps1
```

脚本会依次构建 Web 前端、同步 `assets/vitrine`、调用 Gradle Wrapper 编译 Debug APK。  
也可以用 `-SkipWeb` 只重新同步已有 dist 并编译 Android。需要手动设置时：

```powershell
$env:JAVA_HOME = "C:\Users\<user>\AppData\Local\Android\Jdk\jdk-17"
$env:ANDROID_HOME = "C:\Users\<user>\AppData\Local\Android\Sdk"
.\apps\vitrine\apps\android\gradlew.bat -p apps\vitrine\apps\android assembleDebug
```

产物：`apps/vitrine/apps/android/build/outputs/apk/debug/vitrine-android-debug.apk`

## 安装

```powershell
.\apps\vitrine\apps\android\install-android.ps1 -DeviceSerial "192.168.31.16:46791" -ServerUrl "http://192.168.31.200:8780"
```

也可以直接安装后首次启动时在原生弹窗中填写服务端地址。

## 插件桥

- 前端通过 `window.VitrineAndroidBridge` 与原生通信；
- 服务端地址由原生设置管理，Web 设置页中的服务端地址在 Android 宿主下为只读；
- 物理双屏相关约定：`?screen=auxiliary`、`postToPeerScreen`、`openAuxiliaryPresentation`、`closeAuxiliaryPresentation`。
