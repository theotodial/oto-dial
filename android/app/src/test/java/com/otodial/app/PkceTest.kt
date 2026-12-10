package com.otodial.app

import com.otodial.app.data.Pkce
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PkceTest {
    /** Same value Node's crypto.createHash("sha256").update(v).digest("base64url") gives on the backend. */
    @Test fun matches_backend_s256() {
        assertEquals("LVBoXAtOwQJatwGBvRaF4DvOF-ksWoetfqSCi8kUMdk", Pkce.challenge("otodial-test-verifier-0123456789abcdefghijklmnop"))
    }
    /** The backend only accepts challenges matching this pattern. */
    @Test fun challenge_matches_backend_pattern() {
        val c = Pkce.challenge("x".repeat(64))
        assertTrue(Regex("^[A-Za-z0-9_-]{43,128}$").matches(c))
    }
}
