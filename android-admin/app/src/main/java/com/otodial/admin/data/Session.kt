package com.otodial.admin.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Admin session storage. The JWT is encrypted with an AES-256-GCM key that lives in the Android Keystore
 * (never leaves secure hardware where available), and the prefs file is excluded from backups.
 */
class Session(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("otodial_admin_session", Context.MODE_PRIVATE)

    var token: String?
        get() = prefs.getString(K_TOKEN, null)?.let { decrypt(it) }
        set(v) { prefs.edit().apply { if (v.isNullOrBlank()) remove(K_TOKEN) else putString(K_TOKEN, encrypt(v)) }.apply() }

    var profileJson: String?
        get() = prefs.getString(K_PROFILE, null)
        set(v) { prefs.edit().putString(K_PROFILE, v).apply() }

    var theme: String
        get() = prefs.getString(K_THEME, "system") ?: "system"
        set(v) { prefs.edit().putString(K_THEME, v).apply() }

    var lastEmail: String?
        get() = prefs.getString(K_EMAIL, null)
        set(v) { prefs.edit().putString(K_EMAIL, v).apply() }

    fun clear() { prefs.edit().remove(K_TOKEN).remove(K_PROFILE).apply() }

    private fun key(): SecretKey? = try {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey) ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build())
            generateKey()
        }
    } catch (_: Exception) { null }

    private fun encrypt(plain: String): String {
        val k = key() ?: return "p:" + plain // Keystore unavailable (e.g. JVM tests): still private-mode, no backup
        return try {
            val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, k) }
            val ct = c.doFinal(plain.toByteArray(Charsets.UTF_8))
            "g:" + Base64.encodeToString(c.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP)
        } catch (_: Exception) { "p:" + plain }
    }

    private fun decrypt(stored: String): String? = try {
        when {
            stored.startsWith("p:") -> stored.removePrefix("p:")
            stored.startsWith("g:") -> {
                val parts = stored.split(":")
                val k = key() ?: return null
                val c = Cipher.getInstance("AES/GCM/NoPadding")
                c.init(Cipher.DECRYPT_MODE, k, GCMParameterSpec(128, Base64.decode(parts[1], Base64.NO_WRAP)))
                String(c.doFinal(Base64.decode(parts[2], Base64.NO_WRAP)), Charsets.UTF_8)
            }
            else -> null
        }
    } catch (_: Exception) { null }

    private companion object {
        const val ALIAS = "otodial_admin_session_key"
        const val K_TOKEN = "t"; const val K_PROFILE = "profile"; const val K_THEME = "theme"; const val K_EMAIL = "email"
    }
}
