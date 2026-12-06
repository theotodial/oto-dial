package com.otodial.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Restores the always-connected line after reboot / app update (only when that mode is on). */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (Prefs.loggedIn(context) && Prefs.keepAlive(context)) { CallService.sync(context); com.otodial.app.engine.Engine.start(context) }
        Push.refreshToken(context)
    }
}
