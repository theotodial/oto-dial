package com.otodial.app.data

import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.database.Cursor
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.FileProvider
import com.otodial.app.BuildConfig
import com.otodial.app.Prefs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.atomic.AtomicReference

// ========================================================================
// Pure JSON parsing (unit-testable, no Android framework)
// ========================================================================

data class RecordingPreferences(
    val autoRecord: Boolean = false,
    val disclosure: String = "beep" // "beep" | "none"
)

data class RecordingListItem(
    val callId: String,
    val number: String,
    val direction: String, // "outbound" | "inbound"
    val createdAt: String, // ISO
    val durationSec: Int,
    val sizeBytes: Long,
    val status: String, // "processing" | "ready"
    val expiresAt: String?, // ISO or null
    val hasTranscript: Boolean = false
) {
    companion object {
        fun fromJson(o: JSONObject): RecordingListItem = RecordingListItem(
            callId = o.optString("callId", ""),
            number = o.optString("number", ""),
            direction = o.optString("direction", "outbound"),
            createdAt = o.optString("createdAt", ""),
            durationSec = o.optInt("durationSec", 0),
            sizeBytes = o.optLong("sizeBytes", 0L),
            status = o.optString("status", "processing"),
            expiresAt = o.optString("expiresAt").takeIf { it.isNotBlank() },
            hasTranscript = o.optBoolean("hasTranscript", false)
        )
    }
}

// Alias for test compatibility
typealias ServerRecordingItem = RecordingListItem

data class RecordingListResponse(
    val retentionHours: Int,
    val recordings: List<RecordingListItem>
)

data class RecordingStateResponse(
    val active: Boolean,
    val startedAt: String?
)

fun parsePreferences(json: JSONObject): RecordingPreferences {
    val prefs = json.optJSONObject("preferences") ?: JSONObject()
    return RecordingPreferences(
        autoRecord = prefs.optBoolean("autoRecord", false),
        disclosure = prefs.optString("disclosure", "beep")
    )
}

fun parseRecordingList(json: JSONObject): RecordingListResponse {
    val retentionHours = json.optInt("retentionHours", 12)
    val arr = json.optJSONArray("recordings") ?: JSONArray()
    val items = mutableListOf<RecordingListItem>()
    for (i in 0 until arr.length()) {
        val o = arr.optJSONObject(i) ?: continue
        items.add(RecordingListItem.fromJson(o))
    }
    return RecordingListResponse(retentionHours, items)
}

fun parseRecordingState(json: JSONObject): RecordingStateResponse {
    return RecordingStateResponse(
        active = json.optBoolean("active", false),
        startedAt = json.optString("startedAt").takeIf { it.isNotBlank() }
    )
}

/** Builds the display filename: otodial-<digits>-<yyyyMMdd-HHmmss>.opus */
fun buildRecordingFileName(number: String, createdAt: String): String {
    val digits = number.filter { it.isDigit() }
    val datePart: String = try {
        val dt = java.time.Instant.parse(createdAt).atZone(java.time.ZoneId.systemDefault())
        SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date.from(dt.toInstant()))
    } catch (_: Exception) {
        SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())
    }
    return "otodial-$digits-$datePart.opus"
}

// ========================================================================
// API helpers (suspend, Dispatchers.IO)
// ========================================================================

class RecordingsApi(private val api: Api, private val ctx: Context) {

    suspend fun getPreferences(): ApiResult = api.request("GET", "/api/recordings/preferences")

    suspend fun putPreferences(autoRecord: Boolean? = null, disclosure: String? = null): ApiResult {
        val body = JSONObject()
        autoRecord?.let { body.put("autoRecord", it) }
        disclosure?.let { body.put("disclosure", it) }
        return api.request("PUT", "/api/recordings/preferences", body)
    }

    suspend fun startRecording(callId: String): ApiResult =
        api.request("POST", "/api/recordings/calls/${api.encodePath(callId)}/start")

    suspend fun stopRecording(callId: String): ApiResult =
        api.request("POST", "/api/recordings/calls/${api.encodePath(callId)}/stop")

    suspend fun getRecordingState(callId: String): ApiResult =
        api.request("GET", "/api/recordings/calls/${api.encodePath(callId)}/state")

    suspend fun listRecordings(): ApiResult =
        api.request("GET", "/api/recordings")

    /** Streaming download to a temp file. Returns the temp file on success. */
    suspend fun downloadRecording(callId: String, destFile: File): ApiResult = withContext(Dispatchers.IO) {
        val base = BuildConfig.API_ORIGIN
        val token = Prefs.authToken(ctx) ?: return@withContext ApiResult(0, null, "Not signed in")
        val url = URL("$base/api/recordings/${api.encodePath(callId)}/audio")
        val conn = url.openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "GET"
            conn.connectTimeout = 15_000
            conn.readTimeout = 120_000
            conn.setRequestProperty("Accept", "audio/ogg, */*")
            conn.setRequestProperty("Authorization", "Bearer $token")
            conn.setRequestProperty("User-Agent", "OtodialAndroid/${BuildConfig.VERSION_NAME}")
            val code = conn.responseCode
            if (code !in 200..299) {
                val errText = conn.errorStream?.bufferedReader()?.use { it.readText() } ?: ""
                val errJson = try { if (errText.isNotBlank()) JSONObject(errText) else null } catch (_: Exception) { null }
                val msg = errJson?.optString("error") ?: errJson?.optString("message") ?: when (code) {
                    401 -> "Please sign in again."
                    403 -> "Not allowed."
                    404 -> "Recording not found."
                    in 500..599 -> "Server error."
                    else -> "Download failed ($code)"
                }
                return@withContext ApiResult(code, null, msg)
            }
            val `in` = BufferedInputStream(conn.inputStream, 64 * 1024)
            val out = FileOutputStream(destFile)
            try {
                val buffer = ByteArray(64 * 1024)
                var len: Int
                while (`in`.read(buffer).also { len = it } != -1) {
                    out.write(buffer, 0, len)
                }
                out.flush()
            } finally {
                out.close()
                `in`.close()
            }
            ApiResult(code, JSONObject().put("success", true), null)
        } catch (e: Exception) {
            ApiResult(0, null, "Download failed: ${e.message}")
        } finally {
            conn.disconnect()
        }
    }

    suspend fun ackRecording(callId: String): ApiResult =
        api.request("POST", "/api/recordings/${api.encodePath(callId)}/ack")

    suspend fun deleteRecording(callId: String): ApiResult =
        api.request("DELETE", "/api/recordings/${api.encodePath(callId)}")
}

// ========================================================================
// RecordingStore: persists to user's device (MediaStore / legacy)
// ========================================================================

data class StoredRecording(
    val callId: String,
    val number: String,
    val direction: String,
    val createdAt: String,
    val durationSec: Int,
    val sizeBytes: Long,
    val uri: String, // content:// or file://
    val hasTranscript: Boolean = false
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("callId", callId)
        put("number", number)
        put("direction", direction)
        put("createdAt", createdAt)
        put("durationSec", durationSec)
        put("sizeBytes", sizeBytes)
        put("uri", uri)
        put("hasTranscript", hasTranscript)
    }

    companion object {
        fun fromJson(o: JSONObject): StoredRecording = StoredRecording(
            callId = o.optString("callId", ""),
            number = o.optString("number", ""),
            direction = o.optString("direction", "outbound"),
            createdAt = o.optString("createdAt", ""),
            durationSec = o.optInt("durationSec", 0),
            sizeBytes = o.optLong("sizeBytes", 0L),
            uri = o.optString("uri", ""),
            hasTranscript = o.optBoolean("hasTranscript", false)
        )
    }
}

// Alias for test compatibility
typealias LocalRecording = StoredRecording

class RecordingStore(private val ctx: Context) {

    private val indexFile: File = File(ctx.filesDir, "recordings_index.json")
    private val mutex = Mutex()

    /** Load index, drop missing entries, return list. */
    suspend fun loadAll(): List<StoredRecording> = withContext(Dispatchers.IO) {
        mutex.withLock {
            val list = mutableListOf<StoredRecording>()
            if (indexFile.exists()) {
                val text = indexFile.readText()
                try {
                    val arr = JSONArray(text)
                    for (i in 0 until arr.length()) {
                        val o = arr.optJSONObject(i) ?: continue
                        val rec = StoredRecording.fromJson(o)
                        if (rec.uri.isNotBlank() && exists(rec.uri)) list.add(rec)
                    }
                } catch (_: Exception) { /* ignore corrupt */ }
            }
            list
        }
    }

    private suspend fun exists(uriString: String): Boolean = withContext(Dispatchers.IO) {
        try {
            val uri = Uri.parse(uriString)
            if (Build.VERSION.SDK_INT >= 29) {
                ctx.contentResolver.openInputStream(uri)?.use { it.close() }?.let { return@withContext true }
            } else {
                val file = File(uriString.replace("file://", ""))
                return@withContext file.exists()
            }
        } catch (_: Exception) {}
        false
    }

    /** Save a downloaded temp file into MediaStore (API 29+) or legacy dir (API <=28). Returns StoredRecording or null if permission needed. */
    suspend fun saveRecording(
        tempFile: File,
        callId: String,
        number: String,
        direction: String,
        createdAt: String,
        durationSec: Int,
        sizeBytes: Long,
        hasTranscript: Boolean = false
    ): Result<StoredRecording> = withContext(Dispatchers.IO) {
        mutex.withLock {
            val fileName = buildRecordingFileName(number, createdAt)
            var uriString: String?
            if (Build.VERSION.SDK_INT >= 29) {
                uriString = saveToMediaStore(tempFile, fileName, sizeBytes)
            } else {
                uriString = saveLegacy(tempFile, fileName)
            }
            if (uriString == null) {
                return@withContext Result.failure(Exception("Failed to save recording"))
            }
            val rec = StoredRecording(callId, number, direction, createdAt, durationSec, sizeBytes, uriString, hasTranscript)
            addToIndex(rec)
            Result.success(rec)
        }
    }

    private fun saveToMediaStore(tempFile: File, displayName: String, sizeBytes: Long): String? {
        val resolver: ContentResolver = ctx.contentResolver
        val collection = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
        val relPath = if (Build.VERSION.SDK_INT >= 31) {
            "${Environment.DIRECTORY_RECORDINGS}/Otodial"
        } else {
            "${Environment.DIRECTORY_MUSIC}/Otodial Recordings"
        }
        val values = ContentValues().apply {
            put(MediaStore.Audio.Media.DISPLAY_NAME, displayName)
            put(MediaStore.Audio.Media.MIME_TYPE, "audio/ogg")
            put(MediaStore.Audio.Media.RELATIVE_PATH, relPath)
            put(MediaStore.Audio.Media.IS_PENDING, 1)
            put(MediaStore.Audio.Media.SIZE, sizeBytes)
            put(MediaStore.Audio.Media.DATE_ADDED, System.currentTimeMillis() / 1000)
            put(MediaStore.Audio.Media.DATE_MODIFIED, System.currentTimeMillis() / 1000)
        }
        val uri = resolver.insert(collection, values) ?: return null
        try {
            resolver.openOutputStream(uri)?.use { out ->
                tempFile.inputStream().use { `in` -> `in`.copyTo(out) }
            }
            values.clear()
            values.put(MediaStore.Audio.Media.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
            return uri.toString()
        } catch (e: Exception) {
            resolver.delete(uri, null, null)
            // Throw actual cause instead of generic permission message
            throw RuntimeException("MediaStore insert failed: ${e.message}", e)
        }
    }

    private fun saveLegacy(tempFile: File, displayName: String): String? {
        val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC), "Otodial Recordings")
        if (!dir.exists() && !dir.mkdirs()) return null
        // Check permission
        if (ctx.checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            return null
        }
        val dest = File(dir, displayName)
        tempFile.copyTo(dest, overwrite = true)
        MediaScannerConnection.scanFile(ctx, arrayOf(dest.absolutePath), arrayOf("audio/ogg"), null)
        return "file://${dest.absolutePath}"
    }

    private fun addToIndex(rec: StoredRecording) {
        val current = loadIndexSync()
        current.removeAll { it.callId == rec.callId }
        current.add(0, rec)
        writeIndexSync(current)
    }

    private fun loadIndexSync(): MutableList<StoredRecording> {
        val list = mutableListOf<StoredRecording>()
        if (indexFile.exists()) {
            try {
                val arr = JSONArray(indexFile.readText())
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i) ?: continue
                    list.add(StoredRecording.fromJson(o))
                }
            } catch (_: Exception) {}
        }
        return list
    }

    private fun writeIndexSync(list: List<StoredRecording>) {
        val arr = JSONArray(list.map { it.toJson() })
        indexFile.writeText(arr.toString())
    }

    /** Delete from MediaStore/file and index. */
    suspend fun delete(rec: StoredRecording): Boolean = withContext(Dispatchers.IO) {
        mutex.withLock {
            var ok = false
            try {
                val uri = Uri.parse(rec.uri)
                if (Build.VERSION.SDK_INT >= 29) {
                    ok = ctx.contentResolver.delete(uri, null, null) > 0
                } else {
                    val file = File(rec.uri.replace("file://", ""))
                    ok = file.delete()
                }
            } catch (_: Exception) {}
            if (ok) {
                val current = loadIndexSync()
                current.removeAll { it.callId == rec.callId }
                writeIndexSync(current)
            }
            ok
        }
    }

    /** Get a shareable Uri for the recording (MediaStore uri or FileProvider uri). */
    fun getShareUri(rec: StoredRecording): Uri? {
        return try {
            val uri = Uri.parse(rec.uri)
            if (Build.VERSION.SDK_INT >= 29) {
                uri // MediaStore uri works directly
            } else {
                val file = File(rec.uri.replace("file://", ""))
                FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", file)
            }
        } catch (_: Exception) { null }
    }

    /** Create a share Intent with FLAG_GRANT_READ_URI_PERMISSION for the recording. */
    fun createShareIntent(rec: StoredRecording): Intent? {
        val uri = getShareUri(rec) ?: return null
        return Intent(Intent.ACTION_SEND).apply {
            type = "audio/ogg"
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }
}

// ========================================================================
// RecordingSync: periodic background sync
// ========================================================================

data class SyncResult(
    val downloaded: Int = 0,
    val failed: Int = 0,
    val needsPermission: Boolean = false,
    val error: String? = null
)

class RecordingSync(private val ctx: Context) {
    private val api = Api(ctx.applicationContext)
    private val recordingsApi = RecordingsApi(api, ctx)
    private val store = RecordingStore(ctx)

    companion object {
        private val mutex = Mutex()
    }

    /** Call periodically (e.g., every 2 min) and after calls end. */
    suspend fun syncPending(): SyncResult = withContext(Dispatchers.IO) {
        mutex.withLock {
            val listRes = recordingsApi.listRecordings()
            if (!listRes.ok) {
                return@withContext SyncResult(error = listRes.error ?: "Failed to list recordings")
            }
            val json = listRes.json ?: return@withContext SyncResult(error = "Empty response")
            val parsed = parseRecordingList(json)
            var downloaded = 0
            var failed = 0
            var needsPerm = false
            val existing = store.loadAll().associateBy { it.callId }
            for (item in parsed.recordings) {
                if (item.status != "ready") continue
                // If we already have it locally but ack failed earlier (acked=false), retry ack
                val existingRec = existing[item.callId]
                if (existingRec != null) {
                    // Retry ack for recordings that exist locally but weren't acknowledged
                    val ackRes = recordingsApi.ackRecording(item.callId)
                    if (!ackRes.ok) {
                        failed++
                    }
                    continue
                }
                // Download to temp file
                val tempFile = File(ctx.cacheDir, "rec_${item.callId}.opus.tmp")
                val dlRes = recordingsApi.downloadRecording(item.callId, tempFile)
                if (!dlRes.ok) {
                    failed++
                    tempFile.delete()
                    continue
                }
                // Verify size
                if (item.sizeBytes > 0L && tempFile.length() != item.sizeBytes) {
                    failed++
                    tempFile.delete()
                    continue
                }
                if (tempFile.length() == 0L) {
                    failed++
                    tempFile.delete()
                    continue
                }
                // Save to store
                val saveRes = store.saveRecording(
                    tempFile, item.callId, item.number, item.direction,
                    item.createdAt, item.durationSec, item.sizeBytes, item.hasTranscript
                )
                tempFile.delete()
                if (saveRes.isFailure) {
                    needsPerm = true
                    failed++
                    continue
                }
                // Ack so server deletes its copy
                val ackRes = recordingsApi.ackRecording(item.callId)
                if (!ackRes.ok) {
                    // If ack fails, we still have the file locally; don't count as downloaded to retry ack next time
                    failed++
                    continue
                }
                downloaded++
            }
            SyncResult(downloaded, failed, needsPerm)
        }
    }
}

// ========================================================================
// Pending pre-call choice
// ========================================================================

object RecordingIntent {
    @Volatile var nextCall: Boolean? = null
}

// ========================================================================
// Preferences helpers (convenience)
// ========================================================================

suspend fun fetchRecordingPreferences(ctx: Context): RecordingPreferences? = withContext(Dispatchers.IO) {
    val api = Api(ctx.applicationContext)
    val res = RecordingsApi(api, ctx).getPreferences()
    if (res.ok) res.json?.let { parsePreferences(it) } else null
}

suspend fun updateRecordingPreferences(ctx: Context, autoRecord: Boolean? = null, disclosure: String? = null): Boolean = withContext(Dispatchers.IO) {
    val api = Api(ctx.applicationContext)
    val res = RecordingsApi(api, ctx).putPreferences(autoRecord, disclosure)
    res.ok
}
