/**
 * Helpers for resilient admin soft-polling (no request storms on outage).
 */

export function isNetworkOutageError(errorOrResponse) {
  if (!errorOrResponse) return false;
  if (errorOrResponse.networkOutage === true) return true;
  const status = errorOrResponse.status;
  const msg = String(
    errorOrResponse.error ||
      errorOrResponse.message ||
      errorOrResponse.code ||
      ''
  ).toLowerCase();

  if (!errorOrResponse.response && (status === 500 || status == null)) {
    if (
      msg.includes('network error') ||
      msg.includes('econnrefused') ||
      msg.includes('econnreset') ||
      msg.includes('failed to fetch') ||
      msg.includes('proxy') ||
      msg.includes('timeout') ||
      msg.includes('aborted')
    ) {
      return true;
    }
    // safeRequest shape: no HTTP response body and generic failure
    if (errorOrResponse.data == null && errorOrResponse.error) return true;
  }
  return false;
}

/**
 * Exponential backoff after consecutive failures.
 * @returns {{ delayMs: number, failures: number, recordSuccess: Function, recordFailure: Function }}
 */
export function createPollBackoff({
  baseMs = 20000,
  maxMs = 5 * 60 * 1000,
  factor = 2,
} = {}) {
  let failures = 0;

  return {
    get failures() {
      return failures;
    },
    get delayMs() {
      if (failures <= 0) return baseMs;
      const scaled = baseMs * factor ** Math.min(failures, 6);
      return Math.min(maxMs, Math.round(scaled));
    },
    recordSuccess() {
      failures = 0;
    },
    recordFailure() {
      failures += 1;
    },
  };
}

/**
 * setTimeout-chain poller that waits for the previous tick to finish.
 * Safer than setInterval when requests can hang.
 */
export function startChainedPoll(tickFn, getDelayMs, { runImmediately = true } = {}) {
  let disposed = false;
  let timerId = null;

  const schedule = (ms) => {
    if (disposed) return;
    timerId = setTimeout(run, Math.max(1000, ms));
  };

  const run = async () => {
    if (disposed) return;
    try {
      await tickFn();
    } catch {
      /* tick owns error handling */
    }
    if (disposed) return;
    schedule(typeof getDelayMs === 'function' ? getDelayMs() : getDelayMs);
  };

  if (runImmediately) {
    run();
  } else {
    schedule(typeof getDelayMs === 'function' ? getDelayMs() : getDelayMs);
  }

  return () => {
    disposed = true;
    if (timerId) clearTimeout(timerId);
  };
}
