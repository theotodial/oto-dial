import "../loadEnv.js";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
await mongoose.connect(uri, { maxPoolSize: 3, serverSelectionTimeoutMS: 45000 });
const users = mongoose.connection.db.collection("users");

const emails = [
  "rizwanalam1983@gmail.com",
  "mor58742@gmail.com",
  "mwaleed1159@gmail.com",
];

for (const email of emails) {
  const doc = await users.findOne({ email });
  if (!doc) {
    console.log(JSON.stringify({ email, missing: true }));
    continue;
  }
  const sizes = Object.entries(doc).map(([k, v]) => {
    let bytes = 0;
    try {
      bytes = Buffer.byteLength(JSON.stringify(v), "utf8");
    } catch {
      bytes = -1;
    }
    return { field: k, kb: Math.round(bytes / 1024), type: Array.isArray(v) ? `array(${v.length})` : typeof v };
  });
  sizes.sort((a, b) => b.kb - a.kb);
  console.log(
    JSON.stringify(
      {
        email,
        totalKB: Math.round(Buffer.byteLength(JSON.stringify(doc), "utf8") / 1024),
        topFields: sizes.slice(0, 12),
      },
      null,
      2
    )
  );
}

await mongoose.disconnect();
