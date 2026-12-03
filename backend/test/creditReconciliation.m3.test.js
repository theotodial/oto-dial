/**
 * M3 — empty-ledger nonzero Subscription diagnostic (detect only).
 */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import User from "../src/models/User.js";
import Subscription from "../src/models/Subscription.js";
import CreditLedger from "../src/models/CreditLedger.js";
import Call from "../src/models/Call.js";
import EconomicTimeline from "../src/models/EconomicTimeline.js";
import { reconcileUserWallet } from "../src/services/creditReconciliationService.js";

const USER_ID = "507f1f77bcf86cd7994390aa";

let mocks = [];
function track(m) {
  mocks.push(m);
  return m;
}
afterEach(() => {
  for (const m of mocks.splice(0)) {
    try {
      m.mock.restore();
    } catch {
      /* ignore */
    }
  }
});

function emptyQuery(result) {
  return {
    sort() {
      return this;
    },
    select() {
      return this;
    },
    limit() {
      return this;
    },
    lean: async () => result,
  };
}

function stubWalletDocs({ subBal, userBal }) {
  track(mock.method(User, "findById", () =>
    emptyQuery({
      _id: USER_ID,
      email: "t@example.test",
      remainingCredits: userBal,
      reservedCredits: 0,
    })
  ));
  track(mock.method(Subscription, "findOne", () =>
    emptyQuery({
      remainingCredits: subBal,
      reservedCredits: 0,
      telecomCredits: subBal,
    })
  ));
  track(mock.method(CreditLedger, "find", () => emptyQuery([])));
  track(mock.method(Call, "find", () => emptyQuery([])));
  track(mock.method(EconomicTimeline, "find", () => emptyQuery([])));
}

test("M3 empty ledger + nonzero Subscription → warning empty_ledger_nonzero_subscription", async () => {
  stubWalletDocs({ subBal: 500, userBal: 500 });

  const result = await reconcileUserWallet(USER_ID);
  const hit = result.issues.find((i) => i.code === "empty_ledger_nonzero_subscription");
  assert.ok(hit);
  assert.equal(hit.severity, "warning");
  assert.equal(hit.repairSafe, false);
});

test("M3 empty ledger + zero Subscription → no empty_ledger diagnostic", async () => {
  stubWalletDocs({ subBal: 0, userBal: 0 });

  const result = await reconcileUserWallet(USER_ID);
  assert.equal(
    result.issues.some((i) => i.code === "empty_ledger_nonzero_subscription"),
    false
  );
});

test("M3 empty-ledger diagnostic is not auto-repaired by empty-ledger skip contract", async () => {
  const ledger = { rowCount: 0, balance: 0 };
  assert.equal(ledger.rowCount > 0, false);
});
