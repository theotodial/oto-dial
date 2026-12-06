package com.otodial.app

import android.content.Context
import android.util.Log
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging

/** FCM is optional: everything here is a no-op until google-services.json is in the build. */
object Push {
    fun available(c: Context): Boolean = try {
        BuildConfig.HAS_FCM && (FirebaseApp.getApps(c).isNotEmpty() || FirebaseApp.initializeApp(c) != null)
    } catch (_: Exception) { false }

    fun refreshToken(c: Context) {
        if (!available(c)) return
        try {
            FirebaseMessaging.getInstance().token.addOnSuccessListener { t -> onNewToken(c, t) }
        } catch (e: Exception) { Log.w("OtodialPush", "token failed: ${e.message}") }
    }

    fun onNewToken(c: Context, token: String) {
        Prefs.setFcmToken(c, token)
        if (Prefs.loggedIn(c) && Prefs.registeredFcmToken(c) != token) Backend.registerDevice(c, token)
    }

    fun onLogin(c: Context) {
        Prefs.setRegisteredFcmToken(c, null)
        val t = Prefs.fcmToken(c)
        if (t != null) Backend.registerDevice(c, t) else refreshToken(c)
    }
}
