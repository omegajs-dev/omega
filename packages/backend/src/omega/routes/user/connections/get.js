import { FieldValue } from 'firebase-admin/firestore';
import { redactTextForLog } from '../../../helpers/log-redaction.js';
import { buildContext, connectionRecords, resolveConnection } from './_context.js';
import { buildGrantContext, runStep } from './_grant.js';
import { leaseIsFresh, writeHeldConnection } from './_lease.js';

/**
 * GET /user/connections - Read the state of one connected account, or of every one of the provider
 */
export default async ({ ctx, user, data }) => {
  // An admin may pass `uid`: this checks the connection AT THE PROVIDER (and may delete a
  // dead one), which a trusted server may do on a user's behalf
  const context = await buildContext({ ctx, user, data, honorUid: true });

  // It names the account the call acts on
  ctx = context.ctx;

  if (context.error) {
    return ctx.respond(context.error.message, { code: context.error.code });
  }

  const { targetUser } = context;

  ctx.log('Connections GET request', { provider: data.provider });

  // `returnUrl` belongs to the authorize route alone; a caller passing it here fails
  // loudly rather than being silently landed nowhere (the rule a dropped `uid` follows)
  if (data.returnUrl) {
    return ctx.respond('The returnUrl parameter is only accepted by GET /user/connections/authorize.', { code: 400 });
  }

  // With no `id` and several accounts linked, every one is checked and listed,
  // each entry the single answer's `status` plus the account it is for
  const records = connectionRecords(targetUser, data.provider);

  if (!data.id && Object.keys(records).length > 1) {
    const connections = [];

    for (const [id, record] of Object.entries(records)) {
      connections.push({ id, identity: record.identity, status: await checkConnection(context, id, record) });
    }

    return ctx.respond({ connections });
  }

  const { id, record } = resolveConnection(targetUser, data);

  return ctx.respond({ status: await checkConnection(context, id, record) });
};

/**
 * One stored account's status: `disconnected` with no refresh token, else the
 * provider's own `status` step when it has one. An account the step answered
 * `disconnected` for is deleted when the call asked for `removeInvalidTokens`.
 *
 * @param {object} context - The route context buildContext() answered
 * @param {string|null} id - The account's identity id, null when none is stored
 * @param {object|null} record - The stored record
 * @returns {Promise<string>} `connected`, `disconnected` or `error`
 */
async function checkConnection(context, id, record) {
  const { ctx, omega, admin, connectionProvider, data, targetUid, clientId, clientSecret } = context;
  const storedToken = record?.token;

  if (!storedToken?.refresh_token) {
    return 'disconnected';
  }

  // A provider that can ASK answers from there; without a `status` step, a
  // stored refresh token IS the answer: there is nothing else to read
  if (typeof connectionProvider.status !== 'function') {
    return 'connected';
  }

  // A step that throws (the provider down, a timeout, a 500) leaves the state
  // unknown: the answer is `error`, and only `disconnected` removes anything
  const status = await Promise.resolve().then(() => runStep(connectionProvider, 'status', buildGrantContext({
    provider: connectionProvider,
    providerName: data.provider,
    omega,
    ctx,
    uid: targetUid,
    clientId,
    clientSecret,
    token: storedToken,
  }))).catch((e) => {
    ctx.log('Connections status check failed, the record stays', { provider: data.provider, message: redactTextForLog(e.message) });
    return 'error';
  });

  if (status !== 'disconnected' || !data.removeInvalidTokens) {
    return status;
  }

  // Removed only while the record holds the token that was checked and no
  // refresh is in flight: a refresh may have stored a good one meanwhile
  const removed = await writeHeldConnection({
    admin,
    uid: targetUid,
    provider: data.provider,
    id,
    holds: (current) => current.token?.access_token === storedToken.access_token
      && current.token?.refresh_token === storedToken.refresh_token
      && !leaseIsFresh(current.refreshing),
    record: FieldValue.delete(),
    metadata: ctx.metadata({ tag: 'user/connections' }),
  });

  if (removed) {
    ctx.log(`Removed invalid token for user: ${targetUid}`);
  }

  return status;
}
