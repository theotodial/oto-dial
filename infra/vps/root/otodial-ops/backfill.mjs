import { createRequire } from "module";
const require = createRequire("/var/www/oto-dial/backend/package.json");
const dotenv = require("dotenv"); const fs = require("fs");
Object.assign(process.env, dotenv.parse(fs.readFileSync("/var/www/oto-dial/backend/.env")));
const mongoose = require("mongoose");
await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI, { serverSelectionTimeoutMS: 12000 });
const svc = await import("/var/www/oto-dial/backend/src/services/userTelephonyCredentialService.js");
for (const uid of process.argv.slice(2)) {
  try { const d = await svc.ensureUserTelephonyCredential(uid); console.log("cred", uid, d.status, d.telnyxCredentialId, d.sipUsername, d.connectionId); }
  catch (e) { console.log("cred FAIL", uid, e.code, e.message, e.cause?.response?.data ? JSON.stringify(e.cause.response.data).slice(0,300) : ""); }
}
await mongoose.disconnect(); process.exit(0);
