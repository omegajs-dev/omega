/**
 * steps(): the wrapper for a file whose cases are steps of one flow. Each case
 * it wraps runs as written until one of them fails (an `after` it registered
 * included) or skips itself at run time; every later wrapped case then skips
 * itself. A case skipped by its `skip` option never runs, so it stops nothing.
 *
 *   const step = steps();
 *   test('signs in', step(async (t) => { ... }));
 *   test('reads the account', step(async (t) => { ... }));
 */

const FAILED = 'an earlier step failed';

// The reason a run-time skip with none gives the steps after it.
const SKIPPED = 'skipped at runtime';

/**
 * A fresh flow: the wrapper its steps share.
 * @returns {(fn: Function) => Function} Wraps one case body as a step of this flow.
 */
function steps() {
  let stopped = null;

  return (fn) => async function step(t) {
    if (stopped) return t.skip(stopped);

    // A step Node ends on its timeout never settles here, so the abort that ends it stops the flow.
    let settled = false;
    t.signal.addEventListener('abort', () => {
      if (!settled && !stopped) stopped = FAILED;
    }, { once: true });

    // A step that skips itself stops the flow with its own reason.
    const skip = t.skip;
    t.skip = (reason) => {
      if (!stopped) stopped = reason || SKIPPED;
      return skip.call(t, reason);
    };

    // A function the step registers with `t.after` that fails fails the step, so it stops the flow too.
    const after = t.after;
    t.after = (fn, options) => after.call(t, async (...args) => {
      try {
        return await fn(...args);
      } catch (error) {
        stopped = FAILED;
        throw error;
      }
    }, options);

    try {
      return await fn(t);
    } catch (error) {
      stopped = FAILED;
      throw error;
    } finally {
      settled = true;
    }
  };
}

module.exports = { steps, FAILED };
