package com.retrogamelib.vitrine

import android.content.Context
import android.hardware.display.DisplayManager
import android.os.Environment
import android.view.Display
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

enum class HostRole(val wireName: String) {
    PRIMARY("primary"),
    AUXILIARY("auxiliary"),
}

/**
 * 原生核心（Application 级，不依赖 Activity/WebView 实例）。
 *
 * 这里有唯一的一份设置、本地 ROM/模型能力与双屏状态协调器；Activity 只负责窗口和
 * WebView 生命周期。Web 端是薄视图层，通过 VitrineHostBridge 的异步协议访问这里。
 */
class AppContainer(context: Context) {
    val appContext: Context = context.applicationContext
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val settings = HostSettingsRepository(appContext)
    val localLibrary = LocalLibraryRepository(appContext)
    val roms = RomRepository(appContext, localLibrary)
    val dualScreen = DualScreenCoordinator()

    fun secondaryDisplays(): JSONArray {
        val dm = appContext.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
        val result = JSONArray()
        dm.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION)
            .filter { it.displayId != Display.DEFAULT_DISPLAY }
            .forEach { display -> result.put(displayInfo(display)) }
        return result
    }

    fun displayState(): JSONObject {
        val displays = secondaryDisplays()
        return JSONObject().apply {
            put("hasSecondaryDisplay", displays.length() > 0)
            put("displays", displays)
        }
    }

    suspend fun hostSnapshot(role: HostRole): JSONObject {
        // 模型目录属于文件系统能力，不放在 Bridge 的主线程回调里扫描。
        val localModels = withContext(Dispatchers.IO) { localLibrary.localModelPlatforms() }
        val displays = secondaryDisplays()
        return JSONObject().apply {
            put("protocol", PROTOCOL_VERSION)
            put("role", role.wireName)
            put("serverUrl", settings.getServerUrl())
            put("autoStartOnBoot", settings.isAutoStartOnBoot())
            put("homeLauncherEnabled", settings.isHomeLauncherEnabled())
            put("hasStoragePermission", localLibrary.hasAllFilesAccess())
            put("localModelsDir", File(Environment.getExternalStorageDirectory(), "VITRINE/models").absolutePath)
            put("localModelPlatforms", JSONArray(localModels))
            put("hasSecondaryDisplay", displays.length() > 0)
            put("displays", displays)
        }
    }

    private fun displayInfo(display: Display): JSONObject {
        val mode = display.mode
        return JSONObject().apply {
            put("displayId", display.displayId)
            put("name", display.name ?: "Secondary Display")
            put("width", mode?.physicalWidth ?: 0)
            put("height", mode?.physicalHeight ?: 0)
            put("refreshRate", mode?.refreshRate?.toDouble() ?: 60.0)
        }
    }

    companion object {
        const val PROTOCOL_VERSION = 2
    }
}
