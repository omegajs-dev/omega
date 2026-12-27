/**
 * WHO a call acts on, and the refusals that decide it: the
 * authenticated caller, the target user an admin may name, the stored record a
 * call names, the destination an authorize leg may come back to, and the client
 * id the brand has to have set.
 *
 * One concern, one file: the provider lookup is `_providers.js`, the secrets
 * are `_state.js`, the steps are `_grant.js`.
 */

const { isSitePath } = require('@omega.js/client/modules/site-path.js');
const { loadProvider } = require('./_providers.js');

/**
 * The 400 an action that does NOT take `uid` answers when one is passed.
 *
 * `authorize` and `tokenize` run in the connecting user's OWN browser, so an admin
 * cannot run them for somebody else. Ignoring the `uid` silently would answer for the
 * WRONG user.
 *
 * @param {object} data - The resolved route input
 * @returns {object|null} The error, or null when no uid was passed
 */
function droppedUidError(data) {
  if (!data.uid) {
    return null;
  }

  return {
    message: 'The uid parameter is not accepted by this action: it acts on the authenticated user. Use `status`, `refresh` or `delete` to act on another user as an admin, or GET /admin/firestore to read their record.',
    code: 400,
  };
}

// The rule `returnUrl` has to satisfy, in the words the 400 says it in
const RETURN_PATH_RULE = 'a path on this site: it starts with a single `/` and carries no scheme, no `//`, no backslash and no whitespace (a query and a hash are fine)';

/**
 * The 400 `authorize` answers when its optional `returnUrl` is not a path.
 *
 * The parameter is optional, so an absent one is no error. A value that is not a
 * path is refused rather than dropped: a caller that asked to be sent somewhere
 * would otherwise be silently landed on the default and never learn why.
 *
 * @param {object} data - The resolved route input
 * @returns {object|null} The error, or null when no returnUrl was passed or it is a path
 */
function returnUrlError(data) {
  if (!data.returnUrl) {
    return null;
  }

  if (isSitePath(data.returnUrl)) {
    return null;
  }

  return {
    // The caller's value is never echoed: it is refused precisely because it may
    // be an attacker's, and this message can end up on a page
    message: `The returnUrl parameter must be ${RETURN_PATH_RULE}.`,
    code: 400,
  };
}

/**
 * The 500 `authorize`, `tokenize` and `refresh` answer when the brand set no client
 * id for the provider, asked before the provider is called. A missing secret is no
 * error: a public client has none.
 *
 * @param {string|undefined} clientId - The client id loadProvider() found
 * @param {string} provider - The provider key
 * @returns {object|null} The error, or null when there is a client id
 */
function missingClientId(clientId, provider) {
  if (clientId) {
    return null;
  }

  return { message: `Missing client_id for ${provider} provider`, code: 500 };
}

/**
 * Which stored record a `refresh`, `status` or `delete` call names. A user may
 * hold several accounts of one provider (`connections.<provider>.<identityId>`),
 * so `id` picks one; without it, the ONE record there is serves the call, and
 * several answer a 400 naming `id`. No record at all is `{ id: null, record: null }`.
 *
 * @param {object} targetUser - The user the call acts on
 * @param {object} data - The resolved route input (`provider`, optional `id`)
 * @returns {object} `{ id, record }`, or `{ error }` when several records and no id
 */
function resolveConnection(targetUser, data) {
  const records = connectionRecords(targetUser, data.provider);

  if (data.id) {
    return { id: data.id, record: records[data.id] || null };
  }

  const ids = Object.keys(records);

  if (ids.length > 1) {
    return { error: { message: `Several ${data.provider} connections exist: pass id.`, code: 400 } };
  }

  return ids.length ? { id: ids[0], record: records[ids[0]] } : { id: null, record: null };
}

/**
 * Every stored account of one provider on a user, keyed by identity id: the
 * ONE reading of the map every listing and every count toward `max` goes
 * through. An account is an entry holding a `token` object, so an old one-level
 * record's own keys and a lease left with no token are never accounts.
 *
 * @param {object} targetUser - The user document's data
 * @param {string} provider - The provider key
 * @returns {object} The records, or {}
 */
function connectionRecords(targetUser, provider) {
  const entries = Object.entries(targetUser?.connections?.[provider] || {});

  return Object.fromEntries(entries.filter(([, entry]) => isAccount(entry)));
}

/**
 * Whether one entry under `connections.<provider>` is a stored account.
 *
 * @param {*} entry - The entry
 * @returns {boolean} True when it holds a `token` object
 */
function isAccount(entry) {
  return !!entry && typeof entry === 'object' && !!entry.token && typeof entry.token === 'object';
}

/**
 * Build the context the GET, POST and DELETE handlers share
 *
 * @param {object} options
 * @param {object} options.ctx - The route context
 * @param {object} options.user - The authenticated caller
 * @param {object} options.data - The resolved route input
 * @param {boolean} [options.requireProvider] - Load the provider named in `data`
 * @param {boolean} [options.honorUid] - Whether an admin's `uid` acts on that user; false answers droppedUidError()
 * @returns {Promise<object>} The route context, or `{ ctx, error }`. `ctx` is the one the route goes on
 *   with: its lines name the account the call acts on, once the caller may act on it
 */
async function buildContext({ ctx, user, data, requireProvider = true, honorUid = false }) {
  const omega = ctx.omega;
  const admin = omega.firebase.admin;

  // Require authentication
  if (!user.authenticated) {
    return { ctx, error: { message: 'Authentication required', code: 401 } };
  }

  if (!honorUid) {
    const dropped = droppedUidError(data);

    if (dropped) {
      return { ctx, error: dropped };
    }
  }

  // Get target user (admin can manage other users)
  const targetUid = (honorUid && data.uid) || user.auth.uid;

  if (targetUid !== user.auth.uid && !user.roles.admin) {
    return { ctx, error: { message: 'Admin required to manage other users', code: 403 } };
  }

  ctx = ctx.forUser(targetUid);

  // Resolve target user data
  let targetUser = user;

  if (targetUid !== user.auth.uid) {
    const doc = await admin.firestore().doc(`users/${targetUid}`).get();

    if (!doc.exists) {
      return { ctx, error: { message: 'User not found', code: 404 } };
    }

    targetUser = doc.data();
  }

  // Build redirect URI
  const redirectUri = `${omega.project.websiteUrl}/connections/callback`;

  // If provider not required (e.g., tokenize gets it from encrypted state), skip loading
  if (!requireProvider) {
    return {
      ctx,
      omega,
      admin,
      data,
      targetUid,
      targetUser,
      redirectUri,
    };
  }

  // Provider is required
  if (!data.provider) {
    return { ctx, error: { message: 'The provider parameter is required', code: 400 } };
  }

  // The module and the credentials it was registered with, in ONE lookup: the
  // brand's own dir first, then the package's
  const resolved = loadProvider(data.provider, omega);

  if (resolved.error) {
    return { ctx, error: resolved.error };
  }

  return {
    ctx,
    omega,
    admin,
    connectionProvider: resolved.connectionProvider,
    data,
    targetUid,
    targetUser,
    clientId: resolved.clientId,
    clientSecret: resolved.clientSecret,
    redirectUri,
  };
}

module.exports = {
  buildContext,
  connectionRecords,
  resolveConnection,
  droppedUidError,
  returnUrlError,
  missingClientId,
};
