import { FieldValue } from 'firebase-admin/firestore';
import { buildContext, resolveConnection, missingClientId } from '../_context.js';
import { disabledProviderError } from '../_providers.js';
import { buildGrantContext, runStep } from '../_grant.js';
import {
  acquireRefreshLease,
  awaitRefreshedToken,
  clearRefreshLease,
  holdsLease,
  writeHeldConnection,
  LEASE_WAIT_MS,
} from '../_lease.js';

/**
 * POST /user/connections/refresh - Renew the access token of one connected account
 *
 * It answers `{ success, token }`. Two calls at the same time renew it once, and both get
 * the token that was stored.
 */
export default async ({ ctx, user, data }) => {
  // An admin may pass `uid`: a refresh happens AT THE PROVIDER, on the user's
  // behalf, and needs no browser
  const context = await buildContext({ ctx, user, data, honorUid: true });

  // It names the account the call acts on
  ctx = context.ctx;

  if (context.error) {
    return ctx.respond(context.error.message, { code: context.error.code });
  }

  const { omega, admin, connectionProvider, targetUid, targetUser, clientId, clientSecret } = context;

  ctx.log('Connections refresh request', { provider: data.provider });

  const disabled = disabledProviderError(data.provider, omega);

  if (disabled) {
    return ctx.respond(disabled.message, { code: disabled.code });
  }

  const noClientId = missingClientId(clientId, data.provider);

  if (noClientId) {
    return ctx.respond(noClientId.message, { code: noClientId.code });
  }

  const connection = resolveConnection(targetUser, data);

  if (connection.error) {
    return ctx.respond(connection.error.message, { code: connection.error.code });
  }

  const { id } = connection;
  const refreshToken = connection.record?.token?.refresh_token;

  if (!refreshToken) {
    return ctx.respond('No refresh token found', { code: 400 });
  }

  // The lease decides who talks to the provider: a refresh
  // token is one-time at providers that rotate it (Twitch), so two instances
  // refreshing at once spend it twice and the loser stores a dead token.
  const { won, missing, lease, updatedUNIX, token: leasedToken } = await acquireRefreshLease({ admin, uid: targetUid, provider: data.provider, id });

  // The record vanished between the read above and the lease: nothing to spend
  if (missing) {
    return ctx.respond('No refresh token found', { code: 400 });
  }

  // The LOSER touches the provider not at all: it waits for the winner's write
  // and answers the token that landed
  if (!won) {
    ctx.log('Connections refresh already in flight', { provider: data.provider, instance: lease.instance });

    const waited = await awaitRefreshedToken({
      admin,
      uid: targetUid,
      provider: data.provider,
      id,
      since: updatedUNIX,
    });

    if (waited.outcome === 'refreshed') {
      return ctx.respond({ success: true, token: waited.token });
    }

    // The winner's own call failed, so the stored token is the PRE-refresh one:
    // answering it as a success would hand back a token the provider may already
    // have invalidated. A conflict is the honest answer, and a retry wins the
    // lease outright
    if (waited.outcome === 'abandoned') {
      return ctx.respond(
        `The refresh of ${data.provider} started by another instance did not complete. Try again.`,
        { code: 409 },
      );
    }

    return ctx.respond(
      `A refresh of ${data.provider} started by instance ${lease.instance} has not finished after ${LEASE_WAIT_MS / 1000} seconds. Try again.`,
      { code: 409 },
    );
  }

  // The lease is held from here: every exit below either writes it away with the
  // token or clears it in the finally, so a failure never wedges the record
  let released = false;

  try {
    // The provider is called with the token the TRANSACTION saw, never the
    // pre-lease read: between buildContext() and the lease another instance may
    // have rotated it, and spending a superseded refresh token is the whole bug.
    // A record that vanished in that window has nothing to spend
    if (!leasedToken?.refresh_token) {
      return ctx.respond('No refresh token found', { code: 400 });
    }

    // Refresh: the provider's own step when it declares one. The step runs inside a promise
    // chain because an OVERRIDE is consumer code: it may return a value or throw synchronously
    const refreshResponse = await Promise.resolve().then(() => runStep(connectionProvider, 'refresh', buildGrantContext({
      provider: connectionProvider,
      providerName: data.provider,
      omega,
      ctx,
      uid: targetUid,
      clientId,
      clientSecret,
      token: leasedToken,
    }))).catch(e => e);

    if (refreshResponse instanceof Error) {
      return ctx.respond(`Token refresh failed: ${refreshResponse.message}`, { code: 500 });
    }

    const token = {
      access_token: refreshResponse.access_token,
      refresh_token: refreshResponse.refresh_token || leasedToken.refresh_token, // Some providers don't return new refresh token
      token_type: refreshResponse.token_type,
      expires_in: refreshResponse.expires_in,
      scope: refreshResponse.scope,
    };

    // Store the token and drop the lease in ONE write, and only while the record
    // still carries this lease: a disconnect or a reconnect meanwhile wins, and
    // the token is dropped unrevoked (revoking could end a new link)
    const stored = await writeHeldConnection({
      admin,
      uid: targetUid,
      provider: data.provider,
      id,
      holds: holdsLease(lease),
      record: {
        type: 'oauth2',
        token,
        updated: ctx.meta.startTime,
        refreshing: FieldValue.delete(),
      },
      metadata: ctx.metadata({ tag: 'user/connections/refresh' }),
    });

    released = true;

    if (!stored) {
      return ctx.respond(
        `The ${data.provider} connection changed while it was refreshing, so the new token was not stored. Try again.`,
        { code: 409 },
      );
    }

    // The token rides the answer, so a trusted service refreshes and reads in
    // ONE call, and a loser answers the same shape
    return ctx.respond({ success: true, token });
  } finally {
    if (!released) {
      // The lease expires on its own in 30 seconds; a clear that fails on the
      // way out of a failure must not replace the failure being reported
      await clearRefreshLease({ admin, uid: targetUid, provider: data.provider, id, lease })
        .catch((e) => ctx.log('Connections refresh lease clear failed', { provider: data.provider, message: e.message }));
    }
  }
};
