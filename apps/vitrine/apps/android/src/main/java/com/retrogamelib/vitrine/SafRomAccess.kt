package com.retrogamelib.vitrine

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.provider.DocumentsContract
import java.io.File

/**
 * PPSSPP / Dolphin 等模拟器需要 ExternalStorageProvider 的 SAF `tree/document` URI，
 * 并且要求启动方（VITRINE）先通过 ACTION_OPEN_DOCUMENT_TREE 获得 ROM 目录的持久访问权。
 *
 * 用户在首次使用 PPSSPP/Dolphin 时选择一次 VITRINE 下载目录即可，之后持久复用。
 */
object SafRomAccess {
    const val REQUEST_CODE_OPEN_TREE = 4317
    private const val PREF_KEY_TREE_URI = "rom_tree_uri"
    private const val EXTERNAL_STORAGE_AUTHORITY = "com.android.externalstorage.documents"

    fun downloadRoot(): File = File(Environment.getExternalStorageDirectory(), "VITRINE")

    fun romsRoot(): File = File(downloadRoot(), "roms")

    fun ensureDownloadFolderExists() {
        romsRoot().mkdirs()
    }

    fun savedTreeUri(context: Context): Uri? {
        val raw = context.getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE)
            .getString(PREF_KEY_TREE_URI, null)
            ?: return null
        val uri = try {
            Uri.parse(raw)
        } catch (_: Exception) {
            return null
        }
        val permissions = try {
            context.contentResolver.persistedUriPermissions
        } catch (_: Exception) {
            emptyList()
        }
        return if (permissions.any { it.uri == uri && it.isReadPermission }) uri else null
    }

    private fun treeRootPath(treeUri: Uri): String? {
        val documentId = try {
            DocumentsContract.getTreeDocumentId(treeUri)
        } catch (_: Exception) {
            return null
        }
        if (!documentId.startsWith("primary:")) return null
        val relative = documentId.substringAfter(':').trim('/')
        return try {
            val extRoot = Environment.getExternalStorageDirectory().canonicalFile
            val root = File(extRoot, relative).canonicalFile
            if (root.path == extRoot.path || root.path.startsWith(extRoot.path + File.separator)) {
                root.path
            } else {
                null
            }
        } catch (_: Exception) {
            null
        }
    }

    fun hasTreeCoveringRomsRoot(context: Context): Boolean {
        val tree = savedTreeUri(context) ?: return false
        val root = treeRootPath(tree) ?: return false
        return covers(root, romsRoot())
    }

    fun coversFile(context: Context, file: File): Boolean {
        val tree = savedTreeUri(context) ?: return false
        val root = treeRootPath(tree) ?: return false
        return covers(root, file)
    }

    private fun covers(rootPath: String, file: File): Boolean {
        return try {
            val root = File(rootPath).canonicalPath
            val target = file.canonicalPath
            target == root || target.startsWith(root + File.separator)
        } catch (_: Exception) {
            false
        }
    }

    fun buildDocumentUri(context: Context, file: File): Uri? {
        val tree = savedTreeUri(context) ?: return null
        val rootPath = treeRootPath(tree) ?: return null
        val canonicalFile = try {
            file.canonicalFile
        } catch (_: Exception) {
            return null
        }
        if (!canonicalFile.path.startsWith(rootPath + File.separator)) return null
        val relative = canonicalFile.path.substring(rootPath.length + 1).replace(File.separatorChar, '/')
        val treeDocumentId = try {
            DocumentsContract.getTreeDocumentId(tree)
        } catch (_: Exception) {
            return null
        }
        val documentId = if (treeDocumentId.endsWith(":")) {
            treeDocumentId + relative
        } else {
            "$treeDocumentId/$relative"
        }
        return try {
            DocumentsContract.buildDocumentUriUsingTree(tree, documentId)
        } catch (_: Exception) {
            null
        }
    }

    fun newPickerIntent(): Intent {
        ensureDownloadFolderExists()
        return Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
            addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
            try {
                val initial = DocumentsContract.buildDocumentUri(
                    EXTERNAL_STORAGE_AUTHORITY,
                    "primary:VITRINE"
                )
                putExtra(DocumentsContract.EXTRA_INITIAL_URI, initial)
            } catch (_: Exception) {
                // 旧系统上忽略初始目录，让用户自行导航到 VITRINE
            }
        }
    }

    fun handleTreeResult(context: Context, uri: Uri?): Boolean {
        if (uri == null) return false
        val root = treeRootPath(uri) ?: return false
        if (!covers(root, romsRoot())) return false
        return try {
            context.contentResolver.takePersistableUriPermission(
                uri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION
            )
            context.getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(PREF_KEY_TREE_URI, uri.toString())
                .apply()
            true
        } catch (_: Exception) {
            false
        }
    }
}
