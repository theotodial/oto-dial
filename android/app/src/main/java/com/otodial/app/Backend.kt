package com.otodial.app

import android.content.Context
import android.os.Build
import android.util.Log
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/** Minimal native -> backend calls (device token registration, decline). Never blocks the UI thread. */
object Backend {
    private const val TAG = "OtodialApi"
    private val io = Executors.newSingleThreadExecutor()

    private fun request(c: Context, method: String, path: String, body: JSONObject?, token: String? = Prefs.authToken(c)): Int {
        if (token.isNullOrBlank()) return -1
        return try {
            val conn = (URL(BuildConfig.API_ORIGIN + path).openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = 10_000
                readTimeout = 15_000
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("User-Agent", "OtodialAndroid/${BuildConfig.VERSION_NAME}")
                if (body != null) {
                    doOutput = true
                    outputStream.use { it.write(body.toString().toByteArray()) }
                }
            }
            val code = conn.responseCode
            conn.disconnect()
            code
        } catch (e: Exception) {
            Log.w(TAG, "$method $path failed: ${e.message}")
            -1
        }
    }

    fun registerDevice(c: Context, fcmToken: String) = io.execute {
        val body = JSONObject()
            .put("token", fcmToken)
            .put("platform", "android")
            .put("appVersion", BuildConfig.VERSION_NAME)
            .put("deviceName", "${Build.MANUFACTURER} ${Build.MODEL}")
        val code = request(c, "POST", "/api/mobile/devices", body)
        if (code in 200..299) Prefs.setRegisteredFcmToken(c, fcmToken)
        Log.i(TAG, "registerDevice -> $code")
    }

    fun unregisterDevice(c: Context, authToken: String?) = io.execute {
        val t = Prefs.fcmToken(c) ?: return@execute
        request(c, "DELETE", "/api/mobile/devices", JSONObject().put("token", t), authToken)
        Prefs.setRegisteredFcmToken(c, null)
    }

    fun declineCall(c: Context, fsUuid: String?) = io.execute {
        if (fsUuid.isNullOrBlank()) return@execute
        val code = request(c, "POST", "/api/mobile/calls/decline", JSONObject().put("uuid", fsUuid))
        Log.i(TAG, "decline -> $code")
    }
}
