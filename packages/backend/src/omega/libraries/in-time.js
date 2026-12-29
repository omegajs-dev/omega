/**
 * The time limit of a piece of work whose answer is needed: a background job, a streamed reply.
 */
const { settlesWithin } = require('@omega.js/devkit/settles-within');

/**
 * Wait for a piece of work, up to a limit.
 * @param {Promise<*>} work - What is waited for
 * @param {object} options
 * @param {number} options.limit - How long it may take, in milliseconds
 * @param {string} options.late - What the error says when it took longer
 * @param {function(): void} [options.stop] - Ends the work then, where it can be ended. It must not throw
 * @returns {Promise<*>} Its answer
 * @throws {Error} Its own error, or the one of the limit. What it does after that reaches nobody
 */
async function inTime(work, { limit, late, stop }) {
  if (await settlesWithin(work, limit)) {
    return work;
  }

  stop?.();
  throw new Error(late);
}

module.exports = { inTime };
