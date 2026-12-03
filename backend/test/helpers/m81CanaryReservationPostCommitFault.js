/**
 * M8.1-D5: Post-commit acknowledgement-loss fault for real Mongoose models.
 *
 * The Mongo write is allowed to commit; the client then sees a network timeout.
 * This approximates lost TCP acknowledgement. It is NOT a kernel-level packet drop.
 */

export function installMongoosePostCommitFault(
  Model,
  { afterCalls = 1, errorFactory = null } = {}
) {
  const original = Model.findOneAndUpdate.bind(Model);
  let calls = 0;

  Model.findOneAndUpdate = function faultedFindOneAndUpdate(...args) {
    const resultPromise = Promise.resolve(original(...args));
    const wrapped = resultPromise.then((doc) => {
      calls += 1;
      if (calls >= afterCalls && doc) {
        if (typeof errorFactory === "function") throw errorFactory(doc);
        const err = new Error(
          "simulated post-commit acknowledgement loss (write may have committed)"
        );
        err.name = "MongoNetworkTimeoutError";
        throw err;
      }
      return doc;
    });

    wrapped.lean = function lean() {
      return wrapped;
    };
    return wrapped;
  };

  return () => {
    Model.findOneAndUpdate = original;
  };
}
