import "../loadEnv.js";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
await mongoose.connect(uri, { maxPoolSize: 3, serverSelectionTimeoutMS: 45000 });
const users = mongoose.connection.db.collection("users");

const sample = await users
  .aggregate([
    { $sample: { size: 40 } },
    {
      $project: {
        email: 1,
        profilePicLen: {
          $cond: [
            { $eq: [{ $type: "$profilePicture" }, "string"] },
            { $strLenCP: "$profilePicture" },
            0,
          ],
        },
        selfieLen: {
          $cond: [
            { $eq: [{ $type: "$identityVerification.selfieDocument" }, "string"] },
            { $strLenCP: "$identityVerification.selfieDocument" },
            0,
          ],
        },
        frontLen: {
          $cond: [
            { $eq: [{ $type: "$identityVerification.documentFront" }, "string"] },
            { $strLenCP: "$identityVerification.documentFront" },
            0,
          ],
        },
        backLen: {
          $cond: [
            { $eq: [{ $type: "$identityVerification.documentBack" }, "string"] },
            { $strLenCP: "$identityVerification.documentBack" },
            0,
          ],
        },
        livenessLen: {
          $cond: [
            { $eq: [{ $type: "$identityVerification.selfieLiveness" }, "string"] },
            { $strLenCP: "$identityVerification.selfieLiveness" },
            0,
          ],
        },
        bsonSize: { $bsonSize: "$$ROOT" },
      },
    },
    { $sort: { bsonSize: -1 } },
    { $limit: 15 },
  ])
  .toArray();

const totals = await users
  .aggregate([
    {
      $group: {
        _id: null,
        n: { $sum: 1 },
        avgBson: { $avg: { $bsonSize: "$$ROOT" } },
        maxBson: { $max: { $bsonSize: "$$ROOT" } },
        sumProfile: {
          $sum: {
            $cond: [
              { $eq: [{ $type: "$profilePicture" }, "string"] },
              { $strLenCP: "$profilePicture" },
              0,
            ],
          },
        },
        sumSelfie: {
          $sum: {
            $cond: [
              { $eq: [{ $type: "$identityVerification.selfieDocument" }, "string"] },
              { $strLenCP: "$identityVerification.selfieDocument" },
              0,
            ],
          },
        },
        sumLiveness: {
          $sum: {
            $cond: [
              { $eq: [{ $type: "$identityVerification.selfieLiveness" }, "string"] },
              { $strLenCP: "$identityVerification.selfieLiveness" },
              0,
            ],
          },
        },
      },
    },
  ])
  .toArray();

const perf = mongoose.connection.db.collection("performance_health_snapshots");
const oldest = await perf.find({}).sort({ capturedAt: 1 }).limit(1).project({ capturedAt: 1 }).toArray();
const newest = await perf.find({}).sort({ capturedAt: -1 }).limit(1).project({ capturedAt: 1 }).toArray();

console.log(
  JSON.stringify(
    {
      userTotals: totals[0] || null,
      largestUsersSample: sample.map((u) => ({
        email: u.email,
        bsonKB: Math.round((u.bsonSize || 0) / 1024),
        profilePicKB: Math.round((u.profilePicLen || 0) / 1024),
        selfieKB: Math.round((u.selfieLen || 0) / 1024),
        frontKB: Math.round((u.frontLen || 0) / 1024),
        backKB: Math.round((u.backLen || 0) / 1024),
        livenessKB: Math.round((u.livenessLen || 0) / 1024),
      })),
      performanceSnapshotsRange: {
        oldest: oldest[0]?.capturedAt || null,
        newest: newest[0]?.capturedAt || null,
        count: await perf.estimatedDocumentCount(),
      },
    },
    null,
    2
  )
);

await mongoose.disconnect();
