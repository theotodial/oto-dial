package com.otodial.app

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.otodial.app.engine.Engine

/**
 * High-priority FCM data messages from the backend (fsTelephonyService):
 *   type=incoming_call {uuid, caller, did, ts} -> ring now + wake the call engine so FreeSWITCH can bridge
 *   type=call_cancel   {uuid, reason}          -> caller hung up / answered elsewhere -> stop ringing
 */
class PushService : FirebaseMessagingService() {
    override fun onNewToken(token: String) = Push.onNewToken(applicationContext, token)

    override fun onMessageReceived(message: RemoteMessage) {
        val d = message.data
        if (!Prefs.loggedIn(this)) return
        when (d["type"]) {
            "incoming_call" -> {
                val sentAt = d["ts"]?.toLongOrNull() ?: 0L
                if (sentAt > 0 && System.currentTimeMillis() - sentAt > 45_000) return // stale (phone was offline)
                android.os.Handler(mainLooper).post {
                    Engine.onPushIncoming(applicationContext, d["uuid"], d["caller"] ?: "Unknown", d["did"])
                }
            }
            "call_cancel" -> android.os.Handler(mainLooper).post {
                Engine.onPushCancel(applicationContext, d["uuid"], d["reason"] ?: "ended")
            }
        }
    }
}
