package com.retrogamelib.vitrine

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import java.io.File
import java.io.FileNotFoundException

/**
 * 只读的 ROM ContentProvider，用于把本地/下载的 ROM 以 content:// 形式临时授权给
 * PPSSPP、WatermelonDS、Azahar、Dolphin 等支持 ContentResolver/Android URI 的模拟器。
 *
 * 不依赖 AndroidX FileProvider；不暴露目录列表，只允许 ROM 根目录下的普通文件。
 * 目标模拟器通过 Intent 的 FLAG_GRANT_READ_URI_PERMISSION 获得一次性读取权限。
 */
class RomContentProvider : ContentProvider() {
    override fun onCreate(): Boolean = true

    override fun getType(uri: Uri): String {
        val file = resolveFile(uri) ?: return "application/octet-stream"
        return guessMimeType(file.name)
    }

    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?
    ): Cursor? {
        val file = resolveFile(uri) ?: return null
        val columns = projection?.takeIf { it.isNotEmpty() }
            ?: arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        val cursor = MatrixCursor(columns)
        val row = arrayOfNulls<Any>(columns.size)
        for (i in columns.indices) {
            row[i] = when (columns[i]) {
                OpenableColumns.DISPLAY_NAME, DocumentsContract.Document.COLUMN_DISPLAY_NAME -> file.name
                OpenableColumns.SIZE, DocumentsContract.Document.COLUMN_SIZE -> file.length()
                DocumentsContract.Document.COLUMN_DOCUMENT_ID -> rawPathOf(uri)
                DocumentsContract.Document.COLUMN_FLAGS -> 0
                DocumentsContract.Document.COLUMN_MIME_TYPE -> guessMimeType(file.name)
                DocumentsContract.Document.COLUMN_LAST_MODIFIED -> file.lastModified()
                else -> null
            }
        }
        cursor.addRow(row)
        return cursor
    }

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        if (mode != "r") {
            throw SecurityException("ROM provider is read-only")
        }
        val file = resolveFile(uri)
            ?: throw FileNotFoundException("ROM not found")
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri? {
        throw UnsupportedOperationException("read-only provider")
    }

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int {
        throw UnsupportedOperationException("read-only provider")
    }

    override fun update(
        uri: Uri,
        values: ContentValues?,
        selection: String?,
        selectionArgs: Array<out String>?
    ): Int {
        throw UnsupportedOperationException("read-only provider")
    }

    private fun resolveFile(uri: Uri): File? {
        if (uri.pathSegments.size < 2 || uri.pathSegments[0] != "rom") return null
        val rawPath = uri.pathSegments[1]
        val file = try {
            File(rawPath).canonicalFile
        } catch (_: Exception) {
            return null
        }
        if (!file.isFile) return null
        val roots = allowedRoots()
        return if (roots.any { isChild(it, file) }) file else null
    }

    private fun rawPathOf(uri: Uri): String? = uri.pathSegments.getOrNull(1)

    private fun allowedRoots(): List<File> {
        val ext = Environment.getExternalStorageDirectory()
        val names = listOf(
            "ROMs", "Roms", "roms", "Games", "RetroArch/roms", "VITRINE/roms"
        )
        return names.map { File(ext, it).canonicalFile }
    }

    private fun isChild(root: File, child: File): Boolean {
        return try {
            val rootPath = root.canonicalPath
            val childPath = child.canonicalPath
            childPath == rootPath || childPath.startsWith(rootPath + File.separator)
        } catch (_: Exception) {
            false
        }
    }

    private fun guessMimeType(name: String): String {
        return when (name.substringAfterLast('.', "").lowercase()) {
            "zip", "7z" -> "application/zip"
            "iso" -> "application/x-iso9660-image"
            "chd", "cso", "pbp", "n64", "z64", "v64", "nds", "3ds", "cci", "cia", "zcci", "zcxi",
            "sfc", "smc", "nes", "gba", "gb", "gbc", "md", "gen" -> "application/octet-stream"
            else -> "application/octet-stream"
        }
    }

    companion object {
        fun authority(context: Context): String = "${context.packageName}.roms"

        fun uriFor(context: Context, file: File): Uri {
            return Uri.Builder()
                .scheme("content")
                .authority(authority(context))
                .appendPath("rom")
                .appendPath(file.absolutePath)
                .build()
        }
    }
}
