export const IDLE_SECONDS_MIN = 12;
export const MAX_IDLE_CHECKINS = 1;

export function idleTimeoutMs(seconds) {
  const n = Number(seconds);
  const chosen = Number.isFinite(n) && n > 0 ? n : IDLE_SECONDS_MIN;
  return Math.min(120, Math.max(IDLE_SECONDS_MIN, chosen)) * 1000;
}

export function canArmSilenceTimer(session = {}) {
  if (!session.agent || session.finalized) return false;
  if (session.speaking) return false;
  if (session.callerSpeaking) return false;
  if (session.inFlight) return false;
  if (session.awaitingPlayback) return false;
  return true;
}

export function shouldFireIdleCheckin(session = {}) {
  return canArmSilenceTimer(session);
}

export function createSilenceSimulator() {
  const state = {
    agent: { speechShaping: { silenceRepromptSeconds: 12 } },
    finalized: false,
    speaking: false,
    callerSpeaking: false,
    inFlight: false,
    awaitingPlayback: false,
    fires: [],
  };

  return {
    state,
    armAndTick({ elapsedMs, idleMs = idleTimeoutMs(12) } = {}) {
      if (!canArmSilenceTimer(state)) return { armed: false, fired: false };
      if (elapsedMs < idleMs) return { armed: true, fired: false };
      if (!shouldFireIdleCheckin(state)) return { armed: false, fired: false };
      state.fires.push(Date.now());
      return { armed: true, fired: true };
    },
  };
}
