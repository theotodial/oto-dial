/**
 * OTO DIAL prepaid wallet: atomic, idempotent, never negative.
 *
 * Every movement first inserts a ledger row keyed by idempotencyKey (unique index), so the same
 * event can never move money twice. Balance changes are single-document atomic updates:
 *  - strict debits only apply when balance >= amount (pre-paid: SMS, number add-on);
 *  - partial debits (post-paid voice overage) take min(balance, amount) and record the shortfall.
 * OTO Voice wallets (OtoVoiceWallet) and the legacy "wallets" collection are never read or written.
 */
import mongoose from "mongoose";
import DialerWallet from "../models/DialerWallet.js";
import DialerWalletLedger from "../models/DialerWalletLedger.js";
import { millsToUsd } from "../config/dialerPlans.js";

function oid(v) {
  if (v instanceof mongoose.Types.ObjectId) return v;
  return new mongoose.Types.ObjectId(String(v));
}

function isDup(err) {
  return err && (err.code === 11000 || String(err.message || "").includes("E11000"));
}

export async function getWalletBalanceMills(userId) {
  if (!userId) return 0;
  const w = await DialerWallet.collection.findOne({ userId: oid(userId) }, { projection: { balanceMills: 1 } });
  return Math.max(0, Math.round(Number(w?.balanceMills || 0)));
}

export async function getWalletSummary(userId) {
  const w = await DialerWallet.collection.findOne({ userId: oid(userId) });
  const balanceMills = Math.max(0, Math.round(Number(w?.balanceMills || 0)));
  return {
    balanceMills,
    balanceUsd: millsToUsd(balanceMills),
    lifetimeTopupUsd: millsToUsd(w?.lifetimeTopupMills || 0),
    lifetimeSpentUsd: millsToUsd(w?.lifetimeSpentMills || 0),
  };
}

async function ensureWallet(uid) {
  await DialerWallet.collection.updateOne(
    { userId: uid },
    {
      $setOnInsert: {
        userId: uid,
        balanceMills: 0,
        lifetimeTopupMills: 0,
        lifetimeSpentMills: 0,
        createdAt: new Date(),
      },
    },
    { upsert: true }
  );
}

async function insertPendingLedger(row) {
  try {
    await DialerWalletLedger.collection.insertOne({
      ...row,
      status: "pending",
      amountMills: 0,
      shortfallMills: 0,
      balanceAfterMills: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    return { inserted: true };
  } catch (err) {
    if (isDup(err)) {
      const existing = await DialerWalletLedger.collection.findOne({ idempotencyKey: row.idempotencyKey });
      return { inserted: false, existing };
    }
    throw err;
  }
}

function result(ok, ledger, extra = {}) {
  return {
    ok,
    duplicate: Boolean(extra.duplicate),
    code: extra.code || null,
    appliedMills: Math.abs(Number(ledger?.amountMills || 0)),
    shortfallMills: Number(ledger?.shortfallMills || 0),
    balanceAfterMills: ledger?.balanceAfterMills ?? null,
    ledgerId: ledger?._id ? String(ledger._id) : null,
  };
}

/** Add funds (top-up, refund, admin credit). Idempotent on idempotencyKey. */
export async function creditWallet({ userId, amountMills, type = "topup", idempotencyKey, description = "", meta = {}, actorUserId = null }) {
  const amt = Math.round(Number(amountMills));
  if (!userId || !idempotencyKey || !(amt > 0)) throw new Error("creditWallet: userId, idempotencyKey and amountMills>0 are required");
  const uid = oid(userId);
  const pending = await insertPendingLedger({
    userId: uid,
    actorUserId: actorUserId ? oid(actorUserId) : null,
    type,
    requestedMills: amt,
    idempotencyKey: String(idempotencyKey),
    description,
    meta,
  });
  if (!pending.inserted) return result(pending.existing?.status === "applied", pending.existing, { duplicate: true });
  await ensureWallet(uid);
  const inc = { balanceMills: amt };
  if (type === "topup") inc.lifetimeTopupMills = amt;
  if (type === "sms_refund" || type === "refund") inc.lifetimeSpentMills = -amt;
  const after = await DialerWallet.collection.findOneAndUpdate(
    { userId: uid },
    { $inc: inc, $set: { updatedAt: new Date() } },
    { returnDocument: "after" }
  );
  const ledger = await DialerWalletLedger.collection.findOneAndUpdate(
    { idempotencyKey: String(idempotencyKey) },
    { $set: { status: "applied", amountMills: amt, balanceAfterMills: after?.balanceMills ?? null, updatedAt: new Date() } },
    { returnDocument: "after" }
  );
  return result(true, ledger);
}

/**
 * Take funds. allowPartial=false: all-or-nothing (returns INSUFFICIENT_WALLET, no ledger kept).
 * allowPartial=true: takes what is available, never below 0, records shortfall.
 */
export async function debitWallet({ userId, amountMills, type, idempotencyKey, description = "", meta = {}, allowPartial = false, actorUserId = null }) {
  const amt = Math.round(Number(amountMills));
  if (!userId || !idempotencyKey || !type) throw new Error("debitWallet: userId, type and idempotencyKey are required");
  if (!(amt > 0)) return { ok: true, appliedMills: 0, shortfallMills: 0, skipped: true };
  const uid = oid(userId);
  const key = String(idempotencyKey);
  const pending = await insertPendingLedger({
    userId: uid,
    actorUserId: actorUserId ? oid(actorUserId) : null,
    type,
    requestedMills: amt,
    idempotencyKey: key,
    description,
    meta,
  });
  if (!pending.inserted) return result(pending.existing?.status === "applied", pending.existing, { duplicate: true });

  await ensureWallet(uid);
  let charged = 0;
  let balanceAfter = null;
  if (allowPartial) {
    const before = await DialerWallet.collection.findOneAndUpdate(
      { userId: uid },
      [
        {
          $set: {
            balanceMills: { $max: [0, { $subtract: [{ $ifNull: ["$balanceMills", 0] }, amt] }] },
            updatedAt: "$$NOW",
          },
        },
      ],
      { returnDocument: "before" }
    );
    const prev = Math.max(0, Math.round(Number(before?.balanceMills || 0)));
    charged = Math.min(prev, amt);
    balanceAfter = prev - charged;
  } else {
    const after = await DialerWallet.collection.findOneAndUpdate(
      { userId: uid, balanceMills: { $gte: amt } },
      { $inc: { balanceMills: -amt }, $set: { updatedAt: new Date() } },
      { returnDocument: "after" }
    );
    if (!after) {
      await DialerWalletLedger.collection.deleteOne({ idempotencyKey: key, status: "pending" });
      return { ok: false, code: "INSUFFICIENT_WALLET", appliedMills: 0, shortfallMills: amt, balanceAfterMills: await getWalletBalanceMills(uid) };
    }
    charged = amt;
    balanceAfter = after.balanceMills;
  }
  if (charged > 0) {
    await DialerWallet.collection.updateOne({ userId: uid }, { $inc: { lifetimeSpentMills: charged } });
  }
  const ledger = await DialerWalletLedger.collection.findOneAndUpdate(
    { idempotencyKey: key },
    {
      $set: {
        status: "applied",
        amountMills: -charged,
        shortfallMills: amt - charged,
        balanceAfterMills: balanceAfter,
        updatedAt: new Date(),
      },
    },
    { returnDocument: "after" }
  );
  return result(true, ledger);
}

export async function listWalletLedger(userId, { limit = 50 } = {}) {
  const rows = await DialerWalletLedger.collection
    .find({ userId: oid(userId), status: "applied" })
    .sort({ createdAt: -1 })
    .limit(Math.min(200, Math.max(1, Number(limit) || 50)))
    .toArray();
  return rows.map((r) => ({
    id: String(r._id),
    type: r.type,
    amountUsd: millsToUsd(r.amountMills),
    shortfallUsd: millsToUsd(r.shortfallMills || 0),
    balanceAfterUsd: r.balanceAfterMills == null ? null : millsToUsd(r.balanceAfterMills),
    // Older voice-overage rows named the internal monthly cap; show a neutral label instead.
    description: r.type === "voice_overage" ? "Additional calling" : r.description || "",
    createdAt: r.createdAt,
  }));
}

export async function ensureDialerWalletIndexes() {
  await Promise.all([
    DialerWallet.collection.createIndex({ userId: 1 }, { unique: true }),
    DialerWalletLedger.collection.createIndex({ idempotencyKey: 1 }, { unique: true }),
    DialerWalletLedger.collection.createIndex({ userId: 1, createdAt: -1 }),
  ]);
}

export default { getWalletBalanceMills, getWalletSummary, creditWallet, debitWallet, listWalletLedger, ensureDialerWalletIndexes };
