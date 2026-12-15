/**
 * Brand-backend calls made AS a managed user: password verification, plus the
 * signup and marketing-contact endpoints the account service drives.
 *
 * A custom token minted with the admin credentials is exchanged for an ID token
 * (which needs the web apiKey), then the backend is called as that user.
 * Signup and sync throw on failure, and the handler downgrades that to a
 * warning: a fresh brand's backend may simply not be deployed yet.
 */
const AUTH_API_BASE = 'https://identitytoolkit.googleapis.com/v1';

/**
 * Create the backend client.
 *
 * @param {Object} deps
 * @param {Object} deps.authAdmin - Auth admin client (for custom tokens)
 * @param {string|null} deps.apiKey - Firebase web API key (null → verify
 *   always false, signup/sync throw)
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
     * True when the password signs in successfully (non-mutating check).
     */
    async verifyPassword(email, password) {
      if (!apiKey) {
        return false;
      }

      try {
        const response = await fetch(
          `${AUTH_API_BASE}/accounts:signInWithPassword?key=${apiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password, returnSecureToken: false }),
            signal: AbortSignal.timeout(30000),
          },
        );

        return response.ok;
      } catch {
        return false;
      }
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
