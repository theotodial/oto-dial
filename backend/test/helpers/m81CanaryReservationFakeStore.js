/**
 * Deterministic in-process stand-in for M81CanaryReservation Mongo collection.
 * Implements atomic findOneAndUpdate semantics for adversarial concurrency tests.
 * Marked __m81d2Injected so the service does not require a live mongoose connection.
 *
 * D18: enabling the fake store also opts into M81_RESERVATION_TEST_SUPPORT so
 * disposable unit tests can mint test-harness mutation authority without
 * treating bare actorAdminId as production authorization.
 */

function ensureReservationTestSupportEnv() {
  // D30 follow-up: never mutate process.env toward disposable in production-like
  // processes. Unit tests should set NODE_ENV=test / flags explicitly (or run
  // under node --test with disposable markers already present).
  const nodeEnv = String(process.env.NODE_ENV || "")
    .trim()
    .toLowerCase();
  if (
    nodeEnv === "undefined" ||
    nodeEnv === "null" ||
    nodeEnv === ""
  ) {
    /* empty ok under node --test */
  } else if (
    [
      "production",
      "prod",
      "staging",
      "stage",
      "canary",
      "preprod",
      "pre-production",
    ].includes(nodeEnv)
  ) {
    return;
  }
  if (String(process.env.M81_PRODUCTION_RUNTIME || "") === "1") return;

  if (String(process.env.M81_RESERVATION_TEST_SUPPORT || "") !== "1") {
    process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  }
  if (String(process.env.M81_RESERVATION_DISPOSABLE_TEST || "") !== "1") {
    process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
  }
}

function getPath(obj, path) {
  return path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function matchCondition(doc, filter) {
  if (!filter || typeof filter !== "object") return true;
  for (const [key, val] of Object.entries(filter)) {
    if (key === "$or") {
      if (!Array.isArray(val) || !val.some((sub) => matchCondition(doc, sub))) return false;
      continue;
    }
    if (key === "$and") {
      if (!Array.isArray(val) || !val.every((sub) => matchCondition(doc, sub))) return false;
      continue;
    }
    if (key === "$nor") {
      if (!Array.isArray(val) || val.some((sub) => matchCondition(doc, sub))) return false;
      continue;
    }
    if (val && typeof val === "object" && !Array.isArray(val) && !(val instanceof Date)) {
      const cur = getPath(doc, key);
      if ("$in" in val) {
        if (!val.$in.includes(cur)) return false;
        continue;
      }
      if ("$exists" in val) {
        const exists = cur !== undefined && cur !== null;
        if (Boolean(val.$exists) !== exists) return false;
        continue;
      }
      if ("$gt" in val) {
        const a = cur instanceof Date ? cur.getTime() : cur;
        const b = val.$gt instanceof Date ? val.$gt.getTime() : val.$gt;
        if (!(a > b)) return false;
        continue;
      }
      if ("$gte" in val) {
        const a = cur instanceof Date ? cur.getTime() : cur;
        const b = val.$gte instanceof Date ? val.$gte.getTime() : val.$gte;
        if (!(a >= b)) return false;
        continue;
      }
      if ("$lt" in val) {
        const a = cur instanceof Date ? cur.getTime() : cur;
        const b = val.$lt instanceof Date ? val.$lt.getTime() : val.$lt;
        if (!(a < b)) return false;
        continue;
      }
      if ("$lte" in val) {
        const a = cur instanceof Date ? cur.getTime() : cur;
        const b = val.$lte instanceof Date ? val.$lte.getTime() : val.$lte;
        if (!(a <= b)) return false;
        continue;
      }
      // nested object equality
      if (!matchCondition({ [key]: cur }, { [key]: val })) {
        // fall through equality
      }
    }
    const cur = getPath(doc, key);
    if (val instanceof Date) {
      if (!(cur instanceof Date) || cur.getTime() !== val.getTime()) return false;
    } else if (cur !== val) {
      return false;
    }
  }
  return true;
}

function applyUpdate(doc, update) {
  const next = { ...doc, binding: { ...(doc.binding || {}) } };
  if (update.$set) {
    for (const [k, v] of Object.entries(update.$set)) {
      if (k === "binding") next.binding = { ...(v || {}) };
      else next[k] = v;
    }
  }
  if (update.$inc) {
    for (const [k, v] of Object.entries(update.$inc)) {
      next[k] = Number(next[k] || 0) + Number(v);
    }
  }
  if (update.$setOnInsert) {
    // only for upsert path when inserting
  }
  next.updatedAt = new Date();
  return next;
}

function cloneDoc(doc) {
  if (!doc) return null;
  return { ...doc, binding: { ...(doc.binding || {}) } };
}

/** Mongoose-like thenable query supporting `.lean()` / `.select()`. */
function asQuery(executor) {
  const run = () => Promise.resolve().then(executor);
  const q = {
    lean() {
      return q;
    },
    select() {
      return q;
    },
    then(onFulfilled, onRejected) {
      return run().then(onFulfilled, onRejected);
    },
    catch(onRejected) {
      return run().catch(onRejected);
    },
  };
  return q;
}

export function createFakeReservationModel(seed = null) {
  ensureReservationTestSupportEnv();
  const state = {
    doc: seed
      ? { ...seed, binding: { ...(seed.binding || {}) } }
      : null,
  };
  /** Serialize ops to mimic Mongo document-level atomicity under Promise.all. */
  let chain = Promise.resolve();
  const serial = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };

  const model = {
    __m81d2Injected: true,
    _state: state,
    updateOne(filter, update) {
      return asQuery(() =>
        serial(() => {
          if (!state.doc && update.$setOnInsert) {
            state.doc = {
              ...update.$setOnInsert,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
            return { acknowledged: true, upsertedCount: 1 };
          }
          if (state.doc && matchCondition(state.doc, filter)) {
            state.doc = applyUpdate(state.doc, update);
          } else if (!state.doc && update.$setOnInsert) {
            state.doc = {
              ...update.$setOnInsert,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
          }
          return { acknowledged: true };
        })
      );
    },
    findOne(filter) {
      return asQuery(() =>
        serial(() => {
          if (!state.doc) return null;
          if (!matchCondition(state.doc, filter || {})) return null;
          return cloneDoc(state.doc);
        })
      );
    },
    findOneAndUpdate(filter, update, opts = {}) {
      return asQuery(() =>
        serial(() => {
          if (!state.doc) return null;
          if (!matchCondition(state.doc, filter)) return null;
          state.doc = applyUpdate(state.doc, update);
          if (opts.new === false) return null;
          return cloneDoc(state.doc);
        })
      );
    },
  };
  return model;
}

export function createFakeOperationModel() {
  const rows = [];
  let chain = Promise.resolve();
  const serial = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };
  const asQuery = (executor) => {
    const run = () => Promise.resolve().then(executor);
    const q = {
      lean() {
        return q;
      },
      then(onFulfilled, onRejected) {
        return run().then(onFulfilled, onRejected);
      },
      catch(onRejected) {
        return run().catch(onRejected);
      },
    };
    return q;
  };
  return {
    __m81d2Injected: true,
    rows,
    findOne(filter = {}) {
      return asQuery(() =>
        serial(() => {
          const hit = rows.find((r) => {
            if (
              filter.operationId != null &&
              r.operationId !== filter.operationId
            ) {
              return false;
            }
            return true;
          });
          return hit ? { ...hit } : null;
        })
      );
    },
    async updateOne(filter, update, opts = {}) {
      return serial(() => {
        let idx = rows.findIndex(
          (r) =>
            filter.operationId == null || r.operationId === filter.operationId
        );
        if (idx < 0 && opts.upsert && update.$set) {
          rows.push({
            ...(update.$setOnInsert || {}),
            ...update.$set,
            createdAt: new Date(),
          });
          return { acknowledged: true, upsertedCount: 1 };
        }
        if (idx >= 0) {
          const next = { ...rows[idx] };
          if (update.$set) Object.assign(next, update.$set);
          rows[idx] = next;
        }
        return { acknowledged: true };
      });
    },
    async updateMany(filter, update) {
      return serial(() => {
        for (let i = 0; i < rows.length; i += 1) {
          const r = rows[i];
          if (filter.slotKey && r.slotKey !== filter.slotKey) continue;
          if (filter.status && r.status !== filter.status) continue;
          if (
            filter.operationId &&
            filter.operationId.$ne &&
            r.operationId === filter.operationId.$ne
          ) {
            continue;
          }
          const next = { ...r };
          if (update.$set) Object.assign(next, update.$set);
          rows[i] = next;
        }
        return { acknowledged: true };
      });
    },
    async deleteOne(filter = {}) {
      return serial(() => {
        const idx = rows.findIndex((r) => {
          if (
            filter.operationId != null &&
            r.operationId !== filter.operationId
          ) {
            return false;
          }
          if (filter.slotKey != null && r.slotKey !== filter.slotKey) {
            return false;
          }
          return true;
        });
        if (idx >= 0) rows.splice(idx, 1);
        return { acknowledged: true, deletedCount: idx >= 0 ? 1 : 0 };
      });
    },
    async deleteMany(filter = {}) {
      return serial(() => {
        let deleted = 0;
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          const r = rows[i];
          if (
            filter.operationId != null &&
            r.operationId !== filter.operationId
          ) {
            continue;
          }
          if (filter.slotKey != null && r.slotKey !== filter.slotKey) continue;
          rows.splice(i, 1);
          deleted += 1;
        }
        return { acknowledged: true, deletedCount: deleted };
      });
    },
  };
}

export function createFakeAuditModel() {
  const rows = [];
  const sortRows = (list, sortSpec = {}) => {
    const entries = Object.entries(sortSpec || {});
    if (!entries.length) return [...list];
    return [...list].sort((a, b) => {
      for (const [key, dir] of entries) {
        const av = a[key];
        const bv = b[key];
        const an =
          av instanceof Date
            ? av.getTime()
            : typeof av === "number"
              ? av
              : av == null
                ? 0
                : String(av);
        const bn =
          bv instanceof Date
            ? bv.getTime()
            : typeof bv === "number"
              ? bv
              : bv == null
                ? 0
                : String(bv);
        if (an < bn) return dir < 0 ? 1 : -1;
        if (an > bn) return dir < 0 ? -1 : 1;
      }
      return 0;
    });
  };
  const matchRow = (r, filter = {}) => {
    if (filter.operationId != null && r.operationId !== filter.operationId) {
      return false;
    }
    if (filter.slotKey != null && String(r.slotKey || "m81-canary") !== String(filter.slotKey)) {
      return false;
    }
    return true;
  };
  // Serialize seal+create appends so concurrent writers cannot all mint the
  // same integritySequence between findOne(max) and create (TOCTOU herd).
  let appendChain = Promise.resolve();
  const runExclusiveAppend = (fn) => {
    const run = appendChain.then(fn, fn);
    appendChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };

  return {
    __m81d2Injected: true,
    __m81RunExclusiveAppend: runExclusiveAppend,
    rows,
    async create(docs) {
      const list = Array.isArray(docs) ? docs : [docs];
      for (const d of list) {
        if (rows.some((r) => r.operationId && r.operationId === d.operationId)) {
          const err = new Error("E11000 duplicate key");
          err.code = 11000;
          throw err;
        }
        if (
          d.integritySequence != null &&
          rows.some(
            (r) =>
              String(r.slotKey || "m81-canary") === String(d.slotKey || "m81-canary") &&
              Number(r.integritySequence) === Number(d.integritySequence)
          )
        ) {
          const err = new Error("E11000 duplicate key integritySequence");
          err.code = 11000;
          throw err;
        }
        rows.push({ ...d, createdAt: d.createdAt || new Date() });
      }
      return list;
    },
    findOne(filter = {}) {
      let sortSpec = null;
      const run = () => {
        let list = rows.filter((r) => matchRow(r, filter));
        if (sortSpec) list = sortRows(list, sortSpec);
        const hit = list[0];
        return hit ? { ...hit } : null;
      };
      const q = {
        sort(spec) {
          sortSpec = spec;
          return q;
        },
        session() {
          return q;
        },
        lean() {
          return q;
        },
        then(onFulfilled, onRejected) {
          return Promise.resolve().then(run).then(onFulfilled, onRejected);
        },
        catch(onRejected) {
          return Promise.resolve().then(run).catch(onRejected);
        },
      };
      return q;
    },
    find(filter = {}) {
      let sortSpec = { integritySequence: 1, createdAt: 1 };
      let lim = null;
      const run = () => {
        let list = rows.filter((r) => matchRow(r, filter));
        list = sortRows(list, sortSpec);
        if (lim != null) list = list.slice(0, lim);
        return list.map((r) => ({ ...r }));
      };
      const q = {
        sort(spec) {
          sortSpec = spec;
          return q;
        },
        limit(n) {
          lim = n;
          return q;
        },
        lean() {
          return q;
        },
        then(onFulfilled, onRejected) {
          return Promise.resolve().then(run).then(onFulfilled, onRejected);
        },
        catch(onRejected) {
          return Promise.resolve().then(run).catch(onRejected);
        },
      };
      return q;
    },
    async deleteOne(filter = {}) {
      const idx = rows.findIndex((r) => matchRow(r, filter));
      if (idx >= 0) rows.splice(idx, 1);
      return { acknowledged: true, deletedCount: idx >= 0 ? 1 : 0 };
    },
    async deleteMany(filter = {}) {
      let deleted = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (!matchRow(rows[i], filter)) continue;
        rows.splice(i, 1);
        deleted += 1;
      }
      return { acknowledged: true, deletedCount: deleted };
    },
    // Adversarial D19 tests may tamper rows in-memory via `.rows`.
  };
}

/**
 * Simulate commit-then-lost-acknowledgement: mutation runs against Mongo/fake,
 * then the client promise rejects as a network timeout.
 * This is NOT a real TCP drop — label tests accordingly.
 */
export function installPostCommitResponseFault(model, { errorFactory, afterCalls = 1 } = {}) {
  let calls = 0;
  const original = model.findOneAndUpdate.bind(model);
  model.findOneAndUpdate = (...args) => {
    const q = original(...args);
    const wrap = (doc) => {
      calls += 1;
      if (calls >= afterCalls && doc) {
        const err =
          typeof errorFactory === "function"
            ? errorFactory(doc)
            : (() => {
                const e = new Error("simulated post-commit acknowledgement loss");
                e.name = "MongoNetworkTimeoutError";
                return e;
              })();
        throw err;
      }
      return doc;
    };
    return {
      lean() {
        return this;
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve(q)
          .then(wrap)
          .then(onFulfilled, onRejected);
      },
      catch(onRejected) {
        return Promise.resolve(q).then(wrap).catch(onRejected);
      },
    };
  };
  return () => {
    model.findOneAndUpdate = original;
  };
}
