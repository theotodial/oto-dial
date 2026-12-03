/**
 * M8.1-D29 disposable stress worker (forked). No secrets in stdout.
 */
import mongoose from "mongoose";
import M81CanaryReservation from "../../src/models/M81CanaryReservation.js";
import M81CanaryReservationOperation from "../../src/models/M81CanaryReservationOperation.js";
import M81CanaryReservationAudit from "../../src/models/M81CanaryReservationAudit.js";
import {
  renewCanaryReservation,
  releaseCanaryReservation,
  invalidateCanaryReservation,
  reconcileCanaryReservationSlot,
} from "../../src/services/m81CanaryReservationService.js";
import { mintTestHarnessMutationAuthority } from "../../src/services/m81CanaryReservationMutationAuthority.testMint.js";

const payload = JSON.parse(process.argv[2] || "{}");
const {
  uri,
  dbName,
  iterations,
  ownerToken,
  fencingGeneration,
  env,
  workerId,
} = payload;

const out = {
  renewOk: 0,
  renewFail: 0,
  releaseOk: 0,
  releaseFail: 0,
  reconcileOk: 0,
  invalidateFail: 0,
  conflictsObserved: 0,
};

try {
  await mongoose.connect(uri, { dbName });
  const auth = mintTestHarnessMutationAuthority({
    env,
    actorAdminId: `w-${workerId}`,
    reason: "d29_stress",
  });
  if (!auth.ok) throw new Error(String(auth.reason));

  for (let i = 0; i < iterations; i++) {
    const action = i % 4;
    if (action === 0) {
      const r = await renewCanaryReservation({
        env,
        actorAdminId: `w-${workerId}`,
        reason: "d29_stress",
        mutationAuthority: auth.authority,
        ownerToken,
        fencingGeneration,
        ReservationModel: M81CanaryReservation,
        AuditModel: M81CanaryReservationAudit,
        OperationModel: M81CanaryReservationOperation,
      });
      if (r.ok) out.renewOk += 1;
      else {
        out.renewFail += 1;
        out.conflictsObserved += 1;
      }
    } else if (action === 1) {
      const r = await releaseCanaryReservation({
        env,
        actorAdminId: `w-${workerId}`,
        reason: "d29_stress",
        mutationAuthority: auth.authority,
        ownerToken,
        fencingGeneration,
        ReservationModel: M81CanaryReservation,
        AuditModel: M81CanaryReservationAudit,
        OperationModel: M81CanaryReservationOperation,
      });
      if (r.ok) out.releaseOk += 1;
      else {
        out.releaseFail += 1;
        out.conflictsObserved += 1;
      }
    } else if (action === 2) {
      const r = await reconcileCanaryReservationSlot({
        env,
        ReservationModel: M81CanaryReservation,
        AuditModel: M81CanaryReservationAudit,
        OperationModel: M81CanaryReservationOperation,
      });
      if (r && r.ok !== false) out.reconcileOk += 1;
    } else {
      const r = await invalidateCanaryReservation({
        env,
        actorAdminId: `w-${workerId}`,
        reason: "d29_stress_inv",
        mutationAuthority: auth.authority,
        ownerToken,
        fencingGeneration,
        ReservationModel: M81CanaryReservation,
        AuditModel: M81CanaryReservationAudit,
        OperationModel: M81CanaryReservationOperation,
      });
      if (!r.ok) {
        out.invalidateFail += 1;
        out.conflictsObserved += 1;
      }
    }
  }
  await mongoose.disconnect().catch(() => {});
  if (typeof process.send === "function") process.send(out);
  else process.stdout.write(JSON.stringify(out));
  process.exit(0);
} catch (err) {
  const fail = { ...out, error: String(err?.message || err).slice(0, 200) };
  if (typeof process.send === "function") process.send(fail);
  else process.stdout.write(JSON.stringify(fail));
  process.exit(1);
}
