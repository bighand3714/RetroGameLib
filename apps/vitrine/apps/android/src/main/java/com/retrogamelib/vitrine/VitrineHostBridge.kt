package com.retrogamelib.vitrine

import android.net.Uri
import android.util.Log
import android.webkit.WebView
import android.widget.Toast
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * 一块 WebView 的异步宿主桥。
 *
 * 传输层完全异步、只接受虚拟 HTTPS 源的 main frame：
 *   JS  → native：{ id, method, params }
 *   native → JS：{ id, ok, result } / { id, ok:false, error:{code,message} }
 *   native → JS 事件：{ event, data }
 *
 * 不再使用 @JavascriptInterface，也没有任何 CountDownLatch / 等待主线程的同步调用。
 * 协议细节由 AppContainer 中的原生核心处理，Activity 只被用于少数需要窗口的入口。
 */
class VitrineHostBridge(
    private val activity: MainActivity,
    val role: HostRole
) : WebViewCompat.WebMessageListener, DualScreenEndpoint {

    private val container: AppContainer
        get() = activity.container

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var replyProxy: JavaScriptReplyProxy? = null
    private var installed = false
    private var attached = false
    private var disposed = false

    fun install(webView: WebView) {
        if (installed) return
        installed = true
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            Log.e(TAG, "WEB_MESSAGE_LISTENER is not supported by the current WebView")
            Toast.makeText(activity, "系统 WebView 版本过旧，VITRINE 无法启用原生能力", Toast.LENGTH_LONG).show()
            return
        }
        WebViewCompat.addWebMessageListener(
            webView,
            JS_OBJECT_NAME,
            ALLOWED_ORIGINS,
            this
        )
    }

    override fun onPostMessage(
        view: WebView,
        message: WebMessageCompat,
        sourceOrigin: Uri,
        isMainFrame: Boolean,
        replyProxy: JavaScriptReplyProxy
    ) {
        if (disposed) return
        if (!isMainFrame) return
        if (sourceOrigin.scheme != "https" || sourceOrigin.host != VitrineAssetHandler.VIRTUAL_HOST) {
            Log.w(TAG, "Rejected message from unexpected origin: $sourceOrigin")
            return
        }
        if (message.type != WebMessageCompat.TYPE_STRING) {
            Log.w(TAG, "Rejected non-string message on host bridge")
            return
        }
        this.replyProxy = replyProxy
        if (!attached) {
            attached = true
            container.dualScreen.attach(role, this)
        }

        val raw = message.data ?: return
        val request = try {
            JSONObject(raw)
        } catch (e: Exception) {
            Log.w(TAG, "Malformed host request", e)
            return
        }
        val id = request.opt("id") ?: return
        val method = request.optString("method")
        val params = request.optJSONObject("params") ?: JSONObject()
        if (method.isBlank()) {
            respond(replyProxy, errorResponse(id, "invalid_request", "缺少 method"))
            return
        }

        scope.launch {
            try {
                val result = handleRequest(method, params)
                respond(
                    replyProxy,
                    JSONObject().apply {
                        put("id", id)
                        put("ok", true)
                        put("result", result ?: JSONObject.NULL)
                    }
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "Host request failed: $method", e)
                respond(replyProxy, errorResponse(id, errorCode(e), e.message ?: e.javaClass.simpleName))
            }
        }
    }

    private suspend fun handleRequest(method: String, params: JSONObject): Any? {
        return when (method) {
            "host.hello", "host.getState" -> container.hostSnapshot(role)
            "host.ping" -> "pong"

            "dual.openAuxiliary" -> withContext(Dispatchers.Main.immediate) {
                activity.openAuxiliaryPresentation()
            }
            "dual.closeAuxiliary" -> withContext(Dispatchers.Main.immediate) {
                activity.closeAuxiliaryPresentation()
            }
            "dual.publish" -> {
                val payload = params.optJSONObject("payload")
                    ?: throw IllegalArgumentException("缺少 payload")
                container.dualScreen.publish(role, payload)
            }

            "settings.setServerUrl" -> container.settings.setServerUrl(params.optString("url"))
            "app.openServerSettings" -> {
                withContext(Dispatchers.Main.immediate) { activity.openServerSettings() }
                true
            }

            "storage.hasAllFiles" -> container.localLibrary.hasAllFilesAccess()
            "storage.requestAllFiles" -> withContext(Dispatchers.Main.immediate) {
                activity.requestAllFilesAccess()
            }
            "storage.hasRomFolderAccess" -> container.roms.hasRomFolderAccess()
            "storage.requestRomFolderAccess" -> withContext(Dispatchers.Main.immediate) {
                activity.requestRomFolderAccess()
            }

            "rom.scanLocal" -> container.localLibrary.scanJson()
            "rom.hasLocalModel" -> container.localLibrary.hasLocalModel(params.optString("platformId"))
            "rom.launchExternalEmulator" -> container.roms.launchExternalEmulator(
                params.optString("packageName"),
                params.optString("romPath")
            )
            "rom.launchExternalRom" -> container.roms.launchExternalRom(
                params.optString("platformId"),
                params.optString("romPath")
            )
            "rom.downloadAndLaunch" -> container.roms.downloadAndLaunchRom(
                params.optString("platformId"),
                params.optString("releaseId"),
                params.optString("fileName"),
                params.optString("title"),
                params.optString("accessToken")
            )

            else -> throw IllegalArgumentException("未知的原生方法：$method")
        }
    }

    /** DualScreenCoordinator 的投递端点：把另一块屏的消息作为 Host 事件发送。 */
    override fun deliverDualPayload(payloadJson: String) {
        if (disposed) return
        try {
            sendEvent("dual.message", JSONObject(payloadJson))
        } catch (e: Exception) {
            Log.w(TAG, "Unable to deliver dual-screen payload", e)
        }
    }

    fun sendEvent(event: String, data: Any?) {
        val proxy = replyProxy ?: return
        if (disposed) return
        try {
            val msg = JSONObject().apply {
                put("event", event)
                put("data", data ?: JSONObject.NULL)
            }
            proxy.postMessage(msg.toString())
        } catch (e: Exception) {
            Log.w(TAG, "Unable to post host event $event", e)
        }
    }

    /** Activity 销毁 / Presentation dismiss 时调用；幂等。 */
    fun detach() {
        if (disposed) return
        disposed = true
        if (attached) {
            attached = false
            container.dualScreen.detach(role, this)
        }
        replyProxy = null
        scope.cancel()
    }

    private fun respond(proxy: JavaScriptReplyProxy, message: JSONObject) {
        try {
            proxy.postMessage(message.toString())
        } catch (e: Exception) {
            Log.w(TAG, "Unable to send host response", e)
        }
    }

    private fun errorResponse(id: Any?, code: String, message: String): JSONObject {
        return JSONObject().apply {
            put("id", id ?: JSONObject.NULL)
            put("ok", false)
            put("error", JSONObject().apply {
                put("code", code)
                put("message", message)
            })
        }
    }

    private fun errorCode(error: Exception): String {
        return if (error is IllegalArgumentException) "invalid_request" else "native_error"
    }

    companion object {
        private const val TAG = "VitrineHostBridge"
        const val JS_OBJECT_NAME = "VitrineHost"
        val ALLOWED_ORIGINS = setOf("https://${VitrineAssetHandler.VIRTUAL_HOST}")
    }
}
