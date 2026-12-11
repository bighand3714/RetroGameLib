package com.vitrine.dualscreen

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.graphics.Color
import android.hardware.display.DisplayManager
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.StrictMode
import android.text.InputType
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
            syncSecondaryDisplayState()
        }

        override fun onDisplayRemoved(displayId: Int) {
            if (secondaryPresentation?.display?.displayId == displayId) {
                closeAuxiliaryPresentation()
                syncPrimaryRoleUrl(hasSecondary = false)
            }
        }

        override fun onDisplayChanged(displayId: Int) {
            syncSecondaryDisplayState()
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
        val hasSecondary = findSecondaryDisplay() != null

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

        primaryWebView.loadUrl(buildRoleUrl(if (hasSecondary) "primary" else null))

        displayManager.registerDisplayListener(displayListener, Handler(Looper.getMainLooper()))
        if (hasSecondary) {
            openAuxiliaryOnSecondaryDisplay(buildRoleUrl("auxiliary"))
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
            syncPrimaryRoleUrl(hasSecondary = true)
            true
        } catch (_: Exception) {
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
        remoteServerUrl = url.trim().trimEnd('/')
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(PREF_REMOTE_URL, remoteServerUrl)
            .apply()
    }

    override fun openServerSettings() {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val bridge = VitrineBridge(this, "primary", this)

        val autoStartCheck = CheckBox(this).apply {
            text = "开机自启动 VITRINE 双屏客户端"
            isChecked = prefs.getBoolean(PREF_AUTO_START, true)
        }

        val homeCheck = CheckBox(this).apply {
            text = "启用系统默认桌面 (Home Launcher) 入口"
            isChecked = try {
                org.json.JSONObject(bridge.getHostConfig()).optBoolean("homeLauncherEnabled", false)
            } catch (_: Exception) {
                false
            }
        }

        val input = EditText(this).apply {
            setText(remoteServerUrl)
            hint = "留空 = 纯独立本地模式；可选填如 http://192.168.1.10:8765"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine(true)
        }

        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 20, 40, 12)
            addView(TextView(this@MainActivity).apply {
                text = "当前为独立本地内核模式（前端与 3D 场景已内置于 APK，无需连接外部电脑即可启动）。"
                textSize = 13f
                setPadding(0, 0, 0, 14)
            })
            addView(autoStartCheck)
            addView(homeCheck)
            addView(TextView(this@MainActivity).apply {
                text = "可选：绑定远程 PC / Unraid NAS 同步源地址（留空则纯离线运行）"
                textSize = 12.5f
                setPadding(0, 16, 0, 6)
            })
            addView(input)
        }

        AlertDialog.Builder(this)
            .setTitle("VITRINE 独立宿主与自启动设置")
            .setView(box)
            .setPositiveButton("保存并应用") { _, _ ->
                bridge.setAutoStartOnBoot(autoStartCheck.isChecked)
                bridge.setHomeLauncherEnabled(homeCheck.isChecked)
                setRemoteServerUrl(input.text.toString())
                reloadCurrentUrls()
                if (homeCheck.isChecked) {
                    bridge.openSystemHomeSettings()
                }
            }
            .setNeutralButton("授权本机存储扫描") { _, _ ->
                bridge.requestStoragePermission()
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun reloadCurrentUrls() {
        val hasSecondary = findSecondaryDisplay() != null
        primaryWebView.loadUrl(buildRoleUrl(if (hasSecondary) "primary" else null))
        if (hasSecondary) {
            secondaryPresentation?.navigateTo(buildRoleUrl("auxiliary"))
                ?: openAuxiliaryOnSecondaryDisplay(buildRoleUrl("auxiliary"))
        }
    }

    private fun applyImmersiveUi() {
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = (
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or View.SYSTEM_UI_FLAG_FULLSCREEN
                or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            )
    }

    private fun syncSecondaryDisplayState() {
        val secondary = findSecondaryDisplay()
        if (secondary != null && secondaryPresentation == null) {
            openAuxiliaryOnSecondaryDisplay(buildRoleUrl("auxiliary"))
        } else if (secondary == null && secondaryPresentation != null) {
            closeAuxiliaryPresentation()
            syncPrimaryRoleUrl(hasSecondary = false)
        }
    }

    private fun syncPrimaryRoleUrl(hasSecondary: Boolean) {
        val desired = buildRoleUrl(if (hasSecondary) "primary" else null)
        primaryWebView.post {
            if (primaryWebView.url != desired) {
                primaryWebView.loadUrl(desired)
            }
        }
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
