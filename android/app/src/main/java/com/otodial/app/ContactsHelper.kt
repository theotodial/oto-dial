package com.otodial.app

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.ContactsContract
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

object ContactsHelper {
    fun hasPermission(c: Context) =
        ContextCompat.checkSelfPermission(c, Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED

    /** All phone numbers in the device address book, one row per number. */
    fun list(c: Context): JSONArray {
        val out = JSONArray()
        if (!hasPermission(c)) return out
        val proj = arrayOf(
            ContactsContract.CommonDataKinds.Phone.CONTACT_ID,
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME_PRIMARY,
            ContactsContract.CommonDataKinds.Phone.NUMBER,
            ContactsContract.CommonDataKinds.Phone.NORMALIZED_NUMBER,
            ContactsContract.CommonDataKinds.Phone.TYPE,
            ContactsContract.CommonDataKinds.Phone.LABEL,
            ContactsContract.CommonDataKinds.Phone.STARRED,
            ContactsContract.CommonDataKinds.Phone.PHOTO_THUMBNAIL_URI,
        )
        c.contentResolver.query(
            ContactsContract.CommonDataKinds.Phone.CONTENT_URI, proj, null, null,
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME_PRIMARY + " COLLATE LOCALIZED ASC"
        )?.use { cur ->
            val seen = HashSet<String>()
            while (cur.moveToNext()) {
                val id = cur.getLong(0)
                val number = cur.getString(2) ?: continue
                val norm = cur.getString(3) ?: number.filter { it.isDigit() || it == '+' }
                if (!seen.add("$id|${norm.filter { it.isDigit() }}")) continue
                val type = cur.getInt(4)
                val label = ContactsContract.CommonDataKinds.Phone.getTypeLabel(c.resources, type, cur.getString(5)).toString()
                out.put(JSONObject().apply {
                    put("id", id.toString())
                    put("name", cur.getString(1) ?: number)
                    put("number", number)
                    put("e164", norm)
                    put("label", label)
                    put("starred", cur.getInt(6) == 1)
                    put("photo", cur.getString(7) ?: JSONObject.NULL)
                })
            }
        }
        return out
    }

    fun lookupName(c: Context, number: String?): String? {
        if (number.isNullOrBlank() || !hasPermission(c)) return null
        return try {
            val uri = Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(number))
            c.contentResolver.query(uri, arrayOf(ContactsContract.PhoneLookup.DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) it.getString(0) else null
            }
        } catch (_: Exception) { null }
    }

    /** Read the number + name the user picked in the system picker (no READ_CONTACTS needed). */
    fun readPicked(c: Context, uri: Uri): JSONObject? = try {
        c.contentResolver.query(
            uri,
            arrayOf(ContactsContract.CommonDataKinds.Phone.NUMBER, ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME),
            null, null, null
        )?.use { if (it.moveToFirst()) JSONObject().put("number", it.getString(0)).put("name", it.getString(1) ?: "") else null }
    } catch (_: Exception) { null }
}
