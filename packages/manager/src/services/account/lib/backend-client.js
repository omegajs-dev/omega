/**
 * The calls the account service makes for its accounts: Google's password check, and the
 * brand backend's own routes, one with the admin key and one AS the user.
 *
 * As a user, a custom token minted with the admin credentials is exchanged for an ID token
 * (which needs the web apiKey). Both backend calls throw on failure, so the change that
 * makes the call is a refused one.
 */
const { finishWith } = require('../../../lib/run-gates.js');

const AUTH_API_BASE = 'https://identitytoolkit.googleapis.com/v1';

// The answers of a backend that is up to date and will not make THIS account: what it was
// asked for is wrong, or the address has an account
const REFUSED_ACCOUNT = [400, 409];

// Google's words for a wrong password: the first with its email privacy on, the second without
const WRONG_PASSWORD = ['INVALID_LOGIN_CREDENTIALS', 'INVALID_PASSWORD'];

/**
 * Create the backend client.
 *
 * @param {Object} deps
 * @param {Object} deps.authAdmin - Auth admin client (for custom tokens)
 * @param {string|null} deps.apiKey - Firebase web API key; with none the
 *   handler makes no call here
 * @param {string} deps.apiBaseUrl - e.g. 'https://api.mybrand.com'
 * @param {string} [deps.adminKey] - The backend's OMEGA_ADMIN_KEY
 * @returns {Object} { verifyPassword, createAccount, syncMarketingContact }
 */
function createBackendClient({ authAdmin, apiKey, apiBaseUrl, adminKey }) {
  /**
   * Exchange a custom token for an ID token.
   */
  async function getIdToken(uid) {
    const customToken = await authAdmin.createCustomToken(uid);

    const response = await fetch(
      `${AUTH_API_BASE}/accounts:signInWithCustomToken?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: customToken, returnSecureToken: true }),
        signal: AbortSignal.timeout(30000),
      },
    );

    if (!response.ok) {
      throw new Error(`Token exchange failed (${response.status})`);
    }

    const { idToken } = await response.json();
    return idToken;
  }

  async function callBackend(method, path, uid) {
    const idToken = await getIdToken(uid);

    const response = await fetch(`${apiBaseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${idToken}`,
      },
      body: JSON.stringify({ uid }),
      signal: AbortSignal.timeout(60000),
    });

    if (!response.ok) {
      throw new Error(`${method} ${path} failed (${response.status})`);
    }
  }

  return {
    /**
     * Whether the password signs in (non-mutating check). Only Google's own word makes it wrong.
     *
     * @returns {Promise<boolean>}
     * @throws {Error} No answer; or, with `unchecked: true`, Google's words for a check it refused
     */
    async verifyPassword(email, password) {
      const noAnswer = (why) => new Error(`Google gave no answer to the password check of ${email}: ${why}`);

      const response = await fetch(
        `${AUTH_API_BASE}/accounts:signInWithPassword?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, returnSecureToken: false }),
          signal: AbortSignal.timeout(30000),
        },
      ).catch((error) => {
        throw noAnswer(error.message);
      });

      if (response.ok) {
        return true;
      }
      if (response.status >= 500) {
        throw noAnswer(`HTTP ${response.status}`);
      }

      // A refusal on the way to Google (a proxy, a firewall) is a page, not Google's JSON
      const { error } = await response.json().catch(() => ({}));
      const words = error?.message || `HTTP ${response.status}`;
      if (WRONG_PASSWORD.includes(words.split(' ')[0])) {
        return false;
      }
      throw Object.assign(new Error(words), { unchecked: true });
    },

    /**
     * Make a person's account through the backend, which writes its whole record with it.
     *
     * @param {{ email: string, password: string }} account
     * @returns {Promise<{ uid: string }>}
     * @throws {Error} Its own words for an account it refuses; else that it has to be deployed
     *   first, with `notUp: true` when nothing says that a backend is live there at all
     */
    async createAccount({ email, password }) {
      if (!adminKey) {
        throw new Error('there is no OMEGA_ADMIN_KEY in the .env yet: `npx omega manage` makes it, and the backend is deployed with it');
      }

      const deployFirst = (why, notUp = true) => Object.assign(
        new Error(`the backend at ${apiBaseUrl} made no account (${why}): deploy it first, then ${finishWith('account')}`),
        { notUp },
      );

      const response = await fetch(`${apiBaseUrl}/omega/admin/users`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'omega-admin-key': adminKey,
        },
        body: JSON.stringify({ kind: 'person', email, password }),
        signal: AbortSignal.timeout(60000),
      }).catch((error) => {
        throw deployFirst(`no answer, ${error.message}`);
      });

      if (REFUSED_ACCOUNT.includes(response.status)) {
        throw new Error(await response.text());
      }
      if (!response.ok) {
        // A live backend alone turns the key down: the one it was deployed with is another
        throw deployFirst(`HTTP ${response.status}`, response.status !== 401);
      }

      const { uid } = await response.json();
      return { uid };
    },

    /** Push the user's contact data to all marketing providers. */
    syncMarketingContact(uid) {
      return callBackend('PUT', '/omega/marketing/contacts', uid);
    },
  };
}

module.exports = { createBackendClient };
