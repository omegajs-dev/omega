/**
 * An instance and a Context that really deliver a push, over a Firestore of the case's
 * own (_own-firestore.js). The one stand-in is Google's send, since FCM has no emulator:
 * it keeps what it was handed and answers as the case says. `_`-prefixed: a helper,
 * never a suite.
 */
const { ownOmega, ownContext } = require('./_own-omega.js');
const { ownFirestore } = require('./_own-firestore.js');

/** The stored records of these tokens, by path, as ownFirestore's `docs`. */
const subscribers = (tokens, owner = 'push-owner') => Object.fromEntries(tokens.map((token) => [`notifications/${token}`, { token, owner, tags: [] }]));

/** Google's answer to a batch, each token refused with the error `refusalOf(token)` gives, if any. */
function answerOf(batch, refusalOf = () => null) {
  const responses = batch.map(({ token }) => {
    const error = refusalOf(token);

    return error ? { success: false, error } : { success: true, messageId: 'sent' };
  });
  const failureCount = responses.filter(({ success }) => !success).length;

  return { successCount: batch.length - failureCount, failureCount, responses };
}

/**
 * @param {object} options
 * @param {Object<string, object>} [options.docs] - The documents Firestore starts with, by path
 * @param {function(object[]): object} [options.google] - Google's answer to a batch; a throw is its failure
 * @param {{req?: object, res?: object}} [options.exchange] - The HTTP exchange, for a route
 * @returns {Promise<{ omega: object, admin: object, ctx: object, logs: string[], batches: object[][] }>}
 *   `batches` is what Google was handed, a refused batch included
 */
async function ownPush({ docs, google = (batch) => answerOf(batch), exchange } = {}) {
  const own = await ownFirestore({ docs });
  const batches = [];
  const sendEach = async (batch) => {
    batches.push(batch);

    return google(batch);
  };
  const admin = { ...own.admin, messaging: () => ({ sendEach }) };
  const omega = ownOmega({ admin });
  const { ctx, logs } = ownContext(omega, exchange);
  ctx.isTesting = () => false;

  return { omega, admin, ctx, logs, batches };
}

module.exports = { ownPush, subscribers, answerOf };
