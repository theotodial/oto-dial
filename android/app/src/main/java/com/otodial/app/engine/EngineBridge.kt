package com.otodial.app.engine

import android.content.Context
import android.webkit.JavascriptInterface
import com.otodial.app.Prefs
import org.json.JSONObject

/** `window.OtodialNative` inside the engine page. */
class EngineBridge(private val app: Context) {
    @JavascriptInterface
    fun getToken(): String = Prefs.authToken(app) ?: ""

    @JavascriptInterface
    fun onEngineEvent(json: String) {
        val ev = try { JSONObject(json) } catch (_: Exception) { return }
        Engine.onEvent(app, ev)
    }
}
