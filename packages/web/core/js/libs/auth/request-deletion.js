// The one request that deletes the account of the person signed in: for the form behind which
// somebody asks for it, and for an account that a sign-in with Google made by accident. The
// backend alone says whether an account may end.

// Libraries
import omega from '@omega.js/web/runtime';
import { createLogger } from '__main_assets__/js/libs/logger.js';

const logger = createLogger('auth:request-deletion');

// How long a page waits for a deletion, an admin's of somebody else too. The farewell mail goes out
// before the answer, and its service gets a minute: a second try would find the account gone
export const DELETION_TIMEOUT_MS = 90000;

/**
 * Have the backend delete a person's account.
 * @param {string} uid - whose; with somebody else signed in by now nothing is sent
 * @param {object} [options]
 * @param {string} [options.reason] - why, in the person's own words
 * @param {boolean} [options.isFinished] - whether their sign-up is finished, so that the account waits
 * @returns {Promise<{ waiting: boolean|undefined }>} the backend's answer. With `waiting` the account
 *   is there and waits to be deleted, else it is gone. It rejects with the backend's refusal, or
 *   with why nothing was sent
 */
export async function requestDeletion(uid, { reason, isFinished = false } = {}) {
  const response = await omega.request('/omega/user', {
    method: 'DELETE',
    uid,
    timeout: DELETION_TIMEOUT_MS,
    // "Keep my account" can land before a first try has its answer, and a second one would begin the
    // wait again. The page hears from the record that the account waits, whatever becomes of the answer
    tries: isFinished ? 1 : 2,
    body: {
      reason: reason || '',
      confirmed: true,
    },
  });

  logger.log('The backend answered:', response);

  if (!response.success) {
    throw new Error(response.message || 'Failed to delete account');
  }

  return response;
}
