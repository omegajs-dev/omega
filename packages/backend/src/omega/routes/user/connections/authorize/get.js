import { buildContext, returnUrlError, missingClientId } from '../_context.js';
import { disabledProviderError } from '../_providers.js';
import { generateCsrfToken, generatePkcePair, encryptState } from '../_state.js';
import { buildGrantContext, runStep } from '../_grant.js';

/**
 * GET /user/connections/authorize - Start a connect
 *
 * It redirects to the provider's own page, or answers its address with `redirect: false`. The
 * code it comes back with goes to POST /user/connections. An admin's `uid` is refused: the
 * address is opened by the connecting user's OWN browser.
 */
export default async ({ ctx, user, data }) => {
  const context = await buildContext({ ctx, user, data });

  // It names the account the call acts on
  ctx = context.ctx;

  if (context.error) {
    return ctx.respond(context.error.message, { code: context.error.code });
  }

  const { omega, admin, connectionProvider, targetUid, clientId, clientSecret, redirectUri } = context;

  ctx.log('Connections authorize request', { provider: data.provider });

  const disabled = disabledProviderError(data.provider, omega);

  if (disabled) {
    return ctx.respond(disabled.message, { code: disabled.code });
  }

  // The optional destination this connect comes back to: a caller's value, refused
  // here, before anything is minted, when it is not a path
  const invalidReturn = returnUrlError(data);

  if (invalidReturn) {
    return ctx.respond(invalidReturn.message, { code: invalidReturn.code });
  }

  const noClientId = missingClientId(clientId, data.provider);

  if (noClientId) {
    return ctx.respond(noClientId.message, { code: noClientId.code });
  }

  // Generate CSRF token
  const csrfToken = generateCsrfToken();

  // PKCE, when the provider declares it: the verifier is minted here and rides the SAME
  // usage entry as the CSRF token, read back (and deleted) when the code is exchanged
  const pkce = connectionProvider.pkce ? generatePkcePair() : null;

  // Store CSRF token in user's usage document (auto-cleaned daily)
  await admin.firestore().doc(`usage/${targetUid}`).set({
    owner: targetUid,
    connections: {
      [data.provider]: {
        csrf: csrfToken,
        // A verifier is a one-time secret, never a log line and never the state
        verifier: pkce ? pkce.verifier : null,
        createdAt: Date.now(),
      },
    },
  }, { merge: true });

  // Build minimal state (no unnecessary data)
  const stateData = {
    provider: data.provider,
    uid: targetUid,
    csrf: csrfToken,
    ts: Date.now(),
    // Where the callback page lands when this connect comes back. It rides the ENCRYPTED
    // state because only that survives the trip to the provider and back; absent, the
    // page's own default answers
    ...(data.returnUrl ? { returnUrl: data.returnUrl } : {}),
  };

  // Encrypt state
  let encryptedState;

  try {
    encryptedState = encryptState(stateData);
  } catch (e) {
    return ctx.respond(e.message, { code: 500 });
  }

  // Set scopes from app config, fall back to provider defaults
  const appScopes = omega.config?.connections?.[data.provider]?.scope || [];
  const finalScopes = appScopes.length > 0 ? appScopes : (connectionProvider.scope || []);

  // Build authorization URL: the provider's own step when it declares one
  const urlString = await runStep(connectionProvider, 'authorize', buildGrantContext({
    provider: connectionProvider,
    providerName: data.provider,
    omega,
    ctx,
    uid: targetUid,
    clientId,
    clientSecret,
    redirectUri,
    scope: finalScopes,
    state: encryptedState,
    pkce,
  }));

  ctx.log('Connections authorize URL generated');

  if (data.redirect) {
    return ctx.redirect(urlString);
  }

  return ctx.respond({ url: urlString });
};
