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
  try {
    await t.waitFor(look, options);
    return true;
  } catch (error) {
    if (!waitTimedOut(error)) throw error;
    return false;
  }
}

module.exports = { happensWithin };
