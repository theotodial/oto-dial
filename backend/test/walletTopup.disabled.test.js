/**
 * H8 regression: POST /api/wallet/topup must not increment legacy Wallet.balance unpaid.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import express from "express";
import Wallet from "../src/models/Wallet.js";
import Subscription from "../src/models/Subscription.js";
import CreditLedger from "../src/models/CreditLedger.js";
import User from "../src/models/User.js";
import walletRoutes from "../src/routes/walletRoutes.js";

function createApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/wallet", (req, _res, next) => {
    req.userId = "507f1f77bcf86cd799439011";
    next();
  }, walletRoutes);
  return app;
}

function dispatch(app, { method, path, body, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = {
      method: method.toUpperCase(),
      url: path,
      originalUrl: path,
      path,
      headers: Object.fromEntries(
        Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
      ),
      body: body ?? {},
      ip: "127.0.0.1",
      connection: { remoteAddress: "127.0.0.1" },
      socket: {},
      query: {},
      params: {},
      get(name) {
        return this.headers[String(name).toLowerCase()];
      }
    };

    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`dispatch timed out for ${method} ${path}`));
      }
    }, 8000);

    const finish = (status, data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status, data, ok: status >= 200 && status < 300 });
    };

    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      setHeader() {
        return this;
      },
      getHeader() {
        return undefined;
      },
      json(data) {
        finish(this.statusCode || 200, data);
        return this;
      },
      send(data) {
        finish(this.statusCode || 200, data);
        return this;
      },
      end() {
        finish(this.statusCode || 200, null);
        return this;
      }
    };

    app.handle(req, res, (err) => {
      if (err) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
        return;
      }
      if (!settled) finish(res.statusCode || 404, null);
    });
  });
}

test("POST /api/wallet/topup returns 410 and does not mutate financial state", async (t) => {
  const findOneAndUpdate = mock.method(Wallet, "findOneAndUpdate", async () => {
    throw new Error("Wallet.findOneAndUpdate must not be called");
  });
  const walletCreate = mock.method(Wallet, "create", async () => {
    throw new Error("Wallet.create must not be called");
  });
  const walletFindOne = mock.method(Wallet, "findOne", async () => {
    throw new Error("Wallet.findOne must not be called");
  });
  const subCreate = mock.method(Subscription, "create", async () => {
    throw new Error("Subscription.create must not be called");
  });
  const subUpdate = mock.method(Subscription, "findOneAndUpdate", async () => {
    throw new Error("Subscription.findOneAndUpdate must not be called");
  });
  const ledgerCreate = mock.method(CreditLedger, "create", async () => {
    throw new Error("CreditLedger.create must not be called");
  });
  const userUpdate = mock.method(User, "updateOne", async () => {
    throw new Error("User.updateOne must not be called");
  });
  const userFindByIdAndUpdate = mock.method(User, "findByIdAndUpdate", async () => {
    throw new Error("User.findByIdAndUpdate must not be called");
  });

  t.after(() => {
    findOneAndUpdate.mock.restore();
    walletCreate.mock.restore();
    walletFindOne.mock.restore();
    subCreate.mock.restore();
    subUpdate.mock.restore();
    ledgerCreate.mock.restore();
    userUpdate.mock.restore();
    userFindByIdAndUpdate.mock.restore();
  });

  const app = createApp();
  const result = await dispatch(app, {
    method: "POST",
    path: "/api/wallet/topup",
    body: { amount: 9999.99 }
  });

  assert.equal(result.status, 410);
  assert.equal(result.data.success, false);
  assert.equal(result.data.code, "WALLET_TOPUP_DISABLED");
  assert.match(String(result.data.message || ""), /disabled/i);

  assert.equal(findOneAndUpdate.mock.calls.length, 0);
  assert.equal(walletCreate.mock.calls.length, 0);
  assert.equal(walletFindOne.mock.calls.length, 0);
  assert.equal(subCreate.mock.calls.length, 0);
  assert.equal(subUpdate.mock.calls.length, 0);
  assert.equal(ledgerCreate.mock.calls.length, 0);
  assert.equal(userUpdate.mock.calls.length, 0);
  assert.equal(userFindByIdAndUpdate.mock.calls.length, 0);
});

test("wallet GET routes remain mounted after topup disable", () => {
  const routes = walletRoutes.stack
    .filter((layer) => layer.route)
    .map((layer) => ({
      path: layer.route.path,
      methods: Object.keys(layer.route.methods).filter((m) => layer.route.methods[m])
    }));

  assert.equal(
    routes.some((r) => r.path === "/" && r.methods.includes("get")),
    true
  );
  assert.equal(
    routes.some((r) => r.path === "/transactions" && r.methods.includes("get")),
    true
  );
  assert.equal(
    routes.some((r) => r.path === "/timeline" && r.methods.includes("get")),
    true
  );
  assert.equal(
    routes.some((r) => r.path === "/topup" && r.methods.includes("post")),
    true
  );
});

test("GET /api/wallet/transactions still responds", async () => {
  const app = createApp();
  const result = await dispatch(app, {
    method: "GET",
    path: "/api/wallet/transactions"
  });
  assert.equal(result.status, 200);
  assert.equal(result.data.success, true);
  assert.deepEqual(result.data.transactions, []);
});
