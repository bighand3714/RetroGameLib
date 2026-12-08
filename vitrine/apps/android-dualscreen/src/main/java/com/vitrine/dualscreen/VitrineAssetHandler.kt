package com.vitrine.dualscreen

import android.content.Context
import android.net.Uri
import android.os.Environment
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.InputStream

/**
 * Serves the bundled React/Vite frontend from `assets/vitrine/` under the virtual HTTPS origin
 * `https://appassets.vitrine.local/` plus local `.glb` models and media files from storage.
 * Using a unified HTTPS origin allows ES modules, WebGL, BroadcastChannel, and localStorage
 * to operate completely offline without any external server.
 */
object VitrineAssetHandler {
    const val VIRTUAL_HOST = "appassets.vitrine.local"
    const val BASE_APP_URL = "https://$VIRTUAL_HOST/app/"

    fun isVirtualRequest(uri: Uri?): Boolean {
        return uri?.host.equals(VIRTUAL_HOST, ignoreCase = true)
    }

    fun handleRequest(context: Context, request: WebResourceRequest): WebResourceResponse? {
        val uri = request.url ?: return null
        if (!isVirtualRequest(uri)) return null

        val path = uri.path ?: "/"

        // 1. 本地自定义 .glb 模型 (/android-model/<platform>.glb)
        if (path.startsWith("/android-model/")) {
            val fileName = Uri.decode(path.removePrefix("/android-model/")).trim('/')
            val modelsDir = File(Environment.getExternalStorageDirectory(), "VITRINE/models")
            val target = File(modelsDir, fileName)
            if (isSafeChild(modelsDir, target) && target.isFile) {
                return streamFile(target, "model/gltf-binary")
            }
            return emptyResponse(404, "text/plain")
        }

        // 2. 本机图片/说明书等媒体文件 (/android-file?path=...)
        if (path == "/android-file") {
            val rawPath = uri.getQueryParameter("path") ?: return emptyResponse(404, "text/plain")
            val extRoot = Environment.getExternalStorageDirectory()
            val target = File(rawPath)
            if (isSafeChild(extRoot, target) && target.isFile) {
                return streamFile(target, guessMimeType(target.name))
            }
            return emptyResponse(404, "text/plain")
        }

        // 3. favicon 避免 404 控制台报错
        if (path == "/favicon.ico") {
            return emptyResponse(204, "image/x-icon")
        }

        // 4. 内置 Vite 静态打包产物 (assets/vitrine/...)
        var rel = path
            .removePrefix("/app/")
            .removePrefix("/app")
            .trimStart('/')
        if (rel.isEmpty() || !rel.contains('.')) {
            rel = "index.html"
        }

        val assetPath = "vitrine/$rel"
        return try {
            val stream: InputStream = context.assets.open(assetPath)
            WebResourceResponse(
                guessMimeType(rel),
                "utf-8",
                200,
                "OK",
                mapOf("Access-Control-Allow-Origin" to "*"),
                stream
            )
        } catch (_: Exception) {
            // SPA 回退到 index.html
            try {
                val indexStream = context.assets.open("vitrine/index.html")
                WebResourceResponse("text/html", "utf-8", 200, "OK", emptyMap(), indexStream)
            } catch (_: Exception) {
                emptyResponse(404, "text/plain")
            }
        }
    }

    private fun streamFile(file: File, mime: String): WebResourceResponse {
        return try {
            WebResourceResponse(
                mime,
                "utf-8",
                200,
                "OK",
                mapOf(
                    "Access-Control-Allow-Origin" to "*",
                    "Cache-Control" to "max-age=3600"
                ),
                FileInputStream(file)
            )
        } catch (_: Exception) {
            emptyResponse(500, "text/plain")
        }
    }

    private fun emptyResponse(code: Int, mime: String): WebResourceResponse {
        return WebResourceResponse(
            mime,
            "utf-8",
            code,
            "Empty",
            emptyMap(),
            ByteArrayInputStream(ByteArray(0))
        )
    }

    private fun isSafeChild(parent: File, child: File): Boolean {
        return try {
            val p = parent.canonicalPath
            val c = child.canonicalPath
            c == p || c.startsWith(p + File.separator)
        } catch (_: Exception) {
            false
        }
    }

    private fun guessMimeType(name: String): String {
        return when (name.substringAfterLast('.', "").lowercase()) {
            "html", "htm" -> "text/html"
            "js", "mjs" -> "application/javascript"
            "css" -> "text/css"
            "json" -> "application/json"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "glb" -> "model/gltf-binary"
            "gltf" -> "model/gltf+json"
            "pdf" -> "application/pdf"
            "mp4" -> "video/mp4"
            "woff2" -> "font/woff2"
            else -> "application/octet-stream"
        }
    }
}
