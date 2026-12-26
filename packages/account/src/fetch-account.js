/**
 * fetch-account: the account of the person signed in, read over the backend. For a target that
 * cannot follow the record in Firestore: desktop's main process and the extension's worker.
 */

// Whoever asks for the account waits for this read, so a backend that hangs must not hold them
const ACCOUNT_TIMEOUT = 10000;

/**
 * @param {Function} request - the target's own `omega.request()`, which carries its session
 * @param {object} [options]
 * @param {object} [options.logger] - the target's own, for a read that failed
 * @returns {Promise<{ document: object }|{ failed: true }>} a read as AccountHolder lands it,
 *   within ACCOUNT_TIMEOUT; never rejects
 */
async function fetchAccount(request, { logger = console } = {}) {
  let timer;

  // The request's own limit covers its answer, not the token it asks for first
  const late = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${ACCOUNT_TIMEOUT / 1000} seconds`)), ACCOUNT_TIMEOUT);
  });

  try {
    const answer = await Promise.race([request('/omega/user', { timeout: ACCOUNT_TIMEOUT }), late]);

    // A network's own sign-in page answers 200 too, and an empty account would read as Basic
    if (!answer?.user) {
      throw new Error('the answer holds no account');
    }

    return { document: answer.user };
  } catch (error) {
    // A refusal too: the token may be what failed, and Firebase itself ends a session that is over
    logger.error('The account could not be read:', error.message);
    return { failed: true };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { fetchAccount, ACCOUNT_TIMEOUT };
