# VITRINE Android 双屏原生宿主方案 (`vitrine/apps/android-dualscreen`)

面向 **Retroid Pocket Duo (RP Duo) / AYANEO Flip DS / LG V60 Dual Screen / Android 折叠屏 / 外接副屏** 的**完全独立运行、支持开机自启与默认桌面**的原生双物理屏应用。

## 核心特性

1. **完全不依赖外部电脑/NAS（开箱即独立运行）**：
   - 构建后的 React + Three.js 前端全量内置在 APK `assets/vitrine/` 中，通过虚拟安全域名 `https://appassets.vitrine.local/app/` 零延迟离线加载。
   - 离线状态下，所有前端预设（PS5 3D / NS / PS5 / PS4）、3DS 空间背景、3D 模型偏好自动保存在本机 `localStorage` 中。
   - **本机 ROM 与自定义模型扫描（`LocalRomScanner`）**：自动扫描 `/sdcard/ROMs`、`/sdcard/Roms`、`/sdcard/Games`、`/sdcard/RetroArch/roms` 及 ES-DE / VITRINE 本地封面、截图、Fanart 与说明书 PDF。
2. **支持开机自启动与默认掌机桌面（Launcher）**：
   - **`BootReceiver`（`BOOT_COMPLETED`）**：默认开启开机自启动，重启掌机即可拉起 VITRINE。
   - **`HomeLauncherAlias`（系统主屏幕入口）**：可在右下角 `⚙` 或副屏 `📱 双屏控制` 中一键启用并跳转 Android「主屏幕应用」设置，将 **VITRINE 双屏桌面** 设为默认开机 Launcher（随时可关闭还原，不影响常规使用）。
3. **3DS 仿 3D 空间背景 + VC 主机/掌机展台 + 自定义 `.glb` 插槽**：
   - 保留高清模糊 Fanart 氛围底图的同时，在 WebGL 场景叠加透视网格地平线、多景深漂浮几何粒子与指针/陀螺仪镜头视差。
   - 支持三态切换 **`包装盒 (box)` ↔ `实体卡带 (cart)` ↔ `VC 主机展台 (vc)`**（复古 CRT 电视 / GB·GBA·PSP·DS 掌机外壳，屏幕实时贴合当前游戏实机截图）。
   - 将个人导出或自制的 `<platform>.glb`（例如 `famicom.glb`、`gb.glb`、`gba.glb`）放入本机 `/storage/emulated/0/VITRINE/models/`，切换到 `VC 主机展台` 时会自动加载并绑定屏幕截图与封面贴图。
4. **物理双屏与跨屏实时联动**：
   - 主屏/上屏（`?screen=primary`）：16:9 纯净 3D 空间展陈大幕。
   - 副屏/下屏（`?screen=auxiliary`）：由 `DisplayManager` 监听 `DISPLAY_CATEGORY_PRESENTATION` 自动拉起 `DualScreenPresentation`（触控目录 / 翻页说明书 / 选版与本地模拟器直启 / 双屏与自启动控制台）。
5. **可选远程 NAS / Unraid 同步**：
   - 点击上屏右下角 `⚙` 或副屏「⚙ 宿主与可选 NAS 设置」，选填你的 PC / Unraid VITRINE 服务地址（如 `http://192.168.1.10:8765`）即可同步 NAS 游戏库与元数据；留空则纯离线独立运行。

## 编译与安装

```powershell
# 1. 构建前端并同步内置资源到 Android assets
pnpm --dir vitrine build
powershell -ExecutionPolicy Bypass -File vitrine\apps\android-dualscreen\sync-assets.ps1

# 2. 编译独立离线 APK
$env:JAVA_HOME = "$env:LOCALAPPDATA\Android\Jdk\jdk-17"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
& "$env:LOCALAPPDATA\Android\Gradle\gradle-8.9\bin\gradle.bat" -p vitrine\apps\android-dualscreen assembleDebug

# 3. 安装并启动到 RP Duo
.\vitrine\apps\android-dualscreen\install-rp-duo.ps1
```
