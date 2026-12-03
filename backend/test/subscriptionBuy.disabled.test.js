/**
 * H1 regression: POST /api/subscription/buy must not activate subscriptions unpaid.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import express from "express";
import Subscription from "../src/models/Subscription.js";
import Plan from "../src/models/Plan.js";
import CreditLedger from "../src/models/CreditLedger.js";
import User from "../src/models/User.js";
import subscriptionRoutes from "../src/routes/subscription.js";

function createApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/subscription", (req, _res, next) => {
    req.userId = "507f1f77bcf86cd799439011";
    next();
  }, subscriptionRoutes);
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

test("POST /api/subscription/buy returns 410 and does not mutate billing state", async (t) => {
  const createMock = mock.method(Subscription, "create", async () => {
    throw new Error("Subscription.create must not be called");
  });
  const findByIdAndUpdate = mock.method(Subscription, "findByIdAndUpdate", async () => {
    throw new Error("Subscription.findByIdAndUpdate must not be called");
  });
  const planFind = mock.method(Plan, "findOne", async () => {
    throw new Error("Plan.findOne must not be called");
  });
  const planFindById = mock.method(Plan, "findById", async () => {
    throw new Error("Plan.findById must not be called");
  });
  const ledgerCreate = mock.method(CreditLedger, "create", async () => {
    throw new Error("CreditLedger.create must not be called");
  });
  const ledgerFind = mock.method(CreditLedger, "findOne", async () => {
    throw new Error("CreditLedger.findOne must not be called");
  });
  const userUpdate = mock.method(User, "updateOne", async () => {
    throw new Error("User.updateOne must not be called");
  });
  const userFindByIdAndUpdate = mock.method(User, "findByIdAndUpdate", async () => {
    throw new Error("User.findByIdAndUpdate must not be called");
  });

  t.after(() => {
    createMock.mock.restore();
    findByIdAndUpdate.mock.restore();
    planFind.mock.restore();
    planFindById.mock.restore();
    ledgerCreate.mock.restore();
    ledgerFind.mock.restore();
    userUpdate.mock.restore();
    userFindByIdAndUpdate.mock.restore();
  });

  const app = createApp();
  const result = await dispatch(app, {
    method: "POST",
    path: "/api/subscription/buy",
    body: { planId: "should-be-ignored", paymentStatus: "paid" }
  });

  assert.equal(result.status, 410);
  assert.equal(result.data.success, false);
  assert.equal(result.data.code, "DIRECT_SUBSCRIPTION_PURCHASE_DISABLED");
  assert.match(String(result.data.message || ""), /official checkout/i);

  assert.equal(createMock.mock.calls.length, 0);
  assert.equal(findByIdAndUpdate.mock.calls.length, 0);
  assert.equal(planFind.mock.calls.length, 0);
  assert.equal(planFindById.mock.calls.length, 0);
  assert.equal(ledgerCreate.mock.calls.length, 0);
  assert.equal(ledgerFind.mock.calls.length, 0);
  assert.equal(userUpdate.mock.calls.length, 0);
  assert.equal(userFindByIdAndUpdate.mock.calls.length, 0);
});

test("other subscription routes remain mounted after buy disable", () => {
  const routes = subscriptionRoutes.stack
    .filter((layer) => layer.route)
    .map((layer) => ({
      path: layer.route.path,
      methods: Object.keys(layer.route.methods).filter((m) => layer.route.methods[m])
    }));

  const hasGetCurrent = routes.some(
    (r) => r.path === "/current" && r.methods.includes("get")
  );
  const hasGetRoot = routes.some((r) => r.path === "/" && r.methods.includes("get"));
  const hasBuyPost = routes.some((r) => r.path === "/buy" && r.methods.includes("post"));
  const hasCancel = routes.some((r) => r.path === "/cancel" && r.methods.includes("post"));
  const hasFix = routes.some((r) => r.path === "/fix" && r.methods.includes("post"));

  assert.equal(hasGetRoot, true);
  assert.equal(hasGetCurrent, true);
  assert.equal(hasBuyPost, true);
  assert.equal(hasCancel, true);
  assert.equal(hasFix, true);
});
