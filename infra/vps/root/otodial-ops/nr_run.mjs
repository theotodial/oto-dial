import dotenv from "/var/www/oto-dial/backend/node_modules/dotenv/lib/main.js";
dotenv.config({ path: "/var/www/oto-dial/backend/.env" });
import mongoose from "/var/www/oto-dial/backend/node_modules/mongoose/index.js";
const { reconcileNumbersWithTelnyx } = await import("/var/www/oto-dial/backend/src/services/telnyxNumberSyncService.js");
await mongoose.connect(process.env.MONGODB_URI);
const dryRun = process.env.NR_APPLY !== "1";
const r = await reconcileNumbersWithTelnyx({ dryRun, force: process.env.NR_FORCE === "1", log: (s, e, d) => console.log("LOG", s, e, JSON.stringify(d)) });
console.log("RESULT dryRun=" + dryRun, JSON.stringify({ ...r, released: r.released?.length, releasedList: r.released }));
await mongoose.disconnect(); process.exit(0);
