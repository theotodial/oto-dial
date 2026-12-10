import { createRequire } from "module";
const require = createRequire("/var/www/oto-dial/backend/package.json");
const dotenv = require("dotenv"); const mongoose = require("mongoose"); const fs = require("fs");
const env = dotenv.parse(fs.readFileSync("/var/www/oto-dial/backend/.env"));
await mongoose.connect(env.MONGODB_URI || env.MONGO_URI, { serverSelectionTimeoutMS: 12000 });
const db = mongoose.connection.db; const since = new Date(process.argv[2]);
console.log("calls", await db.collection("calls").countDocuments({ createdAt: { $gte: since } }), "sms", await db.collection("sms").countDocuments({ createdAt: { $gte: since } }).catch(()=>"?"), "ledger", await db.collection("creditledgers").countDocuments({ createdAt: { $gte: since } }));
await mongoose.disconnect();
