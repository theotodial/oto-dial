/**
 * M3 — Transaction-required billing atomicity (mocked unit coverage).
 * Distinguishes fail-closed paths from real replica-set proof
 * (see billingEnforcementGateway.integration.test.js, opt-in).
 */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import mongoose from "mongoose";
import User from "../src/models/User.js";
import Subscription from "../src/models/Subscription.js";
import CreditLedger from "../src/models/CreditLedger.js";
import BillingEventJournal from "../src/models/BillingEventJournal.js";
import {
  applyBillingEvent,
  BILLING_ERROR,
  BillingTransactionError,
  isTransactionUnsupportedError,
  normalizeIdempotencyKey,
  validateApplyBillingEventInput,
} from "../src/services/billingEnforcementGateway.js";

const USER_ID = "507f1f77bcf86cd7994390aa";
const SUB_ID = "507f1f77bcf86cd7994390bb";

let mocks = [];
function track(m) {
  mocks.push(m);
  return m;
}

/** D72: readyState overrides leaked across tests and could hang later suites. */
const ORIGINAL_READY_STATE_DESC = Object.getOwnPropertyDescriptor(
  mongoose.connection,
  "readyState"
);
let readyStateOverrideActive = false;

function stubReadyState(value) {
  readyStateOverrideActive = true;
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    enumerable: true,
    get: () => value,
  });
}

function restoreReadyState() {
  if (!readyStateOverrideActive) return;
  readyStateOverrideActive = false;
  if (ORIGINAL_READY_STATE_DESC) {
    Object.defineProperty(mongoose.connection, "readyState", ORIGINAL_READY_STATE_DESC);
  } else {
    try {
      delete mongoose.connection.readyState;
    } catch {
      /* ignore */
    }
  }
}

afterEach(() => {
  for (const m of mocks.splice(0)) {
    try {
      m.mock.restore();
    } catch {
      /* ignore */
    }
  }
  restoreReadyState();
});

test("M3 isTransactionUnsupportedError classifies standalone / replica messages only", () => {
  assert.equal(
    isTransactionUnsupportedError(new Error("Transaction numbers are only allowed on a replica set member or mongos")),
    true
  );
  assert.equal(
    isTransactionUnsupportedError(new Error("transactions are not supported on standalone")),
    true
  );
  assert.equal(
    isTransactionUnsupportedError(new Error("WriteConflict TransientTransactionError")),
    false
  );
  assert.equal(
    isTransactionUnsupportedError(Object.assign(new Error("E11000 duplicate"), { code: 11000 })),
    false
  );
  assert.equal(
    isTransactionUnsupportedError(new Error("UnknownTransactionCommitResult")),
    false
  );
});

test("M3 validate + normalize helpers unchanged", () => {
  assert.equal(normalizeIdempotencyKey("k").length, 1);
  assert.equal(
    validateApplyBillingEventInput({
      userId: USER_ID,
      idempotencyKey: "k",
      amount: 1,
    }).ok,
    true
  );
});

test("M3 no session + Mongo disconnected → fail closed, no runOnce(null) writes", async () => {
  stubReadyState(0);

  let subUpdates = 0;
  let ledgerCreates = 0;
  track(mock.method(Subscription, "findOneAndUpdate", async () => {
    subUpdates += 1;
    return { remainingCredits: 0 };
  }));
  track(mock.method(CreditLedger, "create", async () => {
    ledgerCreates += 1;
    return [{}];
  }));
  track(mock.method(CreditLedger, "findOne", () => ({ lean: async () => null })));

  await assert.rejects(
    () =>
      applyBillingEvent({
        userId: USER_ID,
        amount: 10,
        type: "admin_adjustment",
        idempotencyKey: "m3:disconnected",
        allowNegative: true,
        sourceService: "test.m3.disconnected",
      }),
    (err) =>
      err instanceof BillingTransactionError &&
      err.code === BILLING_ERROR.MONGO_NOT_CONNECTED
  );
  assert.equal(subUpdates, 0);
  assert.equal(ledgerCreates, 0);
});

test("M3 no session + transaction unsupported → fail closed, no sessionless retry", async () => {
  stubReadyState(1);

  let subUpdates = 0;
  let ledgerCreates = 0;
  let withTxnCalls = 0;
  const fakeSession = {
    async withTransaction(fn) {
      withTxnCalls += 1;
      throw new Error(
        "Transaction numbers are only allowed on a replica set member or mongos"
      );
    },
    async endSession() {},
  };
  track(mock.method(mongoose, "startSession", async () => fakeSession));
  track(mock.method(Subscription, "findOneAndUpdate", async () => {
    subUpdates += 1;
    return { remainingCredits: 0 };
  }));
  track(mock.method(CreditLedger, "create", async () => {
    ledgerCreates += 1;
    return [{}];
  }));

  await assert.rejects(
    () =>
      applyBillingEvent({
        userId: USER_ID,
        amount: 10,
        type: "admin_adjustment",
        idempotencyKey: "m3:unsupported",
        allowNegative: true,
        sourceService: "test.m3.unsupported",
      }),
    (err) =>
      err instanceof BillingTransactionError &&
      err.code === BILLING_ERROR.TRANSACTIONS_REQUIRED
  );
  assert.equal(withTxnCalls, 1);
  assert.equal(subUpdates, 0, "must not fall back to sessionless $inc");
  assert.equal(ledgerCreates, 0);
});

test("M3 session create failure → fail closed, no financial writes", async () => {
  stubReadyState(1);
  let subUpdates = 0;
  track(mock.method(mongoose, "startSession", async () => {
    throw new Error("session factory boom");
  }));
  track(mock.method(Subscription, "findOneAndUpdate", async () => {
    subUpdates += 1;
    return { remainingCredits: 0 };
  }));

  await assert.rejects(
    () =>
      applyBillingEvent({
        userId: USER_ID,
        amount: 5,
        type: "admin_adjustment",
        idempotencyKey: "m3:session_fail",
        allowNegative: true,
        sourceService: "test.m3.session_fail",
      }),
    (err) =>
      err instanceof BillingTransactionError &&
      err.code === BILLING_ERROR.SESSION_CREATE_FAILED
  );
  assert.equal(subUpdates, 0);
});

test("M3 txn callback failure after Sub mutation before ledger → abort, no commit", async () => {
  stubReadyState(1);

  let committed = false;
  let subInc = 0;
  let ledgerCreates = 0;
  const wallet = {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    userId: new mongoose.Types.ObjectId(USER_ID),
    remainingCredits: 100,
    telecomCredits: 100,
    reservedCredits: 0,
    totalCreditsUsed: 0,
    lifetimeCreditsPurchased: 0,
  };

  const fakeSession = {
    async withTransaction(fn) {
      try {
        const result = await fn();
        committed = true;
        return result;
      } catch (err) {
        committed = false;
        throw err;
      }
    },
    async endSession() {},
  };
  track(mock.method(mongoose, "startSession", async () => fakeSession));
  track(mock.method(CreditLedger, "findOne", () => ({
    lean: async () => null,
  })));
  track(mock.method(Subscription, "findOne", () => ({
    lean: async () => wallet,
    then: (resolve, reject) => Promise.resolve(wallet).then(resolve, reject),
  })));
  track(
    mock.method(Subscription, "findOneAndUpdate", async () => {
      subInc += 1;
      const before = { ...wallet };
      wallet.remainingCredits += 25;
      wallet.telecomCredits += 25;
      return before;
    })
  );
  track(mock.method(CreditLedger, "create", async () => {
    ledgerCreates += 1;
    throw new Error("simulated_ledger_insert_failure");
  }));

  await assert.rejects(
    () =>
      applyBillingEvent({
        userId: USER_ID,
        amount: 25,
        type: "admin_adjustment",
        idempotencyKey: "m3:mid_fail",
        allowNegative: true,
        sourceService: "test.m3.mid_fail",
      }),
    /simulated_ledger_insert_failure/
  );
  assert.equal(committed, false);
  assert.equal(subInc, 1);
  assert.equal(ledgerCreates, 1);
  // In real Mongo the $inc rolls back with the txn; mock tracks abort flag.
});

test("M3 duplicate-key after $inc aborts txn; verified committed ledger → duplicate success", async () => {
  stubReadyState(1);

  const key = "m3:dup-race";
  const committedLedger = {
    _id: new mongoose.Types.ObjectId(),
    idempotencyKey: key,
    balanceBefore: 0,
    balanceAfter: 10,
    amount: 10,
  };
  let aborted = false;
  const wallet = {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    userId: new mongoose.Types.ObjectId(USER_ID),
    remainingCredits: 0,
    telecomCredits: 0,
    reservedCredits: 0,
    totalCreditsUsed: 0,
    lifetimeCreditsPurchased: 0,
  };

  const fakeSession = {
    async withTransaction(fn) {
      try {
        return await fn();
      } catch (err) {
        aborted = true;
        throw err;
      }
    },
    async endSession() {},
  };
  track(mock.method(mongoose, "startSession", async () => fakeSession));

  let findPhase = 0;
  track(mock.method(CreditLedger, "findOne", (_filter, _proj, opts) => {
    // Inside txn: no existing. After abort verify: committed winner.
    const inSession = Boolean(opts?.session);
    findPhase += 1;
    return {
      lean: async () => (inSession ? null : committedLedger),
    };
  }));
  track(mock.method(Subscription, "findOne", () => ({
    lean: async () => wallet,
    then: (resolve, reject) => Promise.resolve(wallet).then(resolve, reject),
  })));
  track(mock.method(Subscription, "findOneAndUpdate", async () => {
    const before = { ...wallet };
    wallet.remainingCredits += 10;
    return before;
  }));
  track(mock.method(CreditLedger, "create", async () => {
    const err = new Error("E11000 duplicate key");
    err.code = 11000;
    throw err;
  }));
  track(mock.method(BillingEventJournal, "findOne", () => ({
    lean: async () => ({ _id: "j1" }),
  })));
  track(mock.method(User, "updateOne", async () => ({ modifiedCount: 1 })));

  const out = await applyBillingEvent({
    userId: USER_ID,
    amount: 10,
    type: "admin_adjustment",
    idempotencyKey: key,
    allowNegative: true,
    sourceService: "test.m3.dup",
  });

  assert.equal(aborted, true);
  assert.equal(out.ok, true);
  assert.equal(out.duplicate, true);
  assert.equal(String(out.ledger.idempotencyKey), key);
  assert.ok(findPhase >= 2);
});

test("M3 caller-owned session: exact session used; gateway does not start/commit/end", async () => {
  let startSessionCalls = 0;
  track(mock.method(mongoose, "startSession", async () => {
    startSessionCalls += 1;
    return { async endSession() {}, async withTransaction() {} };
  }));

  const outer = { tag: "caller-session" };
  const wallet = {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    userId: new mongoose.Types.ObjectId(USER_ID),
    remainingCredits: 50,
    telecomCredits: 50,
    reservedCredits: 0,
    totalCreditsUsed: 0,
    lifetimeCreditsPurchased: 0,
  };
  const sessionsSeen = [];

  track(mock.method(CreditLedger, "findOne", (_f, _p, opts) => {
    sessionsSeen.push(opts?.session);
    return { lean: async () => null };
  }));
  track(mock.method(Subscription, "findOne", (_f, _p, opts) => {
    sessionsSeen.push(opts?.session);
    return {
      lean: async () => wallet,
      then: (resolve, reject) => Promise.resolve(wallet).then(resolve, reject),
    };
  }));
  track(mock.method(Subscription, "findOneAndUpdate", async (_f, _u, opts) => {
    sessionsSeen.push(opts?.session);
    const before = { ...wallet };
    wallet.remainingCredits += 7;
    wallet.telecomCredits += 7;
    wallet.lifetimeCreditsPurchased += 7;
    return before;
  }));
  track(mock.method(CreditLedger, "create", async (docs, opts) => {
    sessionsSeen.push(opts?.session);
    return [{ ...docs[0], _id: new mongoose.Types.ObjectId() }];
  }));
  track(mock.method(User, "updateOne", async () => ({ modifiedCount: 1 })));
  track(mock.method(BillingEventJournal, "findOne", () => ({
    lean: async () => ({ _id: "exists" }),
  })));

  const result = await applyBillingEvent({
    userId: USER_ID,
    amount: 7,
    type: "admin_adjustment",
    idempotencyKey: "m3:outer",
    allowNegative: true,
    sourceService: "test.m3.outer",
    session: outer,
  });

  assert.equal(result.ok, true);
  assert.equal(result.duplicate, false);
  assert.equal(startSessionCalls, 0);
  assert.ok(sessionsSeen.length > 0);
  assert.ok(sessionsSeen.every((s) => s === outer));
});

test("M3 caller-owned session: duplicate-key after mutation propagates (no false success)", async () => {
  const outer = { tag: "caller-dup" };
  const wallet = {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    userId: new mongoose.Types.ObjectId(USER_ID),
    remainingCredits: 0,
    telecomCredits: 0,
    reservedCredits: 0,
    totalCreditsUsed: 0,
    lifetimeCreditsPurchased: 0,
  };

  track(mock.method(CreditLedger, "findOne", () => ({ lean: async () => null })));
  track(mock.method(Subscription, "findOne", () => ({
    lean: async () => wallet,
    then: (resolve, reject) => Promise.resolve(wallet).then(resolve, reject),
  })));
  track(mock.method(Subscription, "findOneAndUpdate", async () => {
    const before = { ...wallet };
    wallet.remainingCredits += 3;
    return before;
  }));
  track(mock.method(CreditLedger, "create", async () => {
    const err = new Error("E11000 duplicate key");
    err.code = 11000;
    throw err;
  }));

  await assert.rejects(
    () =>
      applyBillingEvent({
        userId: USER_ID,
        amount: 3,
        type: "admin_adjustment",
        idempotencyKey: "m3:outer-dup",
        allowNegative: true,
        sourceService: "test.m3.outer_dup",
        session: outer,
      }),
    (err) => err?.code === 11000
  );
});

test("M3 transient / uncertain commit errors do not sessionless-fallback", async () => {
  stubReadyState(1);
  let subUpdates = 0;
  const fakeSession = {
    async withTransaction() {
      throw new Error("UnknownTransactionCommitResult");
    },
    async endSession() {},
  };
  track(mock.method(mongoose, "startSession", async () => fakeSession));
  track(mock.method(Subscription, "findOneAndUpdate", async () => {
    subUpdates += 1;
    return { remainingCredits: 0 };
  }));

  await assert.rejects(
    () =>
      applyBillingEvent({
        userId: USER_ID,
        amount: 1,
        type: "admin_adjustment",
        idempotencyKey: "m3:uncertain",
        allowNegative: true,
        sourceService: "test.m3.uncertain",
      }),
    /UnknownTransactionCommitResult/
  );
  assert.equal(subUpdates, 0);
});

test("M3 debit $gte insufficient path still returns INSUFFICIENT_CREDITS inside session", async () => {
  const outer = { tag: "insuf" };
  const wallet = {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    userId: new mongoose.Types.ObjectId(USER_ID),
    remainingCredits: 2,
    telecomCredits: 2,
    reservedCredits: 0,
    totalCreditsUsed: 0,
    lifetimeCreditsPurchased: 0,
  };
  track(mock.method(CreditLedger, "findOne", () => ({ lean: async () => null })));
  track(mock.method(Subscription, "findOne", () => ({
    lean: async () => wallet,
    then: (resolve, reject) => Promise.resolve(wallet).then(resolve, reject),
  })));

  const out = await applyBillingEvent({
    userId: USER_ID,
    amount: -10,
    type: "outbound_attempt_charge",
    idempotencyKey: "m3:insuf",
    allowNegative: false,
    sourceService: "test.m3.insuf",
    session: outer,
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, "INSUFFICIENT_CREDITS");
});
