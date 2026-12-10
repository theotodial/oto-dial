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
import kotlinx.coroutines.async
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
    /** Every background job goes through this: an unexpected exception becomes a message, never a crash. */
    private val guard = kotlinx.coroutines.CoroutineExceptionHandler { _, e ->
        android.util.Log.e("OtodialVM", "background task failed", e)
        _toast.tryEmit("Something went wrong. Please try again.")
    }
    private val scope get() = kotlinx.coroutines.CoroutineScope(viewModelScope.coroutineContext + guard)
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
    private val _googleOnly = MutableStateFlow<Boolean>(false)
    val googleOnly: StateFlow<Boolean> = _googleOnly.asStateFlow()
    val authMethod get() = Prefs.authMethod(ctx)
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
        override fun onReceive(c: Context?, i: Intent?) { scope.launch { delay(1500); loadRecents() } }
    }

    init {
        _googleOnly.value = Prefs.googleOnly(ctx)
        ContextCompat.registerReceiver(app, callsChanged, IntentFilter(Engine.ACTION_CALLS_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED)
        restoreCachedUser()
        if (!demo) restoreCachedThreads()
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
        Prefs.setAuthMethod(ctx, "email")
        onToken(token, r.json.optJSONObject("user"))
        return null
    }

    // ---------------------------------------------------------------- Google (Custom Tab + PKCE)
    /** Returns the URL to open in a Custom Tab; the verifier stays on the device. */
    fun googleSignInUrl(): String {
        val bytes = ByteArray(32).also { java.security.SecureRandom().nextBytes(it) }
        val verifier = android.util.Base64.encodeToString(bytes, android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP or android.util.Base64.NO_PADDING)
        Prefs.setOauthVerifier(ctx, verifier)
        return "${com.otodial.app.BuildConfig.API_ORIGIN}/api/auth/google?mobile=1&mobile_challenge=${Pkce.challenge(verifier)}"
    }

    suspend fun completeGoogle(code: String?, error: String?): String? {
        if (error != null) return error
        val verifier = Prefs.oauthVerifier(ctx) ?: return "Google sign-in expired. Please try again."
        if (code.isNullOrBlank()) return "Google sign-in was cancelled."
        val r = api.googleExchange(code, verifier)
        Prefs.setOauthVerifier(ctx, null)
        val token = r.json?.str("token")
        if (!r.ok || token == null) return r.error ?: "Google sign-in failed. Please try again."
        Prefs.setAuthMethod(ctx, "google")
        Prefs.setGoogleOnly(ctx, r.json.optJSONObject("user")?.optBoolean("googleOnly") == true)
        onToken(token, r.json.optJSONObject("user"))
        return null
    }

    /** Sliding session: swap for a fresh 7-day token once the current one is > 2 days old. */
    fun maybeRefreshToken() {
        if (demo || !Prefs.loggedIn(ctx)) return
        val age = System.currentTimeMillis() - Prefs.tokenSavedAt(ctx)
        if (Prefs.tokenSavedAt(ctx) != 0L && age < 2 * 24 * 3600_000L) return
        scope.launch {
            val r = api.refreshToken()
            r.json?.str("token")?.takeIf { r.ok }?.let { Prefs.setAuthToken(ctx, it); Prefs.setTokenSavedAt(ctx, System.currentTimeMillis()) }
            if (r.unauthorized) handleAuthFailure(r)
        }
    }

    suspend fun signup(name: String, email: String, password: String): String? {
        val r = api.register(name.trim(), email.trim().lowercase(), password)
        val token = r.json?.str("token")
        if (!r.ok || token == null) return r.error ?: "Could not create your account"
        Prefs.setAuthMethod(ctx, "email")
        onToken(token, r.json.optJSONObject("user"))
        return null
    }

    private fun onToken(token: String, user: JSONObject?) {
        Prefs.setAuthToken(ctx, token)
        Prefs.setTokenSavedAt(ctx, System.currentTimeMillis())
        user?.let { _user.value = User(it.txt("_id", it.txt("id")), it.txt("name"), it.txt("email"), it.optBoolean("isEmailVerified", true)) }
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
        Prefs.setAuthMethod(ctx, null)
        Prefs.setGoogleOnly(ctx, false)
        Prefs.setTokenSavedAt(ctx, 0L)
        _user.value = null; _account.value = null; _numbers.value = emptyList()
        _recents.value = null; _cloudContacts.value = emptyList(); _threads.value = null
        Prefs.setThreadsCache(ctx, null); messageCache.clear(); contactIndex = emptyMap()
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
        scope.launch { loadAccount() }
        scope.launch { loadRecents() }
        scope.launch { loadContacts() }
        scope.launch { loadThreads() }
    }

    suspend fun loadAccount() {
        if (demo) return
        val r = api.bootstrap()
        if (!r.ok) { handleAuthFailure(r); return }
        _offline.value = false
        r.json?.let { Prefs.setUserJson(ctx, it.toString()); parseBootstrap(it) }
        api.profile().takeIf { it.ok }?.json?.let { Prefs.setGoogleOnly(ctx, it.optBoolean("googleOnly")); _googleOnly.value = it.optBoolean("googleOnly") }
        val n = api.numbers()
        if (n.ok) {
            val arr = n.json?.optJSONArray("numbers") ?: JSONArray()
            _numbers.value = arr.objects().filter { (it.str("status") ?: "active") == "active" }.mapNotNull { it.str("phoneNumber") }
        }
    }

    private fun parseBootstrap(j: JSONObject) {
        j.optJSONObject("user")?.let { u ->
            _user.value = User(u.txt("_id"), u.txt("name").ifBlank { u.txt("firstName") }, u.txt("email"), u.optBoolean("isEmailVerified", true))
        }
        val s = j.optJSONObject("subscription")
        val usage = j.optJSONObject("usage")
        _account.value = Account(
            planName = s?.str("planName"),
            active = s?.optBoolean("isActive") == true,
            creditsRemaining = usage?.finiteDouble("creditsRemaining"),
            creditsLimit = usage?.finiteDouble("creditsLimit"),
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
                id = it.txt("_id"),
                number = it.str("phoneNumber") ?: it.str("fromNumber") ?: "",
                direction = it.txt("direction", "outbound"),
                status = it.txt("status"),
                createdAt = parseTime(it.str("createdAt")),
                durationSec = it.optInt("durationSeconds", 0),
                callType = it.str("callType"),
            )
        }
    }

    fun deleteCall(id: String) {
        _recents.value = _recents.value?.filterNot { it.id == id }
        if (!demo) scope.launch { api.deleteCall(id.removePrefix("call-")) }
    }

    // ---------------------------------------------------------------- contacts
    fun loadPhoneContacts() {
        _contactsPermission.value = ContactsHelper.hasPermission(ctx)
        if (!_contactsPermission.value) { mergeContacts(); return }
        scope.launch(kotlinx.coroutines.Dispatchers.IO) {
            val list = ContactsHelper.list(ctx).objects().map {
                Contact("p${it.txt("id")}:${Phone.key(it.txt("number"))}", it.txt("id"), it.txt("name"),
                    it.txt("number"), it.str("label"), it.str("photo"), it.optBoolean("starred"), "phone")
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
                all.add(Contact("o${it.txt("_id")}", it.txt("_id"), it.txt("name").ifBlank { it.txt("phoneNumber") },
                    it.txt("phoneNumber"), "Otodial", null, false, "otodial"))
            }
            val pages = r.json?.optJSONObject("pagination")?.optInt("pages", 1) ?: 1
            if (page >= pages || batch.isEmpty()) break
        }
        _cloudContacts.value = all
        mergeContacts()
    }

    internal fun setDemoContacts(list: List<Contact>) { _phoneContacts.value = list; mergeContacts() }

    /** O(1) number -> contact lookup (last-10-digit key). nameFor() is called per row per recomposition, so a linear scan here made lists slow. */
    @Volatile private var contactIndex: Map<String, Contact> = emptyMap()

    private fun mergeContacts() {
        val seen = HashSet<String>()
        val out = ArrayList<Contact>()
        for (c in _phoneContacts.value) { val k = Phone.key(c.number); if (k.isNotEmpty() && seen.add(k)) out.add(c) }
        for (c in _cloudContacts.value) { val k = Phone.key(c.number); if (k.isNotEmpty() && seen.add(k)) out.add(c) }
        out.sortWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })
        contactIndex = HashMap<String, Contact>(out.size * 2).also { m -> out.forEach { c -> m.putIfAbsent(Phone.key(c.number), c) } }
        _contacts.value = out
    }

    fun nameFor(number: String?): String? {
        val k = Phone.key(number)
        if (k.isEmpty()) return null
        return contactIndex[k]?.name
            ?: _favorites.value.firstOrNull { Phone.key(it.number) == k }?.name?.takeIf { it.isNotBlank() }
    }

    fun contactFor(number: String?): Contact? {
        return contactIndex[Phone.key(number)]
    }

    fun saveToOtodial(name: String, number: String) = scope.launch {
        val r = api.addContact(name, Phone.e164(number) ?: number)
        _toast.tryEmit(if (r.ok) "Saved to Otodial contacts" else (r.error ?: "Could not save"))
        if (r.ok) loadContacts()
    }

    fun importPhoneContacts() = scope.launch {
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
        JSONArray(Prefs.favorites(getApplication())).objects().map { Favorite(it.txt("number"), it.txt("name")) }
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
    private var threadsLoadedAt = 0L
    private val threadsLock = kotlinx.coroutines.sync.Mutex()

    /**
     * Refreshes the inbox. Thread list + unread counts are fetched in parallel (they used to be sequential),
     * concurrent refreshes are coalesced, and unchanged data does not re-emit (so the list doesn't recompose).
     * [force] = false skips the network when the list was refreshed in the last 15 s (tab switches).
     */
    suspend fun loadThreads(force: Boolean = true) {
        if (demo) return
        if (!force && _threads.value != null && System.currentTimeMillis() - threadsLoadedAt < 15_000) return
        if (!threadsLock.tryLock()) return
        try {
            val (r, u) = kotlinx.coroutines.coroutineScope {
                val t = async { api.threads() }
                val c = async { api.unreadCounts() }
                t.await() to c.await()
            }
            if (!r.ok) { handleAuthFailure(r); if (_threads.value == null) _threads.value = emptyList(); return }
            _offline.value = false
            val unread = u.json?.optJSONObject("unreadCounts")
            val list = r.json?.optJSONArray("threads").objects().mapNotNull { j -> SmsParse.thread(j, unread) }
            threadsLoadedAt = System.currentTimeMillis()
            _threads.value = list
            cacheThreads(list)
        } finally { threadsLock.unlock() }
    }

    private fun cacheThreads(list: List<SmsThread>) {
        if (demo) return
        val json = JSONArray(list.take(60).map { JSONObject().put("id", it.id).put("phone", it.phone).put("last", it.lastMessage).put("at", it.updatedAt).put("unread", it.unread) }).toString()
        Prefs.setThreadsCache(ctx, json)
    }

    private fun restoreCachedThreads() {
        val raw = Prefs.threadsCache(ctx) ?: return
        _threads.value = runCatching {
            JSONArray(raw).objects().map { SmsThread(it.txt("id"), it.txt("phone"), it.txt("last"), it.optLong("at"), it.optInt("unread")) }
        }.getOrNull()
    }

    private val messageCache = object : LinkedHashMap<String, List<SmsMessage>>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, List<SmsMessage>>?) = size > 12
    }

    private fun markThreadReadLocally(key: String, phone: String) {
        val k = Phone.key(phone)
        _threads.value = _threads.value?.map { if (it.unread > 0 && (it.id == key || Phone.key(it.phone) == k)) it.copy(unread = 0) else it }
    }

    /** Opens a conversation. [threadId] (server key) is used when known so multi-number accounts read the right thread. */
    fun openThread(phone: String, threadId: String? = null) {
        threadJob?.cancel()
        _threadError.value = null
        val key = threadId?.takeIf { it.isNotBlank() } ?: phone
        // Cached messages paint immediately; only a never-seen thread shows the spinner.
        _messages.value = if (demo) DemoData.messages(phone) else messageCache[key]
        if (demo) return
        markThreadReadLocally(key, phone)
        currentThreadKey = key
        threadJob = scope.launch {
            launch { api.markRead(key) }   // fire-and-forget: used to block the first fetch
            var first = true
            var interval = 4000L
            while (true) {
                val r = fetchMessages(key)
                if (r == null) return@launch   // signed out
                if (r.first) interval = if (r.second) 4000L else (interval * 3 / 2).coerceAtMost(12_000L) // back off while nothing new arrives
                else if (first) _threadError.value = r.third ?: "Couldn't load messages"
                first = false
                delay(interval)
            }
        }
    }

    private var currentThreadKey: String? = null

    /** One fetch+merge. Returns (ok, changed, error) or null when the session ended. */
    private suspend fun fetchMessages(key: String): Triple<Boolean, Boolean, String?>? {
        val r = api.messages(key)
        if (!r.ok) {
            if (handleAuthFailure(r)) return null
            if (_messages.value == null) _messages.value = emptyList()
            return Triple(false, false, r.error)
        }
        _threadError.value = null
        val server = r.json?.optJSONArray("messages").objects().mapNotNull { SmsParse.message(it) }
        val now = System.currentTimeMillis()
        // Optimistic bubbles stay until the server returns them (sent ones expire after 90 s), so nothing flickers away after Send.
        val pending = _messages.value.orEmpty().filter { it.id.startsWith("tmp") && (it.status != "sent" || now - it.createdAt < 90_000) }
        val merged = server + pending.filter { p -> server.none { it.outbound && it.text == p.text && it.createdAt >= p.createdAt - 120_000 } }
        val changed = merged != _messages.value
        if (currentThreadKey == key) _messages.value = merged
        messageCache[key] = server
        return Triple(true, changed, null)
    }

    private val _threadError = MutableStateFlow<String?>(null)
    val threadError = _threadError.asStateFlow()

    fun closeThread() { threadJob?.cancel(); threadJob = null; currentThreadKey = null; scope.launch { delay(600); loadThreads() } }

    fun sendSms(to: String, text: String) {
        val body = text.trim()
        if (body.isEmpty()) return
        val dest = Phone.e164(to) ?: to.trim()
        if (Phone.digits(dest).length < 10) { _toast.tryEmit("Enter a valid phone number"); return }
        val tmp = SmsMessage("tmp${System.currentTimeMillis()}", body, true, "sending", System.currentTimeMillis())
        _messages.value = _messages.value.orEmpty() + tmp
        if (demo) { _messages.value = _messages.value.orEmpty().map { if (it.id == tmp.id) it.copy(status = "delivered") else it }; return }
        scope.launch {
            val r = api.sendSms(dest, body)
            val status = if (r.ok) (r.json?.str("status") ?: "sent") else "failed"
            _messages.value = _messages.value.orEmpty().map { if (it.id == tmp.id) it.copy(status = status, error = if (r.ok) null else SmsParse.friendlyError(r)) else it }
            if (!r.ok) { if (!handleAuthFailure(r)) _toast.tryEmit(SmsParse.friendlyError(r)) }
            else scope.launch { delay(700); currentThreadKey?.let { fetchMessages(it) }; delay(800); loadThreads() }
        }
    }

    /** Re-send a failed bubble (removes the failed copy first so it isn't duplicated). */
    fun retrySms(to: String, m: SmsMessage) {
        _messages.value = _messages.value.orEmpty().filterNot { it.id == m.id }
        sendSms(to, m.text)
    }

    // ---------------------------------------------------------------- support tickets
    private val _tickets = MutableStateFlow<List<SupportTicket>?>(null)
    val tickets = _tickets.asStateFlow()
    private val _ticketsError = MutableStateFlow<String?>(null)
    val ticketsError = _ticketsError.asStateFlow()
    private val _ticket = MutableStateFlow<SupportTicket?>(null)
    val ticket = _ticket.asStateFlow()

    suspend fun loadTickets() {
        if (demo) { if (_tickets.value == null) _tickets.value = DemoData.tickets(); return }
        val r = api.supportTickets()
        if (!r.ok) { handleAuthFailure(r); _ticketsError.value = r.error ?: "Couldn't load your tickets"; if (_tickets.value == null) _tickets.value = emptyList(); return }
        _ticketsError.value = null
        _tickets.value = SupportParse.tickets(r.json)
    }

    suspend fun openTicket(id: String) {
        _ticket.value = _tickets.value?.firstOrNull { it.id == id }
        if (demo) return
        val r = api.supportTicket(id)
        if (r.ok) r.json?.optJSONObject("ticket")?.let { SupportParse.ticket(it) }?.let { t -> _ticket.value = t; _tickets.value = _tickets.value?.map { if (it.id == t.id) t else it } }
        else handleAuthFailure(r)
    }
    fun closeTicket() { _ticket.value = null }

    /** Returns null on success (ticket stored + list refreshed) or a user-facing error. */
    suspend fun submitTicket(issueType: String, priority: String, message: String): Pair<SupportTicket?, String?> {
        val body = message.trim() + SupportParse.footer(_user.value?.name, _numbers.value.firstOrNull(), com.otodial.app.BuildConfig.VERSION_NAME)
        if (demo) {
            val t = SupportTicket("demo${System.currentTimeMillis()}", issueType, "Support request", message.trim(), "open", priority, System.currentTimeMillis(), System.currentTimeMillis())
            _tickets.value = listOf(t) + _tickets.value.orEmpty(); return t to null
        }
        val r = api.createTicket(issueType, body, priority)
        if (!r.ok || r.json?.optBoolean("success", true) == false) {
            if (handleAuthFailure(r)) return null to "Your session expired. Please sign in again."
            return null to (r.error ?: "Couldn't send your ticket. Please try again.")
        }
        val t = r.json?.optJSONObject("ticket")?.let { SupportParse.ticket(it) }
        if (t != null) _tickets.value = listOf(t) + _tickets.value.orEmpty().filterNot { it.id == t.id }
        scope.launch { loadTickets() }
        return t to null
    }

    suspend fun replyToTicket(id: String, message: String): String? {
        val text = message.trim()
        if (text.isEmpty()) return "Write a reply first"
        if (demo) {
            _ticket.value = _ticket.value?.let { it.copy(replies = it.replies + TicketReply("r${System.currentTimeMillis()}", text, false, user.value?.name, System.currentTimeMillis())) }
            return null
        }
        val r = api.replyTicket(id, text)
        if (!r.ok) return r.error ?: "Couldn't send your reply"
        openTicket(id)
        return null
    }

    // Google / auth UI state
    private val _googleBusy = MutableStateFlow(false)
    val googleBusy = _googleBusy.asStateFlow()
    private val _authError = MutableStateFlow<String?>(null)
    val authError = _authError.asStateFlow()
    fun clearAuthError() { _authError.value = null }
    fun setGoogleBusy(on: Boolean) { _googleBusy.value = on }
    fun onGoogleCallback(code: String?, error: String?) = scope.launch {
        _googleBusy.value = true
        val err = try { completeGoogle(code, error?.let { googleErrorText(it) }) } finally { _googleBusy.value = false }
        if (err != null) { _authError.value = err; if (_loggedIn.value) _toast.tryEmit(err) } else if (_loggedIn.value) _toast.tryEmit("Signed in with Google")
    }
    private fun googleErrorText(code: String) = if (code.contains(' ')) code.take(160) else when (code) {
        "access_denied", "cancelled" -> "Google sign-in was cancelled."
        "account_suspended", "suspended" -> "This account is suspended. Contact support."
        "oauth_unavailable", "not_configured" -> "Google sign-in is temporarily unavailable. Use email instead."
        else -> "Google sign-in failed ($code). Please try again."
    }

    internal fun demoFill(user: User, account: Account, numbers: List<String>, recents: List<CallItem>, threads: List<SmsThread>, favs: List<Favorite>) {
        _user.value = user; _account.value = account; _numbers.value = numbers; _recents.value = recents; _threads.value = threads
        _favorites.value = favs
    }

    companion object {
        fun parseTime(s: String?): Long = try { if (s == null) 0 else Instant.parse(s).toEpochMilli() } catch (_: Exception) { 0 }
    }
}
