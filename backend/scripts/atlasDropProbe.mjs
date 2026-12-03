import "../loadEnv.js";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
await mongoose.connect(uri, { maxPoolSize: 2, serverSelectionTimeoutMS: 45000 });
const db = mongoose.connection.db;

try {
  await db.dropCollection("__oto_write_probe_should_not_exist__");
  console.log(JSON.stringify({ drop: "unexpected_ok" }));
} catch (e) {
  console.log(
    JSON.stringify({
      dropProbe: e.message,
      code: e.code,
      codeName: e.codeName,
    })
  );
}

await mongoose.disconnect();
