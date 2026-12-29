/**
 * MCP OAuth endpoints (admin key auto-approve OR user sign-in via consumer website)
 *
 * The OAuth 2.1 half of the MCP HTTP surface, routed here by handler.js:
 * - Authorize: admin key auto-approve, else the consumer website's sign-in, else a key form
 * - Token: exchanges the auth code (the admin key, or a Firebase ID token) for an access token
 * - Register: dynamic client registration (RFC 7591)
 */
const { v4: uuidv4 } = require('uuid');
const { instanceEnv } = require('../omega/libraries/env.js');
const { readIdToken } = require('../omega/libraries/auth-user.js');
const { mergeExisting } = require('../omega/libraries/existing-doc.js');
const { lookUp } = require('../omega/libraries/look-up.js');
const { disabledAccountError } = require('../omega/libraries/user-doc.js');
const { isAdminKey, sendJson } = require('./utils.js');

/**
 * OAuth Authorize
 *
 * Three paths:
 * 1. client_id matches admin key → auto-redirect (no form, no sign-in)
 * 2. No matching key → redirect to consumer's website for user sign-in
 * 3. Fallback → show manual key entry form
 *
 * The admin key is read from `options.env`, by default the instance's own env.
 */
function handleAuthorize(req, res, options, baseUrl) {
  const query = req.query || {};
  const { redirect_uri, state, client_id } = query;
  const { omega, env = instanceEnv(omega) } = options;

  // Auto-approve if client_id matches the admin key
  if (isAdminKey(client_id, { env }) && redirect_uri) {
    return redirectWithCode(res, redirect_uri, client_id, state);
  }

  // Try to redirect to consumer's website for user sign-in
  const consumerAuthUrl = resolveConsumerAuthUrl(omega);

  if (consumerAuthUrl && redirect_uri) {
    const authUrl = new URL(consumerAuthUrl);
    authUrl.searchParams.set('redirect_uri', redirect_uri);
    if (state) {
      authUrl.searchParams.set('state', state);
    }
    authUrl.searchParams.set('mcp', 'true');
    res.writeHead(302, { Location: authUrl.toString() });
    res.end();
    return;
  }

  // Fallback: show manual key entry form
  if (req.method === 'GET') {
    const html = `<!DOCTYPE html>
<html>
<head>
  <title>OMEGA Backend: Authorize MCP</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, system-ui, sans-serif; background: #111; color: #eee; display: flex; align-items: center; justify-content: center; min-height: 100vh; }
    .card { background: #1a1a1a; border: 1px solid #333; border-radius: 12px; padding: 32px; max-width: 420px; width: 100%; }
    h1 { font-size: 20px; margin-bottom: 8px; }
    p { font-size: 14px; color: #999; margin-bottom: 24px; }
    label { font-size: 13px; color: #aaa; display: block; margin-bottom: 6px; }
    input[type="password"] { width: 100%; padding: 10px 12px; background: #222; border: 1px solid #444; border-radius: 6px; color: #eee; font-size: 14px; }
    input[type="password"]:focus { outline: none; border-color: #7c6df0; }
    button { margin-top: 20px; width: 100%; padding: 10px; background: #7c6df0; color: #fff; border: none; border-radius: 6px; font-size: 14px; cursor: pointer; }
    button:hover { background: #6b5de0; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Authorize MCP Connection</h1>
    <p>Enter your OMEGA Backend key to allow Claude to connect.</p>
    <form method="POST">
      <input type="hidden" name="redirect_uri" value="${escapeHtml(redirect_uri || '')}">
      <input type="hidden" name="state" value="${escapeHtml(state || '')}">
      <label for="key">OMEGA Backend Key</label>
      <input type="password" id="key" name="key" placeholder="Enter your key" autocomplete="off" required autofocus>
      <button type="submit">Allow</button>
    </form>
  </div>
</body>
</html>`;

    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(html);
    return;
  }

  // POST: validate key and redirect back with code
  if (req.method === 'POST') {
    const body = req.body || {};
    const key = body.key || '';
    const redirectUri = body.redirect_uri || '';
    const postState = body.state || '';

    if (!isAdminKey(key, { env })) {
      res.writeHead(403, { 'Content-Type': 'text/html' });
      res.end('<html><body style="background:#111;color:#e55;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh"><h2>Invalid key. Go back and try again.</h2></body></html>');
      return;
    }

    if (!redirectUri) {
      return sendJson(res, 400, { error: 'Missing redirect_uri' });
    }

    return redirectWithCode(res, redirectUri, key, postState);
  }

  sendJson(res, 405, { error: 'Method not allowed' });
}

/**
 * OAuth Token: exchanges an auth code for an access token.
 *
 * Two paths:
 * 1. Code is the admin key → return it as access_token (existing behavior)
 * 2. Code is a Firebase ID token → verify, look up user, return api.privateKey
 *
 * A bad code is a 401, and so is one of an account that is turned off. A code that could not
 * be looked up is a 503, never a bad one.
 */
async function handleToken(req, res, options) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  const body = req.body || {};
  const code = body.code || body.client_secret || body.client_id || '';
  const { omega, env = instanceEnv(omega) } = options;

  // Path 1: admin key
  if (isAdminKey(code, { env })) {
    return sendJson(res, 200, {
      access_token: code,
      token_type: 'Bearer',
      scope: 'tools',
    });
  }

  // Path 2: Firebase ID token → exchange for user's API key
  if (code) {
    if (!omega.firebase.admin) {
      return sendJson(res, 500, {
        error: 'server_error',
        error_description: 'Firebase Admin not available.',
      });
    }

    let exchanged;

    try {
      exchanged = await lookUp(() => exchangeSignIn(omega, code));
    } catch (error) {
      // The answer is OAuth's own form, so the router's catch never reports this one
      omega.logger.report(error);

      return sendJson(res, error.code, {
        error: 'server_error',
        error_description: error.message,
      });
    }

    if (exchanged.refused) {
      return sendJson(res, 401, {
        error: 'invalid_grant',
        error_description: exchanged.refused,
      });
    }

    return sendJson(res, 200, {
      access_token: exchanged.apiKey,
      token_type: 'Bearer',
      scope: 'tools',
    });
  }

  sendJson(res, 401, {
    error: 'invalid_grant',
    error_description: 'Missing authorization code.',
  });
}

/**
 * The API key of the account a sign-in token belongs to, made when it has none yet.
 * @param {object} omega - the @omega.js/backend instance
 * @param {string} token - the Firebase ID token
 * @returns {Promise<{ apiKey?: string, refused?: string }>} The key, or why there is none
 */
async function exchangeSignIn(omega, token) {
  const { admin } = omega.firebase;
  const claims = await readIdToken({ ctx: omega.logger, admin, token });

  if (!claims) {
    return { refused: 'The sign-in is not valid or has expired. Sign in again.' };
  }

  const ref = admin.firestore().doc(`users/${claims.uid}`);
  const userDoc = await ref.get();

  const gone = { refused: 'User not found.' };

  if (!userDoc.exists) {
    return gone;
  }

  // The sign-in token of an account that is turned off is good until it runs out
  const disabled = disabledAccountError(userDoc.data());

  if (disabled) {
    return { refused: disabled.message };
  }

  let apiKey = userDoc.data().api?.privateKey;

  // Generate an API key if the user doesn't have one
  if (!apiKey) {
    apiKey = `pk_${uuidv4().replace(/-/g, '')}`;

    // Deleted since it was read: a key that is stored nowhere opens nothing
    if (!await mergeExisting(ref, { api: { privateKey: apiKey } })) {
      return gone;
    }
  }

  return { apiKey };
}

/**
 * OAuth Dynamic Client Registration (RFC 7591)
 * MCP clients register themselves before starting the auth flow.
 * We accept any client and return a generated client_id.
 */
function handleRegister(req, res) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  const body = req.body || {};
  const clientId = `mcp_${uuidv4().replace(/-/g, '')}`;

  sendJson(res, 201, {
    client_id: clientId,
    client_name: body.client_name || 'MCP Client',
    redirect_uris: body.redirect_uris || [],
    grant_types: ['authorization_code'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  });
}

// --- Helpers ---

function resolveConsumerAuthUrl(omega) {
  // Check config/omega.json5 for explicit mcp.authUrl
  const mcpConfig = omega.config?.mcp || {};

  if (mcpConfig.authUrl) {
    return mcpConfig.authUrl;
  }

  // Use getWebsiteUrl(): auto-resolves to localhost in dev/testing, production otherwise
  const websiteUrl = omega.getWebsiteUrl ? omega.getWebsiteUrl() : null;

  if (websiteUrl) {
    return `${websiteUrl.replace(/\/+$/, '')}/token`;
  }

  return null;
}

function redirectWithCode(res, redirectUri, code, state) {
  const url = new URL(redirectUri);
  url.searchParams.set('code', code);
  if (state) {
    url.searchParams.set('state', state);
  }
  res.writeHead(302, { Location: url.toString() });
  res.end();
}

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

module.exports = { handleAuthorize, handleToken, handleRegister };
