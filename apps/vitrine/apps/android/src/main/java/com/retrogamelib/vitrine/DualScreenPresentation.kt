package com.retrogamelib.vitrine

import android.annotation.SuppressLint
import android.app.Presentation
import android.graphics.Color
import android.os.Bundle
import android.util.Log
import android.view.Display
import android.view.KeyEvent
import android.view.WindowManager
import android.webkit.WebChromeClient
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient

/**
 * Secondary physical display Presentation (e.g., 4:3 lower touch screen on Retroid Pocket Duo /
 * AYANEO Flip DS / USB-C DP) loading bundled `https://appassets.vitrine.local/app/?screen=auxiliary`.
 */
class DualScreenPresentation(
    private val hostActivity: MainActivity,
    display: Display,
    private val auxiliaryUrl: String,
    private val hostBridge: VitrineHostBridge,
    private val onDismissed: () -> Unit
) : Presentation(hostActivity, display) {

    var webView: WebView? = null
        private set
    private var didDismiss = false
    private var hiddenForBackground = false

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        val wv = WebView(context).apply {
            setBackgroundColor(Color.parseColor("#0A0D14"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            @Suppress("DEPRECATION")
            settings.databaseEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = true
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            webViewClient = AuxWebViewClient()
            webChromeClient = WebChromeClient()
        }

        webView = wv
        setContentView(wv)
        // 必须在 loadUrl 之前注册 WebMessageListener，否则 VitrineHost 对象还没注入。
        hostBridge.install(wv)
        wv.loadUrl(auxiliaryUrl)
    }

    fun navigateTo(url: String) {
        webView?.post {
            if (webView?.url != url) {
                webView?.loadUrl(url)
            }
        }
    }

    /**
     * 上屏 App 进入后台时，Presentation 是独立窗口，不会跟随 Activity 自动消失。
     * 显式 hide 掉，等 Activity 回到前台再 show；WebView 实例和 JS 状态都保留，无需重新加载。
     */
    fun hideForBackground() {
        if (didDismiss || !isShowing || hiddenForBackground) return
        try {
            webView?.onPause()
            hide()
            hiddenForBackground = true
        } catch (e: Exception) {
            Log.w("DualScreenPresentation", "Unable to hide auxiliary screen", e)
        }
    }

    fun showAfterBackground(): Boolean {
        if (didDismiss) return false
        if (isShowing) return true
        return try {
            show()
            webView?.onResume()
            hiddenForBackground = false
            true
        } catch (e: Exception) {
            Log.w("DualScreenPresentation", "Unable to re-show auxiliary screen", e)
            false
        }
    }

    override fun dismiss() {
        if (didDismiss) return
        didDismiss = true
        hostBridge.detach()
        webView?.apply {
            stopLoading()
            destroy()
        }
        webView = null
        super.dismiss()
        onDismissed()
    }

    private inner class AuxWebViewClient : WebViewClient() {
        override fun shouldInterceptRequest(
            view: WebView?,
            request: WebResourceRequest
        ): WebResourceResponse? {
            return VitrineAssetHandler.handleRequest(context, request)
                ?: super.shouldInterceptRequest(view, request)
        }

        override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
            // 返回 true 表示由应用接管，避免整个进程跟着 WebView 渲染器崩溃。
            // 下屏重进双屏时会创建全新的 WebView。
            hostActivity.onAuxiliaryRendererGone()
            return true
        }

        /**
         * 触摸下屏后输入焦点会切到副屏窗口。WebView 会先在自己的 View 层消费按键，
         * 所以必须在 shouldOverrideKeyEvent（而不是 Dialog.dispatchKeyEvent）里拦截：
         * 全部转发给上屏 WebView，副屏不执行方向/确认/返回等按键动作。
         * 触摸与软键盘（InputConnection）仍由副屏自己处理。
         */
        override fun shouldOverrideKeyEvent(view: WebView?, event: KeyEvent?): Boolean {
            if (event == null) return false
            hostActivity.forwardKeyToPrimary(event)
            return true
        }
    }
}
