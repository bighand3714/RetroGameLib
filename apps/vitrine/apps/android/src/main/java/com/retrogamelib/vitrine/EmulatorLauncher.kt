package com.retrogamelib.vitrine

import android.content.ClipData
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Environment
import org.json.JSONObject
import java.io.File

/**
 * ES-DE Android 风格的外部模拟器启动器。
 *
 * 当前优先级：平台专属 standalone（WatermelonDS / Azahar / PPSSPP / Dolphin）
 * → RetroArch 核心（通过 playlist 记录确认已安装核心）。
 * standalone 使用插件式 ReadOnly ROM ContentProvider 传递 content:// URI，
 * 与 ES-DE Android 的 Intent 参数保持一致；RetroArch 仍按 ES-DE 使用 ROM/LIBRETRO/CONFIGFILE extras。
 */
object EmulatorLauncher {
    data class RetroArchInstall(val packageName: String, val activityName: String)

    data class RetroArchSpec(val install: RetroArchInstall, val coreFile: String)

    data class StandaloneSpec(
        val emulatorLabel: String,
        val packageName: String,
        val activityName: String,
        val action: String,
        val category: String? = null,
        val dataUri: Boolean = true,
        val intentType: String? = null,
        val extraUriKey: String? = null,
        val fixedExtras: Map<String, String> = emptyMap(),
        val requiresSafTree: Boolean = false,
        val clearTask: Boolean = false,
        val clearTop: Boolean = false
    )

    data class Plan(
        val platformId: String,
        val emulatorLabel: String,
        val retroArch: RetroArchSpec? = null,
        val standalone: StandaloneSpec? = null,
        val coreLabel: String? = null
    ) {
        fun displayLabel(): String =
            if (coreLabel.isNullOrBlank()) emulatorLabel else "$emulatorLabel ($coreLabel)"
    }

    sealed class PlanResult {
        data class Ready(val plan: Plan) : PlanResult()
        data class Failure(val code: String, val message: String) : PlanResult()
    }

    data class StartResult(
        val ok: Boolean,
        val code: String = "",
        val message: String = ""
    ) {
        fun toJson(): String = JSONObject().apply {
            put("ok", ok)
            if (code.isNotBlank()) put("error", code)
            if (message.isNotBlank()) put("message", message)
        }.toString()
    }

    private val RETROARCH_INSTALLS = listOf(
        RetroArchInstall("com.retroarch.aarch64", "com.retroarch.browser.retroactivity.RetroActivityFuture"),
        RetroArchInstall("com.retroarch.ra32", "com.retroarch.browser.retroactivity.RetroActivityFuture"),
        RetroArchInstall("com.retroarch", "com.retroarch.browser.retroactivity.RetroActivityFuture")
    )

    private val DOLPHIN_CANDIDATES = listOf(
        StandaloneSpec(
            emulatorLabel = "Dolphin",
            packageName = "org.dolphinemu.dolphinemu",
            activityName = "org.dolphinemu.dolphinemu.ui.main.TvMainActivity",
            action = Intent.ACTION_MAIN,
            category = Intent.CATEGORY_LEANBACK_LAUNCHER,
            dataUri = false,
            extraUriKey = "AutoStartFile",
            requiresSafTree = true
        )
    )

    /**
     * ES-DE Android 的 standalone 入口。仅当一个候选包实际安装时才使用。
     * Azahar / WatermelonDS 的定制包与官方包并存，所以按顺序探测。
     */
    private val STANDALONE_CANDIDATES: Map<String, List<StandaloneSpec>> = mapOf(
        "nds" to listOf(
            StandaloneSpec(
                "WatermelonDS", "me.magnum.melondualds",
                "me.magnum.melonds.ui.emulator.EmulatorActivity",
                "me.magnum.melondualds.LAUNCH_ROM",
                extraUriKey = "uri"
            ),
            StandaloneSpec(
                "WatermelonDS (Play)", "me.magnum.melondualds.playstore",
                "me.magnum.melonds.ui.emulator.EmulatorActivity",
                "me.magnum.melondualds.playstore.LAUNCH_ROM",
                extraUriKey = "uri"
            ),
            StandaloneSpec(
                "WatermelonDS Nightly", "me.magnum.melondualds.nightly",
                "me.magnum.melonds.ui.emulator.EmulatorActivity",
                "me.magnum.melondualds.nightly.LAUNCH_ROM",
                extraUriKey = "uri"
            ),
            StandaloneSpec(
                "melonDS", "me.magnum.melonds",
                "me.magnum.melonds.ui.emulator.EmulatorActivity",
                "me.magnum.melonds.LAUNCH_ROM",
                extraUriKey = "uri"
            ),
            StandaloneSpec(
                "melonDS Nightly", "me.magnum.melonds.nightly",
                "me.magnum.melonds.ui.emulator.EmulatorActivity",
                "me.magnum.melonds.nightly.LAUNCH_ROM",
                extraUriKey = "uri"
            )
        ),
        "n3ds" to listOf(
            StandaloneSpec(
                "Azahar", "org.azahar_emu.azahar",
                "org.citra.citra_emu.activities.EmulationActivity",
                Intent.ACTION_VIEW,
                category = Intent.CATEGORY_DEFAULT,
                clearTask = true,
                clearTop = true
            ),
            StandaloneSpec(
                "Azahar RF", "io.github.rfandango.azahar",
                "org.citra.citra_emu.activities.EmulationActivity",
                Intent.ACTION_VIEW,
                category = Intent.CATEGORY_DEFAULT,
                clearTask = true,
                clearTop = true
            ),
            StandaloneSpec(
                "Azahar (Lime3DS id)", "io.github.lime3ds.android",
                "org.citra.citra_emu.activities.EmulationActivity",
                Intent.ACTION_VIEW,
                category = Intent.CATEGORY_DEFAULT,
                clearTask = true,
                clearTop = true
            ),
            StandaloneSpec(
                "AzaharPlus", "io.github.azaharplus.android",
                "org.citra.citra_emu.activities.EmulationActivity",
                Intent.ACTION_VIEW,
                category = Intent.CATEGORY_DEFAULT,
                clearTask = true,
                clearTop = true
            )
        ),
        "psp" to listOf(
            StandaloneSpec(
                "PPSSPP", "org.ppsspp.ppsspp",
                "org.ppsspp.ppsspp.PpssppActivity",
                Intent.ACTION_VIEW,
                category = Intent.CATEGORY_DEFAULT,
                intentType = "application/octet-stream",
                fixedExtras = mapOf("org.ppsspp.ppsspp.Args" to "--pause-menu-exit"),
                requiresSafTree = true,
                clearTask = true,
                clearTop = true
            ),
            StandaloneSpec(
                "PPSSPP Gold", "org.ppsspp.ppssppgold",
                "org.ppsspp.ppsspp.PpssppActivity",
                Intent.ACTION_VIEW,
                category = Intent.CATEGORY_DEFAULT,
                intentType = "application/octet-stream",
                fixedExtras = mapOf("org.ppsspp.ppsspp.Args" to "--pause-menu-exit"),
                requiresSafTree = true,
                clearTask = true,
                clearTop = true
            )
        ),
        "gc" to DOLPHIN_CANDIDATES,
        "wii" to DOLPHIN_CANDIDATES
    )

    /**
     * 按 ES-DE Android 的推荐顺序列出候选核心。真正启动前会用 RetroArch 的
     * playlist/core_history 交叉验证，避免把未安装的核心传给 RetroArch 造成黑屏。
     */
    private val RETROARCH_CORES: Map<String, List<String>> = mapOf(
        "famicom" to listOf(
            "mesen_libretro_android.so", "fceumm_libretro_android.so", "nestopia_libretro_android.so",
            "quicknes_libretro_android.so"
        ),
        "sfc" to listOf(
            "snes9x_libretro_android.so", "bsnes_libretro_android.so", "snes9x2010_libretro_android.so",
            "mednafen_supafaust_libretro_android.so", "mesen-s_libretro_android.so"
        ),
        "gb" to listOf("gambatte_libretro_android.so", "sameboy_libretro_android.so", "mgba_libretro_android.so"),
        "gbc" to listOf("gambatte_libretro_android.so", "sameboy_libretro_android.so", "mgba_libretro_android.so"),
        "gba" to listOf("mgba_libretro_android.so", "gpsp_libretro_android.so", "vba_next_libretro_android.so"),
        "n64" to listOf(
            "mupen64plus_next_gles3_libretro_android.so", "mupen64plus_next_libretro_android.so",
            "parallel_n64_libretro_android.so"
        ),
        "psx" to listOf(
            "pcsx_rearmed_libretro_android.so", "mednafen_psx_hw_libretro_android.so",
            "mednafen_psx_libretro_android.so", "swanstation_libretro_android.so"
        ),
        "megadrive" to listOf(
            "genesis_plus_gx_libretro_android.so", "picodrive_libretro_android.so",
            "blastem_libretro_android.so", "clownmdemu_libretro_android.so"
        ),
        "mastersystem" to listOf(
            "genesis_plus_gx_libretro_android.so", "smsplus_libretro_android.so",
            "gearsystem_libretro_android.so", "picodrive_libretro_android.so"
        ),
        "gamegear" to listOf(
            "genesis_plus_gx_libretro_android.so", "gearsystem_libretro_android.so",
            "smsplus_libretro_android.so"
        ),
        "sega32x" to listOf("picodrive_libretro_android.so"),
        "segacd" to listOf("genesis_plus_gx_libretro_android.so", "picodrive_libretro_android.so"),
        "pcengine" to listOf(
            "mednafen_pce_libretro_android.so", "mednafen_pce_fast_libretro_android.so",
            "mednafen_supergrafx_libretro_android.so"
        ),
        "pcenginecd" to listOf(
            "mednafen_pce_libretro_android.so", "mednafen_pce_fast_libretro_android.so"
        ),
        "atari2600" to listOf(
            "stella_libretro_android.so", "stella2014_libretro_android.so", "stella2023_libretro_android.so"
        ),
        "wonderswan" to listOf("mednafen_wswan_libretro_android.so"),
        "wonderswancolor" to listOf("mednafen_wswan_libretro_android.so"),
        "ngp" to listOf("mednafen_ngp_libretro_android.so", "race_libretro_android.so"),
        "ngpc" to listOf("mednafen_ngp_libretro_android.so", "race_libretro_android.so"),
        "virtualboy" to listOf("mednafen_vb_libretro_android.so"),
        "arcade" to listOf(
            "mamearcade_libretro_android.so", "fbneo_libretro_android.so", "fbalpha2012_libretro_android.so"
        ),
        "cps1" to listOf("fbneo_libretro_android.so", "fbalpha2012_cps1_libretro_android.so"),
        "cps2" to listOf("fbneo_libretro_android.so", "fbalpha2012_cps2_libretro_android.so"),
        "cps3" to listOf("fbneo_libretro_android.so", "fbalpha2012_cps3_libretro_android.so"),
        "neogeo" to listOf("fbneo_libretro_android.so", "fbalpha2012_neogeo_libretro_android.so"),
        "fbneo" to listOf("fbneo_libretro_android.so"),
        "saturn" to listOf(
            "mednafen_saturn_libretro_android.so", "yabasanshiro_libretro_android.so",
            "yabause_libretro_android.so"
        ),
        "dreamcast" to listOf("flycast_libretro_android.so"),
        "naomi" to listOf("flycast_libretro_android.so"),
        "n3ds" to listOf(
            "azahar_libretro.so", "citra_libretro_android.so", "citra2018_libretro_android.so",
            "citra_canary_libretro_android.so"
        ),
        "nds" to listOf(
            "melondsds_libretro_android.so", "melonds_libretro_android.so",
            "desmume_libretro_android.so", "desmume2015_libretro_android.so"
        ),
        "psp" to listOf("ppsspp_libretro_android.so"),
        "gc" to listOf("dolphin_libretro_android.so"),
        "wii" to listOf("dolphin_libretro_android.so"),
        "ps2" to listOf("pcsx2_libretro_android.so", "pcee2_libretro_android.so"),
        "3do" to listOf("opera_libretro_android.so"),
        "snesmsu1" to listOf("snes9x_libretro_android.so", "bsnes_libretro_android.so")
    )

    fun resolvePlan(context: Context, platformId: String): PlanResult {
        val standaloneCandidates = STANDALONE_CANDIDATES[platformId].orEmpty()
        val installedStandalone = standaloneCandidates.firstOrNull {
            isPackageInstalled(context, it.packageName)
        }
        if (installedStandalone != null) {
            return PlanResult.Ready(
                Plan(
                    platformId = platformId,
                    emulatorLabel = installedStandalone.emulatorLabel,
                    standalone = installedStandalone
                )
            )
        }

        val retroArchCandidates = RETROARCH_CORES[platformId]
        val retroArchInstall = findRetroArch(context)
        if (retroArchCandidates != null && retroArchInstall != null) {
            val installedCores = installedCores()
            val core = retroArchCandidates.firstOrNull { installedCores.contains(it) }
            if (core != null) {
                return PlanResult.Ready(
                    Plan(
                        platformId = platformId,
                        emulatorLabel = "RetroArch",
                        retroArch = RetroArchSpec(retroArchInstall, core),
                        coreLabel = core.substringBefore("_libretro")
                    )
                )
            }
            return PlanResult.Failure(
                "core_not_found",
                "未在 RetroArch 中检测到该平台核心。请先在 RetroArch 中安装核心，并至少用它运行过一款游戏。"
            )
        }
        return if (standaloneCandidates.isNotEmpty()) {
            val names = standaloneCandidates.map { it.emulatorLabel }.distinct().joinToString(" / ")
            PlanResult.Failure(
                "emulator_not_installed",
                "未检测到可用模拟器。请安装 $names 或 RetroArch（64 位版本）。"
            )
        } else if (retroArchCandidates != null) {
            PlanResult.Failure(
                "emulator_not_installed",
                "未检测到 RetroArch，请先安装 RetroArch（64 位版本）"
            )
        } else {
            PlanResult.Failure("unsupported_platform", "VITRINE 暂未配置该平台的外部模拟器")
        }
    }

    fun startPlan(context: Context, plan: Plan, romPath: String): StartResult {
        val file = File(romPath)
        if (!file.isFile) {
            return StartResult(false, "file_not_found", "找不到 ROM 文件：$romPath")
        }
        return when {
            plan.retroArch != null -> startRetroArch(context, plan.retroArch, romPath)
            plan.standalone != null -> startStandalone(context, plan.standalone, file)
            else -> StartResult(false, "invalid_plan", "外部模拟器启动参数无效")
        }
    }

    private fun startRetroArch(context: Context, spec: RetroArchSpec, romPath: String): StartResult {
        return try {
            val intent = Intent(Intent.ACTION_MAIN).apply {
                component = ComponentName(spec.install.packageName, spec.install.activityName)
                putExtra("ROM", romPath)
                putExtra("LIBRETRO", "/data/user/0/${spec.install.packageName}/cores/${spec.coreFile}")
                putExtra(
                    "CONFIGFILE",
                    "/storage/emulated/0/Android/data/${spec.install.packageName}/files/retroarch.cfg"
                )
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
            context.startActivity(intent)
            StartResult(true, message = "已启动 RetroArch (${spec.coreFile.substringBefore("_libretro")})")
        } catch (e: Exception) {
            StartResult(false, "launch_failed", "无法启动 RetroArch：${e.message ?: e.javaClass.simpleName}")
        }
    }

    private fun startStandalone(context: Context, spec: StandaloneSpec, file: File): StartResult {
        return try {
            val uri = if (spec.requiresSafTree) {
                val romsRoot = SafRomAccess.romsRoot().canonicalPath
                val target = file.canonicalPath
                if (!target.startsWith(romsRoot + File.separator)) {
                    return StartResult(
                        false,
                        "file_outside_saf_tree",
                        "${spec.emulatorLabel} 当前仅支持启动 VITRINE 下载目录中的 ROM"
                    )
                }
                SafRomAccess.buildDocumentUri(context, file)
                    ?: return StartResult(
                        false,
                        "folder_permission_required",
                        "请先授权 VITRINE 下载文件夹访问权限"
                    )
            } else {
                RomContentProvider.uriFor(context, file)
            }
            val intent = Intent(spec.action).apply {
                component = ComponentName(spec.packageName, spec.activityName)
                if (spec.category != null) addCategory(spec.category)
                if (spec.dataUri) {
                    if (spec.intentType != null) setDataAndType(uri, spec.intentType) else setData(uri)
                }
                if (spec.extraUriKey != null) putExtra(spec.extraUriKey, uri.toString())
                for ((key, value) in spec.fixedExtras) putExtra(key, value)
                clipData = ClipData.newRawUri("ROM", uri)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                if (spec.requiresSafTree) addFlags(Intent.FLAG_GRANT_PREFIX_URI_PERMISSION)
                if (spec.clearTask) addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK)
                if (spec.clearTop) addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
            // 通过 extra 传递的 URI 不会被 Intent 自动授予读取权限，显式授予最稳妥。
            context.grantUriPermission(spec.packageName, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (spec.requiresSafTree) {
                SafRomAccess.savedTreeUri(context)?.let {
                    runCatching {
                        context.grantUriPermission(spec.packageName, it, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                }
            }
            context.startActivity(intent)
            StartResult(true, message = "已启动 ${spec.emulatorLabel}")
        } catch (e: Exception) {
            StartResult(false, "launch_failed", "无法启动外部模拟器：${e.message ?: e.javaClass.simpleName}")
        }
    }

    private fun isPackageInstalled(context: Context, packageName: String): Boolean {
        return try {
            context.packageManager.getPackageInfo(packageName, 0)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun findRetroArch(context: Context): RetroArchInstall? {
        for (install in RETROARCH_INSTALLS) {
            if (isPackageInstalled(context, install.packageName)) return install
        }
        return null
    }

    /**
     * 通过 RetroArch 的 playlist 文件推断已下载的核心文件。
     * 这是无 root 条件下能可靠判断 RetroArch 核心是否存在的最直接方式：
     * 只要某个核心被 RetroArch 用来打开过游戏，它的 core_path 就会出现在 .lpl 中。
     */
    private fun installedCores(): Set<String> {
        val found = HashSet<String>()
        val root = File(Environment.getExternalStorageDirectory(), "RetroArch/playlists")
        if (!root.isDirectory) return found
        try {
            root.walkTopDown()
                .maxDepth(4)
                .filter { it.isFile && it.extension.equals("lpl", ignoreCase = true) }
                .take(150)
                .forEach { file ->
                    try {
                        val obj = JSONObject(file.readText(Charsets.UTF_8))
                        val items = obj.optJSONArray("items") ?: return@forEach
                        for (i in 0 until items.length()) {
                            val item = items.optJSONObject(i) ?: continue
                            val corePath = item.optString("core_path")
                            if (corePath.isNotBlank() && corePath != "DETECT") {
                                found.add(corePath.substringAfterLast('/'))
                            }
                        }
                    } catch (_: Exception) {
                        // 忽略损坏的 playlist，继续扫描其它文件
                    }
                }
        } catch (_: Exception) {
            // ignore
        }
        return found
    }
}
