package com.otodial.app.data

import java.security.MessageDigest
import java.util.Base64

/** RFC 7636 S256 code challenge (base64url, no padding). */
object Pkce {
    fun challenge(verifier: String): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))
}
