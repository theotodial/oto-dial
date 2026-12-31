package com.otodial.app.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.app.R
import androidx.compose.ui.graphics.Color

/** Continues the system splash: the same centered mark, with the wordmark underneath. */
@Composable
fun LaunchScreen() {
    val o = Oto.c
    val ink = if (o.dark) Color.White else Color(0xFF262626)
    Box(
        Modifier.fillMaxSize().background(o.bg).pointerInput(Unit) {
            awaitPointerEventScope {
                while (true) awaitPointerEvent().changes.forEach { it.consume() }
            }
        },
        contentAlignment = Alignment.Center
    ) {
        Image(painterResource(R.drawable.otodial_mark), contentDescription = null,
            modifier = Modifier.size(132.dp), colorFilter = ColorFilter.tint(ink))
        Text("OTO DIAL", color = ink, fontSize = 27.sp, lineHeight = 32.sp,
            fontWeight = FontWeight.Bold, letterSpacing = 3.sp, maxLines = 1,
            modifier = Modifier.offset(y = 100.dp))
    }
}
