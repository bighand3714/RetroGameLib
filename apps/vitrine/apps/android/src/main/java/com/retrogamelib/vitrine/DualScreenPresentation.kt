package com.retrogamelib.vitrine

import android.annotation.SuppressLint
import android.app.Presentation
import android.content.Context
import android.graphics.Color
import android.os.Bundle
import android.view.Display
import android.view.WindowManager
import android.webkit.WebChromeClient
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
    outerContext: Context,
    display: Display,
    private val auxiliaryUrl: String,
    private val hostController: VitrineBridge.DualScreenHostController
) : Presentation(outerContext, display) {

    var webView: WebView? = null
        private set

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
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView?,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    return VitrineAssetHandler.handleRequest(context, request)
                        ?: super.shouldInterceptRequest(view, request)
                }
            }
            webChromeClient = WebChromeClient()
            addJavascriptInterface(
                VitrineBridge(context, "auxiliary", hostController),
                VitrineBridge.JS_BRIDGE_NAME
            )
            loadUrl(auxiliaryUrl)
        }

        webView = wv
        setContentView(wv)
    }

    fun navigateTo(url: String) {
        webView?.post {
            if (webView?.url != url) {
                webView?.loadUrl(url)
            }
        }
    }

    override fun dismiss() {
        webView?.apply {
            removeJavascriptInterface(VitrineBridge.JS_BRIDGE_NAME)
            stopLoading()
            destroy()
        }
        webView = null
        super.dismiss()
    }
}
