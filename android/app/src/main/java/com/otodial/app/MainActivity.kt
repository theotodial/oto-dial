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
import com.otodial.app.ui.CallSurface
import com.otodial.app.ui.isDarkFor
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.browser.customtabs.CustomTabsIntent
import android.net.Uri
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
        themeMode = Prefs.themeMode(this)
        applySystemBars(isDarkFor(themeMode, isSystemDark()))
        unlocked = !Prefs.appLock(this) || DemoData.enabled

        persistSplashTheme(themeMode)
        val coldLaunch = savedInstanceState == null && intent?.action == Intent.ACTION_MAIN &&
            intent?.hasCategory(Intent.CATEGORY_LAUNCHER) == true && intent?.getStringExtra("scene") == null
        setContent {
            val call by Engine.call.collectAsState()
            var showLaunch by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(coldLaunch) }
            LaunchedEffect(call != null) {
                if (call != null) showLaunch = false
                else if (showLaunch) {
                    kotlinx.coroutines.delay(650)
                    showLaunch = false
                }
            }
            // Never block a ringing / live call behind the app lock.
            val locked = !unlocked && call == null
            // System-bar icon tint follows the APP theme (not the OS theme), and goes light over the dark call surface.
            val dark = isDarkFor(themeMode, isSystemInDarkTheme())
            val lightIcons = dark || (CallSurface.visible && call != null)
            LaunchedEffect(lightIcons) { applySystemBars(lightIcons) }
            OtodialTheme(themeMode) {
                androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier) {
                    AppRoot(vm, nav, locked, onUnlock = ::promptUnlock, themeMode = themeMode,
                        onThemeMode = { themeMode = it; Prefs.setThemeMode(this@MainActivity, it); persistSplashTheme(it) }, onGoogle = ::startGoogleSignIn)
                    androidx.compose.animation.AnimatedVisibility(visible = showLaunch && call == null,
                        enter = androidx.compose.animation.EnterTransition.None,
                        exit = androidx.compose.animation.fadeOut(androidx.compose.animation.core.tween(180))) {
                        com.otodial.app.ui.LaunchScreen()
                    }
                }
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

    override fun onResume() {
        super.onResume()
        // Custom Tab closed without a redirect (user pressed back): stop the spinner.
        if (oauthLaunched && !oauthHandled) vm.setGoogleBusy(false)
        oauthLaunched = false; oauthHandled = false
    }

    private var oauthLaunched = false
    private var oauthHandled = false

    private fun startGoogleSignIn() {
        val url = vm.googleSignInUrl()
        vm.clearAuthError()
        try {
            vm.setGoogleBusy(true)
            oauthLaunched = true; oauthHandled = false
            CustomTabsIntent.Builder().setShowTitle(true).setShareState(CustomTabsIntent.SHARE_STATE_OFF).build().launchUrl(this, Uri.parse(url))
        } catch (_: Exception) {
            try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (_: Exception) {
                vm.setGoogleBusy(false); oauthLaunched = false; vm.emitToast("No browser found for Google sign-in")
            }
        }
    }

    private fun persistSplashTheme(mode: String) {
        if (Build.VERSION.SDK_INT >= 33) {
            runCatching {
                splashScreen.setSplashScreenTheme(when (mode) {
                    "dark" -> R.style.Theme_Otodial_Splash_Dark
                    "light" -> R.style.Theme_Otodial_Splash_Light
                    else -> 0
                })
            }
        }
    }

    private fun isSystemDark() = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES

    private fun applySystemBars(lightIcons: Boolean) {
        val t = android.graphics.Color.TRANSPARENT
        val style = if (lightIcons) SystemBarStyle.dark(t) else SystemBarStyle.light(t, t)
        enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
    }

    override fun onStart() {
        super.onStart()
        vm.maybeRefreshToken()
        if (Prefs.appLock(this) && !DemoData.enabled && backgroundedAt > 0 && SystemClock.elapsedRealtime() - backgroundedAt > 60_000) unlocked = false
        if (vm.loggedIn.value && !DemoData.enabled) { Engine.start(this); vm.refreshAll() }
    }

    override fun onStop() {
        super.onStop()
        backgroundedAt = SystemClock.elapsedRealtime()
    }

    private fun handleIntent(i: Intent?) {
        i ?: return
        i.data?.takeIf { it.scheme == "otodial" && it.host == "oauth" }?.let { u ->
            oauthHandled = true
            vm.onGoogleCallback(u.getQueryParameter("code"), u.getQueryParameter("error"))
            i.data = null
            return
        }
        if (BuildConfig.DEBUG && DemoData.enabled) i.getStringExtra("scene")?.let { s ->
            when (s) {
                "contacts" -> nav = NavRequest(tab = Tab.PEOPLE)
                "recents" -> nav = NavRequest(tab = Tab.ACTIVITY)
                "messages" -> nav = NavRequest(tab = Tab.INBOX)
                "settings", "profile" -> nav = NavRequest(tab = Tab.PROFILE)
                "thread" -> nav = NavRequest(text = "+14155550142")
                "keypad" -> nav = NavRequest(dial = i.getStringExtra("number") ?: "4155550142")
                else -> DemoData.scene(s)
            }
        }
        when (i.action) {
            CallService.ACTION_ANSWER -> {
                // Answering without mic permission would connect a silent call: show the call UI, which asks for it first.
                if (ContextCompat.checkSelfPermission(this, android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED) Engine.answer(this)
                else vm.emitToast("Allow microphone access to answer")
                nav = NavRequest(showCall = true)
            }
            CallService.ACTION_SHOW_CALL -> nav = NavRequest(showCall = true)
            CallService.ACTION_OPEN_RECENTS -> { CallService.clearMissed(this); nav = NavRequest(tab = Tab.ACTIVITY) }
            ACTION_CALL_NUMBER -> i.getStringExtra("number")?.let { CallService.clearMissed(this); nav = NavRequest(dial = it, autoCall = true) }
            ACTION_TEXT_NUMBER -> i.getStringExtra("number")?.let { CallService.clearMissed(this); nav = NavRequest(text = it) }
            ACTION_KEYPAD -> nav = NavRequest(openDialer = true)
            ACTION_NEW_MESSAGE -> nav = NavRequest(text = "")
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
