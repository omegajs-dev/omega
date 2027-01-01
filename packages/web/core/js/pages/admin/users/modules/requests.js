/**
 * What the admin users page asks the backend to do to somebody's account. Each request goes out
 * once and throws the backend's refusal, for the page to tell the admin.
 */

import omega from '@omega.js/web/runtime';
import { DELETION_TIMEOUT_MS } from '__main_assets__/js/libs/auth/request-deletion.js';

/**
 * Change an account. The backend checks the change and logs who made it.
 * @param {string} uid
 * @param {object} fields - what changes, and nothing else: `disabled`, `plan`, `expires`, `roles`
 * @returns {Promise<{ user: object }>} the account as GET /admin/users answers it
 */
export function requestChange(uid, fields) {
  return omega.request(`/omega/admin/users`, {
    method: 'PUT',
    timeout: 30000,
    tries: 1,
    log: true,
    body: { uid, ...fields },
  });
}

/**
 * Cancel somebody's plan at its payment service.
 * @param {string} uid
 * @returns {Promise<{ ended: boolean }>} whether the plan is over now, else it runs to its last day
 */
export function requestCancel(uid) {
  return omega.request(`/omega/payments/cancel`, {
    method: 'POST',
    timeout: 30000,
    tries: 1,
    log: true,
    body: { uid, confirmed: true, skipGuards: true, reason: 'Cancelled by an admin' },
  });
}

/**
 * Delete somebody's account.
 * @param {string} uid
 * @returns {Promise<{ waiting: boolean|undefined }>} settles once the account is gone. With
 *   `waiting` it is the admin's own, which waits to be deleted as anybody's own does
 */
export function requestDelete(uid) {
  return omega.request(`/omega/user`, {
    method: 'DELETE',
    timeout: DELETION_TIMEOUT_MS,
    tries: 1,
    log: true,
    body: { uid },
  });
}
