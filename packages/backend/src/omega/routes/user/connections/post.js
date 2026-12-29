import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import { disabledAccountError, ensureUserDoc } from '../../../libraries/user-doc.js';
import { connectionRecords, droppedUidError, missingClientId } from './_context.js';
import { loadProvider, disabledProviderError, connectionLimitError } from './_providers.js';
import { decryptState, pkceChallenge, STATE_TTL_MINUTES } from './_state.js';
import { buildGrantContext, runStep } from './_grant.js';

// metadata.tag of every document this route writes
const TAG = 'user/connections';

// What a connect of an account with no record is answered, once it can get none: it is gone
const NO_RECORD = { message: 'User not found', code: 404 };

/**
 * POST /user/connections - Store a connected account
 *
 * It exchanges the `code` the provider sent back, with the encrypted state that
 * GET /user/connections/authorize put on the way, for the account's tokens.
 */
export default async ({ ctx, data }) => {
  const omega = ctx.omega;
  const admin = omega.firebase.admin;

  // This route builds no context (its provider and its user come from the
  // encrypted state), so it runs the same dropped-`uid` check itself: the code
  // belongs to the browser that carried it, and no admin can spend it for
  // somebody else
  const dropped = droppedUidError(data);

  if (dropped) {
    return ctx.respond(dropped.message, { code: dropped.code });
  }

  ctx.log('Connections POST request', {
    hasCode: !!data.code,
    codeType: typeof data.code,
    codeLength: data.code?.length,
    hasEncryptedState: !!data.encryptedState,
    encryptedStateLength: data.encryptedState?.length,
  });

  // Validate required params
  if (!data.code) {
    return ctx.respond('Missing authorization code', { code: 400 });
  }

  if (!data.encryptedState) {
    return ctx.respond('Missing encrypted state', { code: 400 });
  }

  // Build redirect URI
  const redirectUri = `${omega.project.websiteUrl}/connections/callback`;

  // Decrypt and validate state
  let stateData;

  try {
    stateData = decryptState(data.encryptedState);
  } catch (e) {
    ctx.log('Failed to decrypt state:', e.message);
    return ctx.respond('Invalid OAuth state', { code: 400 });
  }

  // Validate timestamp (10 min TTL)
  const ageMinutes = (Date.now() - stateData.ts) / 1000 / 60;

  if (ageMinutes > STATE_TTL_MINUTES) {
    return ctx.respond('OAuth session expired. Please try again.', { code: 400 });
  }

  // Load provider from decrypted state (the brand's own dir first)
  const providerResult = loadProvider(stateData.provider, omega);

  if (providerResult.error) {
    return ctx.respond(providerResult.error.message, { code: providerResult.error.code });
  }

  const { connectionProvider, clientId, clientSecret } = providerResult;

  // The provider is known only now, out of the state: a brand that turned it
  // off between the authorize leg and this one gets no exchange
  const disabled = disabledProviderError(stateData.provider, omega);

  if (disabled) {
    return ctx.respond(disabled.message, { code: disabled.code });
  }

  const noClientId = missingClientId(clientId, stateData.provider);

  if (noClientId) {
    return ctx.respond(noClientId.message, { code: noClientId.code });
  }

  // Retrieve stored CSRF token from user's usage document
  const usageDocRef = admin.firestore().doc(`usage/${stateData.uid}`);
  const usageDoc = await usageDocRef.get();

  if (!usageDoc.exists) {
    return ctx.respond('OAuth session not found. Please try again.', { code: 400 });
  }

  const storedSession = usageDoc.data()?.connections?.[stateData.provider];
  const storedCsrf = storedSession?.csrf;

  if (!storedCsrf) {
    return ctx.respond('OAuth session not found. Please try again.', { code: 400 });
  }

  // Validate CSRF token
  if (storedCsrf !== stateData.csrf) {
    // Without the two values: whoever holds them can finish somebody else's connect
    ctx.log(`CSRF mismatch: the value stored for ${stateData.provider} is not the one received`);
    return ctx.respond('Invalid OAuth session', { code: 400 });
  }

  // The state is the connecting account's own, so the lines from here on name that account
  ctx = ctx.forUser(stateData.uid);

  // The session is SINGLE-USE, so it is spent here, before anything can fail: deleting it
  // on the success path alone would leave the verifier and the CSRF token behind for a
  // replay after every other exit
  await usageDocRef.update({
    [`connections.${stateData.provider}`]: FieldValue.delete(),
  });

  // PKCE: the verifier the authorize leg stored beside the CSRF token. A provider that
  // declares pkce and has no verifier stored started its flow before the declaration
  // existed: the provider would refuse the exchange anyway, so it is refused here, naming the fix
  const verifier = storedSession?.verifier;

  if (connectionProvider.pkce && !verifier) {
    return ctx.respond('OAuth session is missing its PKCE verifier. Please try again.', { code: 400 });
  }

  const pkce = verifier ? { verifier, challenge: pkceChallenge(verifier) } : null;

  // What every step of this leg is called with
  const context = buildGrantContext({
    provider: connectionProvider,
    providerName: stateData.provider,
    omega,
    ctx,
    uid: stateData.uid,
    clientId,
    clientSecret,
    redirectUri,
    code: data.code,
    pkce,
  });

  // Exchange code for tokens: the provider's own step when it declares one.
  // The step runs inside a promise chain because an OVERRIDE is consumer code:
  // it may return a value rather than a promise, or throw synchronously, and
  // either shape has to land on the same `instanceof Error` branch below
  const tokenResponse = await Promise.resolve().then(() => runStep(connectionProvider, 'exchange', context)).catch(e => e);

  if (tokenResponse instanceof Error) {
    return ctx.respond(`Token exchange failed: ${tokenResponse.message}`, { code: 500 });
  }

  // Who the fresh grant belongs to. `token` for THIS step is the exchange
  // response, not a stored record: nothing is stored yet
  const identity = await Promise.resolve().then(() => runStep(connectionProvider, 'identity', { ...context, token: tokenResponse })).catch(e => e);

  if (identity instanceof Error) {
    return ctx.respond(identity.message, { code: 400 });
  }

  // The lane matches accounts on `identity.id`, so a provider that answers
  // without one is a PROGRAMMER error, not a caller's: it throws naming the
  // file, the way a missing url does at load
  if (typeof identity?.id !== 'string' || !identity.id) {
    throw new Error(`Connection provider ${stateData.provider}.js answered an identity with no string id: that is what a connection is matched on`);
  }

  // ONE account per provider identity, checked HERE and never in a provider. The
  // connecting user's own document is not a match: reconnecting, to widen a scope, is
  // allowed. The path is a FieldPath because the id is a map key and may carry a `.`
  const matches = await admin.firestore().collection('users')
    .where(new FieldPath('connections', stateData.provider, identity.id, 'identity', 'id'), '==', identity.id)
    .get();

  const takenBy = matches.docs.find((doc) => doc.id !== stateData.uid);

  if (takenBy) {
    return ctx.respond(
      `This ${connectionProvider.name} account is already connected to a ${omega.config.brand.name} account`,
      { code: 400 },
    );
  }

  if (!tokenResponse.refresh_token) {
    return ctx.respond(
      `Missing refresh_token. Visit ${connectionProvider.urls.removeAccess} and remove our app, then try again.`,
      { code: 400 }
    );
  }

  // Only necessary fields, no raw settings
  const record = {
    // Every connection record names its KIND: a connection will not always be
    // an OAuth grant (an API key or a bot token is a connection too), so the
    // shape says which one this is.
    type: 'oauth2',
    token: {
      access_token: tokenResponse.access_token,
      refresh_token: tokenResponse.refresh_token,
      token_type: tokenResponse.token_type,
      expires_in: tokenResponse.expires_in,
      scope: tokenResponse.scope,
    },
    identity: identity,
    updated: ctx.meta.startTime,
  };

  const refusal = await storeConnection({ ctx, omega, admin, uid: stateData.uid, provider: stateData.provider, record });

  if (refusal) {
    return ctx.respond(refusal.message, { code: refusal.code });
  }

  ctx.log('Connections POST complete');

  // The destination the authorize leg was asked for, back out of the state: the callback
  // page has no other way of knowing it. It was validated as a path when accepted, and the
  // state is encrypted with our key, so what comes out is what went in
  return ctx.respond({
    success: true,
    ...(stateData.returnUrl ? { returnUrl: stateData.returnUrl } : {}),
  });
};

/**
 * Store one account's record at `connections.<provider>.<identityId>`. A person whose own
 * record is missing gets it first, the way everybody does.
 *
 * @param {object} options - `ctx`, `omega`, `admin`, the `uid`, the `provider` key and the full `record`
 * @returns {Promise<{ message: string, code: number }|null>} Why it was not stored, or null once it is
 */
async function storeConnection(options) {
  const { ctx, admin, uid } = options;
  const refusal = await writeConnection(options);

  if (refusal !== NO_RECORD) {
    return refusal;
  }

  const { doc } = await ensureUserDoc({ ctx, admin, uid, tag: TAG });

  return doc ? writeConnection(options) : NO_RECORD;
}

/**
 * The transaction of storeConnection(): it asks whether the account is on, and counts against
 * the brand's `max`, in the SAME transaction as the write, so two simultaneous connects cannot
 * both pass the cap. The record REPLACES what sat at that id: a reconnect leaves none of an
 * older identity's fields behind.
 */
async function writeConnection({ ctx, omega, admin, uid, provider, record }) {
  const firestore = admin.firestore();
  const docRef = firestore.doc(`users/${uid}`);
  const metadata = ctx.metadata({ tag: TAG });

  return firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef);

    if (!snapshot.exists) {
      return NO_RECORD;
    }

    const records = connectionRecords(snapshot.data(), provider);
    const refusal = disabledAccountError(snapshot.data())
      || connectionLimitError(provider, omega, records, record.identity.id);

    if (refusal) {
      return refusal;
    }

    // An update at the record's own path replaces it whole (a FieldPath: the id
    // may carry a `.`). Metadata goes key by key so `metadata.created` stays
    transaction.update(
      docRef,
      new FieldPath('connections', provider, record.identity.id), record,
      new FieldPath('metadata', 'updated'), metadata.updated,
      new FieldPath('metadata', 'tag'), metadata.tag,
    );

    return null;
  });
}
