/**
 * afterSettle(fn, done): run a body, sync or async, and its cleanup once it
 * has finished: the one shape `withEnv` and `withStreams` put state back by.
 */

/**
 * Run `fn`, then `done` after a returned promise settles, or a throw.
 * @param {function} fn - The body, sync or async
 * @param {function(): void} done - The cleanup
 * @returns {*} What `fn` returns; a promise when it returns one
 */
function afterSettle(fn, done) {
  let result;
  try {
    result = fn();
  } catch (error) {
    done();
    throw error;
  }
  if (result && typeof result.then === 'function') {
    return Promise.resolve(result).finally(done);
  }
  done();
  return result;
}

module.exports = { afterSettle };
