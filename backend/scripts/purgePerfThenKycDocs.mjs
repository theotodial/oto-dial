/**
 * 1) Drop performance_health_snapshots (authorized telemetry junk)
 * 2) Unset identity verification document payloads on all users
 */
import "../loadEnv.js";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
if (!uri) {
  console.error("No MONGODB_URI");
  process.exit(1);
}

await mongoose.connect(uri, {
  maxPoolSize: 5,
  serverSelectionTimeoutMS: 90000,
});
const db = mongoose.connection.db;

const report = { steps: [] };

// --- Step 1: drop performance snapshots ---
try {
  const before = await db.command({ collStats: "performance_health_snapshots" });
  report.steps.push({
    step: "perf_stats_before",
    count: before.count,
    sizeMB: Math.round(((before.size || 0) / 1048576) * 100) / 100,
    storageMB: Math.round(((before.storageSize || 0) / 1048576) * 100) / 100,
  });
} catch (e) {
  report.steps.push({ step: "perf_stats_before", err: e.message });
}

try {
  await db.dropCollection("performance_health_snapshots");
  report.steps.push({ step: "drop_performance_health_snapshots", ok: true });
} catch (e) {
  // Fallback: deleteMany in batches if drop is blocked
  report.steps.push({ step: "drop_failed", err: e.message });
  try {
    let deleted = 0;
    for (let i = 0; i < 50; i++) {
      const batch = await db
        .collection("performance_health_snapshots")
        .find({}, { projection: { _id: 1 } })
        .limit(5000)
        .toArray();
      if (!batch.length) break;
      const r = await db.collection("performance_health_snapshots").deleteMany({
        _id: { $in: batch.map((d) => d._id) },
      });
      deleted += r.deletedCount || 0;
      if ((r.deletedCount || 0) === 0) break;
    }
    report.steps.push({ step: "deleteMany_perf_fallback", deleted });
  } catch (e2) {
    report.steps.push({ step: "deleteMany_perf_fallback", err: e2.message });
    console.log(JSON.stringify(report, null, 2));
    await mongoose.disconnect();
    process.exit(1);
  }
}

// --- Step 2: purge KYC document fields ---
const users = db.collection("users");
const hasDocFilter = {
  $or: [
    { "identityVerification.idDocument": { $exists: true, $nin: [null, ""] } },
    { "identityVerification.idDocumentBack": { $exists: true, $nin: [null, ""] } },
    { "identityVerification.selfieDocument": { $exists: true, $nin: [null, ""] } },
    { "identityVerification.businessDocument": { $exists: true, $ne: null } },
  ],
};

const beforeCount = await users.countDocuments(hasDocFilter);
report.steps.push({ step: "kyc_before", usersWithDocs: beforeCount });

try {
  const result = await users.updateMany(
    {},
    {
      $unset: {
        "identityVerification.idDocument": "",
        "identityVerification.idDocumentBack": "",
        "identityVerification.selfieDocument": "",
        "identityVerification.businessDocument": "",
      },
    }
  );
  report.steps.push({
    step: "kyc_unset",
    ok: true,
    matched: result.matchedCount,
    modified: result.modifiedCount,
  });
} catch (e) {
  report.steps.push({ step: "kyc_unset", ok: false, err: e.message });
}

const afterCount = await users.countDocuments(hasDocFilter);
let usersStats = null;
try {
  usersStats = await db.command({ collStats: "users" });
} catch {
  /* ignore */
}

report.steps.push({
  step: "kyc_after",
  usersStillWithDocs: afterCount,
  usersSizeMB: usersStats
    ? Math.round(((usersStats.size || 0) / 1048576) * 100) / 100
    : null,
  usersStorageMB: usersStats
    ? Math.round(((usersStats.storageSize || 0) / 1048576) * 100) / 100
    : null,
});

console.log(JSON.stringify(report, null, 2));
await mongoose.disconnect();
process.exit(report.steps.some((s) => s.ok === false && s.step === "kyc_unset") ? 1 : 0);
