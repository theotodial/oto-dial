export const MIN_SIP_BALANCE_USD = 0.50;

export function roundUpToFullMinute(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s <= 0) return 0;
  return Math.ceil(s / 60);
}

export function canStartCall(walletBalance, opts = {}) {
  const { mode = "phone_outbound", minBalance = MIN_SIP_BALANCE_USD } = opts;
  const balance = Number(walletBalance);
  const isSandbox = mode === "webrtc_test" || mode === "text_test";

  if (isSandbox) {
    return { allowed: true, reason: "sandbox_free", requiredUsd: 0, balanceUsd: balance };
  }

  const requiredUsd = Number.isFinite(Number(minBalance)) ? Number(minBalance) : MIN_SIP_BALANCE_USD;
  const allowed = Number.isFinite(balance) && balance >= requiredUsd;
  return {
    allowed,
    reason: allowed ? "balance_sufficient" : "insufficient_balance",
    requiredUsd,
    balanceUsd: balance,
  };
}

export function enforceMaxDuration(callId, maxMinutes = 5, onLimit) {
  const maxMs = Number(maxMinutes) * 60 * 1000;
  let startTime = null;
  let timer = null;
  let expired = false;

  function start() {
    stop();
    startTime = Date.now();
    expired = false;
    timer = setTimeout(() => {
      expired = true;
      if (typeof onLimit === "function") {
        onLimit({ callId, reason: "max_duration_reached", maxMinutes: Number(maxMinutes) });
      }
    }, maxMs);
    if (timer && typeof timer.unref === "function") timer.unref();
  }

  function stop() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    startTime = null;
    expired = false;
  }

  function isExpired() {
    return expired;
  }

  function elapsedMs() {
    if (!startTime) return 0;
    return Date.now() - startTime;
  }

  return { start, stop, isExpired, elapsedMs, maxMs };
}

