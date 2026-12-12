/**
 * happensWithin(t, look, options): whether something happens in a window, for
 * a case where "it never did" is an answer. A wait that must pass is `t.waitFor`.
 */

const { waitTimedOut } = require('workkit-core/test');

/**
 * Run `look` through the case's `t.waitFor` until it passes or the window ends.
 * @param {object} t - The case's context
 * @param {function(): (void|Promise<void>)} look - Throws a failed check until the thing has happened
 * @param {object} [options] - `t.waitFor`'s own `timeout` and `interval`
 * @returns {Promise<boolean>} True once a look passed, false when none did in the window
 * @throws {Error} When the last look threw anything but a failed check, or none finished in the window
 */
async function happensWithin(t, look, options) {
  // Node's waitFor answers a look that throws with a timer for the next one, the
  // look in flight at its timeout included: polling that never stops. Once the
  // window is over a throw ends here, so no timer holds the file's process open.
  let over = false;
  const lookInWindow = async () => {
    try {
      await look();
    } catch (error) {
      if (!over) throw error;
    }
  };

  try {
    await t.waitFor(lookInWindow, options);
    return true;
  } catch (error) {
    if (!waitTimedOut(error)) throw error;
    return false;
  } finally {
    over = true;
  }
}

module.exports = { happensWithin };
