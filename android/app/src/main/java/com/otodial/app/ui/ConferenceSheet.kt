package com.otodial.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.app.data.Api
import com.otodial.app.data.ApiResult
import com.otodial.app.data.ConferenceParticipant
import com.otodial.app.data.Phone
import com.otodial.app.data.parseConferenceId
import com.otodial.app.data.parseConferenceParticipants
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val SheetBg = Color(0xFF14172E)
private val Glass = Color.White.copy(alpha = 0.10f)
private val Dim = Color.White.copy(alpha = 0.64f)
private val Good = Color(0xFF34D399)
private val Bad = Color(0xFFFF6B7D)
private val Accent = Color(0xFF6366F1)

private fun ApiResult.message(fallback: String): String =
    json?.optString("error")?.takeIf { it.isNotBlank() } ?: error ?: fallback

/** In-call conference: everything is mixed by Otodial's FreeSWITCH (mod_conference), not a paid Telnyx conference. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ConferenceSheet(callId: String, api: Api, onDismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    var conferenceId by remember { mutableStateOf<String?>(null) }
    var number by remember { mutableStateOf("") }
    var participants by remember { mutableStateOf<List<ConferenceParticipant>>(emptyList()) }
    var ended by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var confirmEnd by remember { mutableStateOf(false) }

    LaunchedEffect(callId) {
        val r = api.conferenceActive()
        if (r.ok) r.json?.let { j -> parseConferenceId(j)?.let { conferenceId = it } }
    }
    LaunchedEffect(conferenceId) {
        val id = conferenceId ?: return@LaunchedEffect
        while (!ended) {
            val r = api.conferenceParticipants(id)
            val body = r.json
            if (r.ok && body != null) {
                val (status, list) = parseConferenceParticipants(body)
                participants = list
                if (status == "ended") ended = true
            }
            delay(3000)
        }
    }

    fun control(memberId: Int, action: String) {
        val id = conferenceId ?: return
        scope.launch {
            val r = api.conferenceControl(id, memberId, action)
            if (!r.ok) error = r.message("Could not $action participant")
            else participants = participants.map { if (it.memberId == memberId && action != "kick") it.copy(muted = action == "mute") else it }
                .filterNot { it.memberId == memberId && action == "kick" }
        }
    }

    fun addPerson() {
        val digits = number.filter { it.isDigit() }
        if (digits.length < 10 || busy) return
        busy = true; error = null
        scope.launch {
            try {
                var id = conferenceId
                if (id == null) {
                    val m = api.conferenceMerge()
                    id = if (m.ok) m.json?.let { parseConferenceId(it) } else null
                    if (id == null) { error = m.message("Could not start the conference"); return@launch }
                    conferenceId = id; ended = false
                }
                val to = if (digits.length == 10) "+1$digits" else "+$digits"
                val a = api.conferenceAdd(id, to)
                if (a.ok) number = "" else error = a.message("Could not add that number")
            } finally { busy = false }
        }
    }

    ModalBottomSheet(sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true), onDismissRequest = onDismiss, containerColor = SheetBg, contentColor = Color.White) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).imePadding().padding(horizontal = 20.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("Conference call", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            Text(if (conferenceId == null) "Add someone to this call. Everyone joins one private Otodial room." else if (ended) "Conference ended" else "${participants.size} on the call", color = Dim, fontSize = 13.sp)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(
                    value = number,
                    onValueChange = { v -> number = v.filter { it.isDigit() || it in "+()- " }.take(18) },
                    placeholder = { Text("Phone number", color = Dim) },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                    modifier = Modifier.weight(1f),
                    colors = OutlinedTextFieldDefaults.colors(focusedTextColor = Color.White, unfocusedTextColor = Color.White, focusedBorderColor = Accent, unfocusedBorderColor = Glass, cursorColor = Color.White),
                )
                Button(onClick = { addPerson() }, enabled = !busy && number.count { it.isDigit() } >= 10, colors = ButtonDefaults.buttonColors(containerColor = Accent)) {
                    if (busy) CircularProgressIndicator(Modifier.size(18.dp), color = Color.White, strokeWidth = 2.dp)
                    else Text("Add")
                }
            }
            error?.let { Text(it, color = Bad, fontSize = 13.sp) }
            if (participants.isNotEmpty()) {
                LazyColumn(Modifier.heightIn(max = 300.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(participants, key = { it.memberId }) { p ->
                        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Glass).padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(10.dp).clip(CircleShape).background(if (p.talking) Good else Color.White.copy(alpha = 0.25f)))
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(p.name?.takeIf { it.isNotBlank() && it != p.number } ?: Phone.pretty(p.number), maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.Medium)
                                if (p.muted) Text("Muted", color = Dim, fontSize = 12.sp)
                            }
                            IconButton(onClick = { control(p.memberId, if (p.muted) "unmute" else "mute") }) {
                                Icon(if (p.muted) Icons.Rounded.MicOff else Icons.Rounded.Mic, if (p.muted) "Unmute" else "Mute", tint = if (p.muted) Bad else Color.White)
                            }
                            IconButton(onClick = { control(p.memberId, "kick") }) { Icon(Icons.Rounded.PersonRemove, "Remove", tint = Color.White) }
                        }
                    }
                }
            }
            if (conferenceId != null && !ended) {
                OutlinedButton(onClick = { confirmEnd = true }, modifier = Modifier.fillMaxWidth(), colors = ButtonDefaults.outlinedButtonColors(contentColor = Bad)) { Text("End conference") }
            }
        }
    }
    if (confirmEnd) {
        AlertDialog(
            onDismissRequest = { confirmEnd = false },
            title = { Text("End conference?") },
            text = { Text("Everyone on the call will be disconnected.") },
            confirmButton = {
                TextButton(onClick = {
                    confirmEnd = false
                    val id = conferenceId ?: return@TextButton
                    scope.launch {
                        val r = api.conferenceEnd(id)
                        if (r.ok) { ended = true; participants = emptyList(); onDismiss() } else error = r.message("Could not end the conference")
                    }
                }) { Text("End", color = Bad) }
            },
            dismissButton = { TextButton(onClick = { confirmEnd = false }) { Text("Cancel") } },
        )
    }
}
