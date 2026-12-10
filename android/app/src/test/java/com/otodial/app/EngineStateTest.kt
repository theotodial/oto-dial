package com.otodial.app

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import com.otodial.app.engine.ActiveCall
import com.otodial.app.engine.CallState
import com.otodial.app.engine.Engine
import com.otodial.app.engine.Quality
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration

/** Call state machine driven by the same JSON events the JsSIP engine emits. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class EngineStateTest {
    private val ctx = ApplicationProvider.getApplicationContext<android.app.Application>()
    private fun ev(json: String) { Engine.onEvent(ctx, JSONObject(json)); shadowOf(Looper.getMainLooper()).idle() }
    private fun call(state: String, extra: String = "") = ev("""{"type":"call","call":{"id":"s1","state":"$state","number":"+14155550142"$extra}}""")

    @After fun reset() { Engine.demoSet(null); Engine.demoQuality(null) }

    @Test fun inbound_ring_answer_hangup() {
        call("incoming", ""","did":"+14155550100"""")
        assertEquals(CallState.INCOMING, Engine.call.value!!.state)
        assertEquals("+14155550100", Engine.call.value!!.did)
        call("active")
        val a = Engine.call.value!!
        assertEquals(CallState.ACTIVE, a.state)
        assertTrue(a.answered)
        assertTrue(a.connectedAtElapsed > 0)
        call("active", ""","muted":true""")
        assertTrue(Engine.call.value!!.muted)
        assertEquals(a.connectedAtElapsed, Engine.call.value!!.connectedAtElapsed) // timer doesn't restart
        call("ended")
        assertEquals(CallState.ENDED, Engine.call.value!!.state)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(1700))
        assertNull(Engine.call.value)
    }

    @Test fun outbound_dialing_ringing_and_error_text() {
        Engine.demoSet(ActiveCall("o1", "outbound", "+13105550117", state = CallState.DIALING))
        call("ringing")
        assertEquals(CallState.RINGING, Engine.call.value!!.state)
        ev("""{"type":"call","call":{"id":"o1","state":"ended","number":"+13105550117","error":null}}""")
        assertNull("JSON null error must not become the string \"null\"", Engine.call.value!!.error)
    }

    @Test fun second_incoming_while_live_is_ignored() {
        Engine.demoSet(ActiveCall("o1", "outbound", "+13105550117", state = CallState.ACTIVE, answered = true))
        call("incoming")
        assertEquals("o1", Engine.call.value!!.id)
    }

    @Test fun ringing_event_for_inbound_is_ignored() {
        call("incoming")
        call("ringing")
        assertEquals(CallState.INCOMING, Engine.call.value!!.state)
    }

    @Test fun quality_event_parsing() {
        ev("""{"type":"quality","level":3,"rtt":182,"jitter":null,"loss":0.4,"path":"srflx"}""")
        val q: Quality = Engine.quality.value!!
        assertEquals(3, q.level); assertEquals(182, q.rttMs); assertNull(q.jitterMs); assertEquals("Good", q.label); assertEquals("srflx", q.path)
    }
}
