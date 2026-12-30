package com.otodial.app.engine

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import com.otodial.app.Backend
import com.otodial.app.CallAudio
import com.otodial.app.CallService
import com.otodial.app.ContactsHelper
import com.otodial.app.Prefs
import com.otodial.app.telecom.TelecomBridge
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONObject
import com.otodial.app.data.str
import com.otodial.app.data.txt

enum class CallState { INCOMING, DIALING, RINGING, CONNECTING, ACTIVE, ENDED }

data class ActiveCall(
    val id: String,
    val direction: String, // inbound | outbound
    val number: String,
    val name: String? = null,
    val did: String? = null,
    val state: CallState,
    val muted: Boolean = false,
    val held: Boolean = false,
    val connectedAtElapsed: Long = 0L,
    val error: String? = null,
    val fsUuid: String? = null,
    val fromPush: Boolean = false,
    val engineSession: Boolean = false,
    val answered: Boolean = false,
    val declined: Boolean = false,
    val startedAtElapsed: Long = SystemClock.elapsedRealtime(),
) {
    val isIncoming get() = direction == "inbound"
    val isLive get() = state != CallState.ENDED
}

data class Quality(val level: Int, val rttMs: Int?, val jitterMs: Int?, val lossPct: Double, val path: String? = null) {
    val label get() = when (level) { 4 -> "Excellent"; 3 -> "Good"; 2 -> "Fair"; else -> "Poor" }
}

/**
 * Native call manager. Single source of truth for the current call, consumed by the Compose UI,
 * the foreground CallService (notifications/ringing) and Telecom (ConnectionService).
 */
object Engine {
    private const val TAG = "OtodialEngine"
    private val main = Handler(Looper.getMainLooper())

    private val _registration = MutableStateFlow("idle") // idle|connecting|registered|failed|signed_out|unregistered
    val registration: StateFlow<String> = _registration.asStateFlow()
    private val _regError = MutableStateFlow<String?>(null)
    val registrationError: StateFlow<String?> = _regError.asStateFlow()

    private val _call = MutableStateFlow<ActiveCall?>(null)
    val call: StateFlow<ActiveCall?> = _call.asStateFlow()

    private val _quality = MutableStateFlow<Quality?>(null)
    val quality: StateFlow<Quality?> = _quality.asStateFlow()

    private val _callerId = MutableStateFlow<String?>(null)
    val callerId: StateFlow<String?> = _callerId.asStateFlow()

    private val _events = MutableSharedFlow<String>(extraBufferCapacity = 8)
    /** One-shot user-facing messages (call failed reasons, etc.). */
    val messages = _events.asSharedFlow()

    @Volatile private var pendingAnswer = false
    private var pushTimeout: Runnable? = null
    private var clearEnded: Runnable? = null

    fun current(): ActiveCall? = _call.value?.takeIf { it.isLive }

    // ------------------------------------------------------------------ lifecycle
    fun start(c: Context) {
        if (!Prefs.loggedIn(c)) return
        EngineHost.run(c, "window.OtoEngine&&OtoEngine.init()")
    }

    fun signOut(c: Context) {
        EngineHost.eval("window.OtoEngine&&OtoEngine.stop()")
        _registration.value = "signed_out"
    }

    fun reconnect(c: Context) {
        if (!EngineHost.isStarted()) return start(c)
        EngineHost.run(c, "window.OtoEngine&&OtoEngine.reconnect()")
    }

    /** Renderer died: end the call properly (service, audio mode, Telecom, notification) instead of leaving them stuck. */
    fun onEngineCrashed(c: Context) {
        _registration.value = "connecting"
        current()?.let { cur ->
            _events.tryEmit("Call dropped. Please try again.")
            finish(c, cur.copy(state = CallState.ENDED, error = "Call dropped"), missed = false)
        }
    }

    // ------------------------------------------------------------------ commands
    fun dial(c: Context, number: String, callerId: String? = null) {
        if (current() != null) { _events.tryEmit("Finish the current call first."); return }
        val digits = number.filter { it.isDigit() || it == '+' }
        setCall(ActiveCall(id = "out-${SystemClock.elapsedRealtime()}", direction = "outbound", number = digits,
            name = ContactsHelper.lookupName(c, digits), state = CallState.DIALING))
        TelecomBridge.placeOutgoing(c, digits)
        CallAudio.start(c)
        CallService.sync(c)
        EngineHost.run(c, "window.OtoEngine&&OtoEngine.call(${JSONObject.quote(digits)},${if (callerId != null) JSONObject.quote(callerId) else "null"})")
        // Safety net: never sit on "Calling…" forever if the engine can't start at all.
        val id = _call.value?.id
        main.postDelayed({
            val cur = current()
            if (cur != null && cur.id == id && cur.state == CallState.DIALING && !EngineHost.loaded) {
                _events.tryEmit("Couldn't start the call. Check your connection and try again.")
                finish(c, cur.copy(state = CallState.ENDED, error = "Engine not ready"), missed = false)
            }
        }, 20_000)
    }

    fun answer(c: Context) {
        val cur = current() ?: return
        if (!cur.isIncoming || cur.state != CallState.INCOMING) return
        CallService.stopRinging()
        setCall(cur.copy(answered = true, state = if (cur.engineSession) CallState.CONNECTING else cur.state))
        CallAudio.start(c)
        TelecomBridge.onAnswering()
        if (cur.engineSession) EngineHost.run(c, "window.OtoEngine&&OtoEngine.answer()")
        else pendingAnswer = true // INVITE not here yet (woken by push): answer as soon as it lands
    }

    fun decline(c: Context) {
        val cur = current() ?: return
        if (!cur.isIncoming || cur.answered) return hangup(c)
        CallService.stopRinging()
        if (cur.engineSession) EngineHost.eval("window.OtoEngine&&OtoEngine.reject()")
        // Reject on every device (like WhatsApp), works even before the INVITE reached this phone.
        Backend.declineCall(c, cur.fsUuid)
        finish(c, cur.copy(declined = true, state = CallState.ENDED), missed = false)
    }

    fun hangup(c: Context) {
        val cur = current() ?: return
        if (cur.isIncoming && !cur.answered) return decline(c)
        EngineHost.eval("window.OtoEngine&&OtoEngine.hangup()")
        // Safety net: if the engine never reports back, end locally.
        main.postDelayed({ if (current()?.id == cur.id) finish(c, cur.copy(state = CallState.ENDED), missed = false) }, 4000)
    }

    fun setMute(on: Boolean) {
        val cur = current() ?: return
        setCall(cur.copy(muted = on))
        EngineHost.eval("window.OtoEngine&&OtoEngine.mute($on)")
    }

    fun setHold(on: Boolean) {
        val cur = current() ?: return
        setCall(cur.copy(held = on))
        EngineHost.eval("window.OtoEngine&&OtoEngine.hold($on)")
        TelecomBridge.onHoldChanged(on)
    }

    fun dtmf(d: Char) {
        if (current()?.state != CallState.ACTIVE) return
        EngineHost.eval("window.OtoEngine&&OtoEngine.dtmf('${d}')")
    }

    // ------------------------------------------------------------------ push
    fun onPushIncoming(c: Context, fsUuid: String?, from: String, did: String?) {
        val cur = current()
        if (cur != null && (!cur.isIncoming || cur.answered)) return // busy; FreeSWITCH gets 486 from the engine
        if (cur != null && cur.fsUuid == fsUuid) return
        pendingAnswer = false
        setCall(ActiveCall(id = "push-$fsUuid", direction = "inbound", number = from, did = did, fsUuid = fsUuid,
            fromPush = true, name = ContactsHelper.lookupName(c, from), state = CallState.INCOMING))
        start(c)
        TelecomBridge.addIncoming(c, from)
        CallService.sync(c)
        pushTimeout?.let { main.removeCallbacks(it) }
        pushTimeout = Runnable { current()?.takeIf { it.fromPush && !it.engineSession }?.let { finish(c, it.copy(state = CallState.ENDED), missed = true) } }
        main.postDelayed(pushTimeout!!, 50_000)
    }

    fun onPushCancel(c: Context, fsUuid: String?, reason: String) {
        val cur = current() ?: return
        if (!cur.isIncoming || cur.answered) return
        if (fsUuid != null && cur.fsUuid != null && fsUuid != cur.fsUuid) return
        if (cur.engineSession && !cur.fromPush) return
        finish(c, cur.copy(state = CallState.ENDED), missed = reason != "answered")
    }

    // ------------------------------------------------------------------ engine events
    fun onEvent(c: Context, ev: JSONObject) {
        main.post {
            try { handle(c, ev) } catch (e: Exception) { Log.e(TAG, "engine event failed: ${ev.txt("type")}", e) }
        }
    }

    private fun handle(c: Context, ev: JSONObject) {
        when (ev.txt("type")) {
            "ready" -> {
                EngineHost.onReady()
                if (Prefs.loggedIn(c)) EngineHost.eval("window.OtoEngine&&OtoEngine.init()")
            }
            "registration" -> {
                _registration.value = ev.txt("state")
                _regError.value = com.otodial.app.data.BillingPrivacy.apiError(ev, ev.str("error"))
                if (ev.optInt("code") == 401) _events.tryEmit("Your session expired. Please sign in again.")
            }
            "account" -> _callerId.value = ev.str("callerIdNumber")
            "quality" -> _quality.value = Quality(
                ev.optInt("level", 4),
                ev.optInt("rtt").takeIf { !ev.isNull("rtt") },
                ev.optInt("jitter").takeIf { !ev.isNull("jitter") },
                ev.optDouble("loss", 0.0),
                ev.str("path"),
            )
            "call" -> onEngineCall(c, ev.optJSONObject("call") ?: return)
        }
    }

    private fun onEngineCall(c: Context, j: JSONObject) {
        val state = j.txt("state")
        val number = j.txt("number")
        val cur = _call.value
        when (state) {
            "incoming" -> {
                val adopt = cur != null && cur.isLive && cur.isIncoming && cur.fromPush && !cur.engineSession
                if (cur != null && cur.isLive && !adopt) return // engine already 486'd a second call
                if (!adopt && cur?.declined == true && cur.fsUuid != null && SystemClock.elapsedRealtime() - cur.startedAtElapsed < 60_000) {
                    EngineHost.eval("window.OtoEngine&&OtoEngine.reject()"); return
                }
                val next = (if (adopt) cur!! else ActiveCall(id = j.txt("id"), direction = "inbound", number = number,
                    name = ContactsHelper.lookupName(c, number), state = CallState.INCOMING))
                    .copy(id = j.txt("id"), engineSession = true, did = (j.str("did") ?: cur?.did))
                setCall(next)
                if (!adopt) TelecomBridge.addIncoming(c, number)
                if (pendingAnswer) {
                    pendingAnswer = false
                    setCall(next.copy(answered = true, state = CallState.CONNECTING))
                    EngineHost.eval("window.OtoEngine&&OtoEngine.answer()")
                }
                CallService.sync(c)
            }
            "dialing", "ringing" -> {
                val base = cur?.takeIf { it.isLive && !it.isIncoming } ?: return
                setCall(base.copy(state = if (state == "ringing") CallState.RINGING else CallState.DIALING,
                    number = number.ifBlank { base.number }))
                if (state == "ringing") TelecomBridge.onRemoteRinging()
            }
            "connecting" -> cur?.takeIf { it.isLive }?.let { setCall(it.copy(state = CallState.CONNECTING, answered = true)) }
            "active" -> {
                val base = cur?.takeIf { it.isLive } ?: return
                val wasActive = base.state == CallState.ACTIVE
                setCall(base.copy(state = CallState.ACTIVE, answered = true,
                    muted = j.optBoolean("muted", base.muted), held = j.optBoolean("held", base.held),
                    connectedAtElapsed = if (wasActive) base.connectedAtElapsed else SystemClock.elapsedRealtime()))
                if (!wasActive) {
                    CallAudio.start(c)
                    CallAudio.setCallConnected(c, true)
                    TelecomBridge.onActive()
                    CallService.sync(c)
                }
            }
            "ended" -> {
                val base = cur?.takeIf { it.isLive } ?: return
                val err = com.otodial.app.data.BillingPrivacy.apiError(j, j.str("error"))
                if (err != null) _events.tryEmit(err)
                val missed = base.isIncoming && !base.answered && !base.declined
                finish(c, base.copy(state = CallState.ENDED, error = err), missed)
            }
        }
    }

    private fun setCall(next: ActiveCall?) {
        _call.value = next
    }

    private fun finish(c: Context, ended: ActiveCall, missed: Boolean) {
        pushTimeout?.let { main.removeCallbacks(it) }
        pushTimeout = null
        pendingAnswer = false
        setCall(ended)
        _quality.value = null
        CallService.stopRinging()
        CallAudio.stop(c)
        TelecomBridge.onEnded(ended)
        if (missed && ended.number.isNotBlank()) CallService.postMissed(c, ended)
        CallService.sync(c)
        c.sendBroadcast(android.content.Intent(ACTION_CALLS_CHANGED).setPackage(c.packageName))
        clearEnded?.let { main.removeCallbacks(it) }
        clearEnded = Runnable { if (_call.value?.id == ended.id && _call.value?.state == CallState.ENDED) setCall(null) }
        main.postDelayed(clearEnded!!, 1600)
        Log.i(TAG, "call ended dir=${ended.direction} missed=$missed err=${ended.error}")
    }

    const val ACTION_CALLS_CHANGED = "com.otodial.app.CALLS_CHANGED"

    /** Debug/demo only: drive the UI without a live line (screenshots, emulator smoke tests). */
    fun demoSet(call: ActiveCall?) = setCall(call)
    fun demoQuality(q: Quality?) { _quality.value = q }
    fun demoRegistration(s: String) { _registration.value = s }
}
