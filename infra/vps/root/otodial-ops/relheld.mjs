import dotenv from "dotenv"; dotenv.config({ path: "/var/www/oto-dial/backend/.env" });
import mongoose from "mongoose";
const Call = (await import("./src/models/Call.js")).default;
const { releaseUnusedCallReservation } = await import("./src/services/callCreditBillingService.js");
await mongoose.connect(process.env.MONGODB_URI);
const { TERMINAL_STATUSES: TERM } = await import("./src/utils/callStateMachine.js");
const q = { status: { $in: [...TERM] }, creditReservationHeld: { $gt: 0 }, creditReservationReleasedAt: null };
for (let attempt = 1; attempt <= 6; attempt++) {
  const rows = await Call.find(q);
  console.log("attempt", attempt, "held-terminal calls:", rows.map(c => [String(c._id), c.status, c.provider, c.direction, c.creditReservationHeld, c.createdAt?.toISOString()]));
  if (!rows.length) break;
  for (const c of rows) {
    try { const r = await releaseUnusedCallReservation(c); console.log("release", String(c._id), JSON.stringify(r).slice(0, 300)); }
    catch (e) { console.log("release error", String(c._id), e?.message); }
  }
  await new Promise(r => setTimeout(r, 4000));
}
console.log("remaining", await Call.countDocuments(q));
await mongoose.disconnect(); process.exit(0);
