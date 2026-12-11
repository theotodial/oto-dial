package com.otodial.admin

import android.graphics.Color
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import com.otodial.admin.data.AdminApi
import com.otodial.admin.data.AdminStore
import com.otodial.admin.data.Session
import com.otodial.admin.ui.AdminTheme
import com.otodial.admin.ui.AppRoot

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        super.onCreate(savedInstanceState)
        val session = Session(this)
        setContent {
            val scope = rememberCoroutineScope()
            val store = remember {
                lateinit var s: AdminStore
                s = AdminStore(AdminApi({ session.token }, { runOnUiThread { if (s.signedIn) s.signOut("Your admin session expired. Please sign in again.") } }), session, scope)
                s
            }
            val dark = when (store.themeMode) { "light" -> false; "dark" -> true; else -> isSystemInDarkTheme() }
            val overHero = !store.signedIn
            DisposableEffect(dark, overHero) {
                // Status/nav icons: dark icons on light surfaces, light icons on dark (and over the indigo sign-in band).
                val nav = if (dark) SystemBarStyle.dark(Color.TRANSPARENT) else SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
                val status = if (dark || overHero) SystemBarStyle.dark(Color.TRANSPARENT) else nav
                enableEdgeToEdge(statusBarStyle = status, navigationBarStyle = nav)
                onDispose {}
            }
            AdminTheme(dark) { AppRoot(store, { session.token }, { session.profileJson }) }
        }
    }
}
