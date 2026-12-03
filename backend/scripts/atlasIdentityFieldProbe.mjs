import "../loadEnv.js";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
await mongoose.connect(uri, { maxPoolSize: 3, serverSelectionTimeoutMS: 45000 });
const users = mongoose.connection.db.collection("users");

const email = "rizwanalam1983@gmail.com";
const doc = await users.findOne(
  { email },
  { projection: { identityVerification: 1, email: 1 } }
);
const idv = doc?.identityVerification || {};
const sizes = Object.entries(idv).map(([k, v]) => {
  let bytes = 0;
  try {
    bytes = Buffer.byteLength(JSON.stringify(v), "utf8");
  } catch {
    bytes = -1;
  }
  const type = Array.isArray(v)
    ? `array(${v.length})`
    : v && typeof v === "object"
      ? "object"
      : typeof v;
  const preview =
    typeof v === "string"
      ? `${v.slice(0, 40)}… len=${v.length}`
      : Array.isArray(v)
        ? `len=${v.length}`
        : undefined;
  return { field: k, kb: Math.round(bytes / 1024), type, preview };
});
sizes.sort((a, b) => b.kb - a.kb);
console.log(JSON.stringify({ email, topIdentityFields: sizes.slice(0, 20) }, null, 2));

await mongoose.disconnect();
