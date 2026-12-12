package com.otodial.app

import android.content.Context

/** Small native-side store: auth token (for push registration / decline), UI theme, keep-alive mode. */
object Prefs {
    private const val FILE = "otodial_native"
    private fun sp(c: Context) = c.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    fun authToken(c: Context): String? = sp(c).getString("auth_token", null)
    fun setAuthToken(c: Context, token: String?) = sp(c).edit().apply {
        if (token.isNullOrBlank()) remove("auth_token") else putString("auth_token", token)
    }.apply()

    fun fcmToken(c: Context): String? = sp(c).getString("fcm_token", null)
    fun setFcmToken(c: Context, t: String?) = sp(c).edit().putString("fcm_token", t).apply()

    fun registeredFcmToken(c: Context): String? = sp(c).getString("fcm_registered", null)
    fun setRegisteredFcmToken(c: Context, t: String?) = sp(c).edit().putString("fcm_registered", t).apply()

    /** "always" = keep a foreground service + SIP registration alive; "push" = rely on FCM. */
    fun keepAlive(c: Context): Boolean = sp(c).getBoolean("keep_alive", !BuildConfig.HAS_FCM)
    fun setKeepAlive(c: Context, on: Boolean) = sp(c).edit().putBoolean("keep_alive", on).apply()


    fun vibrateOnRing(c: Context) = sp(c).getBoolean("vibrate_ring", true)
    fun setVibrateOnRing(c: Context, on: Boolean) = sp(c).edit().putBoolean("vibrate_ring", on).apply()

    fun haptics(c: Context) = sp(c).getBoolean("haptics", true)
    fun setHaptics(c: Context, on: Boolean) = sp(c).edit().putBoolean("haptics", on).apply()

    fun appLock(c: Context) = sp(c).getBoolean("app_lock", false)
    fun setAppLock(c: Context, on: Boolean) = sp(c).edit().putBoolean("app_lock", on).apply()

    /** "system" | "light" | "dark" */
    fun themeMode(c: Context) = sp(c).getString("theme_mode", "system") ?: "system"
    fun setThemeMode(c: Context, m: String) = sp(c).edit().putString("theme_mode", m).apply()

    fun onboarded(c: Context) = sp(c).getBoolean("onboarded", false)
    fun setOnboarded(c: Context, on: Boolean) = sp(c).edit().putBoolean("onboarded", on).apply()

    /** Last inbox thread list (JSON) so the Inbox paints instantly on launch, then refreshes in the background. */
    fun threadsCache(c: Context): String? = sp(c).getString("threads_cache", null)
    fun setThreadsCache(c: Context, v: String?) = sp(c).edit().apply { if (v == null) remove("threads_cache") else putString("threads_cache", v) }.apply()

    fun userJson(c: Context): String? = sp(c).getString("user_json", null)
    fun setUserJson(c: Context, j: String?) = sp(c).edit().putString("user_json", j).apply()

    fun useTelecom(c: Context) = sp(c).getBoolean("use_telecom", true)
    fun setUseTelecom(c: Context, on: Boolean) = sp(c).edit().putBoolean("use_telecom", on).apply()

    /** Speed dial: digit (2-9) -> "name|number" */
    fun speedDial(c: Context, digit: Int): String? = sp(c).getString("speed_$digit", null)
    fun setSpeedDial(c: Context, digit: Int, v: String?) = sp(c).edit().apply { if (v == null) remove("speed_$digit") else putString("speed_$digit", v) }.apply()

    fun favorites(c: Context): String = sp(c).getString("favorites", "[]") ?: "[]"
    fun setFavorites(c: Context, json: String) = sp(c).edit().putString("favorites", json).apply()

    fun lastDialed(c: Context): String? = sp(c).getString("last_dialed", null)
    fun setLastDialed(c: Context, n: String) = sp(c).edit().putString("last_dialed", n).apply()

    fun loggedIn(c: Context) = !authToken(c).isNullOrBlank()

    // Auth method ("google" | "email") and token age, for the sliding session refresh + Profile screen.
    fun authMethod(c: Context): String? = sp(c).getString("auth_method", null)
    fun setAuthMethod(c: Context, m: String?) = sp(c).edit().putString("auth_method", m).apply()
    fun tokenSavedAt(c: Context): Long = sp(c).getLong("token_saved_at", 0L)
    fun setTokenSavedAt(c: Context, t: Long) = sp(c).edit().putLong("token_saved_at", t).apply()
    fun googleOnly(c: Context): Boolean = sp(c).getBoolean("google_only", false)
    fun setGoogleOnly(c: Context, on: Boolean) = sp(c).edit().putBoolean("google_only", on).apply()
    // PKCE verifier for an in-flight Google sign-in (survives the Custom Tab round trip / process death).
    fun oauthVerifier(c: Context): String? = sp(c).getString("oauth_verifier", null)
    fun setOauthVerifier(c: Context, v: String?) = sp(c).edit().putString("oauth_verifier", v).apply()
    // Last crash (reported once to the server's client log on next launch).
    fun lastCrash(c: Context): String? = sp(c).getString("last_crash", null)
    fun setLastCrash(c: Context, v: String?) = sp(c).edit().putString("last_crash", v).commit()
    /** Set right after signup: MainShell opens the guided setup checklist (verify email, plan, number, identity) once. */
    fun setupPending(c: Context) = sp(c).getBoolean("setup_pending", false)
    fun setSetupPending(c: Context, on: Boolean) = sp(c).edit().putBoolean("setup_pending", on).apply()
    fun preferredCallerId(c: Context): String? = sp(c).getString("caller_id", null)
    fun setPreferredCallerId(c: Context, v: String?) = sp(c).edit().putString("caller_id", v).apply()
}
