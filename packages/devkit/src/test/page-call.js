/**
 * Every awaited call into a page or a worker keeps its promise held there until
 * the value has arrived. Chrome's debugger holds the promise it awaits only
 * weakly, so a collection after it settles loses the answer (`Promise was
 * collected`). `callPage` is the form for a puppeteer page, holding the promise
 * in the page; `evaluateHeld` the form for a raw `Runtime.evaluate`, holding it
 * by a debugger handle. Node's own requires only, so a framework vendors it alone.
 */
const crypto = require('crypto');

// The page global where each call's promise is held, keyed by call.
const PAGE_HOLD = '__omegaCallPageHold';

/**
 * The page function callPage evaluates: `fn` spliced in as a literal (an
 * extension page refuses every runtime compile), outside the scope that runs it,
 * so it sees none of these names; its promise is kept under `key` in the Map at
 * `globalThis[hold]`.
 *
 * @param {Function} fn - The caller's page function
 * @returns {Function} `(hold, key, ...args)`, answering the held promise itself
 */
function holdingCall(fn) {
  return new Function(`return (...__omegaCall) => ((run, [hold, key, ...args]) => {
  const held = globalThis[hold] || (globalThis[hold] = new Map());
  const promise = Promise.resolve(run(...args));
  held.set(key, promise);
  return promise;
})((${fn}), __omegaCall);`)();
}

// A navigation since the call took the whole hold with the old document.
const releaseCall = (hold, key) => { globalThis[hold]?.delete(key); };

/**
 * Run `fn` in the page with `args`, as `page.evaluate(fn, ...args)` does, and
 * answer its value, the page holding its promise until the value has arrived.
 *
 * @param {object} page - A puppeteer page (or frame)
 * @param {Function} fn - The page function; its promise, or plain value, is the answer
 * @param {...*} args - Serializable arguments, as `page.evaluate` takes them
 * @returns {Promise<*>} The value; a rejection in the page rejects with the page's error
 */
async function callPage(page, fn, ...args) {
  const key = crypto.randomUUID();
  try {
    return await page.evaluate(holdingCall(fn), PAGE_HOLD, key, ...args);
  } finally {
    // The answer, or the page's own error, is the caller's: a release that fails
    // since the page went away changes neither.
    await page.evaluate(releaseCall, PAGE_HOLD, key).catch(() => {});
  }
}

/**
 * Answer `call`'s reply, then release the handle `objectId`, whether the call
 * answered or failed.
 *
 * @param {Function} send - `send(method, params)`, the debugger's reply
 * @param {string} objectId - The handle to release
 * @param {Function} call - Sends the command the handle is held for
 * @returns {Promise<object>} The command's reply
 */
async function releasedAfter(send, objectId, call) {
  try {
    return await call();
  } finally {
    // The reply, or the first error, is the caller's: a failed release changes neither.
    await send('Runtime.releaseObject', { objectId }).catch(() => {});
  }
}

/**
 * Send `Runtime.evaluate` with `params` and answer what an awaited evaluate
 * answers (`result`, or `exceptionDetails` for a throw or a rejection), the
 * promise held by its debugger handle until the value has arrived. A thenable
 * is followed as the plain call follows it. The text goes to the debugger
 * untouched: one expression, or statements whose last value is the answer. An
 * `awaitPromise` in `params` is ignored.
 *
 * @param {Function} send - `send(method, params)`, answering the debugger's reply for one command
 * @param {object} params - The caller's `Runtime.evaluate` params (`expression`, `returnByValue`, ...)
 * @returns {Promise<object>} The reply: `{ result }` or `{ result, exceptionDetails }`
 */
async function evaluateHeld(send, params) {
  const reply = await send('Runtime.evaluate', { ...params, awaitPromise: false, returnByValue: false });
  const { result, exceptionDetails } = reply;
  if (exceptionDetails || !result.objectId) return reply;

  const { objectId } = result;
  const awaited = (promiseObjectId) => send('Runtime.awaitPromise', { promiseObjectId, returnByValue: params.returnByValue });
  if (result.subtype === 'promise') return releasedAfter(send, objectId, () => awaited(objectId));
  // The page's own async function turns any other object into a promise: it
  // follows a thenable as the plain call does, and resolves at once to the rest.
  return releasedAfter(send, objectId, async () => {
    const wrapped = await send('Runtime.callFunctionOn', { objectId, functionDeclaration: 'async function () { return this; }' });
    return releasedAfter(send, wrapped.result.objectId, () => awaited(wrapped.result.objectId));
  });
}

module.exports = { callPage, evaluateHeld };
