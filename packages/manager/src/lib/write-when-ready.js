/**
 * A write a service refuses only for a while (DNS still spreading, a page a person must
 * accept first, a thing it has not let go of), for the `write` of a change (lib/change.js):
 * a run in a terminal tries it again until the service takes it or a person skips.
 */
const { pollWithSpinner } = require('@omega.js/devkit/flows');

const { canPrompt } = require('./run-gates.js');

/**
 * Run a write, and wait for the service while its refusal may pass.
 *
 * @param {Function} write - The call
 * @param {object} spec
 * @param {object} [spec.options] - The run options: a dry run or a run with no terminal never waits
 * @param {Function} spec.waits - (error) => whether this refusal may pass
 * @param {string} spec.message - What the wait is for, shown meanwhile
 * @param {Function} [spec.beforeWait] - Run once before the wait, to open the page a person needs
 * @returns {Promise<*>} What `write` gave
 * @throws {Error} The last refusal
 */
async function writeWhenReady(write, { options, waits, message, beforeWait }) {
  let refusal;
  const attempt = async () => {
    try {
      return { done: true, result: await write() };
    } catch (error) {
      refusal = error;
      if (waits(error)) return { done: false };
      throw error;
    }
  };

  const first = await attempt();
  if (first.done) return first.result;
  if (!canPrompt(options)) throw refusal;

  await beforeWait?.();
  const waited = await pollWithSpinner({
    check: attempt,
    intervalMs: 5000,
    message,
    indent: '      ',
    env: options?.env,
  });

  if (waited.success) return waited.result;
  throw refusal;
}

module.exports = { writeWhenReady };
