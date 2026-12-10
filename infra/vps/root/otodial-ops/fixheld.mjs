import dotenv from "dotenv"; dotenv.config({ path: "/var/www/oto-dial/backend/.env" });
import mongoose from "mongoose";
const Call = (await import("./src/models/Call.js")).default;
const { TERMINAL_STATUSES } = await import("./src/utils/callStateMachine.js");
const { syncSubscriptionReservedFromTimelines } = await import("./src/services/reservationReconciliationService.js");
await mongoose.connect(process.env.MONGODB_URI); const db = mongoose.connection.db;
const q = { status: { $in: [...TERMINAL_STATUSES] }, creditReservationHeld: { $gt: 0 }, creditReservationReleasedAt: null };
for (const c of await Call.find(q).lean()) {
  const tl = await db.collection("economictimelines").findOne({ callId: c._id });
  console.log("HELD", String(c._id), c.status, c.provider, "held", c.creditReservationHeld, "timeline reserved", tl?.reservedCredits, "finalized", tl?.finalizedAt);
  if (tl?.finalizedAt) {
    const sub = await db.collection("subscriptions").findOne({ $or: [{ userId: c.user }, { user: c.user }] }, { sort: { createdAt: -1 } });
    const pick = (s) => Object.fromEntries(Object.entries(s || {}).filter(([k]) => /reserv|remaining|credit/i.test(k)).map(([k, v]) => [k, typeof v === "object" ? JSON.stringify(v).slice(0, 80) : v]));
    console.log("SUB before", JSON.stringify(pick(sub)));
    await Call.updateOne({ _id: c._id, creditReservationReleasedAt: null }, { $set: { creditReservationReleasedAt: new Date(), reservationRepairNote: "pt32u: timeline finalized before release (economic lock race); reservation was never debited (hold delta 0)" } });
    await syncSubscriptionReservedFromTimelines(c.user).catch((e) => console.log("sync err", e?.message));
    const sub2 = await db.collection("subscriptions").findOne({ _id: sub?._id });
    console.log("SUB after", JSON.stringify(pick(sub2)));
  }
}
console.log("remaining held-terminal", await Call.countDocuments(q));
await mongoose.disconnect(); process.exit(0);
