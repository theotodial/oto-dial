import { getEsl, setConferenceHangupHook } from './freeswitch/fsTelephonyService.js';
import Call from '../models/Call.js';
import PhoneNumber from '../models/PhoneNumber.js';
import { isFreeswitchEnabledForUser, normalizeNanpE164 } from './freeswitch/fsSettings.js';
import { checkDialerDestination } from '../utils/dialerDestinationPolicy.js';
import { enforceTelecomPolicy } from './telecomPolicyService.js';
import crypto from 'crypto';
import { assertUserHasOutboundDialCredits } from './telecomCreditGuard.js';
import { getUserProfitGuardrails } from './profitGuardrailService.js';
import { reserveCreditsForOutboundCall, releaseUnusedCallReservation } from './callCreditBillingService.js';

export class ConferenceError extends Error {
  constructor(message, httpStatus = 400, code) {
    super(message);
    this.name = 'ConferenceError';
    this.httpStatus = httpStatus;
    this.code = code;
  }
}


function generateRoomName(userId, shortId) {
  return `otodial_conf_${userId}_${shortId}`;
}

function validateRoomName(room) {
  return /^otodial_conf_[a-f0-9]{24}_[a-zA-Z0-9_]{4,16}$/.test(room);
}

function getPublicView(conf) {
  return {
    id: conf.id,
    room: conf.room,
    callId: conf.callId,
    createdAt: conf.createdAt,
    status: conf.status,
    participants: conf.participants.map(p => ({
      callId: p.callId,
      to: p.to,
      from: p.from,
      addedAt: p.addedAt
    }))
  };
}

export function createConferenceService(deps = {}) {
  const {
    getEsl: getEslFn = getEsl,
    Call: CallModel = Call,
    PhoneNumber: PhoneNumberModel = PhoneNumber,
    isFreeswitchEnabledForUser: isFsEnabled = isFreeswitchEnabledForUser,
    normalizeNanpE164: normalize = normalizeNanpE164,
    enforceTelecomPolicy: enforcePolicy = enforceTelecomPolicy,
    assertUserHasOutboundDialCredits: assertCredits = assertUserHasOutboundDialCredits,
    getUserProfitGuardrails: getGuardrails = getUserProfitGuardrails,
    reserveCreditsForOutboundCall: reserveCredits = reserveCreditsForOutboundCall,
    releaseUnusedCallReservation: releaseReservation = releaseUnusedCallReservation,
    now = Date.now,
    randomId = () => crypto.randomBytes(4).toString('hex'),
    checkOutboundCallAllowed: checkDialerCallAllowed = null,
    store = new Map()
  } = deps;

  const ACTIVE_STATUSES = ['answered', 'in-progress'];
  const MAX_AGE_MS = 6 * 60 * 60 * 1000;
  function prune() {
    const t = now();
    for (const [k, c] of store) {
      if (c.status !== 'active' || t - Date.parse(c.createdAt) > MAX_AGE_MS) store.delete(k);
    }
  }
  function transferCmd(uuid, room) {
    // -both moves the bridged partner (PSTN or browser leg) into the same FreeSWITCH room
    return `uuid_transfer ${uuid} -both conference:${room}@default inline`;
  }

  async function getEslClient() {
    const esl = getEslFn();
    if (!esl || !esl.connected) {
      throw new ConferenceError('Conferencing is temporarily unavailable', 503, 'fs_unavailable');
    }
    return esl;
  }

  function getOwnedConference(userId, conferenceId) {
    const conf = store.get(conferenceId);
    if (!conf || conf.userId !== String(userId)) {
      throw new ConferenceError('Conference not found', 404, 'not_found');
    }
    return conf;
  }

  async function createOrMergeConference(userId, { callId, name } = {}) {
    if (!isFsEnabled(userId)) {
      throw new ConferenceError('FreeSWITCH is required for conferencing', 400, 'fs_required');
    }

    if (callId != null && callId !== '' && !/^[a-f0-9]{24}$/i.test(String(callId))) {
      throw new ConferenceError('Invalid callId', 400, 'invalid_call_id');
    }

    // No callId (e.g. Android engine): use the caller's own most recent live FreeSWITCH call.
    const call = callId
      ? await CallModel.findOne({ _id: String(callId), user: userId }).lean()
      : await CallModel.findOne({ user: userId, provider: 'freeswitch', status: { $in: ACTIVE_STATUSES } })
          .sort({ createdAt: -1 })
          .lean();
    if (!call) {
      throw new ConferenceError('Call not found', 404, 'call_not_found');
    }

    if (!ACTIVE_STATUSES.includes(call.status) || !/^[0-9a-f-]{36}$/i.test(call.fsCallUuid)) {
      throw new ConferenceError('Call is not active', 409, 'call_not_active');
    }

    prune();
    callId = String(call._id);
    const existing = Array.from(store.values()).find(
      c => c.userId === String(userId) && c.status === 'active'
    );

    let room;
    if (existing) {
      room = existing.room;
      if (existing.callId !== callId) {
        const esl = await getEslClient();
        const reply = await esl.api(transferCmd(call.fsCallUuid, room));
        if (!reply.startsWith('+OK')) {
          throw new ConferenceError('Failed to transfer call to conference', 502, 'transfer_failed');
        }
        existing.extraCallIds = [...(existing.extraCallIds || []), callId];
      }
      return getPublicView(existing);
    }

    const shortId = randomId();
    room = generateRoomName(userId, shortId);

    const esl = await getEslClient();
    const reply = await esl.api(transferCmd(call.fsCallUuid, room));
    if (!reply.startsWith('+OK')) {
      throw new ConferenceError('Failed to transfer call to conference', 502, 'transfer_failed');
    }

    const conf = {
      id: room,
      userId: String(userId),
      room,
      callId,
      defaultCallerId: call.direction === 'inbound' ? (call.toNumber || null) : (call.fromNumber || null),
      createdAt: new Date(now()).toISOString(),
      status: 'active',
      participants: [{
        callId,
        to: call.toNumber || call.phoneNumber,
        from: call.fromNumber,
        addedAt: new Date(now()).toISOString()
      }]
    };

    store.set(room, conf);
    return getPublicView(conf);
  }

  async function addParticipant(userId, conferenceId, { to, callerId } = {}) {
    const conf = getOwnedConference(userId, conferenceId);
    if (conf.status !== 'active') {
      throw new ConferenceError('Conference is not active', 409, 'conf_not_active');
    }
    if (conf.participants.length >= 6) {
      throw new ConferenceError('Maximum participants reached', 400, 'participant_limit');
    }

    const normalizedTo = normalize(to);
    if (!normalizedTo) {
      throw new ConferenceError('Invalid destination number', 400, 'invalid_to');
    }

    const normalizedFrom = normalize(callerId || conf.defaultCallerId);
    if (!normalizedFrom) {
      throw new ConferenceError('Invalid caller ID', 400, 'invalid_from');
    }

    const ownedNumber = await PhoneNumberModel.findOne({
      userId,
      phoneNumber: normalizedFrom,
      status: 'active'
    }).select('_id').lean();

    if (!ownedNumber) {
      throw new ConferenceError('Caller ID must be one of your active numbers', 403, 'caller_id_not_owned');
    }

    const policy = await enforcePolicy({ userId, channel: 'call', destinationNumber: normalizedTo });
    if (!policy?.allowed) {
      throw new ConferenceError(policy?.error || 'This destination is not allowed for your account', 403, 'policy_denied');
    }

    const destGuard = checkDialerDestination(normalizedTo);
    if (!destGuard.allowed) {
      throw new ConferenceError(destGuard.error, 403, 'destination_blocked');
    }

    // Fair-use guardrails (Basic/Super): pause, over-cap wallet, concurrency, 1 CPS, daily attempt cap.
    let fairUseGate = null;
    {
      const checkOutboundCallAllowed =
        checkDialerCallAllowed || (await import('./dialerFairUseService.js')).checkOutboundCallAllowed;
      fairUseGate = await checkOutboundCallAllowed({ accountUserId: userId, actorUserId: userId });
      if (!fairUseGate.ok) {
        throw new ConferenceError(fairUseGate.error, fairUseGate.httpStatus || 429, fairUseGate.code || 'dialer_guard');
      }
    }

    const guard = await getGuardrails(userId).catch(() => null);
    const gate = await assertCredits(userId, guard?.reservationMultiplier);
    if (!gate?.ok) {
      throw new ConferenceError(gate?.message || gate?.error || 'Insufficient credits', 402, gate.code || 'insufficient_credits');
    }

    const call = await CallModel.create({
      user: userId,
      phoneNumber: normalizedTo,
      fromNumber: normalizedFrom,
      toNumber: normalizedTo,
      direction: 'outbound',
      status: 'initiated',
      source: 'conference',
      provider: 'freeswitch'
    });
    if (fairUseGate?.bleedReserved) {
      const { markBleedReservation } = await import('./dialerFairUseService.js');
      await markBleedReservation(call._id, fairUseGate).catch(() => {});
    }

    const reserve = await reserveCredits(call, { reservationMultiplier: guard?.reservationMultiplier });
    if (!reserve?.ok) {
      await CallModel.updateOne({ _id: call._id }, { $set: { status: 'failed', failReason: 'reservation_failed' } });
      throw new ConferenceError('Credit reservation failed', 402, 'reservation_failed');
    }

    const esl = await getEslClient();
    const vars = `{otodial_leg=conf_out,otodial_call_id=${call._id},otodial_user_id=${userId},otodial_conference=${conf.room},origination_caller_id_number=${normalizedFrom},origination_caller_id_name=${normalizedFrom},effective_caller_id_number=${normalizedFrom},originate_timeout=45,ignore_early_media=false}`;
    const cmd = `conference ${conf.room} bgdial ${vars}sofia/gateway/telnyx/${normalizedTo} ${normalizedFrom} ${normalizedFrom}`;
    let reply;
    try {
      reply = await esl.api(cmd);
    } catch (e) {
      reply = `-ERR ${e.message}`;
    }

    if (reply.includes('-ERR') || reply.includes('not found')) {
      await releaseReservation(call).catch(() => {});
      await CallModel.updateOne({ _id: call._id }, { $set: { status: 'failed', failReason: 'dial_failed' } });
      throw new ConferenceError('Failed to dial participant', 502, 'dial_failed');
    }

    const participant = {
      callId: call._id.toString(),
      to: normalizedTo,
      from: normalizedFrom,
      addedAt: new Date(now()).toISOString()
    };
    conf.participants.push(participant);

    return { participant, callId: call._id.toString() };
  }

  async function listParticipants(userId, conferenceId) {
    const conf = getOwnedConference(userId, conferenceId);
    const esl = await getEslClient();
    const raw = await esl.api(`conference ${conf.room} json_list`);

    if (!raw || raw.startsWith('-ERR') || raw.includes('not found')) {
      conf.status = 'ended';
      return { status: 'ended', participants: [] };
    }

    try {
      const parsed = JSON.parse(raw);
      const conference = Array.isArray(parsed) ? parsed[0] : parsed;
      const members = conference?.members || [];

      const participants = members
        .filter(m => !m.type || m.type === 'caller')
        .map(m => ({
          memberId: m.id,
          number: m.caller_id_number,
          name: m.caller_id_name,
          uuid: m.uuid,
          muted: !(m.flags?.can_speak),
          talking: !!m.flags?.talking,
          joinTime: m.join_time
        }));

      return { status: conf.status, participants };
    } catch (e) {
      console.error('Failed to parse conference json_list', { error: e.message, raw });
      return { status: conf.status, participants: [] };
    }
  }

  async function controlParticipant(userId, conferenceId, memberId, action) {
    const conf = getOwnedConference(userId, conferenceId);
    memberId = String(memberId ?? '');
    if (!/^\d+$/.test(memberId)) {
      throw new ConferenceError('Invalid memberId', 400, 'invalid_member_id');
    }
    const validActions = ['mute', 'unmute', 'kick'];
    if (!validActions.includes(action)) {
      throw new ConferenceError('Invalid action', 400, 'invalid_action');
    }

    const esl = await getEslClient();
    await esl.api(`conference ${conf.room} ${action} ${memberId}`);
    return { ok: true };
  }

  async function endConference(userId, conferenceId) {
    const conf = getOwnedConference(userId, conferenceId);
    const esl = await getEslClient();
    await esl.api(`conference ${conf.room} hup all`).catch(() => '');
    conf.status = 'ended';
    return { ok: true };
  }

  /** Owner's call leg ended: tear the room down so added participants are not left talking (and billing). */
  async function endConferencesForCall(callId) {
    const id = String(callId || '');
    for (const conf of store.values()) {
      if (conf.status !== 'active' || (conf.callId !== id && !(conf.extraCallIds || []).includes(id))) continue;
      conf.status = 'ended';
      const esl = getEslFn();
      if (esl?.connected) await esl.api(`conference ${conf.room} hup all`).catch(() => '');
    }
  }

  function getActiveConference(userId) {
    const conf = Array.from(store.values()).find(
      c => c.userId === String(userId) && c.status === 'active'
    );
    return conf ? getPublicView(conf) : null;
  }

  return {
    createOrMergeConference,
    addParticipant,
    listParticipants,
    controlParticipant,
    endConference,
    getActiveConference,
    getOwnedConference,
    endConferencesForCall,
    __store: store
  };
}

const conferenceService = createConferenceService();
setConferenceHangupHook((callId) => conferenceService.endConferencesForCall(callId));

export default conferenceService;
export { conferenceService };
