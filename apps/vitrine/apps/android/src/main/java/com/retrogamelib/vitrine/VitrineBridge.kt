package com.retrogamelib.vitrine

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.display.DisplayManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Display
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Exposed to both Primary and Auxiliary WebViews as `window.VitrineAndroidBridge`.
 * Works completely standalone offline (local ROM scanning, .glb models, boot auto-start,
 * optional Home Launcher mode) and supports optional remote VITRINE/NAS server syncing.
 */
class VitrineBridge(
    private val context: Context,
    private val screenRole: String,
    private val hostController: DualScreenHostController
) {
    private val mainHandler = Handler(Looper.getMainLooper())

    interface DualScreenHostController {
        fun openAuxiliaryOnSecondaryDisplay(url: String): Boolean
        fun closeAuxiliaryPresentation(): Boolean
        fun forwardPeerMessage(fromRole: String, jsonPayload: String)
        fun openServerSettings()
        fun getCurrentServerUrl(): String
        fun setRemoteServerUrl(url: String)
    }

    @JavascriptInterface
    fun isDualScreenSupported(): Boolean {
        return getPresentationDisplays().isNotEmpty()
    }

    @JavascriptInterface
    fun getSecondaryDisplays(): String {
        val arr = JSONArray()
        for (display in getPresentationDisplays()) {
            val mode = display.mode
            val obj = JSONObject().apply {
                put("displayId", display.displayId)
                put("name", display.name ?: "Secondary Display")
                put("width", mode?.physicalWidth ?: 0)
                put("height", mode?.physicalHeight ?: 0)
                put("refreshRate", mode?.refreshRate?.toDouble() ?: 60.0)
                put("role", screenRole)
            }
            arr.put(obj)
        }
        return arr.toString()
    }

    @JavascriptInterface
    fun openAuxiliaryPresentation(url: String): Boolean {
        var started = false
        val latch = java.util.concurrent.CountDownLatch(1)
        mainHandler.post {
            started = hostController.openAuxiliaryOnSecondaryDisplay(url)
            latch.countDown()
        }
        try {
            latch.await(1500, java.util.concurrent.TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
        }
        return started
    }

    @JavascriptInterface
    fun closeAuxiliaryPresentation(): Boolean {
        var closed = false
        val latch = java.util.concurrent.CountDownLatch(1)
        mainHandler.post {
            closed = hostController.closeAuxiliaryPresentation()
            latch.countDown()
        }
        try {
            latch.await(1500, java.util.concurrent.TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
        }
        return closed
    }

    @JavascriptInterface
    fun postToPeerScreen(jsonPayload: String) {
        mainHandler.post {
            hostController.forwardPeerMessage(screenRole, jsonPayload)
        }
    }

    @JavascriptInterface
    fun scanLocalGames(): String {
        return LocalRomScanner.scan()
    }

    @JavascriptInterface
    fun hasLocalModel(platformId: String): Boolean {
        if (platformId.isBlank()) return false
        val modelsDir = File(Environment.getExternalStorageDirectory(), "VITRINE/models")
        return File(modelsDir, "$platformId.glb").isFile
    }

    @JavascriptInterface
    fun hasStoragePermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            context.checkSelfPermission(android.Manifest.permission.READ_EXTERNAL_STORAGE) ==
                PackageManager.PERMISSION_GRANTED
        }
    }

    @JavascriptInterface
    fun requestStoragePermission(): Boolean {
        if (hasStoragePermission()) return true
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
                    data = Uri.parse("package:${context.packageName}")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(intent)
                true
            } else {
                false
            }
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun getServerUrl(): String {
        return hostController.getCurrentServerUrl()
    }

    @JavascriptInterface
    fun setRemoteServerUrl(url: String) {
        mainHandler.post {
            hostController.setRemoteServerUrl(url)
        }
    }

    @JavascriptInterface
    fun openServerSettings() {
        mainHandler.post {
            hostController.openServerSettings()
        }
    }

    @JavascriptInterface
    fun getHostConfig(): String {
        val prefs = context.getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE)
        val remoteUrl = hostController.getCurrentServerUrl()
        val autoStart = prefs.getBoolean(MainActivity.PREF_AUTO_START, true)
        val homeEnabled = isHomeLauncherEnabled()
        val modelsDir = File(Environment.getExternalStorageDirectory(), "VITRINE/models").absolutePath
        return JSONObject().apply {
            put("standaloneMode", remoteUrl.isBlank())
            put("remoteServerUrl", remoteUrl)
            put("autoStartOnBoot", autoStart)
            put("homeLauncherEnabled", homeEnabled)
            put("hasStoragePermission", hasStoragePermission())
            put("localModelsDir", modelsDir)
        }.toString()
    }

    @JavascriptInterface
    fun setAutoStartOnBoot(enabled: Boolean): Boolean {
        context.getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(MainActivity.PREF_AUTO_START, enabled)
            .apply()
        return enabled
    }

    @JavascriptInterface
    fun setHomeLauncherEnabled(enabled: Boolean): Boolean {
        val comp = ComponentName(context, "${context.packageName}.HomeLauncherAlias")
        val state = if (enabled) {
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED
        } else {
            PackageManager.COMPONENT_ENABLED_STATE_DISABLED
        }
        context.packageManager.setComponentEnabledSetting(comp, state, PackageManager.DONT_KILL_APP)
        return enabled
    }

    @JavascriptInterface
    fun openSystemHomeSettings() {
        try {
            val intent = Intent(Settings.ACTION_HOME_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
        } catch (_: Exception) {
        }
    }

    @JavascriptInterface
    fun launchExternalEmulator(packageName: String, romPath: String): Boolean {
        return try {
            if (romPath.isBlank() && packageName.isNotBlank()) {
                val appIntent = context.packageManager.getLaunchIntentForPackage(packageName)
                if (appIntent != null) {
                    appIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    context.startActivity(appIntent)
                    return true
                }
            }
            val fileUri = if (romPath.startsWith("content://") || romPath.startsWith("file://")) {
                Uri.parse(romPath)
            } else {
                Uri.fromFile(File(romPath))
            }
            val intent = if (packageName.isNotBlank()) {
                Intent(Intent.ACTION_VIEW).apply {
                    setPackage(packageName)
                    setDataAndType(fileUri, "*/*")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
            } else {
                Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(fileUri, "*/*")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
            }
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    /**
     * 按 ES-DE Android 方式启动已安装的 RetroArch 核心。
     * 返回 JSON：{ ok, message, error? }，便于 Web 端区分没有核心/没有模拟器/没有存储权限。
     */
    @JavascriptInterface
    fun launchExternalRom(platformId: String, romPath: String): String {
        if (!hasStoragePermission()) {
            return JSONObject().apply {
                put("ok", false)
                put("error", "storage_permission_required")
                put("message", "需要授予 VITRINE “所有文件访问权限”才能启动外部模拟器")
            }.toString()
        }
        val resolved = EmulatorLauncher.resolvePlan(context, platformId)
        val plan = when (resolved) {
            is EmulatorLauncher.PlanResult.Ready -> resolved.plan
            is EmulatorLauncher.PlanResult.Failure -> {
                return JSONObject().apply {
                    put("ok", false)
                    put("error", resolved.code)
                    put("message", resolved.message)
                }.toString()
            }
        }
        var result = EmulatorLauncher.StartResult(false, "launch_failed", "无法启动模拟器")
        val latch = java.util.concurrent.CountDownLatch(1)
        mainHandler.post {
            result = EmulatorLauncher.startPlan(context, plan, romPath)
            latch.countDown()
        }
        try {
            latch.await(2500, java.util.concurrent.TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
        }
        return result.toJson()
    }

    /**
     * 下载服务端 ROM 并交给外部模拟器。立即返回 started/错误 JSON；
     * 下载和启动结果通过原生 Toast 告知，避免阻塞 WebView 桥线程。
     */
    @JavascriptInterface
    fun downloadAndLaunchRom(
        platformId: String,
        releaseId: String,
        fileName: String,
        title: String,
        accessToken: String
    ): String {
        return ExternalRomDownloader.start(
            context,
            platformId,
            releaseId,
            fileName,
            title,
            accessToken
        )
    }

    @JavascriptInterface
    fun hasRomFolderAccess(): Boolean {
        return SafRomAccess.hasTreeCoveringRomsRoot(context)
    }

    /**
     * 打开 Android 系统文件夹选择器，让用户授权 VITRINE 下载目录。
     * PPSSPP / Dolphin 只需要这一次授权，之后会持久复用 SAF tree。
     */
    @JavascriptInterface
    fun requestRomFolderAccess(): Boolean {
        val activity = context as? Activity ?: return false
        if (!hasStoragePermission()) return false
        mainHandler.post {
            try {
                activity.startActivityForResult(
                    SafRomAccess.newPickerIntent(),
                    SafRomAccess.REQUEST_CODE_OPEN_TREE
                )
            } catch (_: Exception) {
                // Android 版本不支持或没有 DocumentsUI 时由 Web 端提示；不要影响原生宿主
            }
        }
        return true
    }

    private fun isHomeLauncherEnabled(): Boolean {
        val comp = ComponentName(context, "${context.packageName}.HomeLauncherAlias")
        val state = context.packageManager.getComponentEnabledSetting(comp)
        return state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED
    }

    private fun getPresentationDisplays(): List<Display> {
        val dm = context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
        return dm.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION)
            .filter { it.displayId != Display.DEFAULT_DISPLAY }
    }

    companion object {
        const val JS_BRIDGE_NAME = "VitrineAndroidBridge"

        fun dispatchPeerEvent(targetWebView: WebView?, jsonPayload: String) {
            if (targetWebView == null) return
            val quoted = JSONObject.quote(jsonPayload)
            val script =
                "try{if(window.__VITRINE_ON_PEER_EVENT__){window.__VITRINE_ON_PEER_EVENT__(JSON.parse($quoted));}}catch(e){console.error(e);}"
            targetWebView.post {
                targetWebView.evaluateJavascript(script, null)
            }
        }
    }
}
