/**
 * Brand-backend calls made AS a managed user: password verification, plus the
 * signup and marketing-contact endpoints the account service drives.
 *
 * A custom token minted with the admin credentials is exchanged for an ID token
 * (which needs the web apiKey), then the backend is called as that user.
 * Signup and sync throw on failure, so the change that makes the call is a
 * refused one.
 */
const AUTH_API_BASE = 'https://identitytoolkit.googleapis.com/v1';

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
 * @returns {Object} { verifyPassword, signup, syncMarketingContact }
 */
function createBackendClient({ authAdmin, apiKey, apiBaseUrl }) {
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
     * @throws {Error} No answer; or, with `refused: true`, Google's words for a check it refused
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
      throw Object.assign(new Error(words), { refused: true });
    },

    /** Complete the signup flow for a freshly created user. */
    signup(uid) {
      return callBackend('POST', '/omega/user/signup', uid);
    },

    /** Push the user's contact data to all marketing providers. */
    syncMarketingContact(uid) {
      return callBackend('PUT', '/omega/marketing/contact', uid);
    },
  };
}

module.exports = { createBackendClient };
