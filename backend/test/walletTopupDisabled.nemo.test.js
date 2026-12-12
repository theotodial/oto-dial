import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import walletRoutes from "../src/routes/walletRoutes.js";
import Wallet from "../src/models/Wallet.js";

test("POST /api/wallet/topup no longer credits balance (410, no DB write)", async () => {
  let wrote = false;
  const orig = Wallet.findOneAndUpdate;
  Wallet.findOneAndUpdate = async () => { wrote = true; return { balance: 999 }; };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.userId = "u1"; next(); });
  app.use("/api/wallet", walletRoutes);
  const server = app.listen(0);
  try {
    const { port } = server.address();
    const res = await fetch("http://127.0.0.1:" + port + "/api/wallet/topup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amount: 1000 }),
    });
    assert.equal(res.status, 410);
    assert.equal(wrote, false);
  } finally {
    Wallet.findOneAndUpdate = orig;
    server.close();
  }
});
