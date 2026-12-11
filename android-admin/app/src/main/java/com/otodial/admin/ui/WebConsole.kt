package com.otodial.admin.ui

import android.annotation.SuppressLint
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import com.otodial.admin.BuildConfig
import org.json.JSONObject

/** JS-escaped string literal. */
internal fun jsString(s: String): String = JSONObject.quote(s)

/** Script that hands the web admin the same session (localStorage keys used by frontend/src/api.js + utils/adminAccess.js). */
internal fun sessionScript(token: String, profileJson: String?, target: String): String =
    "try{localStorage.setItem('adminToken'," + jsString(token) + ");" +
        (if (profileJson != null) "localStorage.setItem('adminProfile'," + jsString(profileJson) + ");" else "") +
        "localStorage.removeItem('token');}catch(e){}location.replace(" + jsString(target) + ");"

/**
 * Authenticated in-app web console for the few editors that need a large canvas (blog rich-text editor, site builder,
 * Stripe refunds). Only otodial.com pages load inside; anything else is blocked.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun WebConsoleScreen(title: String, path: String, token: String?, profileJson: String?, onBack: () -> Unit) {
    val p = LocalPalette.current
    var progress by remember { mutableIntStateOf(0) }
    var web by remember { mutableStateOf<WebView?>(null) }
    BackHandler { val w = web; if (w != null && w.canGoBack()) w.goBack() else onBack() }
    Column(Modifier.fillMaxSize().background(p.bg)) {
        PageHeader(title, "otodial.com" + path, onBack) { HeaderIcon(Icons.Rounded.Refresh, "Reload", 0) { web?.reload() } }
        if (progress in 1..99) LinearProgressIndicator(progress = { progress / 100f }, Modifier.fillMaxWidth(), color = p.accent, trackColor = p.surface2)
        AndroidView(
            modifier = Modifier.fillMaxSize().navigationBarsPadding(),
            factory = { ctx ->
                WebView(ctx).apply {
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    settings.allowFileAccess = false
                    settings.allowContentAccess = false
                    settings.setSupportMultipleWindows(false)
                    var seeded = false
                    webChromeClient = object : android.webkit.WebChromeClient() { override fun onProgressChanged(view: WebView?, newProgress: Int) { progress = newProgress } }
                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                            val host = request.url.host ?: return true
                            return !(host == "otodial.com" || host.endsWith(".otodial.com"))
                        }
                        override fun onPageFinished(view: WebView, url: String) {
                            if (!seeded && token != null) { seeded = true; view.evaluateJavascript(sessionScript(token, profileJson, path), null) }
                        }
                    }
                    // Load a lightweight same-origin page first, seed the session, then navigate to the target route.
                    loadUrl(BuildConfig.API_ORIGIN + "/robots.txt")
                    web = this
                }
            },
            onRelease = { it.destroy() },
        )
    }
}
