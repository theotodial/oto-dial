/**
 * H3 final corrective: provider confirmation integrity, exhausted-retry
 * visibility, SLA validation, operator audit history.
 *
 * Proof levels:
 * - Unit / resolveConfirmationMs
 * - In-memory fenced Call mock + mocked axios
 * - Source-level wiring checks
 * - Optional live Mongo (skipped if unavailable)
 */
import assert from "node:assert/strict";
import { mock, test, describe } from "node:test";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import axios from "axios";

import Call from "../src/models/Call.js";
import {
  classifyTelnyxHangupResult,
  hangupTelnyxByCallDoc,
} from "../src/utils/telnyxHangup.js";
import {
  CREDIT_EXHAUSTION_REASON,
  CREDIT_EXHAUSTION_CONFIRMATION_MS,
  MAX_ATTEMPTS,
  RETRY_LIMIT_EXHAUSTED,
  UNRESOLVED_NO_CONTROL_IDS,
  OPERATOR_REQUEUE_MAX,
  _internals,
  resolveConfirmationMs,
  acquireCreditExhaustionHangupGuard,
  enforceCreditExhaustionForUserActiveCalls,
  handleInsufficientCreditsForActiveCall,
  hasTelnyxControlIds,
  markCreditExhaustionHangupProviderConfirmed,
  operatorRequeuePermanentCreditExhaustionHangup,
  persistHangupOutcome,
  promoteRetryLimitExhaustedHangups,
  retryPendingCreditExhaustionHangups,
  shouldSkipIntervalBillingForCreditExhaustion,
} from "../src/services/creditExhaustionHangupService.js";
import { evaluateAdminAccessForPath } from "../src/constants/adminAccess.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

function oid(suffix = "a1") {
  return `507f1f77bcf86cd7994390${suffix}`;
}

function evalIfNull(doc, expr) {
  if (expr && typeof expr === "object" && expr.$ifNull) {
    const [fp, fb] = expr.$ifNull;
    const field = String(fp).replace(/^\$/, "");
    return doc[field] != null ? doc[field] : fb;
  }
  if (typeof expr === "string" && expr.startsWith("$")) {
    return doc[expr.slice(1)];
  }
  return expr;
}

function evalExpr(doc, expr) {
  if (!expr || typeof expr !== "object") return false;
  if (expr.$lt) {
    const [a, b] = expr.$lt;
    return Number(evalIfNull(doc, a)) < Number(evalIfNull(doc, b));
  }
  if (expr.$gte) {
    const [a, b] = expr.$gte;
    return Number(evalIfNull(doc, a)) >= Number(evalIfNull(doc, b));
  }
  if (expr.$lt && Array.isArray(expr.$lt) === false) return false;
  if (expr.$size != null) return false;
  return false;
}

function matchDoc(doc, filter) {
  if (!doc) return false;
  for (const [k, v] of Object.entries(filter)) {
    if (k === "$or") {
      if (!v.some((clause) => matchDoc(doc, clause))) return false;
      continue;
    }
    if (k === "$and") {
      if (!v.every((clause) => matchDoc(doc, clause))) return false;
      continue;
    }
    if (k === "$expr") {
      if (!evalExpr(doc, v)) return false;
      continue;
    }
    if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)) {
      if (v.$in) {
        if (!v.$in.includes(doc[k])) return false;
      } else if (v.$nin) {
        if (v.$nin.includes(doc[k])) return false;
      } else if (v.$exists === false) {
        if (doc[k] != null) return false;
      } else if (v.$lte != null) {
        if (doc[k] == null || new Date(doc[k]) > new Date(v.$lte)) return false;
      } else if (v.$lt != null) {
        if (!(Number(doc[k]) < Number(v.$lt))) return false;
      } else if (v.$gte != null) {
        if (!(Number(doc[k]) >= Number(v.$gte))) return false;
      } else if (v.$ne != null) {
        if (doc[k] == null ? v.$ne != null : String(doc[k]) === String(v.$ne)) {
          /* $ne null means field must not be null-ish equal — simplify */
          if (v.$ne === true && doc[k] === true) return false;
          if (v.$ne !== true && String(doc[k]) === String(v.$ne)) return false;
        }
      } else if (v.$size != null) {
        return false;
      } else {
        return false;
      }
    } else if (v === null) {
      if (doc[k] != null) return false;
    } else if (String(doc[k]) !== String(v)) {
      return false;
    }
  }
  // Special: $expr size for requeue history
  if (filter.$expr?.$lt && Array.isArray(filter.$expr.$lt)) {
    const [left] = filter.$expr.$lt;
    if (left?.$size) {
      const hist = doc.creditExhaustionOperatorRequeueHistory || [];
      const max = filter.$expr.$lt[1];
      if (!(hist.length < max)) return false;
    }
  }
  return true;
}

function applyPipeline(doc, pipeline) {
  const next = { ...doc };
  for (const stage of pipeline) {
    if (stage.$set) {
      for (const [k, expr] of Object.entries(stage.$set)) {
        if (expr && typeof expr === "object" && !Array.isArray(expr) && !(expr instanceof Date)) {
          if (expr.$ifNull) {
            const [fieldPath, fallback] = expr.$ifNull;
            const field = String(fieldPath).replace(/^\$/, "");
            next[k] = next[field] != null ? next[field] : fallback;
          } else if (expr.$add) {
            const parts = expr.$add.map((p) => {
              if (p && typeof p === "object" && p.$ifNull) {
                const [fp, fb] = p.$ifNull;
                const field = String(fp).replace(/^\$/, "");
                return next[field] != null ? Number(next[field]) : Number(fb);
              }
              return Number(p);
            });
            next[k] = parts.reduce((a, b) => a + b, 0);
          } else if (expr.$min) {
            const parts = expr.$min.map((p) => {
              if (p && typeof p === "object" && p.$ifNull) {
                const [fp, fb] = p.$ifNull;
                const field = String(fp).replace(/^\$/, "");
                return next[field] != null ? Number(next[field]) : Number(fb);
              }
              return Number(p);
            });
            next[k] = Math.min(...parts);
          } else {
            next[k] = expr;
          }
        } else if (typeof expr === "string" && expr.startsWith("$")) {
          next[k] = next[expr.slice(1)];
        } else {
          next[k] = expr;
        }
      }
    }
  }
  return next;
}

function applyUpdate(doc, update) {
  if (Array.isArray(update)) return applyPipeline(doc, update);
  const next = { ...doc };
  if (update.$set) Object.assign(next, update.$set);
  if (update.$push) {
    for (const [k, v] of Object.entries(update.$push)) {
      const arr = Array.isArray(next[k]) ? [...next[k]] : [];
      arr.push(v);
      next[k] = arr;
    }
  }
  return next;
}

function createFencedCallStore() {
  /** @type {Map<string, any>} */
  const docs = new Map();
  let chain = Promise.resolve();
  const withLock = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };

  const matchesFilter = (doc, filter) => {
    if (!matchDoc(doc, filter)) return false;
    // Handle $expr $lt/$gte with $ifNull (attempt limit)
    if (filter.$expr) {
      if (!evalExpr(doc, filter.$expr)) return false;
    }
    // $or branches may contain $expr
    if (filter.$or) {
      const ok = filter.$or.some((clause) => {
        if (!matchDoc(doc, clause)) return false;
        if (clause.$expr && !evalExpr(doc, clause.$expr)) return false;
        return true;
      });
      if (!ok) return false;
    }
    // Requeue history size cap
    if (filter.$expr?.$lt?.[0]?.$size != null) {
      const hist = doc.creditExhaustionOperatorRequeueHistory || [];
      if (!(hist.length < filter.$expr.$lt[1])) return false;
    }
    return true;
  };

  // Override match for top-level: use enhanced matcher
  const api = {
    docs,
    seed(id, doc) {
      docs.set(String(id), {
        _id: id,
        creditExhaustionHangupAttemptLimit: MAX_ATTEMPTS,
        creditExhaustionOperatorRequeueHistory: [],
        creditExhaustionProviderConfirmed: false,
        ...doc,
      });
    },
    get(id) {
      return docs.get(String(id));
    },
    install() {
      mock.method(Call, "findOneAndUpdate", async (filter, update, opts = {}) =>
        withLock(async () => {
          const id = String(filter._id);
          const doc = docs.get(id);
          if (!doc) return null;
          // Evaluate $or carefully
          let ok = true;
          if (filter.$or) {
            ok = filter.$or.some((clause) => {
              const combined = { ...filter, ...clause };
              delete combined.$or;
              // clause-only fields for branch
              const branchFilter = { _id: filter._id, direction: filter.direction, ...clause };
              if (filter.direction) branchFilter.direction = filter.direction;
              return matchBranch(doc, branchFilter);
            });
          } else {
            ok = matchBranch(doc, filter);
          }
          if (!ok) return null;
          const next = applyUpdate(doc, update);
          docs.set(id, next);
          return opts.lean || opts.new ? { ...next } : next;
        })
      );
      mock.method(Call, "findOne", (filter) => ({
        select() {
          return this;
        },
        lean: async () => {
          for (const doc of docs.values()) {
            if (matchBranch(doc, filter)) return { ...doc };
          }
          return null;
        },
      }));
      mock.method(Call, "findById", (id) => ({
        select() {
          return this;
        },
        lean: async () => {
          const doc = docs.get(String(id));
          return doc ? { ...doc } : null;
        },
      }));
      mock.method(Call, "find", (filter) => {
        const matched = [...docs.values()].filter((d) => matchBranch(d, filter));
        const chainable = {
          select() {
            return this;
          },
          sort() {
            return this;
          },
          limit(n) {
            this._limit = n;
            return this;
          },
          lean: async () => matched.slice(0, this._limit || matched.length).map((d) => ({ ...d })),
        };
        return chainable;
      });
      mock.method(Call, "updateOne", async (filter, update) =>
        withLock(async () => {
          const id = String(filter._id);
          const doc = docs.get(id);
          if (!doc || !matchBranch(doc, filter)) return { matchedCount: 0 };
          docs.set(id, applyUpdate(doc, update));
          return { matchedCount: 1 };
        })
      );
      return api;
    },
  };

  function matchBranch(doc, filter) {
    const f = { ...filter };
    // history size
    if (f.$expr?.$lt?.[0]?.$size != null) {
      const hist = doc.creditExhaustionOperatorRequeueHistory || [];
      if (!(hist.length < f.$expr.$lt[1])) return false;
      delete f.$expr;
    }
    if (f.$expr) {
      if (!evalExpr(doc, f.$expr)) return false;
      delete f.$expr;
    }
    if (f.$or) {
      const dir = f.direction;
      const id = f._id;
      const ok = f.$or.some((clause) => {
        const c = { ...clause };
        if (dir) c.direction = dir;
        if (id) c._id = id;
        return matchBranch(doc, c);
      });
      return ok;
    }
    return matchDoc(doc, f);
  }

  return api;
}

// ——— Classification / hangup utils ———

test("H3: classifyTelnyxHangupResult covers provider outcomes", () => {
  assert.equal(classifyTelnyxHangupResult(null, { ok: true }).classification, "accepted");
  assert.equal(
    classifyTelnyxHangupResult({ code: "ECONNABORTED", message: "timeout" }).classification,
    "ambiguous_timeout"
  );
  assert.equal(
    classifyTelnyxHangupResult({
      response: { status: 422, data: { errors: [{ detail: "temporary rate limited" }] } },
    }).classification,
    "provider_error"
  );
});

test("H3: SLA resolveConfirmationMs validation", () => {
  assert.equal(resolveConfirmationMs(undefined), 30_000);
  assert.equal(resolveConfirmationMs(null), 30_000);
  assert.equal(resolveConfirmationMs(""), 30_000);
  assert.equal(resolveConfirmationMs("abc"), 30_000);
  assert.equal(resolveConfirmationMs(NaN), 30_000);
  assert.equal(resolveConfirmationMs(Infinity), 30_000);
  assert.equal(resolveConfirmationMs(-Infinity), 30_000);
  assert.equal(resolveConfirmationMs(1000), 5_000);
  assert.equal(resolveConfirmationMs("1000"), 5_000);
  assert.equal(resolveConfirmationMs(12_000), 12_000);
  assert.equal(resolveConfirmationMs("45000"), 45_000);
  assert.ok(Number.isFinite(CREDIT_EXHAUSTION_CONFIRMATION_MS));
  assert.ok(CREDIT_EXHAUSTION_CONFIRMATION_MS >= 5_000);
  const d = _internals.confirmationDeadline(new Date(0));
  assert.ok(Number.isFinite(d.getTime()));
});

test("H3: shouldSkipIntervalBilling and hasTelnyxControlIds", () => {
  assert.equal(shouldSkipIntervalBillingForCreditExhaustion({}), false);
  assert.equal(
    shouldSkipIntervalBillingForCreditExhaustion({ creditExhaustionHangupStatus: "accepted" }),
    true
  );
  assert.equal(hasTelnyxControlIds({}), false);
  assert.equal(hasTelnyxControlIds({ telnyxCallControlId: "cc1" }), true);
});

test("H3: schema/worker/webhook/admin source wiring + no local_already_terminal", () => {
  const svc = readFileSync(
    join(__dirname, "../src/services/creditExhaustionHangupService.js"),
    "utf8"
  );
  assert.doesNotMatch(svc, /local_already_terminal/);
  assert.match(svc, /RETRY_LIMIT_EXHAUSTED/);
  assert.match(svc, /creditExhaustionOperatorRequeueHistory/);
  assert.match(svc, /resolveConfirmationMs/);

  const webhookSrc = readFileSync(
    join(__dirname, "../src/routes/webhooks/telnyxVoice.js"),
    "utf8"
  );
  assert.match(webhookSrc, /markCreditExhaustionHangupProviderConfirmed/);

  const callSrc = readFileSync(join(__dirname, "../src/models/Call.js"), "utf8");
  assert.match(callSrc, /creditExhaustionHangupAttemptLimit/);
  assert.match(callSrc, /creditExhaustionOperatorRequeueHistory/);

  const billingSrc = readFileSync(
    join(__dirname, "../src/services/callCreditBillingService.js"),
    "utf8"
  );
  assert.match(billingSrc, /idempotencyKey/);
  assert.doesNotMatch(svc, /remainingCredits/);
});

// ——— Provider confirmation integrity ———

test("H3: local terminal does NOT mark provider-confirmed", async () => {
  const store = createFencedCallStore().install();
  const callId = oid("01");
  store.seed(callId, {
    user: oid("u1"),
    status: "failed",
    direction: "outbound",
    telnyxCallControlId: "cc1",
    creditExhaustionHangupStatus: "accepted",
    creditExhaustionHangupNextRetryAt: new Date(Date.now() - 1000),
    creditExhaustionHangupAttempts: 1,
    creditExhaustionHangupAttemptLimit: MAX_ATTEMPTS,
  });

  mock.method(axios, "post", async () => ({ data: {} }));
  const prev = process.env.TELNYX_API_KEY;
  process.env.TELNYX_API_KEY = "test-key";
  const out = await handleInsufficientCreditsForActiveCall({
    _id: callId,
    direction: "outbound",
    creditExhaustionHangupStatus: "accepted",
    creditExhaustionHangupAttempts: 1,
    creditExhaustionHangupAttemptLimit: MAX_ATTEMPTS,
  });
  process.env.TELNYX_API_KEY = prev;

  assert.notEqual(store.get(callId).creditExhaustionHangupStatus, "confirmed");
  assert.equal(store.get(callId).creditExhaustionProviderConfirmed, false);
  assert.equal(out.localTerminal, true);
  assert.doesNotMatch(
    readFileSync(join(__dirname, "../src/services/creditExhaustionHangupService.js"), "utf8"),
    /local_already_terminal/
  );
  mock.restoreAll();
});

test("H3: local terminal with Telnyx IDs remains eligible for cleanup hangup", async () => {
  const store = createFencedCallStore().install();
  const callId = oid("02");
  store.seed(callId, {
    user: oid("u1"),
    status: "failed",
    direction: "outbound",
    telnyxCallControlId: "cc-live",
    creditExhaustionHangupStatus: "accepted",
    creditExhaustionHangupNextRetryAt: new Date(Date.now() - 500),
    creditExhaustionHangupAttempts: 2,
    creditExhaustionHangupAttemptLimit: MAX_ATTEMPTS,
  });

  let posts = 0;
  mock.method(axios, "post", async () => {
    posts += 1;
    return { data: {} };
  });
  const prev = process.env.TELNYX_API_KEY;
  process.env.TELNYX_API_KEY = "test-key";
  const out = await handleInsufficientCreditsForActiveCall({
    _id: callId,
    direction: "outbound",
    status: "failed",
    creditExhaustionHangupStatus: "accepted",
    creditExhaustionHangupAttempts: 2,
    creditExhaustionHangupAttemptLimit: MAX_ATTEMPTS,
  });
  process.env.TELNYX_API_KEY = prev;

  assert.equal(posts, 1);
  assert.equal(store.get(callId).status, "failed");
  assert.notEqual(store.get(callId).creditExhaustionHangupStatus, "confirmed");
  assert.equal(store.get(callId).creditExhaustionHangupStatus, "accepted");
  assert.equal(out.localTerminal, true);
  mock.restoreAll();
});

test("H3: local terminal without identifiers → unresolved permanent_failed", async () => {
  const store = createFencedCallStore().install();
  const callId = oid("03");
  store.seed(callId, {
    user: oid("u1"),
    status: "failed",
    direction: "outbound",
    telnyxCallControlId: null,
    telnyxLegControlIds: [],
    creditExhaustionHangupStatus: "accepted",
    creditExhaustionHangupNextRetryAt: new Date(Date.now() - 500),
    creditExhaustionHangupAttempts: 1,
    creditExhaustionHangupAttemptLimit: MAX_ATTEMPTS,
  });

  let posts = 0;
  mock.method(axios, "post", async () => {
    posts += 1;
    return { data: {} };
  });
  const prev = process.env.TELNYX_API_KEY;
  process.env.TELNYX_API_KEY = "test-key";
  const out = await handleInsufficientCreditsForActiveCall({
    _id: callId,
    direction: "outbound",
    creditExhaustionHangupStatus: "accepted",
    creditExhaustionHangupAttempts: 1,
    creditExhaustionHangupAttemptLimit: MAX_ATTEMPTS,
  });
  process.env.TELNYX_API_KEY = prev;

  assert.equal(posts, 0);
  assert.equal(out.reason, UNRESOLVED_NO_CONTROL_IDS);
  assert.equal(store.get(callId).creditExhaustionHangupStatus, "permanent_failed");
  assert.equal(store.get(callId).creditExhaustionHangupLastClassification, UNRESOLVED_NO_CONTROL_IDS);
  assert.equal(store.get(callId).creditExhaustionProviderConfirmed, false);
  assert.equal(store.get(callId).creditExhaustionOperatorActionRequired, true);
  mock.restoreAll();
});

test("H3: provider confirmation clears owner/retries; stale cannot overwrite", async () => {
  const store = createFencedCallStore().install();
  const callId = oid("04");
  store.seed(callId, {
    status: "in-progress",
    direction: "outbound",
    telnyxCallControlId: "cc1",
    creditExhaustionHangupStatus: "accepted",
    creditExhaustionHangupOwnerToken: "tok-old",
    creditExhaustionHangupNextRetryAt: new Date(Date.now() + 60_000),
    creditExhaustionHangupAttempts: 2,
  });

  const marked = await markCreditExhaustionHangupProviderConfirmed(callId, "NORMAL_CLEARING");
  assert.equal(marked.ok, true);
  assert.equal(store.get(callId).creditExhaustionHangupStatus, "confirmed");
  assert.equal(store.get(callId).creditExhaustionProviderConfirmed, true);
  assert.equal(store.get(callId).creditExhaustionHangupOwnerToken, null);
  assert.equal(store.get(callId).creditExhaustionHangupNextRetryAt, null);

  const stale = await persistHangupOutcome(callId, "tok-old", {
    ok: true,
    classification: "accepted",
    controlId: "cc1",
  });
  assert.equal(stale.ok, false);
  assert.equal(store.get(callId).creditExhaustionHangupStatus, "confirmed");
  mock.restoreAll();
});

test("H3: exhausted accepted becomes operator-visible permanent_failed", async () => {
  const store = createFencedCallStore().install();
  const callId = oid("05");
  store.seed(callId, {
    status: "in-progress",
    direction: "outbound",
    telnyxCallControlId: "cc1",
    creditExhaustionHangupStatus: "accepted",
    creditExhaustionHangupAttempts: MAX_ATTEMPTS,
    creditExhaustionHangupAttemptLimit: MAX_ATTEMPTS,
    creditExhaustionHangupNextRetryAt: new Date(Date.now() - 100),
    creditExhaustionHangupLastError: "still ringing",
  });

  const out = await handleInsufficientCreditsForActiveCall({
    _id: callId,
    direction: "outbound",
    creditExhaustionHangupStatus: "accepted",
    creditExhaustionHangupAttempts: MAX_ATTEMPTS,
    creditExhaustionHangupAttemptLimit: MAX_ATTEMPTS,
  });
  assert.equal(out.reason, RETRY_LIMIT_EXHAUSTED);
  assert.equal(store.get(callId).creditExhaustionHangupStatus, "permanent_failed");
  assert.equal(store.get(callId).creditExhaustionHangupLastClassification, RETRY_LIMIT_EXHAUSTED);
  assert.equal(store.get(callId).creditExhaustionOperatorActionRequired, true);
  assert.equal(store.get(callId).creditExhaustionProviderConfirmed, false);
  assert.equal(store.get(callId).status, "in-progress");
  mock.restoreAll();
});

test("H3: failed at MAX attempts via persist → permanent_failed retry_limit_exhausted", async () => {
  const store = createFencedCallStore().install();
  const callId = oid("06");
  store.seed(callId, {
    status: "in-progress",
    direction: "outbound",
    telnyxCallControlId: "cc1",
    creditExhaustionHangupStatus: "requested",
    creditExhaustionHangupOwnerToken: "tok-a",
    creditExhaustionHangupAttempts: MAX_ATTEMPTS,
    creditExhaustionHangupAttemptLimit: MAX_ATTEMPTS,
  });

  const out = await persistHangupOutcome(callId, "tok-a", {
    ok: false,
    classification: "transient_provider",
    retryable: true,
    error: "503",
  });
  assert.equal(out.ok, true);
  assert.equal(out.status, "permanent_failed");
  assert.equal(store.get(callId).creditExhaustionHangupLastClassification, RETRY_LIMIT_EXHAUSTED);
  assert.ok(store.get(callId).creditExhaustionRetryLimitExhaustedAt);
  mock.restoreAll();
});

test("H3: promoteRetryLimitExhaustedHangups surfaces stuck rows", async () => {
  const store = createFencedCallStore().install();
  const callId = oid("07");
  store.seed(callId, {
    status: "in-progress",
    direction: "outbound",
    creditExhaustionHangupStatus: "detecting",
    creditExhaustionHangupAttempts: MAX_ATTEMPTS,
    creditExhaustionHangupAttemptLimit: MAX_ATTEMPTS,
    creditExhaustionHangupNextRetryAt: new Date(),
  });
  const r = await promoteRetryLimitExhaustedHangups(10);
  assert.ok(r.scanned >= 1);
  assert.equal(store.get(callId).creditExhaustionHangupStatus, "permanent_failed");
  mock.restoreAll();
});

test("H3: operator requeue preserves attempts, appends audit, grants budget", async () => {
  const store = createFencedCallStore().install();
  const callId = oid("08");
  store.seed(callId, {
    status: "failed",
    direction: "outbound",
    telnyxCallControlId: "cc-fixed",
    creditExhaustionHangupStatus: "permanent_failed",
    creditExhaustionHangupLastClassification: RETRY_LIMIT_EXHAUSTED,
    creditExhaustionHangupAttempts: MAX_ATTEMPTS,
    creditExhaustionHangupAttemptLimit: MAX_ATTEMPTS,
    creditExhaustionOperatorRequeueHistory: [],
  });

  const denied = await operatorRequeuePermanentCreditExhaustionHangup(callId, {
    operatorId: "",
    reason: "x",
  });
  assert.equal(denied.ok, false);

  const ok = await operatorRequeuePermanentCreditExhaustionHangup(callId, {
    operatorId: "admin-1",
    reason: "fixed control id after exhaustion",
  });
  assert.equal(ok.ok, true);
  const doc = store.get(callId);
  assert.equal(doc.creditExhaustionHangupStatus, "failed");
  assert.equal(doc.creditExhaustionHangupAttempts, MAX_ATTEMPTS);
  assert.equal(doc.creditExhaustionHangupAttemptLimit, MAX_ATTEMPTS * 2);
  assert.equal(doc.creditExhaustionOperatorRequeueHistory.length, 1);
  assert.equal(doc.creditExhaustionOperatorRequeueHistory[0].operatorId, "admin-1");
  assert.equal(doc.creditExhaustionOperatorRequeueHistory[0].attemptsBefore, MAX_ATTEMPTS);
  assert.equal(doc.creditExhaustionPreviousPermanentClassification, RETRY_LIMIT_EXHAUSTED);

  mock.method(axios, "post", async () => ({ data: {} }));
  const prev = process.env.TELNYX_API_KEY;
  process.env.TELNYX_API_KEY = "test-key";
  const attempt = await handleInsufficientCreditsForActiveCall({
    _id: callId,
    direction: "outbound",
    creditExhaustionHangupStatus: "failed",
    creditExhaustionHangupAttempts: MAX_ATTEMPTS,
    creditExhaustionHangupAttemptLimit: MAX_ATTEMPTS * 2,
  });
  process.env.TELNYX_API_KEY = prev;
  assert.equal(attempt.ok, true);
  assert.ok(store.get(callId).creditExhaustionHangupAttempts > MAX_ATTEMPTS);
  mock.restoreAll();
});

test("H3: unauthorized cannot requeue; analytics admin path allowed", () => {
  const path =
    "/api/admin/analytics/telecom-forensics/calls/x/credit-exhaustion-hangup/requeue";
  assert.equal(
    evaluateAdminAccessForPath({ role: "user", adminRoles: ["analytics"] }, path).allowed,
    false
  );
  assert.equal(
    evaluateAdminAccessForPath({ role: "admin", adminRoles: ["dashboard"] }, path).allowed,
    false
  );
  assert.equal(
    evaluateAdminAccessForPath({ role: "admin", adminRoles: ["analytics"] }, path).allowed,
    true
  );
});

test("H3: concurrent requeue — only one wins; history length 1", async () => {
  const store = createFencedCallStore().install();
  const callId = oid("09");
  store.seed(callId, {
    status: "in-progress",
    direction: "outbound",
    creditExhaustionHangupStatus: "permanent_failed",
    creditExhaustionHangupLastClassification: "auth_failure",
    creditExhaustionHangupAttempts: 3,
    creditExhaustionHangupAttemptLimit: MAX_ATTEMPTS,
    creditExhaustionOperatorRequeueHistory: [],
  });

  const results = await Promise.all([
    operatorRequeuePermanentCreditExhaustionHangup(callId, {
      operatorId: "op-a",
      reason: "fix a",
    }),
    operatorRequeuePermanentCreditExhaustionHangup(callId, {
      operatorId: "op-b",
      reason: "fix b",
    }),
  ]);
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.equal(store.get(callId).creditExhaustionOperatorRequeueHistory.length, 1);
  mock.restoreAll();
});

test("H3: provider confirmation wins race over retry exhaustion promote", async () => {
  const store = createFencedCallStore().install();
  const callId = oid("0a");
  store.seed(callId, {
    status: "in-progress",
    direction: "outbound",
    creditExhaustionHangupStatus: "accepted",
    creditExhaustionHangupAttempts: MAX_ATTEMPTS,
    creditExhaustionHangupAttemptLimit: MAX_ATTEMPTS,
  });

  await markCreditExhaustionHangupProviderConfirmed(callId, "ORIGINATOR_CANCEL");
  const promoted = await promoteRetryLimitExhaustedHangups(10);
  const hit = promoted.results.find((r) => r.callId === callId);
  assert.ok(!hit || hit.ok === false);
  assert.equal(store.get(callId).creditExhaustionHangupStatus, "confirmed");
  mock.restoreAll();
});

test("H3: inbound excluded; REST accepted stays non-terminal Call.status", async () => {
  assert.equal(
    (await handleInsufficientCreditsForActiveCall({ _id: oid("0b"), direction: "inbound" }))
      .reason,
    "not_outbound"
  );

  const store = createFencedCallStore().install();
  const callId = oid("0c");
  store.seed(callId, {
    status: "in-progress",
    direction: "outbound",
    telnyxCallControlId: "cc1",
    creditExhaustionHangupStatus: null,
    creditExhaustionHangupAttempts: 0,
  });
  mock.method(axios, "post", async () => ({ data: {} }));
  const prev = process.env.TELNYX_API_KEY;
  process.env.TELNYX_API_KEY = "test-key";
  const out = await handleInsufficientCreditsForActiveCall({
    _id: callId,
    direction: "outbound",
  });
  process.env.TELNYX_API_KEY = prev;
  assert.equal(out.reason, "accepted");
  assert.equal(store.get(callId).status, "in-progress");
  assert.equal(store.get(callId).creditExhaustionHangupStatus, "accepted");
  assert.ok(store.get(callId).creditExhaustionHangupNextRetryAt instanceof Date);
  mock.restoreAll();
});

test("H3: ownership fencing concurrent acquire one winner", async () => {
  const store = createFencedCallStore().install();
  const callId = oid("0d");
  store.seed(callId, {
    status: "in-progress",
    direction: "outbound",
    telnyxCallControlId: "cc1",
    creditExhaustionHangupStatus: null,
    creditExhaustionHangupAttempts: 0,
  });
  const results = await Promise.all(
    Array.from({ length: 30 }, () => acquireCreditExhaustionHangupGuard(callId))
  );
  assert.equal(results.filter((r) => r.acquired).length, 1);
  mock.restoreAll();
});

test("H3: auth failure permanent distinct from retry_limit_exhausted", async () => {
  const store = createFencedCallStore().install();
  const callId = oid("0e");
  store.seed(callId, {
    status: "answered",
    direction: "outbound",
    telnyxCallControlId: "cc1",
    creditExhaustionHangupStatus: null,
    creditExhaustionHangupAttempts: 0,
  });
  mock.method(axios, "post", async () => {
    const err = new Error("nope");
    err.response = { status: 401 };
    throw err;
  });
  const prev = process.env.TELNYX_API_KEY;
  process.env.TELNYX_API_KEY = "test-key";
  const out = await handleInsufficientCreditsForActiveCall({
    _id: callId,
    direction: "outbound",
  });
  process.env.TELNYX_API_KEY = prev;
  assert.equal(out.reason, "permanent_failed");
  assert.equal(store.get(callId).creditExhaustionHangupLastClassification, "auth_failure");
  assert.notEqual(store.get(callId).creditExhaustionHangupLastClassification, RETRY_LIMIT_EXHAUSTED);
  mock.restoreAll();
});

test("H3: operator requeue max is documented and finite", () => {
  assert.ok(OPERATOR_REQUEUE_MAX >= 1);
  assert.equal(_internals.OPERATOR_REQUEUE_MAX(), OPERATOR_REQUEUE_MAX);
});

test("H3: hangupTelnyxByCallDoc missing config", async () => {
  const missing = await hangupTelnyxByCallDoc({ _id: "c1" }, "");
  assert.equal(missing.classification, "missing_config");
});

describe("H3 live Mongo fencing (optional)", () => {
  test("acquire/persist/confirm against MONGODB_URI when available", async (t) => {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
      t.skip("MONGODB_URI not set — live Mongo not executed");
      return;
    }
    let mongoose;
    try {
      mongoose = (await import("mongoose")).default;
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 4000 });
    } catch (e) {
      t.skip(`Mongo unavailable: ${e?.message || e}`);
      return;
    }

    const CallModel = (await import("../src/models/Call.js")).default;
    const callId = new mongoose.Types.ObjectId();
    try {
      await CallModel.create({
        _id: callId,
        user: new mongoose.Types.ObjectId(),
        status: "in-progress",
        direction: "outbound",
        phoneNumber: "+10000000001",
        telnyxCallControlId: `cc-h3-${crypto.randomBytes(4).toString("hex")}`,
      });

      const a = await acquireCreditExhaustionHangupGuard(callId);
      assert.equal(a.acquired, true);

      await CallModel.updateOne(
        { _id: callId },
        {
          $set: {
            creditExhaustionHangupNextRetryAt: new Date(Date.now() - 1000),
            creditExhaustionHangupStatus: "requested",
          },
        }
      );
      const b = await acquireCreditExhaustionHangupGuard(callId);
      assert.equal(b.acquired, true);
      assert.notEqual(b.ownerToken, a.ownerToken);

      const stale = await persistHangupOutcome(callId, a.ownerToken, {
        ok: true,
        classification: "accepted",
        controlId: "cc",
      });
      assert.equal(stale.ok, false);

      await CallModel.updateOne(
        { _id: callId },
        { $set: { creditExhaustionHangupStatus: "requested" } }
      );
      const fresh = await persistHangupOutcome(callId, b.ownerToken, {
        ok: true,
        classification: "accepted",
        controlId: "cc",
      });
      assert.equal(fresh.ok, true);

      const conf = await markCreditExhaustionHangupProviderConfirmed(callId, "NORMAL");
      assert.equal(conf.ok, true);
      const doc = await CallModel.findById(callId).lean();
      assert.equal(doc.creditExhaustionHangupStatus, "confirmed");
      assert.equal(doc.creditExhaustionProviderConfirmed, true);
    } finally {
      await CallModel.deleteOne({ _id: callId }).catch(() => {});
      await mongoose.disconnect().catch(() => {});
    }
  });
});
