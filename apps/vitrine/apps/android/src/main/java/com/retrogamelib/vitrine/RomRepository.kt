package com.retrogamelib.vitrine

import android.content.Context
import android.content.Intent
import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File

/**
 * ROM 的外部模拟器启动能力。
 *
 * 真正的 Activity 启动必须回到主线程；这里用 suspend + Main.immediate 表达这个约束，
 * Bridge 层无需再 CountDownLatch 等主线程。
 */
class RomRepository(
    context: Context,
    private val localLibrary: LocalLibraryRepository
) {
    private val appContext = context.applicationContext

    suspend fun launchExternalEmulator(packageName: String, romPath: String): Boolean {
        return withContext(Dispatchers.Main.immediate) {
            try {
                if (romPath.isBlank() && packageName.isNotBlank()) {
                    val appIntent = appContext.packageManager.getLaunchIntentForPackage(packageName)
                    if (appIntent != null) {
                        appIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        appContext.startActivity(appIntent)
                        return@withContext true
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
                appContext.startActivity(intent)
                true
            } catch (_: Exception) {
                false
            }
        }
    }

    /**
     * 按 ES-DE Android 方式启动已安装的 RetroArch 核心 / standalone。
     * 返回 JSON：{ ok, message, error? }，便于 Web 端区分具体失败原因。
     */
    suspend fun launchExternalRom(platformId: String, romPath: String): String {
        if (!localLibrary.hasAllFilesAccess()) {
            return JSONObject().apply {
                put("ok", false)
                put("error", "storage_permission_required")
                put("message", "需要授予 VITRINE “所有文件访问权限”才能启动外部模拟器")
            }.toString()
        }
        val plan = when (val resolved = EmulatorLauncher.resolvePlan(appContext, platformId)) {
            is EmulatorLauncher.PlanResult.Ready -> resolved.plan
            is EmulatorLauncher.PlanResult.Failure -> {
                return JSONObject().apply {
                    put("ok", false)
                    put("error", resolved.code)
                    put("message", resolved.message)
                }.toString()
            }
        }
        return withContext(Dispatchers.Main.immediate) {
            EmulatorLauncher.startPlan(appContext, plan, romPath).toJson()
        }
    }

    /**
     * 下载服务端 ROM 并交给外部模拟器。启动请求立即返回；下载线程的进度/结果
     * 继续由 ExternalRomDownloader 通过系统 Toast 告知。
     */
    suspend fun downloadAndLaunchRom(
        platformId: String,
        releaseId: String,
        fileName: String,
        title: String,
        accessToken: String
    ): String {
        return ExternalRomDownloader.start(
            appContext,
            platformId,
            releaseId,
            fileName,
            title,
            accessToken
        )
    }

    fun hasRomFolderAccess(): Boolean = SafRomAccess.hasTreeCoveringRomsRoot(appContext)
}
