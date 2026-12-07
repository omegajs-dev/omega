/**
 * Run a case with the CI flags lifted, so a verb that declines its log tee on
 * a runner (docs/shared/logging.md § CI) writes its log on every machine, and
 * a case reading that log proves the tee instead of skipping where it gates.
 */

const { CI_FLAGS } = require('../ci.js');
const { withEnv } = require('./with-env.js');

/**
 * Delete the CI flags from `process.env`, run `fn`, then put each flag back as
 * it was (an absent flag stays absent), after a returned promise settles.
 *
 * @param {function} fn - The case body, sync or async
 * @returns {*} What `fn` returns; a promise when it returns one
 */
function withoutCI(fn) {
  return withEnv(Object.fromEntries(CI_FLAGS.map((name) => [name, undefined])), fn);
}

module.exports = { withoutCI };
