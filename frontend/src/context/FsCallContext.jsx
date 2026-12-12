/**
 * FreeSWITCH dialer engine (per-user flag): browser SIP over WSS (JsSIP) -> Otodial FreeSWITCH ->
 * Telnyx Elastic SIP trunk. Exposes the same context API as the legacy Telnyx CallProvider, so
 * every page/component (useCall) works unchanged.
 *
 * Outbound: POST /api/calls { engine: "freeswitch" } (policy + credit reservation + one-shot FS
 * authorization) -> INVITE sip:+1XXXXXXXXXX@domain with X-Oto-Call-Id / X-Oto-From.
 * Inbound: FreeSWITCH rings ONLY this user's registrations (DID owner routing on the server).
 * Call records + billing are written server-side from FreeSWITCH events (no client PATCHes).
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import API from '../api';
import soundManager from '../utils/sounds';
import { useWakeLock } from '../hooks/useWakeLock';
import { notifySubscriptionChanged } from '../utils/subscriptionSync';
import CallContext, { CALL_STATES } from './CallContext';
import { lookupContactName } from '../utils/contactDirectory';
import { formatPhonePretty } from '../utils/phoneFormat';

const AUDIO_OUT_KEY = 'otodial.audioOutputId';
const AUDIO_IN_KEY = 'otodial.audioInputId';
const readPref = (k) => {
  try {
    return localStorage.getItem(k) || '';
  } catch {
    return '';
  }
};
const writePref = (k, v) => {
  try {
    if (v) localStorage.setItem(k, v);
    else localStorage.removeItem(k);
  } catch {}
};
/** Browser can route call audio to a chosen output (Chrome/Edge desktop; not iOS Safari). */
const CAN_SELECT_AUDIO_OUTPUT =
  typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
const micConstraints = (deviceId) =>
  deviceId
    ? { deviceId, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    : { echoCancellation: true, noiseSuppression: true, autoGainControl: true };

const REMOTE_AUDIO_ID = 'otodial-fs-remote-audio';

function toNanpE164(raw) {
  const d = String(raw || '').replace(/[^\d]/g, '');
  let ten = null;
  if (d.length === 10) ten = d;
  else if (d.length === 11 && d.startsWith('1')) ten = d.slice(1);
  if (!ten || !/^[2-9]\d{2}[2-9]\d{6}$/.test(ten)) return null;
  return `+1${ten}`;
}

// Client-side call timeline, mirrored to the backend log ([FS-CLIENT]) so failures can be diagnosed
// without the user's browser console.
const fsLogQueue = [];
let fsLogTimer = null;
function fsLog(stage, fields = {}) {
  try {
    console.log('[FS DIALER]', stage, fields);
  } catch {}
  try {
    fsLogQueue.push({ t: new Date().toISOString(), stage, ...fields });
    if (fsLogQueue.length > 40) fsLogQueue.splice(0, fsLogQueue.length - 40);
    if (!fsLogTimer) {
      fsLogTimer = setTimeout(() => {
        fsLogTimer = null;
        const events = fsLogQueue.splice(0);
        if (events.length) API.post('/api/webrtc/fs-client-log', { events }).catch(() => {});
      }, 1500);
    }
  } catch {}
}

export const FsCallProvider = ({ children }) => {
  const [callState, setCallState] = useState(CALL_STATES.IDLE);
  const [callDuration, setCallDuration] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const isMutedRef = useRef(false);
  isMutedRef.current = isMuted;
  const [isOnHold, setIsOnHold] = useState(false);
  const [isSpeaker, setIsSpeaker] = useState(false);
  const [remoteNumber, setRemoteNumber] = useState('');
  const [incomingCall, setIncomingCall] = useState(null);
  const [error, setError] = useState(null);
  const [callPhaseLabel, setCallPhaseLabel] = useState(null);
  const [isClientReady, setIsClientReady] = useState(false);
  const [isInitializing, setIsInitializing] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [audioOutputId, setAudioOutputId] = useState(() => readPref(AUDIO_OUT_KEY));
  const [audioInputId, setAudioInputId] = useState(() => readPref(AUDIO_IN_KEY));
  const [activeCallId, setActiveCallId] = useState(null);
  const [activeFromNumber, setActiveFromNumber] = useState(null);
  const audioInputIdRef = useRef(audioInputId);
  audioInputIdRef.current = audioInputId;
  const callingMode = 'webrtc';

  const uaRef = useRef(null);
  const credsRef = useRef(null);
  const sessionRef = useRef(null);
  const dbCallIdRef = useRef(null);
  const callStateRef = useRef(CALL_STATES.IDLE);
  const readyRef = useRef(false);
  const initPromiseRef = useRef(null);
  const refreshTimerRef = useRef(null);
  const durationTimerRef = useRef(null);
  const durationRef = useRef(0);
  const audioRef = useRef(null);
  const notificationRef = useRef(null);
  const aliveRef = useRef(true);
  const pendingRefreshRef = useRef(false);
  const answeringRef = useRef(false);

  useWakeLock(
    callState === CALL_STATES.ACTIVE ||
      callState === CALL_STATES.RINGING ||
      callState === CALL_STATES.INCOMING ||
      callState === CALL_STATES.DIALING ||
      callState === CALL_STATES.CONNECTING
  );

  const setState = useCallback((s) => {
    callStateRef.current = s;
    setCallState(s);
  }, []);

  // TelephonyProvider must never swap engines under a live call.
  useEffect(() => {
    try {
      window.__otodialCallActive = callState !== CALL_STATES.IDLE;
    } catch {}
  }, [callState]);

  // Remote audio element
  useEffect(() => {
    const audio = document.createElement('audio');
    audio.id = REMOTE_AUDIO_ID;
    audio.autoplay = true;
    audio.playsInline = true;
    audio.setAttribute('playsinline', 'true');
    document.body.appendChild(audio);
    audioRef.current = audio;
    const savedOut = readPref(AUDIO_OUT_KEY);
    if (savedOut && CAN_SELECT_AUDIO_OUTPUT) {
      audio.setSinkId(savedOut).catch(() => writePref(AUDIO_OUT_KEY, ''));
    }
    return () => {
      try {
        audio.srcObject = null;
        audio.remove();
      } catch {}
      audioRef.current = null;
    };
  }, []);

  const attachRemoteAudio = useCallback((pc) => {
    if (!pc) return;
    const attach = (stream) => {
      if (!stream || !audioRef.current) return;
      audioRef.current.srcObject = stream;
      const p = audioRef.current.play?.();
      if (p?.catch) p.catch((e) => fsLog('audio_play_blocked', { error: e?.message }));
    };
    pc.addEventListener('track', (ev) => attach(ev.streams?.[0] || new MediaStream([ev.track])));
    const receivers = pc.getReceivers?.() || [];
    const tracks = receivers.map((r) => r.track).filter(Boolean);
    if (tracks.length) attach(new MediaStream(tracks));
  }, []);

  const startDuration = useCallback(() => {
    if (durationTimerRef.current) clearInterval(durationTimerRef.current);
    durationRef.current = 0;
    setCallDuration(0);
    durationTimerRef.current = setInterval(() => {
      durationRef.current += 1;
      setCallDuration(durationRef.current);
    }, 1000);
  }, []);

  const stopDuration = useCallback(() => {
    if (durationTimerRef.current) clearInterval(durationTimerRef.current);
    durationTimerRef.current = null;
  }, []);

  const endCallUi = useCallback(
    (reason) => {
      fsLog('call_end', { reason, callId: dbCallIdRef.current });
      soundManager.stopRingtone();
      soundManager.stopRingback();
      stopDuration();
      if (notificationRef.current) {
        try {
          notificationRef.current.close();
        } catch {}
        notificationRef.current = null;
      }
      const wasLive = callStateRef.current !== CALL_STATES.IDLE;
      answeringRef.current = false;
      sessionRef.current = null;
      dbCallIdRef.current = null;
      setActiveCallId(null);
      setActiveFromNumber(null);
      setIncomingCall(null);
      setIsMuted(false);
      setIsOnHold(false);
      setCallPhaseLabel(null);
      if (audioRef.current) audioRef.current.srcObject = null;
      setState(CALL_STATES.IDLE);
      setIsMinimized(false);
      if (wasLive) {
        soundManager.playEnded();
        // Server finalizes the call + billing from FreeSWITCH events; refresh balances/recents.
        setTimeout(() => notifySubscriptionChanged({ reason: 'fs_call_ended' }), 1500);
        try {
          window.dispatchEvent(new CustomEvent('otodial:calls-changed'));
        } catch {}
      }
      if (pendingRefreshRef.current) {
        pendingRefreshRef.current = false;
        // eslint-disable-next-line no-use-before-define
        setTimeout(() => restartUa('deferred_credential_refresh'), 500);
      }
    },
    [setState, stopDuration]
  );

  const bindSession = useCallback(
    (session, direction) => {
      sessionRef.current = session;
      // Don't wait for full ICE gathering (can take 10s+): go as soon as we have a public candidate.
      let iceTimer = null;
      session.on('icecandidate', (e) => {
        if (e?.candidate?.type === 'srflx') {
          if (iceTimer) clearTimeout(iceTimer);
          fsLog('ice_ready', { via: 'srflx', direction });
          e.ready();
        } else if (!iceTimer) {
          iceTimer = setTimeout(() => {
            fsLog('ice_ready', { via: 'timeout', direction });
            e.ready();
          }, 1500);
        }
      });
      session.on('peerconnection', () => fsLog('peerconnection', { direction }));
      session.on('sdp', (e) => fsLog('sdp', { originator: e?.originator, type: e?.type, direction }));
      session.on('getusermediafailed', (err) => fsLog('getusermedia_failed', { error: err?.name || err?.message || String(err) }));
      session.on('peerconnection:setremotedescriptionfailed', (err) => fsLog('set_remote_failed', { error: err?.message || String(err) }));
      session.on('peerconnection:createanswerfailed', (err) => fsLog('create_answer_failed', { error: err?.message || String(err) }));
      session.on('peerconnection:createofferfailed', (err) => fsLog('create_offer_failed', { error: err?.message || String(err) }));
      session.on('progress', (e) => {
        if (direction !== 'outbound') return;
        const code = e?.response?.status_code;
        setState(CALL_STATES.RINGING);
        setCallPhaseLabel('Ringing...');
        if (code === 183) soundManager.stopRingback();
        else soundManager.startRingback();
      });
      session.on('accepted', () => {
        fsLog('accepted', { direction });
        answeringRef.current = false;
        soundManager.stopRingback();
        soundManager.stopRingtone();
        soundManager.playConnected();
        setState(CALL_STATES.ACTIVE);
        setCallPhaseLabel(null);
        startDuration();
        attachRemoteAudio(session.connection);
      });
      session.on('confirmed', () => attachRemoteAudio(session.connection));
      session.on('hold', () => setIsOnHold(true));
      session.on('unhold', () => setIsOnHold(false));
      session.on('ended', (e) => endCallUi(`ended:${e?.cause || ''}`));
      session.on('failed', (e) => {
        const cause = e?.cause || '';
        const code = e?.message?.status_code;
        fsLog('failed', { direction, cause, code: code || null, originator: e?.originator || null });
        if (direction === 'outbound' && !['Canceled', 'Terminated'].includes(cause)) {
          if (cause === 'Busy') setError('The number is busy.');
          else if (cause === 'Rejected' || code === 403 || code === 603) setError('Call was rejected.');
          else if (cause === 'Unavailable' || cause === 'Not Found') setError('The number is unavailable.');
          else if (cause && cause !== 'No Answer') setError(`Call failed (${cause}).`);
        }
        endCallUi(`failed:${cause}:${code || ''}`);
      });
    },
    [attachRemoteAudio, endCallUi, setState, startDuration]
  );

  const onNewSession = useCallback(
    (data) => {
      const { session, originator, request } = data;
      if (originator !== 'remote') return;
      if (sessionRef.current || callStateRef.current !== CALL_STATES.IDLE) {
        try {
          session.terminate({ status_code: 486, reason_phrase: 'Busy Here' });
        } catch {}
        return;
      }
      const caller =
        request?.getHeader?.('X-Oto-Caller') || session.remote_identity?.uri?.user || 'Unknown';
      const did = request?.getHeader?.('X-Oto-Did') || null;
      fsLog('incoming', { caller, did });
      bindSession(session, 'inbound');
      setRemoteNumber(caller);
      setIncomingCall({ id: session.id, from: caller, to: did, engine: 'freeswitch' });
      setActiveCallId(null);
      setActiveFromNumber(did);
      setState(CALL_STATES.INCOMING);
      setIsMinimized(false);
      soundManager.startRingtone();
      try {
        if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
          const who = lookupContactName(caller) || formatPhonePretty(caller) || caller;
          notificationRef.current = new Notification('Incoming call · Otodial', {
            body: who,
            tag: 'otodial-incoming',
            requireInteraction: true,
          });
          notificationRef.current.onclick = () => window.focus();
        }
      } catch {}
    },
    [bindSession, setState]
  );

  const stopUa = useCallback(() => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = null;
    const ua = uaRef.current;
    uaRef.current = null;
    readyRef.current = false;
    setIsClientReady(false);
    if (ua) {
      try {
        ua.removeAllListeners?.();
        ua.stop();
      } catch {}
    }
  }, []);

  const initializeClient = useCallback(async () => {
    if (initPromiseRef.current) return initPromiseRef.current;
    if (uaRef.current && readyRef.current) return true;
    setIsInitializing(true);
    initPromiseRef.current = (async () => {
      try {
        const res = await API.get('/api/webrtc/fs-credentials', { timeout: 20000 });
        const c = res?.data?.credentials;
        if (!c?.wssUrl || !c?.password) throw new Error('No calling credentials');
        credsRef.current = c;
        const JsSIP = (await import('jssip')).default;
        JsSIP.debug?.disable?.('JsSIP:*');
        stopUa();
        const socket = new JsSIP.WebSocketInterface(c.wssUrl);
        // nginx terminates TLS and proxies plain WS to FreeSWITCH; sofia rejects a Via whose
        // transport (WSS) does not match the connection it arrived on (WS).
        socket.via_transport = 'WS';
        const ua = new JsSIP.UA({
          sockets: [socket],
          uri: c.sipUri,
          authorization_user: c.username,
          password: c.password,
          register: true,
          register_expires: 300,
          session_timers: false,
          user_agent: 'Otodial-FS/1.0',
          connection_recovery_min_interval: 2,
          connection_recovery_max_interval: 30,
        });
        uaRef.current = ua;
        const registered = new Promise((resolve) => {
          const t = setTimeout(() => resolve(false), 15000);
          ua.once('registered', () => {
            clearTimeout(t);
            resolve(true);
          });
          ua.once('registrationFailed', (e) => {
            clearTimeout(t);
            fsLog('registration_failed', { cause: e?.cause });
            resolve(false);
          });
        });
        ua.on('registered', () => {
          readyRef.current = true;
          setIsClientReady(true);
        });
        ua.on('unregistered', () => {
          readyRef.current = false;
          setIsClientReady(false);
        });
        ua.on('disconnected', () => {
          readyRef.current = false;
          setIsClientReady(false);
        });
        ua.on('registrationFailed', (e) => {
          readyRef.current = false;
          setIsClientReady(false);
          // Credential window rolled over or was revoked: fetch a fresh one once idle.
          if (aliveRef.current && /Authentication|Forbidden|401|403/i.test(String(e?.cause || ''))) {
            // eslint-disable-next-line no-use-before-define
            scheduleRefresh(3000);
          }
        });
        ua.on('newRTCSession', onNewSession);
        ua.start();
        const ok = await registered;
        // Re-register with the next window's password just after this one expires.
        const ms = Math.max(30000, new Date(c.expiresAt).getTime() - Date.now() + 5000 + Math.random() * 30000);
        // eslint-disable-next-line no-use-before-define
        scheduleRefresh(ms);
        fsLog('ua_ready', { registered: ok, expiresAt: c.expiresAt });
        return ok;
      } catch (e) {
        fsLog('init_failed', { error: e?.message });
        setError(e?.response?.data?.error || e?.message || 'Calling is temporarily unavailable.');
        return false;
      } finally {
        setIsInitializing(false);
        initPromiseRef.current = null;
      }
    })();
    return initPromiseRef.current;
  }, [onNewSession, stopUa]);

  const restartUa = useCallback(
    async (reason) => {
      if (!aliveRef.current) return;
      if (callStateRef.current !== CALL_STATES.IDLE) {
        pendingRefreshRef.current = true;
        return;
      }
      fsLog('ua_restart', { reason });
      stopUa();
      await initializeClient();
    },
    [initializeClient, stopUa]
  );

  const scheduleRefresh = useCallback(
    (ms) => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => restartUa('credential_refresh'), ms);
    },
    [restartUa]
  );

  // Background registration so inbound calls ring without opening the dialer.
  useEffect(() => {
    aliveRef.current = true;
    const hasToken = typeof window !== 'undefined' && !!localStorage.getItem('token');
    let t = null;
    if (hasToken) t = setTimeout(() => initializeClient().catch(() => {}), 300);
    return () => {
      aliveRef.current = false;
      if (t) clearTimeout(t);
      stopDuration();
      soundManager.stopAll();
      const s = sessionRef.current;
      if (s && !s.isEnded?.()) {
        try {
          s.terminate();
        } catch {}
      }
      stopUa();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const makeCall = useCallback(
    async (destinationNumber, callerIdNumber) => {
      setError(null);
      if (callStateRef.current !== CALL_STATES.IDLE) {
        setError('Finish the current call first.');
        return false;
      }
      const to = toNanpE164(destinationNumber);
      if (!to) {
        setError('Only US and Canada (+1) numbers can be called.');
        return false;
      }
      const from = toNanpE164(callerIdNumber || credsRef.current?.callerIdNumber);
      if (!from) {
        setError('No caller ID available. Please purchase a phone number first.');
        return false;
      }
      setRemoteNumber(to);
      setIsMinimized(false);
      setState(CALL_STATES.DIALING);
      setCallPhaseLabel('Connecting...');
      try {
        if (!uaRef.current || !readyRef.current) {
          const ok = await initializeClient();
          if (!ok) throw new Error('Failed to connect to calling service. Please try again.');
        }
        try {
          await navigator.mediaDevices
            .getUserMedia({ audio: micConstraints(audioInputIdRef.current) })
            .then((s) => s.getTracks().forEach((t) => t.stop()));
        } catch {
          throw new Error('Microphone is required to place a call. Allow access and try again.');
        }
        const created = await API.post('/api/calls', {
          phoneNumber: to,
          toNumber: to,
          fromNumber: from,
          direction: 'outbound',
          status: 'initiated',
          engine: 'freeswitch',
        });
        const call = created?.data?.call;
        if (!call?._id || !created?.data?.fsOutbound) {
          throw new Error(created?.data?.error || 'Could not start the call.');
        }
        dbCallIdRef.current = call._id;
        setActiveCallId(call._id);
        setActiveFromNumber(from);
        if (callStateRef.current !== CALL_STATES.DIALING) {
          // User hung up while we were authorizing.
          await API.patch(`/api/calls/${call._id}`, { status: 'canceled', hangupCause: 'originator_cancel' }).catch(() => {});
          return false;
        }
        const c = credsRef.current;
        const session = uaRef.current.call(`sip:${to}@${c.domain}`, {
          extraHeaders: [`X-Oto-Call-Id: ${call._id}`, `X-Oto-From: ${from}`],
          mediaConstraints: { audio: micConstraints(audioInputIdRef.current), video: false },
          pcConfig: { iceServers: c.iceServers || [], rtcpMuxPolicy: 'require' }, // no max-bundle: FreeSWITCH SDP has no BUNDLE group (Chrome rejects it)
          rtcOfferConstraints: { offerToReceiveAudio: true, offerToReceiveVideo: false },
          eventHandlers: {
            peerconnection: (e) => attachRemoteAudio(e.peerconnection),
          },
        });
        bindSession(session, 'outbound');
        setState(CALL_STATES.CONNECTING);
        fsLog('outbound_invite', { callId: call._id, to, from });
        return true;
      } catch (e) {
        const msg = e?.response?.data?.error || e?.message || 'Call failed';
        fsLog('outbound_failed', { error: msg });
        setError(msg);
        if (dbCallIdRef.current) {
          await API.patch(`/api/calls/${dbCallIdRef.current}`, { status: 'failed', hangupCause: 'client_setup_failed' }).catch(() => {});
        }
        dbCallIdRef.current = null;
        setActiveCallId(null);
        setActiveFromNumber(null);
        sessionRef.current = null;
        setCallPhaseLabel(null);
        setState(CALL_STATES.IDLE);
        return false;
      }
    },
    [attachRemoteAudio, bindSession, initializeClient, setState]
  );

  // Idempotent: answer() moves the JsSIP session to ANSWERED (status 5) immediately while it gets the
  // mic, builds the SDP and gathers ICE; a second click used to throw "Invalid status: 5" and leave the
  // UI stuck on the incoming screen. Switch the UI to "Connecting..." at once and ignore repeat clicks.
  const answerCall = useCallback(() => {
    const s = sessionRef.current;
    if (!s || s.isEnded?.()) return;
    if (answeringRef.current || callStateRef.current !== CALL_STATES.INCOMING) {
      fsLog('answer_ignored', { state: callStateRef.current, answering: answeringRef.current });
      return;
    }
    answeringRef.current = true;
    soundManager.stopRingtone();
    setError(null);
    setState(CALL_STATES.CONNECTING);
    setCallPhaseLabel('Connecting...');
    fsLog('answer_click', {});
    const c = credsRef.current || {};
    try {
      s.answer({
        mediaConstraints: { audio: micConstraints(audioInputIdRef.current), video: false },
        pcConfig: { iceServers: c.iceServers || [], rtcpMuxPolicy: 'require' }, // no max-bundle: FreeSWITCH SDP has no BUNDLE group (Chrome rejects it)
      });
      attachRemoteAudio(s.connection);
    } catch (e) {
      const msg = e?.message || String(e);
      fsLog('answer_threw', { error: msg, status: e?.status ?? null });
      if (e?.name === 'INVALID_STATE_ERROR' || /Invalid status/i.test(msg)) return; // already answering
      answeringRef.current = false;
      setState(CALL_STATES.INCOMING);
      setCallPhaseLabel(null);
      setError(msg || 'Could not answer the call');
    }
  }, [attachRemoteAudio, setState]);

  const rejectCall = useCallback(() => {
    const s = sessionRef.current;
    soundManager.stopRingtone();
    if (s && !s.isEnded?.()) {
      try {
        s.terminate({ status_code: 486, reason_phrase: 'Busy Here' });
      } catch {}
    }
    endCallUi('rejected_by_user');
  }, [endCallUi]);

  const hangUp = useCallback(() => {
    const s = sessionRef.current;
    if (s && !s.isEnded?.()) {
      try {
        s.terminate();
      } catch {}
    } else if (callStateRef.current !== CALL_STATES.IDLE) {
      // Hung up before the INVITE went out: setup path sees state != DIALING and cancels.
      setState(CALL_STATES.ENDING);
      setTimeout(() => {
        if (!sessionRef.current) endCallUi('hangup_before_invite');
      }, 50);
    }
  }, [endCallUi, setState]);

  const toggleMute = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    if (isMuted) s.unmute({ audio: true });
    else s.mute({ audio: true });
    setIsMuted(!isMuted);
  }, [isMuted]);

  const toggleHold = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    try {
      if (isOnHold) s.unhold();
      else s.hold();
    } catch (e) {
      fsLog('hold_failed', { error: e?.message });
    }
  }, [isOnHold]);

  const toggleSpeaker = useCallback(() => {
    setIsSpeaker((v) => {
      if (audioRef.current) audioRef.current.volume = v ? 0.8 : 1.0;
      return !v;
    });
  }, []);

  /** List microphones / speakers (labels need mic permission, which calling already has). */
  const listAudioDevices = useCallback(async () => {
    try {
      const devs = (await navigator.mediaDevices?.enumerateDevices?.()) || [];
      const clean = (kind) =>
        devs
          .filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'communications')
          .map((d, i) => ({ id: d.deviceId === 'default' ? '' : d.deviceId, label: d.label || (kind === 'audioinput' ? `Microphone ${i + 1}` : `Speaker ${i + 1}`) }));
      return { inputs: clean('audioinput'), outputs: CAN_SELECT_AUDIO_OUTPUT ? clean('audiooutput') : [] };
    } catch {
      return { inputs: [], outputs: [] };
    }
  }, []);

  const setAudioOutput = useCallback(async (deviceId) => {
    const id = deviceId || '';
    if (!CAN_SELECT_AUDIO_OUTPUT || !audioRef.current) return false;
    try {
      await audioRef.current.setSinkId(id);
      writePref(AUDIO_OUT_KEY, id);
      setAudioOutputId(id);
      fsLog('audio_output_set', { custom: Boolean(id) });
      return true;
    } catch (e) {
      fsLog('audio_output_failed', { error: e?.message });
      return false;
    }
  }, []);

  /** Switch microphone, live mid-call when a call is up (replaceTrack keeps the SIP session). */
  const setAudioInput = useCallback(async (deviceId) => {
    const id = deviceId || '';
    writePref(AUDIO_IN_KEY, id);
    setAudioInputId(id);
    const pc = sessionRef.current?.connection;
    if (!pc?.getSenders) return true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(id) });
      const track = stream.getAudioTracks()[0];
      const sender = pc.getSenders().find((x) => !x.track || x.track.kind === 'audio');
      if (!sender || !track) return false;
      const old = sender.track;
      track.enabled = !isMutedRef.current;
      await sender.replaceTrack(track);
      if (old && old !== track) old.stop();
      fsLog('audio_input_switched', { custom: Boolean(id) });
      return true;
    } catch (e) {
      fsLog('audio_input_failed', { error: e?.message });
      return false;
    }
  }, []);

  const sendDTMF = useCallback((digit) => {
    const s = sessionRef.current;
    soundManager.playDTMF(digit);
    if (!s || !s.isEstablished?.()) return;
    try {
      s.sendDTMF(String(digit), { transportType: 'RFC2833', duration: 160 });
    } catch (e) {
      fsLog('dtmf_failed', { error: e?.message });
    }
  }, []);

  const formatDuration = useCallback((seconds) => {
    const m = Math.floor((seconds || 0) / 60);
    const s = (seconds || 0) % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }, []);

  const minimizeCall = useCallback(() => setIsMinimized(true), []);
  const expandCall = useCallback(() => setIsMinimized(false), []);

  const value = {
    callState,
    callDuration,
    isMuted,
    isOnHold,
    isSpeaker,
    remoteNumber,
    incomingCall,
    error,
    callPhaseLabel,
    callingMode,
    isClientReady,
    isInitializing,
    isMinimized,
    telephonyEngine: 'freeswitch',
    activeCallId,
    activeFromNumber,
    supportsConference: true,
    initializeClient,
    makeCall,
    answerCall,
    rejectCall,
    hangUp,
    toggleMute,
    toggleHold,
    toggleSpeaker,
    sendDTMF,
    canSelectAudioOutput: CAN_SELECT_AUDIO_OUTPUT,
    audioOutputId,
    audioInputId,
    listAudioDevices,
    setAudioOutput,
    setAudioInput,
    formatDuration,
    minimizeCall,
    expandCall,
    CALL_STATES,
    isInCall: callState !== CALL_STATES.IDLE,
    isRinging: callState === CALL_STATES.RINGING || callState === CALL_STATES.INCOMING,
    isActive: callState === CALL_STATES.ACTIVE,
    hasIncomingCall: callState === CALL_STATES.INCOMING,
  };

  return <CallContext.Provider value={value}>{children}</CallContext.Provider>;
};

export default FsCallProvider;
