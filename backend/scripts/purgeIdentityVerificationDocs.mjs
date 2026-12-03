/**
 * Purge ONLY identity-verification submitted document payloads from users.
 * Keeps status / review metadata / personal fields.
 *
 * Clears:
 *  - identityVerification.idDocument
 *  - identityVerification.idDocumentBack
 *  - identityVerification.selfieDocument
 *  - identityVerification.businessDocument (string payloads)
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
  serverSelectionTimeoutMS: 60000,
});

const users = mongoose.connection.db.collection("users");

const hasDocFilter = {
  $or: [
    { "identityVerification.idDocument": { $type: "string", $ne: null } },
    { "identityVerification.idDocument": { $exists: true, $nin: [null, ""] } },
    { "identityVerification.idDocumentBack": { $exists: true, $nin: [null, ""] } },
    { "identityVerification.selfieDocument": { $exists: true, $nin: [null, ""] } },
    { "identityVerification.businessDocument": { $type: "string", $ne: null } },
    {
      "identityVerification.businessDocument": {
        $exists: true,
        $not: { $type: "null" },
        $ne: null,
      },
    },
  ],
};

const beforeCount = await users.countDocuments(hasDocFilter);

const sizeBefore = await users
  .aggregate([
    { $match: hasDocFilter },
    {
      $project: {
        bytes: {
          $add: [
            {
              $cond: [
                { $eq: [{ $type: "$identityVerification.idDocument" }, "string"] },
                { $strLenCP: "$identityVerification.idDocument" },
                0,
              ],
            },
            {
              $cond: [
                { $eq: [{ $type: "$identityVerification.idDocumentBack" }, "string"] },
                { $strLenCP: "$identityVerification.idDocumentBack" },
                0,
              ],
            },
            {
              $cond: [
                { $eq: [{ $type: "$identityVerification.selfieDocument" }, "string"] },
                { $strLenCP: "$identityVerification.selfieDocument" },
                0,
              ],
            },
            {
              $cond: [
                { $eq: [{ $type: "$identityVerification.businessDocument" }, "string"] },
                { $strLenCP: "$identityVerification.businessDocument" },
                0,
              ],
            },
          ],
        },
      },
    },
    {
      $group: {
        _id: null,
        users: { $sum: 1 },
        totalChars: { $sum: "$bytes" },
      },
    },
  ])
  .toArray();

console.log(
  JSON.stringify(
    {
      phase: "before",
      usersWithDocs: beforeCount,
      estimatedDocChars: sizeBefore[0]?.totalChars || 0,
      estimatedDocMB:
        Math.round(((sizeBefore[0]?.totalChars || 0) / 1048576) * 100) / 100,
    },
    null,
    2
  )
);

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

const afterCount = await users.countDocuments(hasDocFilter);

const usersStats = await mongoose.connection.db.command({ collStats: "users" });

console.log(
  JSON.stringify(
    {
      phase: "after",
      matched: result.matchedCount,
      modified: result.modifiedCount,
      usersStillWithDocs: afterCount,
      usersCollectionSizeMB:
        Math.round(((usersStats.size || 0) / 1048576) * 100) / 100,
      usersStorageSizeMB:
        Math.round(((usersStats.storageSize || 0) / 1048576) * 100) / 100,
      note: "Atlas may take time to reclaim storageSize until compaction; logical size drops immediately.",
    },
    null,
    2
  )
);

await mongoose.disconnect();
