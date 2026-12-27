/**
 * Events: the one dispatcher for the auth, Firestore and cron triggers.
 *
 * A handler is a module under the consumer's `events/` (`users/on-create`
 * names `events/users/on-create.js`), or an absolute path, which is how the
 * framework points at its OWN handlers. It receives one object:
 * `{ ctx, omega, user, context, change, snapshot }`, where `user`, `change`
 * and `snapshot` are the trigger's own payload (the Auth UserRecord, the
 * Firestore change) and `ctx` is a fresh Context with no request, whose lines name the
 * account the event is about. The consumer's `omega.handlers[<function name>]` hook,
 * when set, runs before and after it.
 */
const Context = require('./context.js');
const { loadHandler } = require('./libraries/load-handler.js');

/**
 * The account an event is about: the Auth user, `{uid}` in the document's path, or the
 * document's `owner`.
 * @param {object} payload - the trigger's payload.
 * @returns {string|null} null for an event about no account.
 */
function accountOf({ user, context, change, snapshot }) {
  const named = user?.uid || context?.params?.uid;

  if (named) {
    return named;
  }

  // A brand's own trigger hands over what it likes, and a deleted document is read as it stood
  const document = change?.after?.data?.() || change?.before?.data?.() || snapshot?.data?.();

  return typeof document?.owner === 'string' ? document.owner : null;
}

/**
 * Run one event handler.
 * @param {object} omega - the Omega instance.
 * @param {string} handlerName - a name under the consumer's events/, or an absolute path.
 * @param {object} payload - the trigger's payload: { user, context, change, snapshot }.
 * @returns {Promise<*>} the handler's result; rejects with its error.
 */
function run(omega, handlerName, payload) {
  return new Promise(async function(resolve, reject) {
    // Its first context names the account, so the one usage counter, which logs through it, does too
    const ctx = new Context(omega, {}, { uid: accountOf(payload) });

    // An absolute path is used as-is; a name resolves under the consumer's events/
    const handlerPath = handlerName.startsWith('/')
      ? handlerName
      : `${omega.cwd}/events/${handlerName}.js`;

    // The handler's argument (some keys are undefined depending on event type)
    const context = {
      ctx: ctx,
      omega: omega,
      user: payload.user,
      context: payload.context,
      change: payload.change,
      snapshot: payload.snapshot,
    };

    // Load handler
    let handler;
    try {
      handler = loadHandler(handlerPath);
    } catch (e) {
      // A handler that will not load is a server fault, so it goes through the
      // SAME door a 5xx route does: report() logs it AND captures it to Sentry.
      // The require failure rides as the `cause`, keeping its own stack
      // and code; Sentry's linked-errors integration follows the chain.
      return reject(ctx.report(new Error(`EventMiddleware: Failed to load handler @ ${handlerPath}`, { cause: e })));
    }

    // Execute with hooks support
    const hook = omega.handlers[ctx.meta.name];

    try {
      // Pre hook
      if (hook) {
        await hook(context, 'pre');
      }

      // Main execution
      const result = await handler(context);

      // Post hook
      if (hook) {
        await hook(context, 'post');
      }

      return resolve(result);
    } catch (e) {
      // Re-throw a deliberate block untouched, the CLIENT fault that never captures.
      // Only TWO shapes qualify: an HttpsError (it always sets httpErrorCode) and a
      // NUMERIC 4xx code. A string `.code` (ENOENT, messaging/invalid-token) is a
      // system error: it parses to NaN and is reported below.
      const code = parseInt(e.code);
      if (e.httpErrorCode || (code >= 400 && code <= 499)) {
        return reject(e);
      }

      // Anything else is a server fault: report() logs AND captures it. It decorates
      // the SAME object in place, so the trigger's rejection value is that error,
      // its `e.code` now 500.
      return reject(ctx.report(e));
    }
  });
}

module.exports = { run };
