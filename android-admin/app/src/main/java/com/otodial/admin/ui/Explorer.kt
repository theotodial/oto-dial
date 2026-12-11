package com.otodial.admin.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.otodial.admin.data.*
import org.json.JSONArray
import org.json.JSONObject

/** Renders any audited admin payload as highlights + readable sections. Used for forensic / report modules. */
fun LazyListScope.explorer(root: JSONObject, skip: Set<String> = emptySet(), prefix: String = "x") {
    val hl = ExplorerFormat.highlights(root.obj("data") ?: root.obj("report") ?: root)
    if (hl.isNotEmpty()) item(key = "${prefix}_hl") {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            hl.chunked(2).forEach { row ->
                TileRow { row.forEach { (k, v) -> KpiTile(k, v, Modifier.weight(1f), tone = Tone.Accent) }; if (row.size == 1) Spacer(Modifier.weight(1f)) }
            }
        }
    }
    val body = if (root.length() <= 3 && (root.obj("data") != null || root.obj("report") != null)) (root.obj("data") ?: root.obj("report"))!! else root
    val prims = ArrayList<Pair<String, Any?>>()
    val sections = ArrayList<Pair<String, Any>>()
    body.keys().forEach { k ->
        if (ExplorerFormat.hidden(k) || k in skip) return@forEach
        when (val v = body.opt(k)) { is JSONObject, is JSONArray -> sections.add(k to v); else -> prims.add(k to v) }
    }
    if (prims.isNotEmpty()) item(key = "${prefix}_prims") { Panel { prims.forEach { (k, v) -> KeyValue(ExplorerFormat.label(k), ExplorerFormat.value(k, v)) } } }
    sections.forEach { (k, v) ->
        item(key = "${prefix}_t_$k") { SectionTitle(Fmt.humanize(k) + if (v is JSONArray) " · ${v.length()}" else "") }
        item(key = "${prefix}_s_$k") { if (v is JSONObject) ObjectPanel(v, 0) else ArrayPanel(v as JSONArray) }
    }
}

@Composable
fun ObjectPanel(o: JSONObject, depth: Int) {
    val p = LocalPalette.current
    Panel {
        if (o.length() == 0) Text("Nothing recorded.", style = Type.small, color = p.text3)
        o.keys().forEach { k ->
            if (ExplorerFormat.hidden(k)) return@forEach
            when (val v = o.opt(k)) {
                is JSONObject -> if (depth < 2) {
                    Spacer(Modifier.height(6.dp)); Overline(Fmt.humanize(k)); Spacer(Modifier.height(2.dp))
                    v.keys().forEach { k2 ->
                        val v2 = v.opt(k2)
                        if (!ExplorerFormat.hidden(k2) && v2 !is JSONObject && v2 !is JSONArray) KeyValue(ExplorerFormat.label(k2), ExplorerFormat.value(k2, v2))
                        else if (v2 is JSONArray) KeyValue(ExplorerFormat.label(k2), ExplorerFormat.value(k2, v2))
                    }
                } else KeyValue(ExplorerFormat.label(k), ExplorerFormat.value(k, v))
                is JSONArray -> if (v.objects().isNotEmpty() && depth < 1) { Spacer(Modifier.height(6.dp)); Overline(Fmt.humanize(k) + " · ${v.length()}"); ArrayRows(v, 5) }
                    else KeyValue(ExplorerFormat.label(k), ExplorerFormat.value(k, v))
                else -> KeyValue(ExplorerFormat.label(k), ExplorerFormat.value(k, v))
            }
        }
    }
}

@Composable
fun ArrayPanel(a: JSONArray) {
    val p = LocalPalette.current
    Panel(padding = 8.dp) {
        if (a.length() == 0) Text("Nothing recorded.", style = Type.small, color = p.text3, modifier = Modifier.padding(8.dp))
        else if (a.objects().isEmpty()) Text(a.strings().joinToString(", "), style = Type.body, color = p.text2, modifier = Modifier.padding(8.dp))
        else ArrayRows(a, 25)
    }
}

@Composable
private fun ArrayRows(a: JSONArray, initial: Int) {
    val p = LocalPalette.current
    var expanded by remember { mutableStateOf<Int?>(null) }
    var all by remember { mutableStateOf(false) }
    val list = a.objects()
    val shown = if (all) list else list.take(initial)
    shown.forEachIndexed { i, o ->
        if (i > 0) Hairline(Modifier.padding(horizontal = 8.dp))
        Column(Modifier.fillMaxWidth().clickable { expanded = if (expanded == i) null else i }.padding(horizontal = 8.dp, vertical = 10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(ExplorerFormat.value("title", ExplorerFormat.title(o)), style = Type.bodyStrong, color = p.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    ExplorerFormat.subtitle(o).takeIf { it.isNotBlank() }?.let { Text(it, style = Type.small, color = p.text3, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                }
                ExplorerFormat.status(o)?.let { Spacer(Modifier.width(8.dp)); StatusBadge(it) }
            }
            if (expanded == i) {
                Spacer(Modifier.height(6.dp))
                o.keys().forEach { k -> if (!ExplorerFormat.hidden(k)) KeyValue(ExplorerFormat.label(k), ExplorerFormat.value(k, o.opt(k))) }
            }
        }
    }
    if (!all && list.size > initial) Text("Show all ${list.size}", style = Type.smallStrong, color = p.accent, modifier = Modifier.clickable { all = true }.padding(12.dp))
}
