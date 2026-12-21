package com.retrogamelib.vitrine

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.graphics.Color
import android.hardware.display.DisplayManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.StrictMode
import android.provider.Settings
import android.text.InputType
import android.util.Log
import android.view.Display
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.webkit.RenderProcessGoneDetail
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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * 窗口宿主。原生核心与状态都在 [AppContainer]；这里只做：
 *  - 创建/销毁主屏与副屏 WebView；
 *  - 双屏 Presentation 的显示生命周期；
 *  - 把显示热插拔、渲染进程退出等窗口事件通知给 Web 端。
 *
 * JS bridge 是异步的（VitrineHostBridge.addWebMessageListener），UI 线程不会被
 * WebView 的 JavaBridge 线程同步等待。
 */
class MainActivity : Activity() {

    private lateinit var displayManager: DisplayManager
    private lateinit var primaryWebView: WebView
    private var primaryHost: VitrineHostBridge? = null
    private var secondaryPresentation: DualScreenPresentation? = null

    val container: AppContainer
        get() = (application as VitrineApplication).container

    private val displayListener = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) {
            notifyDisplayStateChanged()
        }

        override fun onDisplayRemoved(displayId: Int) {
            if (secondaryPresentation?.display?.displayId == displayId) {
                closeAuxiliaryPresentation()
            }
            notifyDisplayStateChanged()
        }

        override fun onDisplayChanged(displayId: Int) {
            // 显示模式变化（旋转 / 分辨率）由 Web 端自行适配。
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // 允许 file:// ROM 路径直传 RetroArch 等独立模拟器。
        StrictMode.setVmPolicy(StrictMode.VmPolicy.Builder().build())

        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        applyImmersiveUi()

        val hostSettings = container.settings
        intent?.getStringExtra(EXTRA_SERVER_URL)?.trim()?.takeIf { it.isNotEmpty() }?.let {
            hostSettings.setServerUrl(it)
        }

        displayManager = getSystemService(DISPLAY_SERVICE) as DisplayManager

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

                override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                    // 返回 true 表示由应用接管；重建 Activity 会丢掉旧的坏 WebView 并重新加载。
                    // 双屏状态由 Application 级协调器保存，副屏会在新 Activity 中重新挂载。
                    Log.w(TAG, "Primary WebView renderer exited; recreating host")
                    view?.post {
                        if (!isFinishing && !isDestroyed) recreate()
                    }
                    return true
                }
            }
        }

        primaryHost = VitrineHostBridge(this, HostRole.PRIMARY).also {
            it.install(primaryWebView)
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
        if (hostSettings.getServerUrl().isNotBlank()) {
            loadPrimaryWeb()
        } else {
            showServerSetupDialog(required = true)
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) applyImmersiveUi()
    }

    override fun onStart() {
        super.onStart()
        // 从后台返回时，把隐藏的副屏 Presentation 重新显示出来（WebView 状态保留）。
        secondaryPresentation?.showAfterBackground()
        // Web 端据此在每次重新打开应用时把启动页光标恢复到第一个游戏。
        primaryHost?.sendEvent("app.foreground", null)
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        // singleTask：应用在后台时点桌面图标会走这里而不是重建 Activity。
        // 不重建 WebView 也要把“重新打开”的信号发给上屏。
        setIntent(intent)
        primaryHost?.sendEvent("app.foreground", null)
    }

    override fun onStop() {
        // 上屏通过 Home / 上滑切到别的应用时，副屏窗口是独立的 Window，需要一起隐藏；
        // 否则上屏已经回到桌面，下屏还停留在 VITRINE 画面。
        secondaryPresentation?.hideForBackground()
        super.onStop()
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
        primaryHost?.detach()
        primaryHost = null
        primaryWebView.destroy()
        container.dualScreen.clearForSessionEnd()
        super.onDestroy()
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != SafRomAccess.REQUEST_CODE_OPEN_TREE) return
        if (resultCode == Activity.RESULT_OK && SafRomAccess.handleTreeResult(this, data?.data)) {
            Toast.makeText(this, "已授权 VITRINE ROM 下载目录", Toast.LENGTH_LONG).show()
        } else {
            Toast.makeText(this, "未授权 VITRINE ROM 下载目录", Toast.LENGTH_LONG).show()
        }
    }

    /**
     * 由 Web 端经异步 Bridge 调用。URL 由原生决定（固定为内置副屏入口），Web 不传入
     * 任意 URL，避免 bridge 变成任意导航入口。返回 true 表示副屏窗口已显示/复用。
     */
    fun openAuxiliaryPresentation(): Boolean {
        val display = findSecondaryDisplay() ?: return false
        val existing = secondaryPresentation
        if (existing != null && existing.isShowing && existing.display.displayId == display.displayId) {
            existing.navigateTo(buildRoleUrl("auxiliary"))
            return true
        }
        closeAuxiliaryPresentation()
        return try {
            var created: DualScreenPresentation? = null
            val hostBridge = VitrineHostBridge(this, HostRole.AUXILIARY)
            created = DualScreenPresentation(
                this,
                display,
                buildRoleUrl("auxiliary"),
                hostBridge
            ) {
                if (secondaryPresentation === created) {
                    secondaryPresentation = null
                    primaryHost?.sendEvent("dual.closed", null)
                }
            }
            created.show()
            secondaryPresentation = created
            true
        } catch (e: Exception) {
            Log.w(TAG, "Unable to show auxiliary presentation", e)
            secondaryPresentation = null
            false
        }
    }

    fun closeAuxiliaryPresentation(): Boolean {
        val presentation = secondaryPresentation ?: return false
        secondaryPresentation = null
        try {
            presentation.dismiss()
        } catch (e: Exception) {
            Log.w(TAG, "Unable to dismiss auxiliary presentation", e)
        }
        return true
    }

    /** 副屏 WebView 的渲染进程崩溃后走这里（in-flight callback 由 Presentation 的 client 调用）。 */
    fun onAuxiliaryRendererGone() {
        window.decorView.post {
            if (secondaryPresentation != null) {
                closeAuxiliaryPresentation()
                // 渲染器崩溃后的下次进双屏会重新创建 WebView。这里也让上屏退回单屏，
                // 避免用户面对一个已经消失的下屏却仍停在 primary 状态。
                primaryHost?.sendEvent("dual.crashed", null)
            }
        }
    }

    fun requestAllFilesAccess(): Boolean {
        if (container.localLibrary.hasAllFilesAccess()) return true
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
                    data = Uri.parse("package:$packageName")
                }
                startActivity(intent)
                true
            } else {
                false
            }
        } catch (_: Exception) {
            false
        }
    }

    /** PPSSPP / Dolphin 需要的 SAF 目录授权；Activity 必须在前台，由 Bridge 主线程调用。 */
    fun requestRomFolderAccess(): Boolean {
        if (!container.localLibrary.hasAllFilesAccess()) return false
        return try {
            startActivityForResult(SafRomAccess.newPickerIntent(), SafRomAccess.REQUEST_CODE_OPEN_TREE)
            true
        } catch (e: Exception) {
            Log.w(TAG, "Unable to open SAF folder picker", e)
            false
        }
    }

    /** 副屏窗口获得焦点时，物理按键仍转发到上屏 WebView（见 DualScreenPresentation.dispatchKeyEvent）。 */
    fun forwardKeyToPrimary(event: KeyEvent) {
        try {
            primaryWebView.requestFocus()
            primaryWebView.dispatchKeyEvent(event)
        } catch (e: Exception) {
            Log.w(TAG, "Unable to forward auxiliary key event", e)
        }
    }

    fun openServerSettings() {
        showServerSetupDialog(required = false)
    }

    private fun notifyDisplayStateChanged() {
        primaryHost?.sendEvent("display.changed", container.displayState())
    }

    private fun loadPrimaryWeb() {
        primaryWebView.loadUrl(buildRoleUrl(null))
    }

    private fun reloadPrimaryWeb() {
        closeAuxiliaryPresentation()
        loadPrimaryWeb()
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
        container.appScope.launch {
            val outcome = withContext(Dispatchers.IO) {
                var conn: HttpURLConnection? = null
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
                        val ok = json.optBoolean("ok", false)
                        if (!ok) false to "服务端返回异常：${json.optString("error", "未知错误")}"
                        else true to null
                    } else {
                        false to "服务端返回 HTTP $code"
                    }
                } catch (e: Exception) {
                    false to "无法连接服务端：${e.message ?: e.javaClass.simpleName}"
                } finally {
                    conn?.disconnect()
                }
            }
            callback(outcome.first, outcome.second)
        }
    }

    private fun showServerSetupDialog(required: Boolean) {
        val settings = container.settings
        val autoStartCheck = CheckBox(this).apply {
            text = "开机自启动 VITRINE"
            isChecked = settings.isAutoStartOnBoot()
        }
        val homeCheck = CheckBox(this).apply {
            text = "启用系统默认桌面入口（Home Launcher）"
            isChecked = settings.isHomeLauncherEnabled()
        }
        val input = EditText(this).apply {
            setText(settings.getServerUrl())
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
            builder.setNeutralButton("授权存储权限") { _, _ -> requestAllFilesAccess() }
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
                        settings.setAutoStartOnBoot(autoStartCheck.isChecked)
                        settings.setHomeLauncherEnabled(homeCheck.isChecked)
                    }
                    settings.setServerUrl(normalized)
                    dialog.dismiss()
                    reloadPrimaryWeb()
                    if (!required && homeCheck.isChecked) {
                        try {
                            startActivity(Intent(Settings.ACTION_HOME_SETTINGS))
                        } catch (_: Exception) {
                        }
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
        private const val TAG = "VitrineMain"
        const val EXTRA_SERVER_URL = "vitrine_server_url"
        const val PREFS_NAME = "vitrine_dualscreen_prefs"
        const val PREF_REMOTE_URL = "remote_server_url"
        const val PREF_AUTO_START = "auto_start_on_boot"
    }
}
