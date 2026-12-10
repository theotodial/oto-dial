package com.otodial.app.data

import android.app.Application
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.core.content.ContextCompat
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.otodial.app.ContactsHelper
import com.otodial.app.Prefs
import com.otodial.app.Push
import com.otodial.app.engine.Engine
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

class AppViewModel(app: Application) : AndroidViewModel(app) {
    private val ctx get() = getApplication<Application>()
    private val api = Api(app)
    val demo = DemoData.enabled

    private val _loggedIn = MutableStateFlow(Prefs.loggedIn(app) || demo)
    val loggedIn: StateFlow<Boolean> = _loggedIn.asStateFlow()
    private val _user = MutableStateFlow<User?>(null)
    val user = _user.asStateFlow()
    private val _account = MutableStateFlow<Account?>(null)
    val account = _account.asStateFlow()
    private val _numbers = MutableStateFlow<List<String>>(emptyList())
    val numbers = _numbers.asStateFlow()
    private val _offline = MutableStateFlow(false)
    val offline = _offline.asStateFlow()

    private val _recents = MutableStateFlow<List<CallItem>?>(null)
    val recents = _recents.asStateFlow()
    private val _phoneContacts = MutableStateFlow<List<Contact>>(emptyList())
    private val _cloudContacts = MutableStateFlow<List<Contact>>(emptyList())
    private val _contacts = MutableStateFlow<List<Contact>?>(null)
    val contacts = _contacts.asStateFlow()
    private val _contactsPermission = MutableStateFlow(ContactsHelper.hasPermission(app))
    val contactsPermission = _contactsPermission.asStateFlow()
    private val _threads = MutableStateFlow<List<SmsThread>?>(null)
    val threads = _threads.asStateFlow()
    private val _favorites = MutableStateFlow(loadFavorites())
    val favorites = _favorites.asStateFlow()
    private val _messages = MutableStateFlow<List<SmsMessage>?>(null)
    val messages = _messages.asStateFlow()
    private var threadJob: Job? = null

    private val _toast = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val toast = _toast.asSharedFlow()

    private val callsChanged = object : BroadcastReceiver() {
        override fun onReceive(c: Context?, i: Intent?) { viewModelScope.launch { delay(1500); loadRecents() } }
    }

    init {
        ContextCompat.registerReceiver(app, callsChanged, IntentFilter(Engine.ACTION_CALLS_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED)
        restoreCachedUser()
        if (demo) DemoData.populate(this) else if (_loggedIn.value) refreshAll()
    }

    override fun onCleared() {
        try { ctx.unregisterReceiver(callsChanged) } catch (_: Exception) {}
    }

    fun emitToast(s: String) { _toast.tryEmit(s) }

    // ---------------------------------------------------------------- session
    private fun restoreCachedUser() {
        Prefs.userJson(ctx)?.let { runCatching { parseBootstrap(JSONObject(it)) } }
    }

    suspend fun login(email: String, password: String): String? {
        val r = api.login(email.trim().lowercase(), password)
        val token = r.json?.str("token")
        if (!r.ok || token == null) return r.error ?: "Invalid email or password"
        onToken(token, r.json.optJSONObject("user"))
        return null
    }

    suspend fun signup(name: String, email: String, password: String): String? {
        val r = api.register(name.trim(), email.trim().lowercase(), password)
        val token = r.json?.str("token")
        if (!r.ok || token == null) return r.error ?: "Could not create your account"
        onToken(token, r.json.optJSONObject("user"))
        return null
    }

    private fun onToken(token: String, user: JSONObject?) {
        Prefs.setAuthToken(ctx, token)
        user?.let { _user.value = User(it.optString("_id", it.optString("id")), it.optString("name"), it.optString("email"), it.optBoolean("isEmailVerified", true)) }
        _loggedIn.value = true
        Push.onLogin(ctx)
        Engine.start(ctx)
        refreshAll()
    }

    fun signOut() {
        if (demo) return
        Engine.signOut(ctx)
        com.otodial.app.Backend.unregisterDevice(ctx, Prefs.authToken(ctx))
        Prefs.setAuthToken(ctx, null)
        Prefs.setUserJson(ctx, null)
        _user.value = null; _account.value = null; _numbers.value = emptyList()
        _recents.value = null; _cloudContacts.value = emptyList(); _threads.value = null
        mergeContacts()
        _loggedIn.value = false
        com.otodial.app.CallService.sync(ctx)
    }

    private fun handleAuthFailure(r: ApiResult): Boolean {
        if (r.unauthorized && !demo) {
            signOut()
            _toast.tryEmit("Your session expired. Please sign in again.")
            return true
        }
        _offline.value = r.offline
        return false
    }

    fun refreshAll() {
        if (demo) return
        viewModelScope.launch { loadAccount() }
        viewModelScope.launch { loadRecents() }
        viewModelScope.launch { loadContacts() }
        viewModelScope.launch { loadThreads() }
    }

    suspend fun loadAccount() {
        if (demo) return
        val r = api.bootstrap()
        if (!r.ok) { handleAuthFailure(r); return }
        _offline.value = false
        r.json?.let { Prefs.setUserJson(ctx, it.toString()); parseBootstrap(it) }
        val n = api.numbers()
        if (n.ok) {
            val arr = n.json?.optJSONArray("numbers") ?: JSONArray()
            _numbers.value = arr.objects().filter { (it.str("status") ?: "active") == "active" }.mapNotNull { it.str("phoneNumber") }
        }
    }

    private fun parseBootstrap(j: JSONObject) {
        j.optJSONObject("user")?.let { u ->
            _user.value = User(u.optString("_id"), u.optString("name").ifBlank { u.optString("firstName") }, u.optString("email"), u.optBoolean("isEmailVerified", true))
        }
        val s = j.optJSONObject("subscription")
        val usage = j.optJSONObject("usage")
        _account.value = Account(
            planName = s?.str("planName"),
            active = s?.optBoolean("isActive") == true,
            creditsRemaining = usage?.takeIf { it.has("creditsRemaining") }?.optDouble("creditsRemaining"),
            creditsLimit = usage?.takeIf { it.has("creditsLimit") }?.optDouble("creditsLimit"),
            voiceEnabled = s?.optBoolean("voiceCallsEnabled", true) != false,
            identityStatus = j.optJSONObject("user")?.str("identityVerificationStatus"),
        )
    }

    // ---------------------------------------------------------------- recents
    suspend fun loadRecents() {
        if (demo) return
        val r = api.calls(200)
        if (!r.ok) { handleAuthFailure(r); if (_recents.value == null) _recents.value = emptyList(); return }
        _recents.value = r.json?.optJSONArray("calls").objects().map {
            CallItem(
                id = it.optString("_id"),
                number = it.str("phoneNumber") ?: it.str("fromNumber") ?: "",
                direction = it.optString("direction", "outbound"),
                status = it.optString("status"),
                createdAt = parseTime(it.str("createdAt")),
                durationSec = it.optInt("durationSeconds", 0),
                callType = it.str("callType"),
            )
        }
    }

    fun deleteCall(id: String) {
        _recents.value = _recents.value?.filterNot { it.id == id }
        if (!demo) viewModelScope.launch { api.deleteCall(id.removePrefix("call-")) }
    }

    // ---------------------------------------------------------------- contacts
    fun loadPhoneContacts() {
        _contactsPermission.value = ContactsHelper.hasPermission(ctx)
        if (!_contactsPermission.value) { mergeContacts(); return }
        viewModelScope.launch(kotlinx.coroutines.Dispatchers.IO) {
            val list = ContactsHelper.list(ctx).objects().map {
                Contact("p${it.optString("id")}:${Phone.key(it.optString("number"))}", it.optString("id"), it.optString("name"),
                    it.optString("number"), it.str("label"), it.str("photo"), it.optBoolean("starred"), "phone")
            }
            _phoneContacts.value = list
            mergeContacts()
        }
    }

    suspend fun loadContacts() {
        loadPhoneContacts()
        if (demo) return
        val all = mutableListOf<Contact>()
        for (page in 1..10) {
            val r = api.contacts(page)
            if (!r.ok) { handleAuthFailure(r); break }
            val batch = r.json?.optJSONArray("contacts").objects()
            batch.forEach {
                all.add(Contact("o${it.optString("_id")}", it.optString("_id"), it.optString("name").ifBlank { it.optString("phoneNumber") },
                    it.optString("phoneNumber"), "Otodial", null, false, "otodial"))
            }
            val pages = r.json?.optJSONObject("pagination")?.optInt("pages", 1) ?: 1
            if (page >= pages || batch.isEmpty()) break
        }
        _cloudContacts.value = all
        mergeContacts()
    }

    internal fun setDemoContacts(list: List<Contact>) { _phoneContacts.value = list; mergeContacts() }

    private fun mergeContacts() {
        val seen = HashSet<String>()
        val out = ArrayList<Contact>()
        for (c in _phoneContacts.value) { val k = Phone.key(c.number); if (k.isNotEmpty() && seen.add(k)) out.add(c) }
        for (c in _cloudContacts.value) { val k = Phone.key(c.number); if (k.isNotEmpty() && seen.add(k)) out.add(c) }
        out.sortWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })
        _contacts.value = out
    }

    fun nameFor(number: String?): String? {
        val k = Phone.key(number)
        if (k.isEmpty()) return null
        return _contacts.value?.firstOrNull { Phone.key(it.number) == k }?.name
            ?: _favorites.value.firstOrNull { Phone.key(it.number) == k }?.name?.takeIf { it.isNotBlank() }
    }

    fun contactFor(number: String?): Contact? {
        val k = Phone.key(number)
        return _contacts.value?.firstOrNull { Phone.key(it.number) == k }
    }

    fun saveToOtodial(name: String, number: String) = viewModelScope.launch {
        val r = api.addContact(name, Phone.e164(number) ?: number)
        _toast.tryEmit(if (r.ok) "Saved to Otodial contacts" else (r.error ?: "Could not save"))
        if (r.ok) loadContacts()
    }

    fun importPhoneContacts() = viewModelScope.launch {
        if (demo) { _toast.tryEmit("Imported 6 contacts"); return@launch }
        val list = _phoneContacts.value.mapNotNull { c -> Phone.e164(c.number)?.let { c.name.ifBlank { Phone.pretty(it) } to it } }
            .distinctBy { Phone.key(it.second) }
        if (list.isEmpty()) { _toast.tryEmit("No US/Canada numbers found in your phone contacts"); return@launch }
        val r = api.importContacts(list)
        if (r.ok) {
            val j = r.json
            _toast.tryEmit("Synced ${j?.optInt("imported", list.size) ?: list.size} contacts to Otodial")
            loadContacts()
        } else _toast.tryEmit(if (r.code == 404) "Contact sync needs the latest Otodial server" else (r.error ?: "Could not sync contacts"))
    }

    // ---------------------------------------------------------------- favorites / speed dial
    private fun loadFavorites(): List<Favorite> = runCatching {
        JSONArray(Prefs.favorites(getApplication())).objects().map { Favorite(it.optString("number"), it.optString("name")) }
    }.getOrDefault(emptyList())

    fun isFavorite(number: String) = _favorites.value.any { Phone.key(it.number) == Phone.key(number) }

    fun toggleFavorite(number: String, name: String?) {
        val k = Phone.key(number)
        val next = if (isFavorite(number)) _favorites.value.filterNot { Phone.key(it.number) == k }
        else _favorites.value + Favorite(number, name ?: "")
        _favorites.value = next
        Prefs.setFavorites(ctx, JSONArray(next.map { JSONObject().put("number", it.number).put("name", it.name) }).toString())
    }

    // ---------------------------------------------------------------- messages
    suspend fun loadThreads() {
        if (demo) return
        val r = api.threads()
        if (!r.ok) { handleAuthFailure(r); if (_threads.value == null) _threads.value = emptyList(); return }
        val unread = api.unreadCounts().json?.optJSONObject("unreadCounts")
        _threads.value = r.json?.optJSONArray("threads").objects().map {
            val id = it.optString("threadId")
            SmsThread(id, it.optString("phone", it.optString("externalNumber")), it.optString("lastMessage"), parseTime(it.str("updatedAt")),
                unread?.optInt(id, 0) ?: 0)
        }
    }

    fun openThread(phone: String) {
        threadJob?.cancel()
        _messages.value = if (demo) DemoData.messages(phone) else null
        if (demo) return
        threadJob = viewModelScope.launch {
            api.markRead(phone)
            while (true) {
                val r = api.messages(phone)
                if (r.ok) {
                    val server = r.json?.optJSONArray("messages").objects().map {
                        SmsMessage(it.optString("id"), it.optString("text", it.optString("message")), it.optString("direction") != "inbound",
                            it.optString("status"), parseTime(it.str("created_at") ?: it.str("timestamp")), it.str("deliveryError"))
                    }
                    val pending = _messages.value.orEmpty().filter { it.id.startsWith("tmp") && it.status != "sent" }
                    _messages.value = server + pending.filter { p -> server.none { it.outbound && it.text == p.text && it.createdAt >= p.createdAt - 60_000 } }
                } else if (_messages.value == null) _messages.value = emptyList()
                delay(6000)
            }
        }
    }

    fun closeThread() { threadJob?.cancel(); threadJob = null; viewModelScope.launch { loadThreads() } }

    fun sendSms(to: String, text: String) {
        val tmp = SmsMessage("tmp${System.currentTimeMillis()}", text, true, "sending", System.currentTimeMillis())
        _messages.value = _messages.value.orEmpty() + tmp
        if (demo) { _messages.value = _messages.value.orEmpty().map { if (it.id == tmp.id) it.copy(status = "delivered") else it }; return }
        viewModelScope.launch {
            val r = api.sendSms(Phone.e164(to) ?: to, text)
            _messages.value = _messages.value.orEmpty().map {
                if (it.id == tmp.id) it.copy(status = if (r.ok) "sent" else "failed", error = r.error) else it
            }
            if (!r.ok) _toast.tryEmit(r.error ?: "Message not sent")
        }
    }

    internal fun demoFill(user: User, account: Account, numbers: List<String>, recents: List<CallItem>, threads: List<SmsThread>, favs: List<Favorite>) {
        _user.value = user; _account.value = account; _numbers.value = numbers; _recents.value = recents; _threads.value = threads
        _favorites.value = favs
    }

    companion object {
        fun parseTime(s: String?): Long = try { if (s == null) 0 else Instant.parse(s).toEpochMilli() } catch (_: Exception) { 0 }
    }
}
