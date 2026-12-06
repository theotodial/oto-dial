package com.otodial.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.otodial.app.engine.Engine

class ActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            CallService.ACTION_DECLINE -> Engine.decline(context)
            CallService.ACTION_HANGUP -> Engine.hangup(context)
        }
    }
}
