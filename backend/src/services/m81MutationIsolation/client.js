import net from "node:net";
import {
  M81_ISOLATION_ACTIONS,
  resolveIsolationListen,
  resolveIsolationMode,
} from "./constants.js";
import {
  mintIsolationNonce,
  resolveIsolationHmacSecret,
  signIsolationRequest,
} from "./crypto.js";
import { resolveReservationMutationAuthority } from "../m81CanaryReservationMutationAuthority.seal.js";

function stripNonJsonable(opts = {}) {
  // Never ship Model constructors / env objects / WeakMap seals over IPC.
  const {
    ReservationModel: _rm,
    AuditModel: _am,
    OperationModel: _om,
    mutationAuthority,
    env: _env,
    now: _now,
    ...rest
  } = opts || {};

  const sealed = resolveReservationMutationAuthority(mutationAuthority);
  const isolationAttestation = sealed
    ? {
        actorAdminId: sealed.actorAdminId,
        authorizationSource: sealed.authorizationSource,
        adminRoles: sealed.adminRoles || [],
        allowedActions: sealed.allowedActions || [],
        permission: sealed.permission || null,
      }
    : null;

  const payload = {
    ...rest,
    actorAdminId: rest.actorAdminId || sealed?.actorAdminId || null,
    reason: rest.reason || null,
    isolationAttestation,
    actorProofJwt: rest.actorProofJwt || null,
  };
  return JSON.parse(JSON.stringify(payload));
}

export async function invokeIsolatedMutation(action, opts = {}, env = process.env) {
  if (!M81_ISOLATION_ACTIONS.includes(action)) {
    return { ok: false, reason: "unknown_isolation_action", action };
  }

  const secret = resolveIsolationHmacSecret(env);
  if (!secret) {
    return {
      ok: false,
      reason: "isolation_hmac_secret_missing_or_short",
      note: "Set M81_MUTATION_ISOLATION_HMAC_SECRET (>=32 chars) for isolation mode.",
      canaryExecutionAllowed: false,
    };
  }

  const { host, port } = resolveIsolationListen(env);
  const body = {
    v: 1,
    action,
    ts: Date.now(),
    nonce: mintIsolationNonce(),
    operationId: opts?.operationId || null,
    payload: stripNonJsonable(opts),
  };
  const signature = signIsolationRequest(body, secret);
  const frame = JSON.stringify({ body, signature });

  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let buf = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        reason: "isolation_worker_timeout",
        canaryExecutionAllowed: false,
      });
    }, Number(env.M81_MUTATION_ISOLATION_TIMEOUT_MS || 15_000));

    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(`${frame}\n`);
    });
    socket.on("data", (chunk) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl === -1) return;
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(buf.slice(0, nl));
        finish(parsed);
      } catch (err) {
        finish({
          ok: false,
          reason: "isolation_response_malformed",
          detail: String(err?.message || err),
        });
      }
    });
    socket.on("error", (err) => {
      clearTimeout(timer);
      finish({
        ok: false,
        reason: "isolation_worker_unavailable",
        detail: String(err?.message || err),
        mode: resolveIsolationMode(env),
        canaryExecutionAllowed: false,
      });
    });
  });
}
