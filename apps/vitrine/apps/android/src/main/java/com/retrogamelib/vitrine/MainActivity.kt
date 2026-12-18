package com.retrogamelib.vitrine

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.graphics.Color
import android.hardware.display.DisplayManager
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.StrictMode
import android.text.InputType
import android.util.Log
import android.view.Display
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * MainActivity runs completely standalone out of the box using bundled Vite assets under
 * `https://appassets.vitrine.local/app/`, dynamically attaching DualScreenPresentation
 * (`?screen=auxiliary`) to secondary physical displays (Retroid Pocket Duo / AYANEO Flip DS).
 * External PC / NAS server syncing is strictly optional.
 */
class MainActivity : Activity(), VitrineBridge.DualScreenHostController {

    private lateinit var displayManager: DisplayManager
    private lateinit var primaryWebView: WebView
    private var secondaryPresentation: DualScreenPresentation? = null

    private var remoteServerUrl: String = ""

    private val displayListener = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) {
            notifyPrimaryEnterDual()
        }

        override fun onDisplayRemoved(displayId: Int) {
            if (secondaryPresentation?.display?.displayId == displayId) {
                closeAuxiliaryPresentation()
                notifyPrimaryExitDual()
            }
        }

        override fun onDisplayChanged(displayId: Int) {
            // 显示模式变化（旋转 / 分辨率）由 Web 端自行适配
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // 允许 file:// ROM 路径直传 RetroArch 等独立模拟器
        StrictMode.setVmPolicy(StrictMode.VmPolicy.Builder().build())

        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        applyImmersiveUi()

        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (!prefs.contains(PREF_AUTO_START)) {
            prefs.edit().putBoolean(PREF_AUTO_START, true).apply()
        }

        val extraRemote = intent?.getStringExtra(EXTRA_SERVER_URL)?.trim()
        remoteServerUrl = when {
            extraRemote != null -> {
                prefs.edit().putString(PREF_REMOTE_URL, extraRemote).apply()
                extraRemote
            }
            else -> prefs.getString(PREF_REMOTE_URL, "") ?: ""
        }

        displayManager = getSystemService(Context.DISPLAY_SERVICE) as DisplayManager

        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#0A0D14"))
        }

        primaryWebView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#0A0D14"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            @Suppress("DEPRECATION")
            settings.databaseEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = true
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView?,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    return VitrineAssetHandler.handleRequest(this@MainActivity, request)
                        ?: super.shouldInterceptRequest(view, request)
                }
            }
            addJavascriptInterface(
                VitrineBridge(this@MainActivity, "primary", this@MainActivity),
                VitrineBridge.JS_BRIDGE_NAME
            )
        }

        val gearBtn = TextView(this).apply {
            text = "⚙"
            textSize = 15f
            setTextColor(Color.parseColor("#B3FFFFFF"))
            setBackgroundColor(Color.parseColor("#44141B29"))
            setPadding(16, 8, 16, 8)
            setOnClickListener { openServerSettings() }
        }
        val gearLp = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM or Gravity.END
        ).apply {
            setMargins(0, 0, 14, 14)
        }

        root.addView(
            primaryWebView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )
        root.addView(gearBtn, gearLp)

        setContentView(root)

        if ((applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        displayManager.registerDisplayListener(displayListener, Handler(Looper.getMainLooper()))
        if (remoteServerUrl.isNotBlank()) {
            loadPrimaryWeb()
        } else {
            showServerSetupDialog(required = true)
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            applyImmersiveUi()
        }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_MENU) {
            openServerSettings()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onDestroy() {
        displayManager.unregisterDisplayListener(displayListener)
        closeAuxiliaryPresentation()
        primaryWebView.removeJavascriptInterface(VitrineBridge.JS_BRIDGE_NAME)
        primaryWebView.destroy()
        super.onDestroy()
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != SafRomAccess.REQUEST_CODE_OPEN_TREE) return
        if (resultCode == Activity.RESULT_OK && SafRomAccess.handleTreeResult(this, data?.data)) {
            Toast.makeText(this, "已授权 VITRINE ROM 下载目录", Toast.LENGTH_LONG).show()
        } else {
            Toast.makeText(this, "未授权 VITRINE 下载目录", Toast.LENGTH_LONG).show()
        }
    }

    override fun openAuxiliaryOnSecondaryDisplay(url: String): Boolean {
        val secondaryDisplay = findSecondaryDisplay() ?: return false
        val targetUrl = url.ifBlank { buildRoleUrl("auxiliary") }
        val existing = secondaryPresentation
        if (existing != null && existing.isShowing && existing.display.displayId == secondaryDisplay.displayId) {
            existing.navigateTo(targetUrl)
            return true
        }
        closeAuxiliaryPresentation()
        return try {
            val presentation = DualScreenPresentation(this, secondaryDisplay, targetUrl, this)
            presentation.show()
            secondaryPresentation = presentation
            true
        } catch (e: Exception) {
            Log.w("Vitrine", "Unable to show auxiliary presentation", e)
            false
        }
    }

    override fun closeAuxiliaryPresentation(): Boolean {
        secondaryPresentation?.let {
            if (it.isShowing) {
                it.dismiss()
            }
        }
        secondaryPresentation = null
        return true
    }

    override fun forwardPeerMessage(fromRole: String, jsonPayload: String) {
        if (fromRole == "primary") {
            VitrineBridge.dispatchPeerEvent(secondaryPresentation?.webView, jsonPayload)
        } else {
            VitrineBridge.dispatchPeerEvent(primaryWebView, jsonPayload)
        }
    }

    override fun getCurrentServerUrl(): String = remoteServerUrl

    override fun setRemoteServerUrl(url: String) {
        val clean = url.trim().trimEnd('/')
        // Android 端始终连接服务端；空地址不覆盖既有配置
        if (clean.isEmpty()) return
        remoteServerUrl = clean
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(PREF_REMOTE_URL, remoteServerUrl)
            .apply()
    }

    override fun openServerSettings() {
        showServerSetupDialog(required = false)
    }

    private fun loadPrimaryWeb() {
        primaryWebView.loadUrl(buildRoleUrl(null))
    }

    private fun reloadPrimaryWeb() {
        closeAuxiliaryPresentation()
        loadPrimaryWeb()
    }

    private fun notifyPrimaryEnterDual() {
        primaryWebView.evaluateJavascript(
            "window.dispatchEvent(new Event('vitrine:enter-dual-screen'))",
            null
        )
    }

    private fun notifyPrimaryExitDual() {
        primaryWebView.evaluateJavascript(
            "window.dispatchEvent(new Event('vitrine:exit-dual-screen'))",
            null
        )
    }

    private fun normalizeServerUrl(raw: String): String? {
        var value = raw.trim()
        if (value.isEmpty()) return null
        if (!value.startsWith("http://", ignoreCase = true) &&
            !value.startsWith("https://", ignoreCase = true)
        ) {
            value = "http://$value"
        }
        return try {
            val uri = Uri.parse(value)
            if (uri.host.isNullOrBlank()) null else value.trimEnd('/')
        } catch (_: Exception) {
            null
        }
    }

    private fun validateServer(baseUrl: String, callback: (Boolean, String?) -> Unit) {
        Thread {
            var conn: HttpURLConnection? = null
            var ok = false
            var message: String? = null
            try {
                val url = URL("$baseUrl/api/v2/auth/status")
                conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 6000
                    readTimeout = 6000
                    setRequestProperty("Accept", "application/json")
                }
                val code = conn.responseCode
                if (code in 200..299) {
                    val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                    val json = JSONObject(body)
                    ok = json.optBoolean("ok", false)
                    if (!ok) message = "服务端返回异常：${json.optString("error", "未知错误")}"
                } else {
                    message = "服务端返回 HTTP $code"
                }
            } catch (e: Exception) {
                message = "无法连接服务端：${e.message ?: e.javaClass.simpleName}"
            } finally {
                conn?.disconnect()
            }
            runOnUiThread { callback(ok, message) }
        }.start()
    }

    private fun showServerSetupDialog(required: Boolean) {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val bridge = VitrineBridge(this, "primary", this)

        val autoStartCheck = CheckBox(this).apply {
            text = "开机自启动 VITRINE"
            isChecked = prefs.getBoolean(PREF_AUTO_START, true)
        }
        val homeCheck = CheckBox(this).apply {
            text = "启用系统默认桌面入口（Home Launcher）"
            isChecked = try {
                JSONObject(bridge.getHostConfig()).optBoolean("homeLauncherEnabled", false)
            } catch (_: Exception) {
                false
            }
        }
        val input = EditText(this).apply {
            setText(remoteServerUrl)
            hint = "http://192.168.31.200:8780"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine(true)
        }

        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 20, 48, 12)
            addView(TextView(this@MainActivity).apply {
                text = if (required) {
                    "VITRINE 需要连接 RetroGameLib 服务端进行账户登录。请输入服务端地址（例如 http://192.168.31.200:8780）。"
                } else {
                    "VITRINE 始终连接服务端账户服务。修改地址后会重新加载并需要重新登录。"
                }
                textSize = 13f
                setPadding(0, 0, 0, 12)
            })
            addView(TextView(this@MainActivity).apply {
                text = "服务端地址（必填）"
                textSize = 12.5f
                setPadding(0, 0, 0, 6)
            })
            addView(input)
            if (!required) {
                addView(autoStartCheck)
                addView(homeCheck)
            }
        }

        val builder = AlertDialog.Builder(this)
            .setTitle(if (required) "连接 VITRINE 服务端" else "VITRINE 设置")
            .setView(box)
            .setPositiveButton(if (required) "连接" else "保存并应用", null)
            .setNegativeButton(if (required) "退出" else "取消", null)
        if (required) {
            builder.setCancelable(false)
        } else {
            builder.setNeutralButton("授权存储权限") { _, _ -> bridge.requestStoragePermission() }
        }
        val dialog = builder.create()
        dialog.setCanceledOnTouchOutside(!required)
        dialog.setOnShowListener {
            val positive = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
            val negative = dialog.getButton(AlertDialog.BUTTON_NEGATIVE)
            negative?.setOnClickListener {
                dialog.dismiss()
                if (required) finishAffinity()
            }
            positive?.setOnClickListener {
                val normalized = normalizeServerUrl(input.text.toString())
                if (normalized == null) {
                    input.error = "请输入有效的服务端地址"
                    return@setOnClickListener
                }
                positive.isEnabled = false
                positive.text = "正在连接…"
                validateServer(normalized) { ok, message ->
                    if (!ok) {
                        positive.isEnabled = true
                        positive.text = if (required) "连接" else "保存并应用"
                        input.error = message ?: "连接失败"
                        Toast.makeText(this, message ?: "连接失败", Toast.LENGTH_LONG).show()
                        return@validateServer
                    }
                    if (!required) {
                        bridge.setAutoStartOnBoot(autoStartCheck.isChecked)
                        bridge.setHomeLauncherEnabled(homeCheck.isChecked)
                    }
                    setRemoteServerUrl(normalized)
                    dialog.dismiss()
                    reloadPrimaryWeb()
                    if (!required && homeCheck.isChecked) {
                        bridge.openSystemHomeSettings()
                    }
                }
            }
        }
        dialog.show()
    }

    private fun applyImmersiveUi() {
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = (
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or View.SYSTEM_UI_FLAG_FULLSCREEN
                or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            )
    }

    private fun findSecondaryDisplay(): Display? {
        return displayManager.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION)
            .firstOrNull { it.displayId != Display.DEFAULT_DISPLAY }
    }

    private fun buildRoleUrl(screenRole: String?): String {
        val builder = Uri.parse(VitrineAssetHandler.BASE_APP_URL).buildUpon()
        if (!screenRole.isNullOrBlank()) {
            builder.appendQueryParameter("screen", screenRole)
        }
        return builder.build().toString()
    }

    companion object {
        const val EXTRA_SERVER_URL = "vitrine_server_url"
        const val PREFS_NAME = "vitrine_dualscreen_prefs"
        const val PREF_REMOTE_URL = "remote_server_url"
        const val PREF_AUTO_START = "auto_start_on_boot"
    }
}
