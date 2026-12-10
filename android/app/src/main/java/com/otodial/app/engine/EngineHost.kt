package com.otodial.app.engine

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.ConsoleMessage
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.content.ContextCompat
import com.otodial.app.BuildConfig
import java.io.ByteArrayInputStream

/**
 * Hosts the headless call engine (JsSIP + WebRTC in an invisible WebView, never shown).
 * The app's UI is 100% native; this only provides the proven SIP/WebRTC stack that the
 * production web dialer uses against Otodial's FreeSWITCH.
 *
 * The engine page is bundled in the APK (assets/engine) and served as https://otodial.com/engine/
 * so its API calls are same-origin with the backend (no CORS change) and it boots offline.
 */
@SuppressLint("StaticFieldLeak", "SetJavaScriptEnabled")
object EngineHost {
    private const val TAG = "OtodialEngine"
    const val ORIGIN = "https://otodial.com"
    private val main = Handler(Looper.getMainLooper())
    private var webView: WebView? = null
    @Volatile var loaded = false
        private set
    /** Commands issued before the engine page finished booting; flushed on "ready" (was a single 1.2 s retry → calls silently lost on slow cold starts). */
    private val pending = ArrayList<String>()

    fun ensureStarted(context: Context) {
        if (Looper.myLooper() != Looper.getMainLooper()) { main.post { ensureStarted(context) }; return }
        if (webView != null) return
        val app = context.applicationContext
        val wv = WebView(app)
        configure(wv, app)
        // Keep the (invisible) renderer at foreground priority so Android doesn't kill/throttle it mid-call.
        if (android.os.Build.VERSION.SDK_INT >= 26) wv.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        webView = wv
        loaded = false
        wv.loadUrl("$ORIGIN/engine/index.html")
    }

    fun isStarted() = webView != null

    fun onReady() {
        loaded = true
        val q = ArrayList(pending); pending.clear()
        q.forEach { js -> webView?.evaluateJavascript(js, null) }
    }

    /** Run [js] now if the engine is ready, otherwise queue it until it is (main thread). */
    fun run(context: Context, js: String) {
        main.post {
            ensureStarted(context)
            if (loaded && webView != null) webView?.evaluateJavascript(js, null)
            else { if (pending.size > 20) pending.removeAt(0); pending.add(js) }
        }
    }

    fun eval(js: String, cb: ((String?) -> Unit)? = null) {
        main.post {
            val wv = webView
            if (wv == null) { cb?.invoke(null); return@post }
            wv.evaluateJavascript(js) { cb?.invoke(it) }
        }
    }

    fun restart(context: Context) {
        main.post {
            pending.clear()
            webView?.destroy()
            webView = null
            loaded = false
            ensureStarted(context)
        }
    }

    private fun configure(wv: WebView, app: Context) {
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            userAgentString = "$userAgentString OtodialAndroid/${BuildConfig.VERSION_NAME}"
        }
        wv.addJavascriptInterface(EngineBridge(app), "OtodialNative")
        wv.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                intercept(app, request)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

            override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
                Log.w(TAG, "engine renderer gone (crash=${detail.didCrash()}); restarting")
                try { view.destroy() } catch (_: Exception) {}
                webView = null
                loaded = false
                Engine.onEngineCrashed(app)
                main.postDelayed({ ensureStarted(app) }, 500)
                return true
            }
        }
        wv.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                val mic = ContextCompat.checkSelfPermission(app, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
                if (mic && request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) {
                    request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                } else request.deny()
            }

            override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                if (BuildConfig.DEBUG) Log.d(TAG, "${m.messageLevel()} ${m.message()}")
                return true
            }
        }
    }

    private fun intercept(app: Context, req: WebResourceRequest): WebResourceResponse? {
        val url = req.url
        if (url.host != "otodial.com") return null
        val path = url.path ?: "/"
        if (!path.startsWith("/engine/")) return null // /api, /fs-ws ... -> network
        val rel = path.removePrefix("/").ifEmpty { "engine/index.html" }
        return try {
            val type = when (rel.substringAfterLast('.')) {
                "html" -> "text/html"; "js" -> "application/javascript"; "css" -> "text/css"; else -> "application/octet-stream"
            }
            WebResourceResponse(type, "utf-8", app.assets.open(rel))
        } catch (_: Exception) {
            WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        }
    }
}
