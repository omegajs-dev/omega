/**
 * The Namecheap IP-whitelist walkthrough.
 *
 * Namecheap refuses every API call from an IP that is not on its whitelist, so a
 * new machine, or the same one on a new network, fails the domain service on
 * every run. A terminal run opens the page, names the IP to add and RE-CHECKS
 * the refused call; any other prints both and hands the warn back.
 */
const chalk = require('chalk').default;
const { openBrowserAndPoll } = require('@omega.js/devkit/flows');
const { canPrompt, finishWith } = require('../../../lib/run-gates.js');
const { API_ACCESS_URL, isWhitelistError } = require('./namecheap-api.js');

/**
 * Walk the user through whitelisting the caller IP, retrying the refused call
 * until it passes or the user steps aside.
 *
 * @param {Error} error - The rejection (carries `clientIp` from the client).
 * @param {Function} retry - Async () => the refused call, run again.
 * @param {object} [options] - Run options (a dry run or no TTY never prompts).
 * @returns {Promise<{ success: boolean, result?: any, error?: string }>} -
 *   `result` is the retried call's value once Namecheap accepts it; `error` is
 *   the recheck's OWN failure when it got past the whitelist and failed anyway.
 */
async function walkWhitelist(error, retry, options = {}) {
  const { clientIp } = error;

  console.log(`      ${chalk.yellow('⚠')} Namecheap refused this machine's IP ${chalk.cyan(clientIp)}: it is not on the API whitelist`);

  if (!canPrompt(options)) {
    console.log(`      ${chalk.dim(`→ Add it under "Whitelisted IPs" at ${API_ACCESS_URL}, then ${finishWith('domain')}`)}`);
    return { success: false };
  }

  const result = await openBrowserAndPoll({
    url: API_ACCESS_URL,
    label: 'the Namecheap API access page',
    promptMessage: `Add ${clientIp} under "Whitelisted IPs" (the same page enables API access and resets the key).`,
    waitMessage: 'Rechecking the Namecheap API',
    check: async () => {
      try {
        return { done: true, result: await retry() };
      } catch (retryError) {
        // Still refused — keep waiting. Any other failure is the walk's answer.
        return isWhitelistError(retryError) ? { done: false } : { done: true, error: retryError.message };
      }
    },
    intervalMs: 10000,
    indent: '      ',
    env: options.env,
  });

  if (result.success) {
    console.log(`      ${chalk.green('✓')} Namecheap accepted the call: the IP is whitelisted`);
    return { success: true, result: result.result };
  }

  // The recheck got PAST the whitelist and failed for its own reason — say so,
  // and hand it back: it is the truer answer, not the stale rejection.
  // The whitelist closer would be false here, so it only prints when the walk
  // really ended on the rejection.
  if (result.error) {
    console.log(`      ${chalk.yellow('⚠')} The recheck failed${chalk.dim(`: ${result.error}`)}`);
    return { success: false, error: result.error };
  }

  console.log(`      ${chalk.dim(`⊘ Still refused: once the IP is whitelisted, ${finishWith('domain')}`)}`);
  return { success: false };
}

module.exports = { walkWhitelist };
