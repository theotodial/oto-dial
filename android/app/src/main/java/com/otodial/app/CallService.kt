package com.otodial.app

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.Ringtone
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.getSystemService
import com.otodial.app.engine.ActiveCall
import com.otodial.app.engine.CallState
import com.otodial.app.engine.Engine
import com.otodial.app.engine.EngineHost

/**
 * Foreground service: keeps the process (and the call engine) alive and renders the system-facing
 * side of the current call from [Engine.call]:
 *  - incoming: CallStyle notification (Accept / Decline) + full-screen intent for the lock screen,
 *    looping ringtone + vibration honouring the ringer mode
 *  - in call: ongoing CallStyle notification with Hang up + chronometer
 *  - idle: optional "Always connected" line (Settings) so calls ring even without push
 */
class CallService : Service() {
    private var ringtone: Ringtone? = null
    private var vibrating = false
    private var cpuLock: PowerManager.WakeLock? = null
    private var promoted = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        EngineHost.ensureStarted(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Started via startForegroundService(): Android kills the app (ForegroundServiceDidNotStartInTimeException)
        // unless startForeground() runs within a few seconds, even if the call already ended in between
        // (e.g. an instant dial failure or a push "call_cancel"). Always promote first, then render.
        if (!promoted) {
            val c = Engine.current()
            if (c != null && c.isIncoming && !c.answered) startFg(buildIncoming(c), fgType(phone = true, mic = false))
            else if (c != null) startFg(buildOngoing(c), fgType(phone = true, mic = true))
            else startFg(buildLineReady(), fgType(phone = false, mic = false, special = true))
        }
        render()
        return if (Prefs.keepAlive(this) && Prefs.loggedIn(this)) START_STICKY else START_NOT_STICKY
    }

    override fun onDestroy() {
        stopRingingNow()
        releaseCpu()
        instance = null
        super.onDestroy()
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (Engine.current() == null && !(Prefs.keepAlive(this) && Prefs.loggedIn(this))) stopSelfSafely()
        super.onTaskRemoved(rootIntent)
    }

    fun render() = try { renderInner() } catch (e: Exception) { Log.e(TAG, "render failed", e) }

    private fun renderInner() {
        val c = Engine.current()
        when {
            c != null && c.isIncoming && !c.answered -> {
                startFg(buildIncoming(c), fgType(phone = true, mic = false))
                startRinging()
                acquireCpu()
            }
            c != null -> {
                stopRingingNow()
                startFg(buildOngoing(c), fgType(phone = true, mic = true))
                acquireCpu()
            }
            else -> {
                stopRingingNow()
                releaseCpu()
                if (Prefs.keepAlive(this) && Prefs.loggedIn(this)) startFg(buildLineReady(), fgType(phone = false, mic = false, special = true))
                else stopSelfSafely()
            }
        }
    }

    private fun stopSelfSafely() {
        promoted = false
        try { ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE) } catch (_: Exception) {}
        stopSelf()
    }

    private fun fgType(phone: Boolean, mic: Boolean, special: Boolean = false): Int {
        var t = 0
        if (Build.VERSION.SDK_INT >= 29 && phone) t = t or ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL
        if (Build.VERSION.SDK_INT >= 30 && mic && ContextCompat.checkSelfPermission(this, android.Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
            t = t or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        if (Build.VERSION.SDK_INT >= 34 && special) t = t or ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        return t
    }

    private fun startFg(n: Notification, type: Int) {
        promoted = true
        try {
            ServiceCompat.startForeground(this, NOTIF_ID, n, type)
        } catch (e: Exception) {
            Log.w(TAG, "startForeground(type=$type) failed: ${e.message}")
            val noMic = if (Build.VERSION.SDK_INT >= 30) type and ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE.inv() else type
            try { ServiceCompat.startForeground(this, NOTIF_ID, n, noMic) } catch (e2: Exception) {
                Log.e(TAG, "startForeground fallback failed: ${e2.message}")
                try { NotificationManagerCompat.from(this).notify(NOTIF_ID, n) } catch (_: SecurityException) {}
            }
        }
    }

    private fun person(c: ActiveCall) = Person.Builder().setName(displayName(c)).setImportant(true).build()

    private fun activityIntent(action: String, req: Int): PendingIntent {
        val i = Intent(this, MainActivity::class.java).setAction(action)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return PendingIntent.getActivity(this, req, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun broadcast(action: String, req: Int): PendingIntent =
        PendingIntent.getBroadcast(this, req, Intent(this, ActionReceiver::class.java).setAction(action),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    private fun buildIncoming(c: ActiveCall): Notification {
        val full = activityIntent(ACTION_SHOW_CALL, 4)
        return NotificationCompat.Builder(this, OtodialApp.CH_INCOMING)
            .setSmallIcon(R.drawable.ic_stat_call)
            .setColor(getColor(R.color.brand_accent))
            .setContentTitle(displayName(c))
            .setContentText(getString(R.string.incoming_text, c.did?.let { formatNumber(it) } ?: "Otodial"))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setContentIntent(full)
            .setFullScreenIntent(full, true)
            .setStyle(NotificationCompat.CallStyle.forIncomingCall(person(c), broadcast(ACTION_DECLINE, 3), activityIntent(ACTION_ANSWER, 2)))
            .build()
    }

    private fun buildOngoing(c: ActiveCall): Notification {
        val b = NotificationCompat.Builder(this, OtodialApp.CH_ONGOING)
            .setSmallIcon(R.drawable.ic_stat_call)
            .setColor(getColor(R.color.brand_accent))
            .setContentTitle(displayName(c))
            .setContentText(when (c.state) {
                CallState.ACTIVE -> if (c.held) getString(R.string.on_hold) else getString(R.string.ongoing_active)
                CallState.RINGING -> getString(R.string.ringing)
                else -> getString(R.string.ongoing_dialing)
            })
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setContentIntent(activityIntent(ACTION_SHOW_CALL, 6))
            .setStyle(NotificationCompat.CallStyle.forOngoingCall(person(c), broadcast(ACTION_HANGUP, 5)))
        if (c.state == CallState.ACTIVE && c.connectedAtElapsed > 0) {
            b.setUsesChronometer(true).setWhen(System.currentTimeMillis() - (SystemClock.elapsedRealtime() - c.connectedAtElapsed))
        }
        return b.build()
    }

    private fun buildLineReady(): Notification =
        NotificationCompat.Builder(this, OtodialApp.CH_SERVICE)
            .setSmallIcon(R.drawable.ic_stat_call)
            .setColor(getColor(R.color.brand_accent))
            .setContentTitle(getString(R.string.line_ready_title))
            .setContentText(getString(R.string.line_ready_text))
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setOngoing(true)
            .setSilent(true)
            .setShowWhen(false)
            .setContentIntent(activityIntent(Intent.ACTION_MAIN, 7))
            .build()

    private fun startRinging() {
        if (ringtone?.isPlaying == true || vibrating) return
        val am = getSystemService<AudioManager>() ?: return
        val mode = am.ringerMode
        if (mode == AudioManager.RINGER_MODE_NORMAL) {
            try {
                val uri = RingtoneManager.getActualDefaultRingtoneUri(this, RingtoneManager.TYPE_RINGTONE)
                    ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
                ringtone = RingtoneManager.getRingtone(this, uri)?.apply {
                    audioAttributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
                    if (Build.VERSION.SDK_INT >= 28) isLooping = true
                    play()
                }
            } catch (e: Exception) { Log.w(TAG, "ringtone failed: ${e.message}") }
        }
        if (mode != AudioManager.RINGER_MODE_SILENT && Prefs.vibrateOnRing(this)) {
            vibrator()?.let {
                it.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 800, 600, 800, 1400), 0),
                    AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build())
                vibrating = true
            }
        }
    }

    fun stopRingingNow() {
        try { ringtone?.stop() } catch (_: Exception) {}
        ringtone = null
        if (vibrating) { vibrator()?.cancel(); vibrating = false }
    }

    private fun vibrator(): Vibrator? =
        if (Build.VERSION.SDK_INT >= 31) getSystemService<VibratorManager>()?.defaultVibrator else @Suppress("DEPRECATION") getSystemService()

    private fun acquireCpu() {
        if (cpuLock?.isHeld == true) return
        cpuLock = getSystemService<PowerManager>()?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "otodial:call")?.apply { acquire(4 * 60 * 60 * 1000L) }
    }

    private fun releaseCpu() {
        cpuLock?.let { if (it.isHeld) it.release() }
        cpuLock = null
    }

    companion object {
        private const val TAG = "OtodialCall"
        const val NOTIF_ID = 4201
        const val MISSED_ID = 4202
        const val ACTION_ANSWER = "com.otodial.app.ANSWER"
        const val ACTION_DECLINE = "com.otodial.app.DECLINE"
        const val ACTION_HANGUP = "com.otodial.app.HANGUP"
        const val ACTION_SHOW_CALL = "com.otodial.app.SHOW_CALL"
        const val ACTION_OPEN_RECENTS = "com.otodial.app.OPEN_RECENTS"

        @Volatile var instance: CallService? = null
        private val main = Handler(Looper.getMainLooper())

        fun displayName(c: ActiveCall) = c.name?.takeIf { it.isNotBlank() } ?: formatNumber(c.number)

        fun formatNumber(raw: String): String {
            val d = raw.filter { it.isDigit() }
            val ten = when {
                d.length == 11 && d.startsWith("1") -> d.substring(1)
                d.length == 10 -> d
                else -> return raw.ifBlank { "Unknown" }
            }
            return "(${ten.substring(0, 3)}) ${ten.substring(3, 6)}-${ten.substring(6)}"
        }

        /** Re-render from Engine state (starts the service if a call or keep-alive needs it). */
        fun sync(c: Context) {
            val app = c.applicationContext
            instance?.let { svc -> main.post { svc.render() }; return }
            if (Engine.current() == null && !(Prefs.keepAlive(app) && Prefs.loggedIn(app))) return
            try {
                ContextCompat.startForegroundService(app, Intent(app, CallService::class.java))
            } catch (e: Exception) {
                Log.w(TAG, "cannot start CallService: ${e.message}")
            }
        }

        fun stopRinging() = main.post { instance?.stopRingingNow() }

        fun postMissed(c: Context, call: ActiveCall) {
            val open = PendingIntent.getActivity(c, 8, Intent(c, MainActivity::class.java).setAction(ACTION_OPEN_RECENTS)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            val callBack = PendingIntent.getActivity(c, 9, Intent(c, MainActivity::class.java).setAction(MainActivity.ACTION_CALL_NUMBER)
                .putExtra("number", call.number).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            val text = PendingIntent.getActivity(c, 10, Intent(c, MainActivity::class.java).setAction(MainActivity.ACTION_TEXT_NUMBER)
                .putExtra("number", call.number).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            val n = NotificationCompat.Builder(c, OtodialApp.CH_MISSED)
                .setSmallIcon(R.drawable.ic_stat_missed)
                .setColor(c.getColor(R.color.missed))
                .setContentTitle(c.getString(R.string.missed_title))
                .setContentText(displayName(call))
                .setCategory(NotificationCompat.CATEGORY_MISSED_CALL)
                .setAutoCancel(true)
                .setContentIntent(open)
                .addAction(R.drawable.ic_stat_call, c.getString(R.string.call_back), callBack)
                .addAction(R.drawable.ic_stat_message, c.getString(R.string.message), text)
                .build()
            try { NotificationManagerCompat.from(c).notify(MISSED_ID, n) } catch (_: SecurityException) {}
        }

        fun clearMissed(c: Context) = c.getSystemService<NotificationManager>()?.cancel(MISSED_ID)
    }
}
