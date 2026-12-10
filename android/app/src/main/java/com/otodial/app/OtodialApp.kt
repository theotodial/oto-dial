package com.otodial.app

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build
import androidx.core.content.getSystemService

class OtodialApp : Application() {
    override fun onCreate() {
        super.onCreate()
        installCrashGuard()
        createChannels()
        Push.refreshToken(this)
        try { com.otodial.app.telecom.TelecomBridge.register(this) } catch (_: Throwable) {}
    }

    /**
     * Global crash guard: records the stack (first app frames) so it's reported on the next launch,
     * makes sure no ringing/foreground state is left behind, then lets the platform handler finish.
     */
    private fun installCrashGuard() {
        val prev = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            try {
                val sw = java.io.StringWriter(); e.printStackTrace(java.io.PrintWriter(sw))
                val lines = sw.toString().lines()
                val trace = (lines.take(4) + lines.filter { it.contains("com.otodial") }.take(10)).distinct().joinToString("\n")
                Prefs.setLastCrash(this, "[${t.name}] $trace".take(2400))
                try { com.otodial.app.CallAudio.stop(this) } catch (_: Throwable) {}
            } catch (_: Throwable) {}
            prev?.uncaughtException(t, e)
        }
        Prefs.lastCrash(this)?.let { Backend.reportCrash(this, it) }
    }

    private fun createChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService<NotificationManager>() ?: return
        // Ringtone + vibration are driven by CallService (looping, ringer-mode aware), so the channel is silent.
        val incoming = NotificationChannel(CH_INCOMING, getString(R.string.ch_incoming), NotificationManager.IMPORTANCE_HIGH).apply {
            description = getString(R.string.ch_incoming_desc)
            setSound(null, null)
            enableVibration(false)
            lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
            setBypassDnd(false)
        }
        val ongoing = NotificationChannel(CH_ONGOING, getString(R.string.ch_ongoing), NotificationManager.IMPORTANCE_DEFAULT).apply {
            setSound(null, null)
            enableVibration(false)
            lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
        }
        val service = NotificationChannel(CH_SERVICE, getString(R.string.ch_service), NotificationManager.IMPORTANCE_MIN).apply {
            description = getString(R.string.ch_service_desc)
            setShowBadge(false)
            setSound(null, null)
        }
        val missed = NotificationChannel(CH_MISSED, getString(R.string.ch_missed), NotificationManager.IMPORTANCE_DEFAULT)
        nm.createNotificationChannels(listOf(incoming, ongoing, service, missed))
    }

    companion object {
        const val CH_INCOMING = "incoming_calls"
        const val CH_ONGOING = "ongoing_call"
        const val CH_SERVICE = "line_status"
        const val CH_MISSED = "missed_calls"
    }
}
