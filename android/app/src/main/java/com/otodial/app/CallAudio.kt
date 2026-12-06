package com.otodial.app

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.telecom.CallAudioState
import androidx.core.content.getSystemService
import com.otodial.app.telecom.TelecomBridge
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class AudioRouteState(val route: String = CallAudio.EARPIECE, val available: List<String> = listOf(CallAudio.EARPIECE, CallAudio.SPEAKER), val bluetoothName: String? = null)

/**
 * Call audio: earpiece by default, Bluetooth / wired headset automatically, speaker on demand.
 * Routed through Telecom (CallAudioState) when the call has a Connection, otherwise directly via
 * AudioManager (MODE_IN_COMMUNICATION + communication device). Also owns the proximity wake lock
 * (screen off at the ear) while on the earpiece.
 */
object CallAudio {
    const val EARPIECE = "earpiece"
    const val SPEAKER = "speaker"
    const val BLUETOOTH = "bluetooth"
    const val HEADSET = "headset"

    private val main = Handler(Looper.getMainLooper())
    private val _state = MutableStateFlow(AudioRouteState())
    val state: StateFlow<AudioRouteState> = _state.asStateFlow()

    private var active = false
    private var userChose = false
    private var connected = false
    private var proximity: PowerManager.WakeLock? = null
    private var callback: AudioDeviceCallback? = null

    private fun am(c: Context) = c.applicationContext.getSystemService<AudioManager>()!!

    fun start(c: Context) {
        if (active) return
        active = true
        userChose = false
        val am = am(c)
        if (TelecomBridge.connection == null) am.mode = AudioManager.MODE_IN_COMMUNICATION
        val r = defaultRoute(c)
        apply(c, r)
        if (callback == null) {
            callback = object : AudioDeviceCallback() {
                override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>?) = devicesChanged(c)
                override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>?) = devicesChanged(c)
            }
            am.registerAudioDeviceCallback(callback, main)
        }
    }

    fun stop(c: Context) {
        if (!active) return
        active = false
        connected = false
        val am = am(c)
        try {
            if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice()
            @Suppress("DEPRECATION")
            run {
                if (am.isBluetoothScoOn) { am.stopBluetoothSco(); am.isBluetoothScoOn = false }
                am.isSpeakerphoneOn = false
            }
        } catch (_: Exception) {}
        am.mode = AudioManager.MODE_NORMAL
        callback?.let { am.unregisterAudioDeviceCallback(it) }
        callback = null
        updateProximity(c)
        _state.value = AudioRouteState(available = available(c))
    }

    fun setRoute(c: Context, r: String) {
        userChose = true
        apply(c, r)
    }

    fun setCallConnected(c: Context, on: Boolean) {
        connected = on
        updateProximity(c)
    }

    fun onTelecomAudioState(c: Context, s: CallAudioState) {
        val route = when (s.route) {
            CallAudioState.ROUTE_SPEAKER -> SPEAKER
            CallAudioState.ROUTE_BLUETOOTH -> BLUETOOTH
            CallAudioState.ROUTE_WIRED_HEADSET -> HEADSET
            else -> EARPIECE
        }
        val avail = mutableListOf<String>()
        if (s.supportedRouteMask and CallAudioState.ROUTE_EARPIECE != 0) avail.add(EARPIECE)
        if (s.supportedRouteMask and CallAudioState.ROUTE_WIRED_HEADSET != 0) avail.add(HEADSET)
        if (s.supportedRouteMask and CallAudioState.ROUTE_SPEAKER != 0) avail.add(SPEAKER)
        if (s.supportedRouteMask and CallAudioState.ROUTE_BLUETOOTH != 0) avail.add(BLUETOOTH)
        val bt = if (Build.VERSION.SDK_INT >= 28) try { s.activeBluetoothDevice?.name } catch (_: SecurityException) { null } else null
        _state.value = AudioRouteState(route, avail.ifEmpty { listOf(EARPIECE, SPEAKER) }, bt ?: _state.value.bluetoothName)
        updateProximity(c)
    }

    private fun devicesChanged(c: Context) {
        if (!active) return
        val avail = available(c)
        val cur = _state.value.route
        if (cur !in avail || !userChose) apply(c, defaultRoute(c)) else _state.value = _state.value.copy(available = avail, bluetoothName = bluetoothName(c))
    }

    private fun defaultRoute(c: Context): String {
        val a = available(c)
        return when {
            BLUETOOTH in a -> BLUETOOTH
            HEADSET in a -> HEADSET
            EARPIECE in a -> EARPIECE
            else -> SPEAKER
        }
    }

    fun available(c: Context): List<String> {
        val am = am(c)
        val out = linkedSetOf<String>()
        val outs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        if (outs.any { it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE } || c.packageManager.hasSystemFeature("android.hardware.telephony")) out.add(EARPIECE)
        out.add(SPEAKER)
        val devices = if (Build.VERSION.SDK_INT >= 31) am.availableCommunicationDevices else outs.toList()
        for (d in devices) {
            when (d.type) {
                AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> out.add(BLUETOOTH)
                AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET -> out.add(HEADSET)
            }
            if (Build.VERSION.SDK_INT >= 31 && d.type == AudioDeviceInfo.TYPE_BLE_HEADSET) out.add(BLUETOOTH)
        }
        return out.toList()
    }

    private fun bluetoothName(c: Context): String? = try {
        val am = am(c)
        val devices = if (Build.VERSION.SDK_INT >= 31) am.availableCommunicationDevices else am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).toList()
        devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || (Build.VERSION.SDK_INT >= 31 && it.type == AudioDeviceInfo.TYPE_BLE_HEADSET) }?.productName?.toString()
    } catch (_: SecurityException) { null }

    @SuppressLint("NewApi")
    private fun apply(c: Context, r: String) {
        // Telecom-managed call: ask Telecom to switch (it reports back via onTelecomAudioState).
        val telecomRoute = when (r) {
            SPEAKER -> CallAudioState.ROUTE_SPEAKER
            BLUETOOTH -> CallAudioState.ROUTE_BLUETOOTH
            HEADSET -> CallAudioState.ROUTE_WIRED_HEADSET
            else -> CallAudioState.ROUTE_EARPIECE
        }
        if (TelecomBridge.setRoute(telecomRoute)) {
            _state.value = _state.value.copy(route = r)
            updateProximity(c)
            return
        }
        val am = am(c)
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                val wanted = when (r) {
                    SPEAKER -> listOf(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)
                    BLUETOOTH -> listOf(AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET)
                    HEADSET -> listOf(AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES)
                    else -> listOf(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE)
                }
                val dev = am.availableCommunicationDevices.firstOrNull { it.type in wanted }
                if (dev != null) am.setCommunicationDevice(dev) else am.clearCommunicationDevice()
            } else {
                @Suppress("DEPRECATION")
                when (r) {
                    SPEAKER -> { if (am.isBluetoothScoOn) am.stopBluetoothSco(); am.isBluetoothScoOn = false; am.isSpeakerphoneOn = true }
                    BLUETOOTH -> { am.isSpeakerphoneOn = false; am.startBluetoothSco(); am.isBluetoothScoOn = true }
                    else -> { if (am.isBluetoothScoOn) am.stopBluetoothSco(); am.isBluetoothScoOn = false; am.isSpeakerphoneOn = false }
                }
            }
        } catch (_: Exception) {}
        _state.value = AudioRouteState(r, available(c), bluetoothName(c))
        updateProximity(c)
    }

    private fun updateProximity(c: Context) {
        val on = active && connected && _state.value.route == EARPIECE
        val pm = c.applicationContext.getSystemService<PowerManager>() ?: return
        if (on) {
            if (proximity == null && pm.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK))
                proximity = pm.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "otodial:proximity")
            proximity?.let { if (!it.isHeld) it.acquire(4 * 60 * 60 * 1000L) }
        } else {
            proximity?.let { if (it.isHeld) it.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY) }
        }
    }
}
