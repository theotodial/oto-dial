/**
 * Otodial Android call engine (headless). Runs inside an invisible WebView owned by the app's
 * foreground service; the app UI is native (Jetpack Compose) and never renders this page.
 *
 * Same SIP/WebRTC path as the production web dialer (FsCallContext): JsSIP over WSS ->
 * Otodial FreeSWITCH -> Telnyx trunk, per-user rolling SIP credentials from
 * /api/webrtc/fs-credentials, outbound authorised by POST /api/calls {engine:"freeswitch"}.
 *
 * Native -> engine: window.OtoEngine.<cmd>(...)   Engine -> native: OtodialNative.onEngineEvent(json)
 */
import JsSIP from 'jssip';

const N = window.OtodialNative;
const emit = (type, data = {}) => {
  try {
    N?.onEngineEvent(JSON.stringify({ type, ...data }));
  } catch (e) {
    console.warn('emit failed', e);
  }
};
const token = () => {
  try {
    return N?.getToken?.() || '';
  } catch {
    return '';
  }
};

async function api(method, path, body, timeoutMs = 20000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } catch (e) {
    return { ok: false, status: 0, data: {}, error: e?.name === 'AbortError' ? 'timeout' : e?.message || 'network' };
  } finally {
    clearTimeout(t);
  }
}

// ---- server-side timeline (same [FS-CLIENT] log as the web dialer) ----
const logQ = [];
let logT = null;
function fsLog(stage, fields = {}) {
  console.log('[ENGINE]', stage, JSON.stringify(fields));
  logQ.push({ t: new Date().toISOString(), stage, client: 'android', ...fields });
  if (logQ.length > 40) logQ.splice(0, logQ.length - 40);
  if (!logT) {
    logT = setTimeout(() => {
      logT = null;
      const events = logQ.splice(0);
      if (events.length && token()) api('POST', '/api/webrtc/fs-client-log', { events }).catch(() => {});
    }, 1500);
  }
}

function toNanpE164(raw) {
  const d = String(raw || '').replace(/[^\d]/g, '');
  let ten = null;
  if (d.length === 10) ten = d;
  else if (d.length === 11 && d.startsWith('1')) ten = d.slice(1);
  if (!ten || !/^[2-9]\d{2}[2-9]\d{6}$/.test(ten)) return null;
  return `+1${ten}`;
}

// ---- ringback (outbound, until 183/answer) ----
let ac = null;
let rbTimer = null;
let rbNodes = [];
function ringbackStart() {
  if (rbTimer) return;
  try {
    ac = ac || new AudioContext();
    const burst = () => {
      const g = ac.createGain();
      g.gain.value = 0.08;
      g.connect(ac.destination);
      [440, 480].forEach((f) => {
        const o = ac.createOscillator();
        o.frequency.value = f;
        o.connect(g);
        o.start();
        o.stop(ac.currentTime + 2);
        rbNodes.push(o);
      });
    };
    burst();
    rbTimer = setInterval(burst, 6000);
  } catch {}
}
function ringbackStop() {
  if (rbTimer) clearInterval(rbTimer);
  rbTimer = null;
  rbNodes.forEach((o) => {
    try {
      o.stop();
    } catch {}
  });
  rbNodes = [];
}

// ---- state ----
const audio = () => document.getElementById('remote');
let ua = null;
let creds = null;
let registered = false;
let session = null;
let call = null; // { id, direction, number, did, dbCallId, state, answeredAt }
let refreshTimer = null;
let initPromise = null;
let statsTimer = null;
let wantRegistered = false;
let pendingRestart = false;
const appContact = `sip:otoapp${Math.random().toString(36).slice(2, 10)}@${Math.random().toString(36).slice(2, 10)}.invalid;transport=ws`;

function setReg(state, extra = {}) {
  registered = state === 'registered';
  emit('registration', { state, ...extra });
}

function setCall(patch) {
  call = call ? { ...call, ...patch } : { ...patch };
  emit('call', { call });
}

function endCall(reason, cause, error) {
  ringbackStop();
  if (statsTimer) clearInterval(statsTimer);
  statsTimer = null;
  const ended = call ? { ...call, state: 'ended', reason, cause: cause || null, error: error || null } : null;
  session = null;
  call = null;
  try {
    const a = audio();
    a.srcObject = null;
  } catch {}
  if (ended) emit('call', { call: ended });
  fsLog('call_end', { reason, cause: cause || null });
  if (pendingRestart) {
    pendingRestart = false;
    setTimeout(() => restart('deferred_credential_refresh'), 500);
  }
}

function attachAudio(pc) {
  if (!pc) return;
  const attach = (stream) => {
    const a = audio();
    if (!stream || !a) return;
    a.srcObject = stream;
    a.play?.().catch((e) => fsLog('audio_play_blocked', { error: e?.message }));
  };
  pc.addEventListener('track', (ev) => attach(ev.streams?.[0] || new MediaStream([ev.track])));
  const tracks = (pc.getReceivers?.() || []).map((r) => r.track).filter(Boolean);
  if (tracks.length) attach(new MediaStream(tracks));
}

// Call quality from WebRTC stats -> 1 (poor) .. 4 (excellent).
// RTT: the *selected* ICE pair's currentRoundTripTime (seconds -> ms), falling back to RTCP
// remote-inbound-rtp.roundTripTime; smoothed (EWMA) so one slow STUN check doesn't flash 500 ms.
// It is the real network round trip phone <-> Otodial's media server (Boston, US); there is no
// TURN relay (STUN only). Thresholds follow ITU-T G.114 (one-way <150 ms excellent, <300 ms ok).
let lastLoss = null;
let rttAvg = null;
let jitAvg = null;
function startStats(s) {
  if (statsTimer) clearInterval(statsTimer);
  lastLoss = null;
  rttAvg = null;
  jitAvg = null;
  statsTimer = setInterval(async () => {
    const pc = s?.connection;
    if (!pc) return;
    try {
      const st = await pc.getStats();
      const byId = new Map();
      st.forEach((r) => byId.set(r.id, r));
      let pair = null;
      st.forEach((r) => {
        if (r.type === 'transport' && r.selectedCandidatePairId) pair = byId.get(r.selectedCandidatePairId) || pair;
      });
      if (!pair) st.forEach((r) => { if (!pair && r.type === 'candidate-pair' && r.state === 'succeeded' && (r.selected || r.nominated)) pair = r; });
      let rtt = pair?.currentRoundTripTime != null ? pair.currentRoundTripTime * 1000 : null;
      let jitter = null;
      let lost = 0;
      let recv = 0;
      st.forEach((r) => {
        if (r.type === 'remote-inbound-rtp' && r.roundTripTime != null && rtt == null) rtt = r.roundTripTime * 1000;
        if (r.type === 'inbound-rtp' && (r.kind === 'audio' || r.mediaType === 'audio')) {
          jitter = (r.jitter || 0) * 1000;
          lost = r.packetsLost || 0;
          recv = r.packetsReceived || 0;
        }
      });
      const local = pair ? byId.get(pair.localCandidateId) : null;
      const path = local?.candidateType || null; // host | srflx | prflx | relay
      if (rtt != null && rtt > 0) rttAvg = rttAvg == null ? rtt : rttAvg * 0.7 + rtt * 0.3;
      if (jitter != null) jitAvg = jitAvg == null ? jitter : jitAvg * 0.7 + jitter * 0.3;
      let lossPct = 0;
      if (lastLoss) {
        const dl = lost - lastLoss.lost;
        const dr = recv - lastLoss.recv;
        lossPct = dr + dl > 0 ? (100 * Math.max(0, dl)) / (dr + dl) : 0;
      }
      lastLoss = { lost, recv };
      const r = rttAvg ?? 0;
      const j = jitAvg ?? 0;
      let level = 4;
      if (r > 600 || j > 60 || lossPct > 5) level = 1;
      else if (r > 450 || j > 40 || lossPct > 2) level = 2;
      else if (r > 300 || j > 25 || lossPct > 0.5) level = 3;
      emit('quality', {
        level,
        rtt: rttAvg != null ? Math.round(rttAvg) : null,
        jitter: jitAvg != null ? Math.round(jitAvg) : null,
        loss: Math.round(lossPct * 10) / 10,
        path,
      });
    } catch {}
  }, 2000);
}

function bindSession(s, direction) {
  session = s;
  let iceTimer = null;
  s.on('icecandidate', (e) => {
    if (e?.candidate?.type === 'srflx') {
      if (iceTimer) clearTimeout(iceTimer);
      e.ready();
    } else if (!iceTimer) {
      iceTimer = setTimeout(() => e.ready(), 1500);
    }
  });
  s.on('getusermediafailed', (err) => fsLog('getusermedia_failed', { error: err?.name || err?.message || String(err) }));
  s.on('peerconnection:setremotedescriptionfailed', (err) => fsLog('set_remote_failed', { error: err?.message || String(err) }));
  s.on('progress', (e) => {
    if (direction !== 'outbound') return;
    const code = e?.response?.status_code;
    setCall({ state: 'ringing' });
    if (code === 183) ringbackStop();
    else ringbackStart();
  });
  s.on('accepted', () => {
    ringbackStop();
    setCall({ state: 'active', answeredAt: Date.now() });
    attachAudio(s.connection);
    startStats(s);
    fsLog('accepted', { direction });
  });
  s.on('confirmed', () => attachAudio(s.connection));
  s.on('hold', (e) => e?.originator === 'local' && setCall({ held: true }));
  s.on('unhold', (e) => e?.originator === 'local' && setCall({ held: false }));
  s.on('muted', () => setCall({ muted: true }));
  s.on('unmuted', () => setCall({ muted: false }));
  s.on('ended', (e) => endCall('ended', e?.cause));
  s.on('failed', (e) => {
    const cause = e?.cause || '';
    const code = e?.message?.status_code;
    let error = null;
    if (direction === 'outbound' && !['Canceled', 'Terminated'].includes(cause)) {
      if (cause === 'Busy') error = 'The number is busy.';
      else if (cause === 'Rejected' || code === 403 || code === 603) error = 'Call was rejected.';
      else if (cause === 'Unavailable' || cause === 'Not Found') error = 'The number is unavailable.';
      else if (cause === 'No Answer') error = 'No answer.';
      else if (cause) error = `Call failed (${cause}).`;
    }
    fsLog('failed', { direction, cause, code: code || null });
    endCall('failed', cause, error);
  });
}

function onNewSession({ session: s, originator, request }) {
  if (originator !== 'remote') return;
  if (session) {
    // Busy: one call at a time (the phone's own UI shows the live call).
    try {
      s.terminate({ status_code: 486, reason_phrase: 'Busy Here' });
    } catch {}
    return;
  }
  const caller = request?.getHeader?.('X-Oto-Caller') || s.remote_identity?.uri?.user || 'Unknown';
  const did = request?.getHeader?.('X-Oto-Did') || null;
  fsLog('incoming', { caller, did });
  bindSession(s, 'inbound');
  call = null;
  setCall({ id: s.id, direction: 'inbound', number: caller, did, state: 'incoming', muted: false, held: false });
}

function stopUa() {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
  const u = ua;
  ua = null;
  registered = false;
  if (u) {
    try {
      u.removeAllListeners?.();
      u.stop();
    } catch {}
  }
}

function scheduleRefresh(ms) {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => restart('credential_refresh'), ms);
}

async function restart(reason) {
  if (session) {
    pendingRestart = true;
    return;
  }
  fsLog('ua_restart', { reason });
  stopUa();
  if (wantRegistered) await init();
}

async function init() {
  wantRegistered = true;
  if (initPromise) return initPromise;
  if (ua && registered) return true;
  initPromise = (async () => {
    try {
      if (!token()) {
        setReg('signed_out');
        return false;
      }
      setReg('connecting');
      const r = await api('GET', '/api/webrtc/fs-credentials');
      if (r.status === 401) {
        setReg('failed', { error: 'auth', code: 401 });
        return false;
      }
      const c = r.data?.credentials;
      if (!r.ok || !c?.wssUrl || !c?.password) {
        const msg = r.data?.error || r.error || 'Calling is temporarily unavailable.';
        setReg('failed', { error: msg, code: r.status });
        scheduleRefresh(r.status === 0 ? 8000 : 60000);
        return false;
      }
      creds = c;
      emit('account', { callerIdNumber: c.callerIdNumber || null, ownedNumbers: c.ownedNumbers || [] });
      stopUa();
      JsSIP.debug?.disable?.('JsSIP:*');
      const socket = new JsSIP.WebSocketInterface(c.wssUrl);
      socket.via_transport = 'WS'; // nginx terminates TLS; sofia expects Via transport WS
      const u = new JsSIP.UA({
        sockets: [socket],
        uri: c.sipUri,
        authorization_user: c.username,
        password: c.password,
        register: true,
        register_expires: 300,
        session_timers: false,
        user_agent: 'Otodial-Android/1.0',
        contact_uri: appContact, // FreeSWITCH recognises the phone app by the "otoapp" Contact user
        connection_recovery_min_interval: 2,
        connection_recovery_max_interval: 30,
      });
      ua = u;
      const ok = await new Promise((resolve) => {
        const t = setTimeout(() => resolve(false), 15000);
        u.once('registered', () => {
          clearTimeout(t);
          resolve(true);
        });
        u.once('registrationFailed', (e) => {
          clearTimeout(t);
          fsLog('registration_failed', { cause: e?.cause });
          resolve(false);
        });
        u.on('registered', () => setReg('registered'));
        u.on('unregistered', () => setReg('unregistered'));
        u.on('disconnected', () => setReg('connecting'));
        u.on('registrationFailed', (e) => {
          setReg('failed', { error: String(e?.cause || 'registration failed') });
          if (/Authentication|Forbidden|401|403/i.test(String(e?.cause || ''))) scheduleRefresh(3000);
        });
        u.on('newRTCSession', onNewSession);
        u.start();
      });
      const ms = Math.max(30000, new Date(c.expiresAt).getTime() - Date.now() + 5000 + Math.random() * 30000);
      scheduleRefresh(ms);
      fsLog('ua_ready', { registered: ok });
      return ok;
    } catch (e) {
      setReg('failed', { error: e?.message || 'init failed' });
      return false;
    } finally {
      initPromise = null;
    }
  })();
  return initPromise;
}

async function placeCall(number, callerId) {
  if (session || call) return { ok: false, error: 'Finish the current call first.' };
  const to = toNanpE164(number);
  if (!to) return emitFail('Only US and Canada (+1) numbers can be called.', number);
  call = null;
  setCall({ id: `out-${Date.now()}`, direction: 'outbound', number: to, state: 'dialing', muted: false, held: false });
  if (!ua || !registered) {
    const ok = await init();
    if (!ok) return emitFail('Could not connect to the calling service. Check your connection and try again.', to);
  }
  const from = toNanpE164(callerId || creds?.callerIdNumber);
  if (!from) return emitFail('No caller ID available. Get a phone number first.', to);
  try {
    await navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => s.getTracks().forEach((t) => t.stop()));
  } catch {
    return emitFail('Microphone permission is required to place calls.', to);
  }
  const r = await api('POST', '/api/calls', {
    phoneNumber: to,
    toNumber: to,
    fromNumber: from,
    direction: 'outbound',
    status: 'initiated',
    engine: 'freeswitch',
  }, 45000);
  const dbCall = r.data?.call;
  if (!r.ok || !dbCall?._id || !r.data?.fsOutbound) {
    const capCodes = ['FAIR_USE_WALLET_EMPTY', 'DAILY_CALL_CAP', 'DIALER_PAUSED', 'FAIR_USE_EXCEEDED', 'FAIR_USE_LIMIT'];
    if (capCodes.includes(r.data?.code)) return emitFail('Calling is temporarily paused on this account. Please contact support.', to);
    return emitFail(r.data?.error || r.error || 'Could not start the call.', to);
  }
  if (!call || call.state !== 'dialing') {
    // User hung up while we were authorising.
    await api('PATCH', `/api/calls/${dbCall._id}`, { status: 'canceled', hangupCause: 'originator_cancel' });
    return { ok: false };
  }
  setCall({ dbCallId: dbCall._id, from });
  const s = ua.call(`sip:${to}@${creds.domain}`, {
    extraHeaders: [`X-Oto-Call-Id: ${dbCall._id}`, `X-Oto-From: ${from}`],
    mediaConstraints: { audio: true, video: false },
    pcConfig: { iceServers: creds.iceServers || [], rtcpMuxPolicy: 'require' },
    rtcOfferConstraints: { offerToReceiveAudio: true, offerToReceiveVideo: false },
    eventHandlers: { peerconnection: (e) => attachAudio(e.peerconnection) },
  });
  bindSession(s, 'outbound');
  fsLog('outbound_invite', { callId: dbCall._id, to });
  return { ok: true };
}

function emitFail(error, number) {
  const c = call || { id: `out-${Date.now()}`, direction: 'outbound', number };
  call = c;
  endCall('failed', null, error);
  return { ok: false, error };
}

let answering = false;
function answer() {
  const s = session;
  if (!s || s.isEnded?.() || !call || call.state !== 'incoming' || answering) return false;
  answering = true;
  setCall({ state: 'connecting' });
  try {
    s.answer({
      mediaConstraints: { audio: true, video: false },
      pcConfig: { iceServers: creds?.iceServers || [], rtcpMuxPolicy: 'require' },
    });
    attachAudio(s.connection);
  } catch (e) {
    const msg = e?.message || String(e);
    if (!/Invalid status/i.test(msg)) {
      fsLog('answer_threw', { error: msg });
      setCall({ state: 'incoming', error: msg });
    }
  } finally {
    setTimeout(() => {
      answering = false;
    }, 1000);
  }
  return true;
}

function reject() {
  const s = session;
  if (s && !s.isEnded?.()) {
    try {
      s.terminate({ status_code: 486, reason_phrase: 'Busy Here' });
    } catch {}
  }
  if (call) endCall('rejected');
}

function hangup() {
  const s = session;
  if (s && !s.isEnded?.()) {
    try {
      s.terminate();
    } catch {}
  } else if (call) {
    // Hung up before the INVITE went out.
    const id = call.dbCallId;
    if (id) api('PATCH', `/api/calls/${id}`, { status: 'canceled', hangupCause: 'originator_cancel' });
    endCall('canceled');
  }
}

window.OtoEngine = {
  init: () => init(),
  stop: () => {
    wantRegistered = false;
    try {
      ua?.unregister?.({ all: false });
    } catch {}
    setTimeout(stopUa, 300);
    setReg('signed_out');
  },
  call: (n, cid) => placeCall(n, cid),
  answer,
  reject,
  hangup,
  mute: (on) => {
    if (!session) return;
    try {
      if (on) session.mute({ audio: true });
      else session.unmute({ audio: true });
    } catch (e) {
      fsLog('mute_failed', { error: e?.message });
    }
    // Belt and braces: the local mic track itself is disabled, so nothing leaves the phone.
    try {
      session.connection?.getSenders?.().forEach((snd) => { if (snd.track && snd.track.kind === 'audio') snd.track.enabled = !on; });
    } catch {}
    setCall({ muted: !!(session.isMuted?.().audio ?? on) });
  },
  hold: (on) => {
    if (!session) return;
    try {
      const ok = on ? session.hold() : session.unhold();
      if (ok === false) setCall({ held: session.isOnHold?.().local ?? !on });
    } catch (e) {
      fsLog('hold_failed', { error: e?.message });
      setCall({ held: session?.isOnHold?.().local ?? !on }); // report the truth back to the UI
    }
  },
  dtmf: (d) => {
    const s = session;
    if (!s || !s.isEstablished?.()) return;
    try {
      s.sendDTMF(String(d), { transportType: 'RFC2833', duration: 160 });
    } catch (e) {
      fsLog('dtmf_failed', { error: e?.message });
    }
  },
  status: () => JSON.stringify({ registered, call }),
  reconnect: () => restart('native_request'),
};

window.addEventListener('online', () => {
  if (wantRegistered && !registered) restart('online');
});

emit('ready', {});
if (token()) init();
