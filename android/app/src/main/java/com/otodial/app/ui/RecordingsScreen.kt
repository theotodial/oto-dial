package com.otodial.app.ui

import android.Manifest
import androidx.compose.ui.text.style.TextAlign
import androidx.activity.compose.rememberLauncherForActivityResult
import android.content.Context
import android.content.Intent
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.Settings
import android.text.format.DateFormat
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CallMade
import androidx.compose.material.icons.filled.CallReceived
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.rounded.ArrowBack
import androidx.compose.material.icons.rounded.ArrowDropDown
import androidx.compose.material.icons.rounded.ArrowDropUp
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Description
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.core.net.toUri
import com.otodial.app.R
import com.otodial.app.data.RecordingListItem
import com.otodial.app.data.RecordingPreferences
import com.otodial.app.data.RecordingStore
import com.otodial.app.data.RecordingSync
import com.otodial.app.data.StoredRecording
import com.otodial.app.data.SyncResult
import com.otodial.app.data.fetchRecordingPreferences
import com.otodial.app.data.parseRecordingList
import com.otodial.app.data.updateRecordingPreferences
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.Locale
import java.util.concurrent.TimeUnit

private enum class RecordingDateFilter(val label: String) {
    All("All"),
    Today("Today"),
    Last7Days("7 Days"),
    Last30Days("30 Days")
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RecordingsScreen(
    initialCallId: String? = null,
    onBack: () -> Unit,
    onOpenTranscript: (String) -> Unit = {}
) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()

    var loading by remember { mutableStateOf(true) }
    var localRecordings by remember { mutableStateOf<List<StoredRecording>>(emptyList()) }
    var serverRecordings by remember { mutableStateOf<List<RecordingListItem>>(emptyList()) }
    var needsStoragePermission by remember { mutableStateOf(false) }
    var syncError by remember { mutableStateOf<String?>(null) }
    var prefs by remember { mutableStateOf<RecordingPreferences?>(null) }
    var expandedCallId by remember { mutableStateOf<String?>(null) }
    var playingCallId by remember { mutableStateOf<String?>(null) }
    var player by remember { mutableStateOf<MediaPlayer?>(null) }
    var playerPosition by remember { mutableStateOf(0) }
    var playerDuration by remember { mutableStateOf(0) }
    var playerPrepared by remember { mutableStateOf(false) }
    var playerError by remember { mutableStateOf<String?>(null) }
    var showDeleteDialog by remember { mutableStateOf<StoredRecording?>(null) }
    var searchQuery by remember { mutableStateOf("") }
    var dateFilter by remember { mutableStateOf<RecordingDateFilter>(RecordingDateFilter.All) }

    LaunchedEffect(Unit) {
        scope.launch(Dispatchers.IO) {
            val p = fetchRecordingPreferences(ctx)
            prefs = p
        }
    }

    fun refresh() {
        scope.launch {
            loading = true
            syncError = null
            val sync = RecordingSync(ctx)
            val result: SyncResult = sync.syncPending()
            if (result.error != null) {
                syncError = result.error
            }
            needsStoragePermission = result.needsPermission
            val store = RecordingStore(ctx)
            val local = store.loadAll()
            localRecordings = local
            val api = com.otodial.app.data.Api(ctx.applicationContext)
            val recordingsApi = com.otodial.app.data.RecordingsApi(api, ctx)
            val listRes = recordingsApi.listRecordings()
            if (listRes.ok) {
                listRes.json?.let { json ->
                    val parsed = parseRecordingList(json)
                    serverRecordings = parsed.recordings
                }
            }
            loading = false
        }
    }

    val permissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            needsStoragePermission = false
            refresh()
        }
    }

    LaunchedEffect(Unit) {
        refresh()
        // Auto-expand initialCallId if provided
        initialCallId?.let { callId ->
            expandedCallId = callId
        }
    }

    fun formatPhoneNumber(number: String): String {
        val digits = number.filter { it.isDigit() }
        if (digits.length == 11 && digits.startsWith("1")) {
            val area = digits.substring(1, 4)
            val prefix = digits.substring(4, 7)
            val line = digits.substring(7)
            return "+1 ($area) $prefix-$line"
        }
        return number
    }

    fun formatDate(iso: String): String {
        return try {
            val instant = Instant.parse(iso)
            val zone = ZoneId.systemDefault()
            val date = java.util.Date.from(instant.atZone(zone).toInstant())
            java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.MEDIUM, java.text.DateFormat.SHORT).format(date)
        } catch (_: Exception) {
            iso
        }
    }

    fun formatDuration(seconds: Int): String {
        val m = seconds / 60
        val s = seconds % 60
        return String.format(Locale.US, "%d:%02d", m, s)
    }

    fun formatSize(bytes: Long): String {
        return if (bytes < 1024) {
            "$bytes B"
        } else if (bytes < 1024 * 1024) {
            String.format(Locale.US, "%.1f KB", bytes / 1024.0)
        } else {
            String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))
        }
    }

    fun formatPosition(ms: Int): String {
        val totalSeconds = ms / 1000
        val m = totalSeconds / 60
        val s = totalSeconds % 60
        return String.format(Locale.US, "%d:%02d", m, s)
    }

    fun releasePlayer() {
        player?.let { p ->
            try {
                if (p.isPlaying) p.stop()
                p.release()
            } catch (_: Exception) {}
        }
        player = null
        playerPrepared = false
        playerPosition = 0
        playerDuration = 0
        playerError = null
    }

    fun playRecording(uriString: String, callId: String) {
        releasePlayer()
        playingCallId = callId
        val mp = MediaPlayer().apply {
            setOnPreparedListener {
                playerPrepared = true
                playerDuration = it.duration
                it.start()
            }
            setOnCompletionListener {
                releasePlayer()
                playingCallId = null
            }
            setOnErrorListener { _, _, _ ->
                playerError = "Playback failed"
                releasePlayer()
                playingCallId = null
                true
            }
        }
        try {
            mp.setDataSource(ctx, Uri.parse(uriString))
            mp.prepareAsync()
            player = mp
        } catch (e: Exception) {
            playerError = "Playback failed: ${e.message}"
            releasePlayer()
            playingCallId = null
        }
    }

    fun pauseRecording() {
        player?.let { p ->
            if (p.isPlaying) p.pause()
        }
    }

    fun resumeRecording() {
        player?.let { p ->
            if (!p.isPlaying) p.start()
        }
    }

    fun seekTo(position: Int) {
        player?.seekTo(position)
        playerPosition = position
    }

    fun matchesSearch(rec: StoredRecording): Boolean {
        if (searchQuery.isBlank()) return true
        val q = searchQuery.lowercase()
        return rec.number.lowercase().contains(q) ||
               rec.callId.lowercase().contains(q) ||
               rec.uri.lowercase().contains(q)
    }

    fun matchesDateFilter(rec: StoredRecording): Boolean {
        return when (dateFilter) {
            RecordingDateFilter.All -> true
            RecordingDateFilter.Today -> {
                try {
                    val instant = Instant.parse(rec.createdAt)
                    val today = Instant.now().atZone(ZoneId.systemDefault()).toLocalDate()
                    val recDate = instant.atZone(ZoneId.systemDefault()).toLocalDate()
                    recDate == today
                } catch (_: Exception) { false }
            }
            RecordingDateFilter.Last7Days -> {
                try {
                    val instant = Instant.parse(rec.createdAt)
                    val cutoff = Instant.now().minus(7, ChronoUnit.DAYS)
                    instant >= cutoff
                } catch (_: Exception) { false }
            }
            RecordingDateFilter.Last30Days -> {
                try {
                    val instant = Instant.parse(rec.createdAt)
                    val cutoff = Instant.now().minus(30, ChronoUnit.DAYS)
                    instant >= cutoff
                } catch (_: Exception) { false }
            }
        }
    }

    val storageFolder: String = if (Build.VERSION.SDK_INT >= 31) {
        Environment.DIRECTORY_RECORDINGS + "/Otodial"
    } else {
        Environment.DIRECTORY_MUSIC + "/Otodial Recordings"
    }
    val storageInfoText = "Recordings are saved to this phone in $storageFolder. Our servers keep a copy for at most 12 hours and delete it right after it's saved."

    val localCallIds = localRecordings.map { it.callId }.toSet()
    val pendingServerItems = serverRecordings.filter { it.status == "ready" && it.callId !in localCallIds }
    val processingServerItems = serverRecordings.filter { it.status == "processing" && it.callId !in localCallIds }

    val filteredRecordings = localRecordings.filter { matchesSearch(it) && matchesDateFilter(it) }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Call recordings") },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.Rounded.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    IconButton(onClick = { refresh() }, enabled = !loading) {
                        Icon(Icons.Rounded.Refresh, contentDescription = "Refresh")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surfaceContainer)
            )
        }
    ) { paddingValues ->
        Column(Modifier.fillMaxSize().padding(paddingValues)) {
            // Search bar
            Box(Modifier.fillMaxWidth().padding(16.dp)) {
                androidx.compose.material3.TextField(
                    value = searchQuery,
                    onValueChange = { searchQuery = it },
                    placeholder = { Text("Search by number or filename") },
                    leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = "Search") },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                        unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHighest
                    )
                )
            }

            // Date filter chips
            Row(
                Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                listOf(
                    RecordingDateFilter.All to RecordingDateFilter.All.label,
                    RecordingDateFilter.Today to RecordingDateFilter.Today.label,
                    RecordingDateFilter.Last7Days to RecordingDateFilter.Last7Days.label,
                    RecordingDateFilter.Last30Days to RecordingDateFilter.Last30Days.label
                ).forEach { (filter, label) ->
                    FilterChip(
                        selected = dateFilter == filter,
                        onClick = { dateFilter = filter },
                        label = { Text(label) },
                        modifier = Modifier.padding(bottom = 4.dp)
                    )
                }
            }

            LazyColumn(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp)
            ) {
                // Settings Card
                item {
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHighest)
                    ) {
                        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text("Settings", fontWeight = FontWeight.Bold, fontSize = 18.sp)
                                Text("Calls", fontSize = 14.sp, color = MaterialTheme.colorScheme.primary)
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column {
                                    Text("Auto-record calls", fontSize = 16.sp)
                                    Text("Record every call automatically", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                Switch(
                                    checked = prefs?.autoRecord ?: false,
                                    onCheckedChange = { newValue ->
                                        val previous = prefs?.autoRecord ?: false
                                        prefs = prefs?.copy(autoRecord = newValue)
                                        scope.launch(Dispatchers.IO) {
                                            val ok = updateRecordingPreferences(ctx, autoRecord = newValue)
                                            if (!ok) {
                                                prefs = prefs?.copy(autoRecord = previous)
                                                scope.launch { Toast.makeText(ctx, "Failed to update setting", Toast.LENGTH_SHORT).show() }
                                            }
                                        }
                                    }
                                )
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column {
                                    Text("Recording disclosure beep", fontSize = 16.sp)
                                    Text(
                                        "Some states and countries require everyone on the call to consent. Keep the beep on unless you're sure consent isn't required.",
                                        fontSize = 12.sp,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                                Switch(
                                    checked = (prefs?.disclosure == "beep"),
                                    onCheckedChange = { newValue ->
                                        val newDisclosure = if (newValue) "beep" else "none"
                                        val previous = prefs?.disclosure ?: "beep"
                                        prefs = prefs?.copy(disclosure = newDisclosure)
                                        scope.launch(Dispatchers.IO) {
                                            val ok = updateRecordingPreferences(ctx, disclosure = newDisclosure)
                                            if (!ok) {
                                                prefs = prefs?.copy(disclosure = previous)
                                                scope.launch { Toast.makeText(ctx, "Failed to update setting", Toast.LENGTH_SHORT).show() }
                                            }
                                        }
                                    }
                                )
                            }
                            Text(storageInfoText, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }

                // Storage permission rationale (API <= 28)
                if (Build.VERSION.SDK_INT <= 28 &&
                    ContextCompat.checkSelfPermission(ctx, Manifest.permission.WRITE_EXTERNAL_STORAGE) !=
                    android.content.pm.PackageManager.PERMISSION_GRANTED
                ) {
                    item {
                        Card(
                            modifier = Modifier.fillMaxWidth(),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer)
                        ) {
                            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Column {
                                        Text("Storage permission required", fontWeight = FontWeight.Bold, fontSize = 16.sp)
                                        Text("Allow storage so Otodial can save call recordings to your phone", fontSize = 14.sp)
                                    }
                                }
                                Button(onClick = { permissionLauncher.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE) }) {
                                    Text("Allow")
                                }
                            }
                        }
                    }
                }

                // Sync error
                if (syncError != null) {
                    item {
                        Card(
                            modifier = Modifier.fillMaxWidth(),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer)
                        ) {
                            Text("Sync failed: $syncError", modifier = Modifier.padding(16.dp), fontSize = 14.sp, color = MaterialTheme.colorScheme.onErrorContainer)
                        }
                    }
                }

                // Processing server items
                itemsIndexed(processingServerItems) { index, item ->
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHighest)
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            CircularProgressIndicator(modifier = Modifier.size(24.dp))
                            Column {
                                Text(formatPhoneNumber(item.number), fontSize = 16.sp)
                                Text("Processing…", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                }

                // Pending server items (ready but not saved locally)
                itemsIndexed(pendingServerItems) { index, item ->
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHighest)
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            CircularProgressIndicator(modifier = Modifier.size(24.dp))
                            Column {
                                Text(formatPhoneNumber(item.number), fontSize = 16.sp)
                                Text("Saving to phone…", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                }

                // Local recordings (filtered)
                itemsIndexed(filteredRecordings) { index, rec ->
                    val isExpanded = expandedCallId == rec.callId
                    val isPlaying = playingCallId == rec.callId && playerPrepared && player?.isPlaying == true
                    val isPreparing = playingCallId == rec.callId && !playerPrepared

                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHighest)
                    ) {
                        Column(verticalArrangement = Arrangement.spacedBy(0.dp)) {
                            // Main row
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(16.dp)
                                    .fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                                ) {
                                    Icon(
                                        imageVector = if (rec.direction == "inbound") Icons.Filled.CallReceived else Icons.Filled.CallMade,
                                        contentDescription = if (rec.direction == "inbound") "Incoming" else "Outgoing",
                                        tint = MaterialTheme.colorScheme.primary
                                    )
                                    Column {
                                        Text(formatPhoneNumber(rec.number), fontSize = 16.sp, fontWeight = FontWeight.Medium)
                                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                            Text(formatDate(rec.createdAt), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            Text("•", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            Text(formatDuration(rec.durationSec), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            Text("•", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            Text(formatSize(rec.sizeBytes), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                        }
                                    }
                                }
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                                ) {
                                    IconButton(onClick = { expandedCallId = if (isExpanded) null else rec.callId }) {
                                        Icon(
                                            imageVector = if (isExpanded) Icons.Rounded.ArrowDropUp else Icons.Rounded.ArrowDropDown,
                                            contentDescription = if (isExpanded) "Collapse" else "Expand"
                                        )
                                    }
                                }
                            }

                            // Expanded player
                            if (isExpanded) {
                                Column(modifier = Modifier.padding(16.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    // Player controls
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                                    ) {
                                        IconButton(onClick = {
                                            if (isPlaying) {
                                                pauseRecording()
                                            } else if (isPreparing) {
                                                // preparing, do nothing
                                            } else if (player != null && playerPrepared) {
                                                resumeRecording()
                                            } else {
                                                playRecording(rec.uri, rec.callId)
                                            }
                                        }) {
                                            Icon(
                                                imageVector = if (isPlaying) Icons.Filled.Pause else Icons.Filled.PlayArrow,
                                                contentDescription = if (isPlaying) "Pause" else "Play"
                                            )
                                        }
                                        // Seek slider
                                        Box(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .padding(top = 8.dp, bottom = 8.dp),
                                            contentAlignment = Alignment.CenterStart
                                        ) {
                                            Slider(
                                                value = playerPosition.toFloat(),
                                                onValueChange = { newPos ->
                                                    seekTo(newPos.toInt())
                                                },
                                                valueRange = 0f..playerDuration.toFloat().coerceAtLeast(1f),
                                                enabled = playerPrepared,
                                                modifier = Modifier.fillMaxWidth()
                                            )
                                        }
                                        Text(
                                            "${formatPosition(playerPosition)} / ${formatPosition(playerDuration)}",
                                            fontSize = 12.sp,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                    }

                                    if (playerError != null && playingCallId == rec.callId) {
                                        Text(playerError!!, fontSize = 12.sp, color = MaterialTheme.colorScheme.error)
                                    }

                                    // Action buttons
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                                    ) {
                                        // Transcript button
                                        IconButton(onClick = {
                                            onOpenTranscript(rec.callId)
                                        }) {
                                            Icon(Icons.Rounded.Description, contentDescription = "Transcript", tint = MaterialTheme.colorScheme.primary)
                                        }
                                        Text("Transcript", fontSize = 14.sp, color = MaterialTheme.colorScheme.primary, modifier = Modifier.align(Alignment.CenterVertically))

                                        androidx.compose.foundation.layout.Spacer(Modifier.weight(1f))

                                        IconButton(onClick = {
                                            val shareUri = RecordingStore(ctx).getShareUri(rec)
                                            shareUri?.let { uri ->
                                                val intent = Intent(Intent.ACTION_SEND).apply {
                                                    type = "audio/ogg"
                                                    putExtra(Intent.EXTRA_STREAM, uri)
                                                    flags = Intent.FLAG_GRANT_READ_URI_PERMISSION
                                                }
                                                try {
                                                    ctx.startActivity(Intent.createChooser(intent, "Share recording"))
                                                } catch (_: Exception) {
                                                    Toast.makeText(ctx, "No app to share", Toast.LENGTH_SHORT).show()
                                                }
                                            }
                                        }) {
                                            Icon(Icons.Filled.Share, contentDescription = "Share")
                                        }
                                        IconButton(onClick = {
                                            showDeleteDialog = rec
                                        }) {
                                            Icon(Icons.Filled.Delete, contentDescription = "Delete", tint = MaterialTheme.colorScheme.error)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // Empty state
                if (!loading && filteredRecordings.isEmpty() && pendingServerItems.isEmpty() && processingServerItems.isEmpty()) {
                    item {
                        Text(
                            if (searchQuery.isNotBlank() || dateFilter != RecordingDateFilter.All) "No recordings match your filters" else "No recordings yet",
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(32.dp),
                            textAlign = TextAlign.Center,
                            fontSize = 16.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }
        }
    }

    // Delete confirmation dialog
    showDeleteDialog?.let { rec ->
        AlertDialog(
            onDismissRequest = { showDeleteDialog = null },
            title = { Text("Delete recording?") },
            text = { Text("This will permanently delete the recording from your phone. This cannot be undone.") },
            confirmButton = {
                Button(onClick = {
                    scope.launch(Dispatchers.IO) {
                        RecordingStore(ctx).delete(rec)
                        localRecordings = RecordingStore(ctx).loadAll()
                    }
                    showDeleteDialog = null
                }) { Text("Delete") }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteDialog = null }) { Text("Cancel") }
            }
        )
    }

    // Player position update loop
    LaunchedEffect(playingCallId, playerPrepared) {
        if (playingCallId != null && playerPrepared) {
            while (playingCallId == playingCallId && player != null && playerPrepared) {
                try {
                    val p = player!!
                    if (p.isPlaying) {
                        playerPosition = p.currentPosition
                    }
                } catch (_: Exception) {}
                delay(250)
            }
        }
    }

    // Cleanup player on dispose
    DisposableEffect(Unit) {
        onDispose {
            releasePlayer()
        }
    }
}
