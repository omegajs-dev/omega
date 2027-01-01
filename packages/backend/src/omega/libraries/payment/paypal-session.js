/**
 * PayPal's auth session, one per env object: the access token, when it expires, and the
 * base URL the first auth resolved (live or sandbox). The PayPal library's init() keeps
 * it and its request() reads it.
 */
const fetchService = require('./fetch-service.js');

// PayPal API base URLs
const LIVE_URL = 'https://api-m.paypal.com';
const SANDBOX_URL = 'https://api-m.sandbox.paypal.com';

// The session of each env object: its access token, expiry, and resolved base URL
const sessions = new WeakMap();

/**
 * The session kept for an env object, empty before its first auth
 * @param {object} env - The env object the client secret is read from
 * @returns {{ token: string|null, expiresAt: number, baseUrl: string|null }}
 */
function sessionOf(env) {
  if (!sessions.has(env)) {
    sessions.set(env, { token: null, expiresAt: 0, baseUrl: null });
  }

  return sessions.get(env);
}

/**
 * Keep an auth's token on its session until it expires
 * @param {object} session - The session, from sessionOf()
 * @param {object} result - PayPal's token answer
 * @returns {string} The access token
 */
function keepToken(session, result) {
  session.token = result.access_token;
  session.expiresAt = Date.now() + (result.expires_in * 1000);

  return session.token;
}

/**
 * Try to authenticate against a specific PayPal endpoint
 * @param {string} auth - Base64-encoded client_id:secret
 * @param {string} baseUrl - PayPal API base URL
 * @returns {Promise<object|null>} Token data or null if auth failed
 */
async function tryAuth(auth, baseUrl) {
  try {
    const response = await fetchService(`${baseUrl}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });

    if (!response.ok) {
      return null;
    }

    return await response.json();
  } catch (e) {
    return null;
  }
}

module.exports = { LIVE_URL, SANDBOX_URL, sessionOf, keepToken, tryAuth };
