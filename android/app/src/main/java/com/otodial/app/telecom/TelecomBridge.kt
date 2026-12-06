package com.otodial.app.telecom

import android.content.ComponentName
import android.content.Context
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Bundle
import android.telecom.CallAudioState
import android.telecom.Connection
import android.telecom.ConnectionRequest
import android.telecom.ConnectionService
import android.telecom.DisconnectCause
import android.telecom.PhoneAccount
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import android.util.Log
import androidx.core.content.getSystemService
import com.otodial.app.CallAudio
import com.otodial.app.CallService
import com.otodial.app.Prefs
import com.otodial.app.R
import com.otodial.app.engine.ActiveCall
import com.otodial.app.engine.CallState
import com.otodial.app.engine.Engine

/**
 * Android Telecom integration (self-managed ConnectionService): Bluetooth headset / car / watch
 * answer + hang-up buttons, proper audio focus & routing, and correct behaviour next to cellular
 * calls. Best-effort: if Telecom refuses (or the user turns it off in Settings) calls still work
 * through the app's own notification + AudioManager path.
 */
object TelecomBridge {
    private const val TAG = "OtodialTelecom"
    @Volatile var connection: OtoConnection? = null
        internal set
    @Volatile private var registered = false

    fun handle(c: Context) = PhoneAccountHandle(ComponentName(c, OtoConnectionService::class.java), "otodial")

    private fun enabled(c: Context) = Prefs.useTelecom(c)

    fun register(c: Context) {
        if (!enabled(c)) return
        try {
            val tm = c.getSystemService<TelecomManager>() ?: return
            val acct = PhoneAccount.builder(handle(c), "Otodial")
                .setCapabilities(PhoneAccount.CAPABILITY_SELF_MANAGED)
                .addSupportedUriScheme(PhoneAccount.SCHEME_TEL)
                .addSupportedUriScheme(PhoneAccount.SCHEME_SIP)
                .setIcon(Icon.createWithResource(c, R.drawable.ic_stat_call))
                .setShortDescription("Otodial calls")
                .build()
            tm.registerPhoneAccount(acct)
            registered = true
        } catch (e: Exception) {
            Log.w(TAG, "registerPhoneAccount failed: ${e.message}")
            registered = false
        }
    }

    fun addIncoming(c: Context, number: String) {
        if (!enabled(c) || connection != null) return
        if (!registered) register(c)
        if (!registered) return
        try {
            val extras = Bundle().apply {
                putParcelable(TelecomManager.EXTRA_INCOMING_CALL_ADDRESS, Uri.fromParts(PhoneAccount.SCHEME_TEL, number, null))
            }
            c.getSystemService<TelecomManager>()?.addNewIncomingCall(handle(c), extras)
        } catch (e: Exception) {
            Log.w(TAG, "addNewIncomingCall failed: ${e.message}")
        }
    }

    fun placeOutgoing(c: Context, number: String) {
        if (!enabled(c) || connection != null) return
        if (!registered) register(c)
        if (!registered) return
        try {
            val tm = c.getSystemService<TelecomManager>() ?: return
            if (!tm.isOutgoingCallPermitted(handle(c))) return
            val extras = Bundle().apply { putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, handle(c)) }
            tm.placeCall(Uri.fromParts(PhoneAccount.SCHEME_TEL, number, null), extras)
        } catch (e: Exception) {
            Log.w(TAG, "placeCall failed: ${e.message}")
        }
    }

    fun onAnswering() { /* becomes ACTIVE when media is up (onActive) */ }

    fun onRemoteRinging() { /* outgoing connection stays DIALING until answered */ }

    fun onActive() {
        connection?.let { if (it.state != Connection.STATE_ACTIVE) it.setActive() }
    }

    fun onHoldChanged(on: Boolean) {
        connection?.let { if (on) it.setOnHold() else it.setActive() }
    }

    fun onEnded(call: ActiveCall) {
        val conn = connection ?: return
        connection = null
        val cause = when {
            call.declined -> DisconnectCause(DisconnectCause.REJECTED)
            call.isIncoming && !call.answered -> DisconnectCause(DisconnectCause.MISSED)
            call.error != null -> DisconnectCause(DisconnectCause.ERROR, call.error)
            else -> DisconnectCause(DisconnectCause.LOCAL)
        }
        try {
            conn.setDisconnected(cause)
            conn.destroy()
        } catch (_: Exception) {}
    }

    @Suppress("DEPRECATION")
    fun setRoute(route: Int): Boolean {
        val conn = connection ?: return false
        return try { conn.setAudioRoute(route); true } catch (_: Exception) { false }
    }

    fun audioState(): CallAudioState? = connection?.callAudioStateCompat()
}

class OtoConnection(private val ctx: Context, val incoming: Boolean) : Connection() {
    init {
        connectionProperties = PROPERTY_SELF_MANAGED
        connectionCapabilities = CAPABILITY_HOLD or CAPABILITY_SUPPORT_HOLD or CAPABILITY_MUTE
        audioModeIsVoip = true
    }

    @Suppress("DEPRECATION")
    fun callAudioStateCompat(): CallAudioState? = callAudioState

    override fun onAnswer() = Engine.answer(ctx)
    override fun onAnswer(videoState: Int) = Engine.answer(ctx)
    override fun onReject() = Engine.decline(ctx)
    override fun onDisconnect() = Engine.hangup(ctx)
    override fun onAbort() = Engine.hangup(ctx)
    override fun onHold() = Engine.setHold(true)
    override fun onUnhold() = Engine.setHold(false)
    override fun onPlayDtmfTone(c: Char) = Engine.dtmf(c)
    override fun onShowIncomingCallUi() = CallService.sync(ctx)

    @Deprecated("Deprecated in Java")
    override fun onCallAudioStateChanged(state: CallAudioState?) {
        state?.let { CallAudio.onTelecomAudioState(ctx, it) }
    }
}

class OtoConnectionService : ConnectionService() {
    override fun onCreateIncomingConnection(acct: PhoneAccountHandle?, request: ConnectionRequest?): Connection {
        val c = OtoConnection(applicationContext, incoming = true)
        val cur = Engine.current()
        val addr = request?.extras?.getParcelable<Uri>(TelecomManager.EXTRA_INCOMING_CALL_ADDRESS)
            ?: Uri.fromParts(PhoneAccount.SCHEME_TEL, cur?.number ?: "", null)
        c.setAddress(addr, TelecomManager.PRESENTATION_ALLOWED)
        cur?.name?.let { c.setCallerDisplayName(it, TelecomManager.PRESENTATION_ALLOWED) }
        if (cur == null || !cur.isLive) {
            c.setDisconnected(DisconnectCause(DisconnectCause.MISSED)); c.destroy(); return c
        }
        c.setRinging()
        TelecomBridge.connection = c
        return c
    }

    override fun onCreateIncomingConnectionFailed(acct: PhoneAccountHandle?, request: ConnectionRequest?) {
        // Telecom refused (e.g. emergency call). Our own notification still rings.
        Log.w("OtodialTelecom", "incoming connection refused by Telecom")
    }

    override fun onCreateOutgoingConnection(acct: PhoneAccountHandle?, request: ConnectionRequest?): Connection {
        val c = OtoConnection(applicationContext, incoming = false)
        c.setAddress(request?.address, TelecomManager.PRESENTATION_ALLOWED)
        val cur = Engine.current()
        if (cur == null || !cur.isLive) {
            c.setDisconnected(DisconnectCause(DisconnectCause.CANCELED)); c.destroy(); return c
        }
        if (cur.state == CallState.ACTIVE) c.setActive() else c.setDialing()
        TelecomBridge.connection = c
        return c
    }

    override fun onCreateOutgoingConnectionFailed(acct: PhoneAccountHandle?, request: ConnectionRequest?) {
        Log.w("OtodialTelecom", "outgoing connection refused by Telecom (continuing without it)")
    }
}
