/**
 * A write a service refuses only for a while (DNS still spreading, a page a person must
 * accept first, an account Google is still making), for the `write` of a change
 * (lib/change.js): it is tried again until the service takes it, a person skips, or its
 * limit is reached. The limits of the manager's waits are kept here too.
 */
const { pollWithSpinner } = require('@omega.js/devkit/flows');

const { canPrompt, canWait } = require('./run-gates.js');

// How long Google may take over an account, a role or an API of its own: it says a new
// role takes "typically 2 minutes, potentially 7 minutes or longer"
const GOOGLE_LIMIT_MS = 10 * 60 * 1000;

// How long a DNS record may take to spread
const DNS_LIMIT_MS = 30 * 60 * 1000;

/**
 * Run a write, and wait for the service while its refusal may pass.
 *
 * @param {Function} write - The call
 * @param {object} spec - `options`, the run's, as canPrompt and canWait read them, and:
 * @param {Function} spec.waits - (error) => whether this refusal may pass
 * @param {string} spec.message - What the wait is for, shown meanwhile
 * @param {Function} [spec.beforeWait] - Run once before the wait, to open the page a person needs
 * @param {number} [spec.limitMs] - How long the service may take; with none the wait is for a person, in a terminal alone
 * @returns {Promise<*>} What `write` gave
 * @throws {Error} The last refusal
 */
async function writeWhenReady(write, { options, waits, message, beforeWait, limitMs }) {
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
  if (!(limitMs ? canWait(options) : canPrompt(options))) throw refusal;

  await beforeWait?.();
  const waited = await pollWithSpinner({
    check: attempt,
    intervalMs: 5000,
    limitMs,
    message,
    indent: '      ',
    env: options?.env,
  });

  if (waited.success) return waited.result;
  throw refusal;
}

module.exports = { writeWhenReady, GOOGLE_LIMIT_MS, DNS_LIMIT_MS };
