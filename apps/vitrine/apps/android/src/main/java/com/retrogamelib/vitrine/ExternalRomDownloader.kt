package com.retrogamelib.vitrine

import android.content.Context
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.widget.Toast
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.ZipInputStream

/**
 * 服务端 ROM 下载 + 外部模拟器启动。
 *
 * 流程：/roms/{id}/files 获取文件列表 → 需要时下载服务端打包的 zip 并解压 →
 * 单文件或主文件落地到 /sdcard/VITRINE/roms/<platform>/ → 调用 EmulatorLauncher。
 * 下载线程使用用户在 WebView 账户中已有的 access token，不会持久化到本机文件。
 */
object ExternalRomDownloader {
    private val executor = Executors.newSingleThreadExecutor()
    private val busy = AtomicBoolean(false)
    private val mainHandler = Handler(Looper.getMainLooper())

    fun start(
        context: Context,
        platformId: String,
        releaseId: String,
        fileName: String,
        title: String,
        accessToken: String
    ): String {
        val appContext = context.applicationContext
        val serverUrl = appContext.getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE)
            .getString(MainActivity.PREF_REMOTE_URL, "")
            ?.trim()
            ?.trimEnd('/')
            .orEmpty()
        if (serverUrl.isBlank()) {
            return failure("server_not_configured", "尚未配置服务端地址，请先打开 VITRINE 设置")
        }
        if (!hasStoragePermission(appContext)) {
            return failure("storage_permission_required", "需要授予 VITRINE “所有文件访问权限”才能保存并启动 ROM")
        }
        if (releaseId.isBlank() || accessToken.isBlank()) {
            return failure("auth_required", "登录已失效，请重新登录账户后再启动游戏")
        }
        if (!Regex("[a-z0-9][a-z0-9_-]*").matches(platformId)) {
            return failure("invalid_platform", "无效的平台标识")
        }
        val plan = when (val resolved = EmulatorLauncher.resolvePlan(appContext, platformId)) {
            is EmulatorLauncher.PlanResult.Ready -> resolved.plan
            is EmulatorLauncher.PlanResult.Failure -> return failure(resolved.code, resolved.message)
        }
        if (plan.standalone?.requiresSafTree == true &&
            !SafRomAccess.hasTreeCoveringRomsRoot(appContext)
        ) {
            return failure(
                "folder_permission_required",
                "启动 ${plan.emulatorLabel} 前需要先授权 VITRINE 下载文件夹（系统文件选择器中选择 VITRINE）"
            )
        }
        if (!busy.compareAndSet(false, true)) {
            return failure("busy", "已有 ROM 正在下载或启动，请稍候")
        }
        val fallbackName = sanitizeFileName(fileName).ifBlank { "rom.bin" }
        val safeTitle = title.trim().ifBlank { fallbackName }
        toastMain(appContext, "开始下载：$safeTitle", Toast.LENGTH_SHORT)
        try {
            executor.execute {
                try {
                    val files = fetchFileList(serverUrl, releaseId, accessToken)
                    if (files == null) {
                        toastMain(appContext, "无法读取 ROM 文件列表，请稍后重试", Toast.LENGTH_LONG)
                        return@execute
                    }
                    val downloaded = downloadOrReuse(
                        appContext,
                        serverUrl,
                        releaseId,
                        accessToken,
                        platformId,
                        files,
                        fallbackName
                    )
                    if (downloaded.second != null) {
                        toastMain(appContext, downloaded.second ?: "下载 ROM 失败", Toast.LENGTH_LONG)
                        return@execute
                    }
                    val romPath = downloaded.first ?: run {
                        toastMain(appContext, "下载 ROM 失败", Toast.LENGTH_LONG)
                        return@execute
                    }
                    mainHandler.post {
                        val started = EmulatorLauncher.startPlan(appContext, plan, romPath)
                        toastMain(
                            appContext,
                            started.message.ifBlank { "已启动 ${plan.emulatorLabel}" },
                            Toast.LENGTH_LONG
                        )
                    }
                } catch (e: Exception) {
                    Log.w("Vitrine", "External ROM launch failed", e)
                    toastMain(appContext, "启动外部模拟器失败：${e.message ?: e.javaClass.simpleName}", Toast.LENGTH_LONG)
                } finally {
                    busy.set(false)
                }
            }
        } catch (e: Exception) {
            busy.set(false)
            Log.w("Vitrine", "Unable to queue external ROM download", e)
            return failure("queue_failed", "无法创建下载任务：${e.message ?: e.javaClass.simpleName}")
        }
        return JSONObject().apply {
            put("ok", true)
            put("status", "started")
            put("message", "正在下载并启动 ${plan.displayLabel()}…")
        }.toString()
    }

    private fun fetchFileList(serverUrl: String, releaseId: String, accessToken: String): List<String>? {
        val encodedId = URLEncoder.encode(releaseId, "UTF-8").replace("+", "%20")
        val connection = (URL("$serverUrl/api/v2/roms/$encodedId/files").openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 15_000
            readTimeout = 30_000
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Authorization", "Bearer $accessToken")
        }
        return try {
            val code = connection.responseCode
            if (code !in 200..299) {
                Log.w("Vitrine", "ROM file list request failed: HTTP $code")
                return null
            }
            val body = connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            val arr = JSONObject(body).optJSONArray("files") ?: return null
            val files = ArrayList<String>(arr.length())
            for (i in 0 until arr.length()) {
                val value = arr.optString(i)
                if (value.isNotBlank()) files.add(value)
            }
            if (files.isEmpty()) null else files
        } catch (e: Exception) {
            Log.w("Vitrine", "ROM file list request failed", e)
            null
        } finally {
            connection.disconnect()
        }
    }

    /**
     * 返回 Pair(path, errorMessage)。成功时 errorMessage 为 null。
     */
    private fun downloadOrReuse(
        context: Context,
        serverUrl: String,
        releaseId: String,
        accessToken: String,
        platformId: String,
        files: List<String>,
        fallbackName: String
    ): Pair<String?, String?> {
        val baseDir = File(Environment.getExternalStorageDirectory(), "VITRINE/roms/$platformId")
        if (!baseDir.isDirectory && !baseDir.mkdirs()) {
            return null to "无法创建 ROM 目录：${baseDir.absolutePath}"
        }
        val companions = files.size > 1
        val mainName = sanitizeFileName(files.first().substringAfterLast('/').substringAfterLast('\\'))
            .ifBlank { fallbackName }
        val target: File
        val targetDir: File
        if (companions) {
            val folderName = sanitizeFileName(mainName.substringBeforeLast('.', mainName))
                .ifBlank { sanitizeFileName(releaseId).ifBlank { "rom" } }
            targetDir = File(baseDir, folderName)
            target = File(targetDir, mainName)
        } else {
            targetDir = baseDir
            target = File(baseDir, mainName)
        }
        if (target.isFile && target.length() > 0L) {
            return target.absolutePath to null
        }
        if (companions && targetDir.isDirectory) {
            // 旧的不完整解压结果，重新下载
            targetDir.deleteRecursively()
        }
        val temp = File(context.cacheDir, "vitrine-rom-${System.nanoTime()}.part")
        try {
            downloadTo(
                "$serverUrl/api/v2/roms/${URLEncoder.encode(releaseId, "UTF-8").replace("+", "%20")}/download",
                accessToken,
                temp
            )
            if (companions) {
                if (!targetDir.isDirectory && !targetDir.mkdirs()) {
                    return null to "无法创建多文件 ROM 目录：${targetDir.absolutePath}"
                }
                extractZip(temp, targetDir)
                temp.delete()
                if (!target.isFile) {
                    val found = targetDir.listFiles()?.firstOrNull {
                        it.isFile && it.name.equals(mainName, ignoreCase = true)
                    }
                    return if (found != null) found.absolutePath to null else {
                        null to "下载压缩包中找不到主 ROM 文件：$mainName"
                    }
                }
            } else {
                if (!temp.renameTo(target)) {
                    temp.copyTo(target, overwrite = true)
                    temp.delete()
                }
            }
            return if (target.isFile && target.length() > 0L) {
                target.absolutePath to null
            } else {
                null to "下载的 ROM 文件为空"
            }
        } catch (e: Exception) {
            Log.w("Vitrine", "ROM download failed", e)
            temp.delete()
            return null to "下载 ROM 失败：${e.message ?: e.javaClass.simpleName}"
        }
    }

    private fun downloadTo(urlString: String, accessToken: String, destination: File) {
        val connection = (URL(urlString).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 15_000
            readTimeout = 120_000
            instanceFollowRedirects = true
            setRequestProperty("Accept", "*/*")
            setRequestProperty("Authorization", "Bearer $accessToken")
        }
        try {
            val code = connection.responseCode
            if (code !in 200..299) {
                val message = when (code) {
                    401, 403 -> "登录已失效或无权限下载 ROM (HTTP $code)"
                    404 -> "服务端找不到该 ROM (HTTP 404)"
                    else -> "下载 ROM 失败 (HTTP $code)"
                }
                throw IOException(message)
            }
            val expected = connection.contentLengthLong
            val usableSpace = destination.parentFile?.usableSpace ?: Long.MAX_VALUE
            if (expected > 0 && usableSpace < expected) {
                throw IOException("存储空间不足")
            }
            connection.inputStream.use { input ->
                FileOutputStream(destination).use { output ->
                    input.copyTo(output, 64 * 1024)
                }
            }
        } finally {
            connection.disconnect()
        }
    }

    private fun extractZip(zipFile: File, targetDir: File) {
        ZipInputStream(zipFile.inputStream().buffered()).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                if (entry.isDirectory) {
                    zip.closeEntry()
                    continue
                }
                // 服务端打包使用 basename；只取最后一段，避免 zip slip
                val name = entry.name.substringAfterLast('/').substringAfterLast('\\')
                if (name.isBlank() || name == "." || name == "..") {
                    zip.closeEntry()
                    continue
                }
                val output = File(targetDir, name)
                FileOutputStream(output).use { out ->
                    zip.copyTo(out, 64 * 1024)
                }
                zip.closeEntry()
            }
        }
    }

    private fun sanitizeFileName(name: String): String {
        val base = name.substringAfterLast('/').substringAfterLast('\\').trim()
        return base.replace(Regex("[\\\\:*?\"<>|\\u0000-\\u001f]"), "_").trim('.', ' ')
    }

    private fun hasStoragePermission(context: Context): Boolean {
        return if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            context.checkSelfPermission(android.Manifest.permission.READ_EXTERNAL_STORAGE) ==
                android.content.pm.PackageManager.PERMISSION_GRANTED
        }
    }

    private fun failure(code: String, message: String): String = JSONObject().apply {
        put("ok", false)
        put("error", code)
        put("message", message)
    }.toString()

    private fun toastMain(context: Context, message: String, duration: Int) {
        mainHandler.post { Toast.makeText(context, message, duration).show() }
    }
}
