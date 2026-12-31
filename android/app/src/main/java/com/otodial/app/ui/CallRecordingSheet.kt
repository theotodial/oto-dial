package com.otodial.app.ui

import android.content.Intent
import android.media.MediaPlayer
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.otodial.app.data.Api
import com.otodial.app.data.CallItem
import com.otodial.app.data.RecordingStore
import com.otodial.app.data.RecordingSync
import com.otodial.app.data.RecordingsApi
import com.otodial.app.data.StoredRecording
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.io.File

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CallRecordingSheet(
    call: CallItem,
    displayName: String,
    onDismiss: () -> Unit,
    onOpenTranscript: () -> Unit,
    onChanged: () -> Unit = {},
) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val store = remember { RecordingStore(ctx) }
    val api = remember { RecordingsApi(Api(ctx.applicationContext), ctx) }

    var localRec by remember(call.id) { mutableStateOf<StoredRecording?>(null) }
    var loading by remember(call.id) { mutableStateOf(true) }
    var error by remember(call.id) { mutableStateOf<String?>(null) }

    var player by remember { mutableStateOf<MediaPlayer?>(null) }
    var playing by remember { mutableStateOf(false) }
    var posMs by remember { mutableStateOf(0) }
    var durMs by remember { mutableStateOf(0) }

    DisposableEffect(Unit) {
        onDispose {
            runCatching { player?.stop(); player?.release() }
            player = null
        }
    }

    LaunchedEffect(playing, player) {
        while (playing && player != null) {
            runCatching {
                posMs = player?.currentPosition ?: 0
                durMs = (player?.duration ?: 0).coerceAtLeast(1)
            }
            delay(250)
        }
    }

    LaunchedEffect(call.id) {
        loading = true
        error = null
        val existing = store.loadAll().firstOrNull { it.callId == call.id }
        if (existing != null) {
            localRec = existing
            loading = false
            return@LaunchedEffect
        }
        // Try syncing pending recordings or downloading this call directly
        runCatching { RecordingSync(ctx).syncPending() }
        val afterSync = store.loadAll().firstOrNull { it.callId == call.id }
        if (afterSync != null) {
            localRec = afterSync
            onChanged()
            loading = false
            return@LaunchedEffect
        }
        val tmp = File(ctx.cacheDir, "rec_${call.id}.opus.tmp")
        val dl = api.downloadRecording(call.id, tmp)
        if (dl.ok && tmp.exists() && tmp.length() > 0L) {
            val saved = store.saveRecording(
                tempFile = tmp,
                callId = call.id,
                number = call.number,
                direction = if ((call.direction == "outbound")) "outbound" else "inbound",
                createdAt = java.time.Instant.ofEpochMilli(call.createdAt).toString(),
                durationSec = call.durationSec,
                sizeBytes = tmp.length(),
                hasTranscript = call.hasTranscript,
            )
            tmp.delete()
            saved.onSuccess {
                localRec = it
                runCatching { api.ackRecording(call.id) }
                onChanged()
            }.onFailure {
                error = it.message ?: "Could not save recording to device"
            }
        } else {
            tmp.delete()
            error = if (call.recordingDelivered) {
                "Recording was already downloaded to another device or deleted."
            } else {
                dl.error ?: "No recording available for this call."
            }
        }
        loading = false
    }

    fun togglePlay(rec: StoredRecording) {
        val current = player
        if (current != null) {
            if (playing) {
                runCatching { current.pause() }
                playing = false
            } else {
                runCatching { current.start() }
                playing = true
            }
            return
        }
        runCatching {
            val mp = MediaPlayer().apply {
                setDataSource(ctx, Uri.parse(rec.uri))
                prepare()
                setOnCompletionListener {
                    playing = false
                    posMs = 0
                }
                start()
            }
            player = mp
            durMs = mp.duration.coerceAtLeast(1)
            playing = true
        }.onFailure {
            Toast.makeText(ctx, "Playback error: ${it.message}", Toast.LENGTH_SHORT).show()
        }
    }

    ModalBottomSheet(sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true), onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp)
                .padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Box(
                    Modifier
                        .size(40.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(MaterialTheme.colorScheme.primary.copy(alpha = 0.14f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Outlined.GraphicEq, null, tint = MaterialTheme.colorScheme.primary)
                }
                Column(Modifier.weight(1f)) {
                    Text(displayName, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                    Text(
                        "${if ((call.direction == "outbound")) "Outgoing" else "Incoming"} · ${Fmt.duration(call.durationSec)}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            if (loading) {
                Row(
                    Modifier.fillMaxWidth().padding(vertical = 18.dp),
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
                    Spacer(Modifier.width(12.dp))
                    Text("Loading recording…", style = MaterialTheme.typography.bodyMedium)
                }
            } else if (error != null) {
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.6f),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        error!!,
                        modifier = Modifier.padding(14.dp),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                    )
                }
            } else if (localRec != null) {
                val rec = localRec!!
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            FilledTonalIconButton(onClick = { togglePlay(rec) }) {
                                Icon(if (playing) Icons.Outlined.Pause else Icons.Outlined.PlayArrow, null)
                            }
                            Slider(
                                value = if (durMs > 0) posMs.toFloat() / durMs.toFloat() else 0f,
                                onValueChange = { frac ->
                                    val target = (frac * durMs).toInt()
                                    posMs = target
                                    runCatching { player?.seekTo(target) }
                                },
                                modifier = Modifier.weight(1f),
                            )
                            Text(
                                Fmt.timer((posMs / 1000).toLong()),
                                style = MaterialTheme.typography.labelSmall,
                            )
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                            OutlinedButton(
                                onClick = {
                                    val intent = store.createShareIntent(rec)
                                    if (intent != null) {
                                        ctx.startActivity(Intent.createChooser(intent, "Share call recording"))
                                    } else {
                                        Toast.makeText(ctx, "Unable to share file", Toast.LENGTH_SHORT).show()
                                    }
                                },
                                modifier = Modifier.weight(1f),
                            ) {
                                Icon(Icons.Outlined.Share, null, Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("Share")
                            }
                            OutlinedButton(
                                onClick = {
                                    scope.launch {
                                        runCatching { player?.stop(); player?.release(); player = null; playing = false }
                                        store.delete(rec)
                                        runCatching { api.deleteRecording(call.id) }
                                        onChanged()
                                        Toast.makeText(ctx, "Recording deleted", Toast.LENGTH_SHORT).show()
                                        onDismiss()
                                    }
                                },
                                colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
                                modifier = Modifier.weight(1f),
                            ) {
                                Icon(Icons.Outlined.DeleteOutline, null, Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("Delete")
                            }
                        }
                    }
                }
            }

            Button(
                onClick = { onDismiss(); onOpenTranscript() },
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(14.dp),
            ) {
                Icon(Icons.Outlined.Description, null, Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(if (call.hasTranscript) "View Transcript" else "Generate / View Transcript")
            }
        }
    }
}
