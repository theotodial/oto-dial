import "../loadEnv.js";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
await mongoose.connect(uri, { maxPoolSize: 3, serverSelectionTimeoutMS: 45000 });
const db = mongoose.connection.db;
const probes = [];

try {
  const r = await db.collection("performance_health_snapshots").findOneAndDelete({});
  probes.push({
    op: "findOneAndDelete_perf_snapshot",
    ok: true,
    deletedId: r?._id || r?.value?._id || null,
  });
} catch (e) {
  probes.push({ op: "findOneAndDelete_perf_snapshot", ok: false, err: e.message });
}

try {
  const user = await db.collection("users").findOne(
    { "identityVerification.idDocument": { $type: "string" } },
    { projection: { _id: 1, email: 1 } }
  );
  if (!user) {
    probes.push({ op: "unset_one_kyc", ok: false, err: "no user with idDocument" });
  } else {
    const r = await db.collection("users").updateOne(
      { _id: user._id },
      {
        $unset: {
          "identityVerification.idDocument": "",
          "identityVerification.idDocumentBack": "",
          "identityVerification.selfieDocument": "",
          "identityVerification.businessDocument": "",
        },
      }
    );
    probes.push({
      op: "unset_one_kyc",
      ok: true,
      email: user.email,
      modified: r.modifiedCount,
    });
  }
} catch (e) {
  probes.push({ op: "unset_one_kyc", ok: false, err: e.message });
}

console.log(JSON.stringify(probes, null, 2));
await mongoose.disconnect();
