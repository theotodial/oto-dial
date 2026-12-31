package com.otodial.app.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import com.otodial.app.data.Api
import com.otodial.app.data.TranscriptResult
import com.otodial.app.data.formatTimestamp
import com.otodial.app.data.parseTranscript
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Post-call transcript viewer (transcripts are stored on the Otodial server disk). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TranscriptSheet(callId: String, title: String, onDismiss: () -> Unit) {
    val ctx = LocalContext.current
    val api = remember { Api(ctx.applicationContext) }
    val scope = rememberCoroutineScope()
    val clip = LocalClipboardManager.current
    var state by remember { mutableStateOf<TranscriptResult?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var copied by remember { mutableStateOf(false) }
    var pollKey by remember { mutableIntStateOf(0) }

    suspend fun load() {
        val r = api.transcript(callId)
        val j = r.json
        if (j != null) { state = parseTranscript(j); err = null } else err = r.error ?: "Could not load transcript"
    }
    LaunchedEffect(callId, pollKey) {
        load()
        var n = 0
        while (state?.status == "processing" && n < 60) { delay(5000); load(); n++ }
    }

    ModalBottomSheet(sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true), onDismissRequest = onDismiss) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(bottom = 28.dp)) {
            Text("Transcript", style = MaterialTheme.typography.titleLarge)
            Text(title, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.height(12.dp))
            val s = state
            when {
                s == null && err != null -> Text(err ?: "")
                s == null -> CircularProgressIndicator()
                s.status == "ready" -> {
                    TextButton(onClick = { clip.setText(AnnotatedString(s.text)); copied = true }) { Text(if (copied) "Copied" else "Copy text") }
                    LazyColumn(Modifier.heightIn(max = 460.dp)) {
                        if (s.segments.isEmpty()) item { Text(s.text.ifBlank { "(No speech detected)" }) }
                        items(s.segments) { seg ->
                            Row(Modifier.padding(vertical = 4.dp)) {
                                Text(formatTimestamp(seg.start), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary, modifier = Modifier.width(52.dp))
                                Text(seg.text, style = MaterialTheme.typography.bodyMedium)
                            }
                        }
                    }
                }
                s.status == "processing" -> Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                    Spacer(Modifier.width(10.dp))
                    Text("Transcribing… this can take a minute.")
                }
                else -> {
                    Text(when {
                        s.status == "failed" -> "Transcription failed."
                        s.recordingAvailable -> "No transcript yet."
                        else -> "No recording available for this call."
                    })
                    if (s.recordingAvailable || s.status == "failed") {
                        Spacer(Modifier.height(10.dp))
                        Button(enabled = !busy, onClick = {
                            scope.launch {
                                busy = true
                                val r = api.requestTranscript(callId)
                                r.json?.let { state = parseTranscript(it) } ?: run { err = r.error }
                                busy = false
                                pollKey++
                            }
                        }) { Text(if (busy) "Starting…" else "Generate transcript") }
                    }
                }
            }
        }
    }
}
