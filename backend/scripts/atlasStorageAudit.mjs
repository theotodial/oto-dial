import "../loadEnv.js";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
if (!uri) {
  console.error("No MONGODB_URI");
  process.exit(1);
}

await mongoose.connect(uri, {
  maxPoolSize: 5,
  serverSelectionTimeoutMS: 45000,
});
const db = mongoose.connection.db;

const cols = await db.listCollections().toArray();
const rows = [];
for (const c of cols) {
  try {
    const s = await db.command({ collStats: c.name });
    rows.push({
      name: c.name,
      count: s.count || 0,
      sizeMB: Math.round(((s.size || 0) / 1048576) * 100) / 100,
      storageMB: Math.round(((s.storageSize || 0) / 1048576) * 100) / 100,
      indexMB: Math.round(((s.totalIndexSize || 0) / 1048576) * 100) / 100,
      avgObj: Math.round(s.avgObjSize || 0),
    });
  } catch (e) {
    rows.push({ name: c.name, error: String(e.message || e) });
  }
}

rows.sort((a, b) => (b.storageMB || 0) - (a.storageMB || 0));
const totalStorage = rows.reduce((n, r) => n + (r.storageMB || 0), 0);
const totalIndex = rows.reduce((n, r) => n + (r.indexMB || 0), 0);
const totalData = rows.reduce((n, r) => n + (r.sizeMB || 0), 0);

console.log(
  JSON.stringify(
    {
      totalDataMB: Math.round(totalData * 100) / 100,
      totalStorageMB: Math.round(totalStorage * 100) / 100,
      totalIndexMB: Math.round(totalIndex * 100) / 100,
      top: rows.slice(0, 30),
    },
    null,
    2
  )
);

const users = db.collection("users");
const withPic = await users.countDocuments({
  profilePicture: { $type: "string", $ne: null },
});
const dataUriPics = await users.countDocuments({
  profilePicture: { $regex: "^data:image" },
});
const longPics = await users
  .aggregate([
    { $match: { profilePicture: { $type: "string" } } },
    { $project: { len: { $strLenCP: "$profilePicture" } } },
    { $match: { len: { $gt: 5000 } } },
    {
      $group: {
        _id: null,
        n: { $sum: 1 },
        maxLen: { $max: "$len" },
        avgLen: { $avg: "$len" },
        totalLen: { $sum: "$len" },
      },
    },
  ])
  .toArray();

const idFront = await users.countDocuments({
  "identityVerification.documentFront": { $regex: "^data:image" },
});
const idBack = await users.countDocuments({
  "identityVerification.documentBack": { $regex: "^data:image" },
});
const selfie = await users.countDocuments({
  "identityVerification.selfieDocument": { $regex: "^data:image" },
});

console.log(
  JSON.stringify(
    {
      profilePictures: { withPic, dataUriPics, longPics: longPics[0] || null },
      identityBase64: { idFront, idBack, selfie },
    },
    null,
    2
  )
);

await mongoose.disconnect();
