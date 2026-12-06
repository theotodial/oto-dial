package com.otodial.app

import android.app.KeyguardManager
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.WindowManager
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.runtime.*
import androidx.core.content.ContextCompat
import androidx.core.content.getSystemService
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.otodial.app.data.AppViewModel
import com.otodial.app.data.DemoData
import com.otodial.app.engine.Engine
import com.otodial.app.ui.AppRoot
import com.otodial.app.ui.NavRequest
import com.otodial.app.ui.OtodialTheme
import com.otodial.app.ui.Tab
import kotlinx.coroutines.launch

/**
 * Single native activity (Jetpack Compose). The splash is released on the first composed frame,
 * with a hard 1.2 s cap so the app can never stick on it (no network is needed to render: cached
 * session or the login screen is shown immediately; data refreshes in the background).
 */
class MainActivity : FragmentActivity() {
    private val vm: AppViewModel by viewModels()
    private var nav by mutableStateOf<NavRequest?>(null)
    private var unlocked by mutableStateOf(false)
    private var themeMode by mutableStateOf("system")
    private var firstFrame = false
    private var backgroundedAt = 0L
    private var prompting = false

    override fun onCreate(savedInstanceState: Bundle?) {
        if (BuildConfig.DEBUG && intent?.getBooleanExtra("demo", false) == true) DemoData.enabled = true
        val splash = installSplashScreen()
        val t0 = SystemClock.elapsedRealtime()
        splash.setKeepOnScreenCondition { !firstFrame && SystemClock.elapsedRealtime() - t0 < 1200 }
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(statusBarStyle = SystemBarStyle.auto(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.auto(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT))
        themeMode = Prefs.themeMode(this)
        unlocked = !Prefs.appLock(this) || DemoData.enabled

        setContent {
            val call by Engine.call.collectAsState()
            // Never block a ringing / live call behind the app lock.
            val locked = !unlocked && call == null
            OtodialTheme(themeMode) {
                AppRoot(vm, nav, locked, onUnlock = ::promptUnlock, themeMode = themeMode,
                    onThemeMode = { themeMode = it; Prefs.setThemeMode(this, it) })
            }
            LaunchedEffect(Unit) { firstFrame = true }
        }

        if (!DemoData.enabled) Engine.start(this)
        Push.refreshToken(this)
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                Engine.call.collect { c -> setShowOverLock(c != null && c.isLive) }
            }
        }
        handleIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    override fun onStart() {
        super.onStart()
        if (Prefs.appLock(this) && !DemoData.enabled && backgroundedAt > 0 && SystemClock.elapsedRealtime() - backgroundedAt > 60_000) unlocked = false
        if (vm.loggedIn.value && !DemoData.enabled) { Engine.start(this); vm.refreshAll() }
    }

    override fun onStop() {
        super.onStop()
        backgroundedAt = SystemClock.elapsedRealtime()
    }

    private fun handleIntent(i: Intent?) {
        i ?: return
        if (BuildConfig.DEBUG && DemoData.enabled) i.getStringExtra("scene")?.let { s ->
            when (s) {
                "contacts" -> nav = NavRequest(tab = Tab.CONTACTS)
                "recents" -> nav = NavRequest(tab = Tab.RECENTS)
                "messages" -> nav = NavRequest(tab = Tab.MESSAGES)
                "settings" -> nav = NavRequest(tab = Tab.SETTINGS)
                "thread" -> nav = NavRequest(text = "+14155550142")
                "keypad" -> nav = NavRequest(dial = i.getStringExtra("number") ?: "4155550142")
                else -> DemoData.scene(s)
            }
        }
        when (i.action) {
            CallService.ACTION_ANSWER -> { Engine.answer(this); nav = NavRequest(showCall = true) }
            CallService.ACTION_SHOW_CALL -> nav = NavRequest(showCall = true)
            CallService.ACTION_OPEN_RECENTS -> { CallService.clearMissed(this); nav = NavRequest(tab = Tab.RECENTS) }
            ACTION_CALL_NUMBER -> i.getStringExtra("number")?.let { CallService.clearMissed(this); nav = NavRequest(dial = it, autoCall = true) }
            ACTION_TEXT_NUMBER -> i.getStringExtra("number")?.let { CallService.clearMissed(this); nav = NavRequest(text = it) }
            ACTION_KEYPAD -> nav = NavRequest(tab = Tab.KEYPAD)
            ACTION_NEW_MESSAGE -> nav = NavRequest(tab = Tab.MESSAGES)
            Intent.ACTION_DIAL, Intent.ACTION_VIEW, Intent.ACTION_CALL -> i.data?.takeIf { it.scheme == "tel" }?.schemeSpecificPart?.let {
                nav = NavRequest(dial = it)
            }
        }
    }

    private fun setShowOverLock(on: Boolean) {
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(on); setTurnScreenOn(on)
        } else {
            @Suppress("DEPRECATION")
            val f = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            if (on) window.addFlags(f) else window.clearFlags(f)
        }
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    /** Biometric / device-credential unlock for the optional app lock. */
    private fun promptUnlock() {
        if (unlocked || prompting) return
        val auth = BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL
        if (BiometricManager.from(this).canAuthenticate(auth) != BiometricManager.BIOMETRIC_SUCCESS) { unlocked = true; return }
        prompting = true
        val prompt = BiometricPrompt(this, ContextCompat.getMainExecutor(this), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) { prompting = false; unlocked = true }
            override fun onAuthenticationError(code: Int, msg: CharSequence) { prompting = false }
            override fun onAuthenticationFailed() {}
        })
        prompt.authenticate(BiometricPrompt.PromptInfo.Builder().setTitle("Unlock Otodial").setSubtitle("Confirm it's you")
            .setAllowedAuthenticators(auth).build())
    }

    companion object {
        const val ACTION_CALL_NUMBER = "com.otodial.app.CALL_NUMBER"
        const val ACTION_TEXT_NUMBER = "com.otodial.app.TEXT_NUMBER"
        const val ACTION_KEYPAD = "com.otodial.app.KEYPAD"
        const val ACTION_NEW_MESSAGE = "com.otodial.app.NEW_MESSAGE"
    }
}
