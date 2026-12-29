/**
 * Context authentication: resolves the calling user from the request into
 * `ctx.user`, a `User` from @omega.js/account.
 *
 * Lanes, in order: Bearer ID token (JWT), __session cookie, explicit
 * authenticationToken/apiKey (options or payload). The omega-admin-key header
 * is a SEPARATE lane, so one request can be admin-authenticated AND target a
 * user. Credentials are logged presence + last-4 only. The default call settles
 * ONCE per request, and a later `ctx.usage` resolve reads that same answer.
 * A credential that is not good is a visitor; one that could not be looked up is a 503;
 * one of an account that is turned off is a 401, unless the admin key is beside it.
 */

const { jwtDecode } = require('jwt-decode');
const safeCompare = require('../helpers/safe-compare.js');
const redactSecret = require('../helpers/redact-secret.js');
const { projectUserForLog } = require('../helpers/log-redaction.js');
const { User } = require('../helpers/account.js');
const { ensureUserDoc, isUserDoc, disabledAccountError } = require('../libraries/user-doc.js');
const { readIdToken } = require('../libraries/auth-user.js');
const { lookUp } = require('../libraries/look-up.js');

const methods = {
  authenticate(options) {
    const self = this;

    // An explicit call (an in-process adminKey, resolve: false) always runs
    if (options) {
      return resolveCaller(self, options);
    }

    self._services.authentication = self._services.authentication || resolveCaller(self, {});

    return self._services.authentication;
  },
};

/**
 * Resolve the caller from the request's credentials.
 * @param {object} self - the Context.
 * @param {object} options - { resolve, debug, adminKey, authenticationToken, apiKey }
 * @returns {Promise<User|object>} ctx.user when resolving, else the raw caller.
 * @throws {Error} 503 when a token or a key could not be looked up, 401 when its account is turned off.
 */
async function resolveCaller(self, options) {
  // Shortcuts
  const admin = self.omega.firebase.admin;
  const req = self.req;
  const data = self.request ? self.request.data : {};

  // The caller as the lanes below build it: the document, the authenticated
  // verdict beside it (never on it: User derives `authenticated` and refuses a
  // key that shadows it), and the sign-in's identity
  let user = self.user.toJSON();
  let authenticated = self.user.authenticated;
  let identity = null;

  // Get stored admin key
  const OMEGA_ADMIN_KEY = self.omega.env.get('OMEGA_ADMIN_KEY') || '';

  // Build the ID token from the request
  let idToken;
  let foundIn;
  let adminKey;

  // Set options
  options.resolve = typeof options.resolve === 'undefined' ? true : options.resolve;
  options.debug = typeof options.debug === 'undefined' ? false : options.debug;

  function _resolve(user) {
    // Resolve the properties
    user = user || {};

    const refusal = disabledAccountError(user);

    // Validate OMEGA_ADMIN_KEY (constant-time — a plain === leaks match length via timing)
    if (safeCompare(adminKey, OMEGA_ADMIN_KEY)) {
      // Update roles
      user.roles = user.roles || {};
      user.roles.admin = true;

      // Set authenticated
      authenticated = true;
    } else if (refusal) {
      // Only the admin key acts on an account that is turned off, to mend it or to delete it.
      // The lines from here on name the account
      self._uid = refusal.uid;
      throw refusal;
    }

    // Resolve the user
    if (options.resolve) {
      const resolved = new User(user, identity);

      // The verdict the lanes reached wins over the getter's uid rule: the
      // admin key authenticates a request that carries no account at all
      if (resolved.authenticated !== authenticated) {
        Object.defineProperty(resolved, 'authenticated', { value: authenticated, writable: true });
      }

      self._services.user = resolved;

      return resolved;
    } else {
      return user;
    }
  }

  // Get shortcuts
  const authHeader = req?.headers?.authorization || '';

  // Extract the admin key — a separate lane from the ID token so one request
  // can be admin-authenticated AND target a user at the same time.
  // Wire: the `omega-admin-key` request header ONLY (query/body keys leak into
  // access logs and payload schemas). In-process callers pass options.adminKey.
  if (options.adminKey || req?.headers?.['omega-admin-key']) {
    adminKey = options.adminKey || req.headers['omega-admin-key'];

    // Log the token (redacted — these lines land in Cloud Logging)
    self.log('Found "omega-admin-key" header', redactSecret(adminKey));
  }

  // Extract the token / API key
  // This is the main token that authenticates the user (it can be a JWT or a user's API key)
  if (authHeader.startsWith('Bearer ')) {
    // Read the ID Token from the Authorization header.
    idToken = authHeader.split('Bearer ')[1];
    foundIn = '"Authorization" header';
  } else if (req?.cookies?.__session) {
    // Read the ID Token from cookie.
    idToken = req.cookies.__session;
    foundIn = '"__session" cookie';
  } else {
    // Read token OR API Key from options or data
    idToken = options.authenticationToken || data.authenticationToken
    || options.apiKey || data.apiKey;
    foundIn = '"authenticationToken" parameter';
  }

  // No token found, or one that is no text: a body can hold any value, and only text is a key
  if (!idToken || typeof idToken !== 'string') {
    return _resolve(user);
  }

  // Log the token (redacted: these lines land in Cloud Logging)
  self.log(`Found ${foundIn}`, redactSecret(idToken));

  // Check if the token is a JWT
  if (isJWT(idToken)) {
    // Check with firebase
    const claims = await lookUp(() => readIdToken({ ctx: self, admin, token: idToken }));

    // A token that is not good is a visitor
    if (!claims) {
      return _resolve(user);
    }

    // Log the token
    if (options.debug) {
      self.log('JWT token decoded', claims.user_id);
      self.debug('JWT token decoded, its address:', claims.email);
    }

    // Get the user
    const userDoc = await lookUp(() => readUserDoc(self, claims.user_id));

    // Set the user. No record is an anonymous visitor, or an account that is gone
    if (userDoc) {
      user = Object.assign({}, user, userDoc);
      authenticated = true;
      user.auth.uid = claims.user_id;
      user.auth.email = claims.email;

      // The profile rides the token's claims (the API key lane has none)
      identity = {
        uid: claims.user_id,
        email: claims.email,
        displayName: claims.name,
        photoURL: claims.picture,
        emailVerified: claims.email_verified,
      };
    }

    // Log the user
    if (options.debug) {
      self.log('Found user doc', projectUserForLog(user));
      self.debug('Found user doc', user);
    }

    // Return the user
    return _resolve(user);
  }

  // Query by API key
  const found = await lookUp(() => admin.firestore().collection('users')
    .where('api.privateKey', '==', idToken)
    .get());

  found.forEach((doc) => {
    user = Object.assign({}, user, doc.data());
    authenticated = true;
  });

  // Return the user
  return _resolve(user);
}

/**
 * The record of a signed-in account. The first request of one whose created event is late,
 * or never came, makes it: a token this project signed proves the account is real, and the
 * record is made behind an auth user that still exists, so no other uid can mint one.
 * @param {object} self - the Context.
 * @param {string} uid - the account.
 * @returns {Promise<object|null>} the document, null for an account that gets none.
 */
async function readUserDoc(self, uid) {
  const { admin } = self.omega.firebase;
  const stored = (await admin.firestore().doc(`users/${uid}`).get()).data();

  if (isUserDoc(stored)) {
    return stored;
  }

  const { doc } = await ensureUserDoc({ ctx: self, admin, uid, tag: 'auth:first-request' });

  return doc;
}

const isJWT = (token) => {
  try {
    // Decode the token and request the header
    const decoded = jwtDecode(token, { header: true });

    // Check for expected JWT keys in the header
    return decoded?.alg && decoded?.typ === 'JWT';
  } catch (err) {
    // If parsing fails, it's not a valid JWT
    return false;
  }
};

module.exports = { methods };
