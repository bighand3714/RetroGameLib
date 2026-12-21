package com.retrogamelib.vitrine

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Environment
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

/** 本地 ROM 扫描、本地模型探测与存储权限查询。所有文件级工作切到 IO 调度器。 */
class LocalLibraryRepository(context: Context) {
    private val appContext = context.applicationContext

    suspend fun scanJson(): String = withContext(Dispatchers.IO) { LocalRomScanner.scan() }

    fun hasAllFilesAccess(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            appContext.checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) ==
                PackageManager.PERMISSION_GRANTED
        }
    }

    fun localModelsDir(): File = File(Environment.getExternalStorageDirectory(), "VITRINE/models")

    fun localModelPlatforms(): List<String> {
        return localModelsDir()
            .listFiles()
            ?.filter { it.isFile && it.extension.equals("glb", ignoreCase = true) }
            ?.map { it.nameWithoutExtension }
            ?.sorted()
            .orEmpty()
    }

    fun hasLocalModel(platformId: String): Boolean {
        if (platformId.isBlank()) return false
        return File(localModelsDir(), "$platformId.glb").isFile
    }
}
