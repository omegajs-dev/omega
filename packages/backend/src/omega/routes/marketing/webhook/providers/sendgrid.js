/**
 * SendGrid webhook provider
 *
 * Decides which SendGrid events revoke marketing consent, and revokes it. The event
 * types: docs/backend/consent.md § 4. Provider webhooks.
 *
 * An unsubscribe group is global to the SendGrid account, so a 'group_unsubscribe'
 * takes the user off marketing for every brand sharing that account, on purpose.
 */
const { isPlainObject } = require('@omega.js/config/merge');
const { redactTextForLog } = require('../../../../helpers/log-redaction.js');
const { isCapturing } = require('../../../../libraries/capture-gate.js');
const { mergeExisting } = require('../../../../libraries/existing-doc.js');
const { accountByEmail } = require('../../../../libraries/look-up.js');
const { stamp } = require('@omega.js/client/modules/stamp.js');

const REVOKE_EVENT_TYPES = new Set([
  'unsubscribe',
  'group_unsubscribe',
  'spamreport',
]);

// Bounce events only revoke consent when the bounce_classification indicates
// the mailbox genuinely doesn't exist. Technical bounces (DMARC, TLS, DNS),
// reputation bounces, content blocks, and temporary failures are the SENDER's
// problem — the recipient's email is still valid.
const HARD_BOUNCE_CLASSIFICATIONS = new Set([
  'Invalid Address',
]);

/**
 * Parse the raw webhook request into a normalized array of events.
 * SendGrid sends an array of events as the body. Some HTTP clients (including
 * @omega.js/backend's own test client) JSON-encode arrays as objects with numeric keys —
 * we tolerate both shapes plus the rare single-event object form.
 */
function parseWebhook(req) {
  const body = req.body;

  if (!body) {
    throw new Error('Empty webhook body');
  }

  let events;
  if (Array.isArray(body)) {
    // Real SendGrid: array body
    events = body;
  } else if (isPlainObject(body) && isPlainObject(body['0'])) {
    // Array serialized as object-with-numeric-keys (test clients, some proxies)
    events = [];
    let i = 0;
    while (body[String(i)]) {
      events.push(body[String(i)]);
      i += 1;
    }
  } else {
    // Single event sent as a bare object
    events = [body];
  }

  return events.map((event) => {
    // sg_event_id is SendGrid's per-event unique ID, retained for log context.
    // smtp-id is another stable identifier we fall back to.
    const eventId = event.sg_event_id || event['smtp-id'] || null;
    const eventType = event.event;
    const email = typeof event.email === 'string' ? event.email.trim().toLowerCase() : null;
    const timestamp = typeof event.timestamp === 'number' ? event.timestamp : null;
    const asmGroupId = event.asm_group_id || null;
    const bounceClassification = event.bounce_classification || null;

    return {
      eventId,
      eventType,
      email,
      timestamp,
      asmGroupId,
      bounceClassification,
      raw: event,
    };
  });
}

/**
 * Returns true if this parsed event represents a revocation we should act on.
 * For bounce/dropped events, only hard bounces (Invalid Address) qualify.
 */
function isSupported(parsed) {
  const { eventType, bounceClassification } = parsed;

  if (REVOKE_EVENT_TYPES.has(eventType)) {
    return true;
  }

  if (eventType === 'bounce' || eventType === 'dropped') {
    return HARD_BOUNCE_CLASSIFICATIONS.has(bounceClassification);
  }

  return false;
}

/**
 * Process a single parsed event. Called by the dispatcher for each supported event.
 *
 * Returns a result object summarizing what happened (for logging/response).
 */
async function handleEvent({ omega, ctx, parsed }) {
  const admin = omega.firebase.admin;
  const { eventId, eventType, email, timestamp } = parsed;

  if (!email) {
    ctx.log(`sendgrid webhook: event ${eventId} (${eventType}) missing email, skipping`);
    return { handled: false, reason: 'missing-email' };
  }

  // Convert SendGrid's UNIX timestamp to our canonical { timestamp, timestampUNIX } shape.
  // Fall back to server time if missing.
  const startTime = ctx.meta.startTime;
  const eventUNIX = typeof timestamp === 'number' ? timestamp : startTime.timestampUNIX;

  ctx.debug(`sendgrid webhook: The address of event ${eventId}:`, email);

  // Look up the user by email
  const account = await accountByEmail(admin, email).catch((e) => {
    ctx.error(`sendgrid webhook: user lookup failed for event ${eventId}:`, e);
    return null;
  });

  if (!account) {
    // Silent skip — this email may not map to a customer of THIS brand (shared SendGrid account).
    ctx.log(`sendgrid webhook: no user found for event ${eventId}, skipping doc update`);
    return { handled: false, reason: 'user-not-found', email };
  }

  const uid = account.id;
  // One delivery carries many people's events, so each names its own from here on
  ctx = ctx.forUser(uid);

  // Write consent.marketing.status = 'revoked' (preserve grantedAt — informational audit trail)
  await mergeExisting(admin.firestore().doc(`users/${uid}`), {
    consent: {
      marketing: {
        status: 'revoked',
        revokedAt: {
          ...stamp(eventUNIX),
          source: 'sendgrid',
          ip: null,
          text: null,
        },
      },
    },
    metadata: ctx.metadata({ tag: 'marketing/webhook:sendgrid' }),
  });

  ctx.log(`sendgrid webhook: revoked consent.marketing for ${uid}: event=${eventId}, eventType=${eventType}`);

  // Cross-provider sync: also remove from Beehiiv (best-effort, idempotent on 404)
  const shouldCallExternalAPIs = !isCapturing(ctx);

  if (shouldCallExternalAPIs) {
    try {
      const mailer = ctx.email;
      await mailer.remove(email, { uid });
      ctx.log(`sendgrid webhook: cross-provider sync complete for ${uid}: event=${eventId}`);
    } catch (e) {
      // Best-effort — user doc is already updated. Log + continue.
      ctx.error(`sendgrid webhook: cross-provider sync failed for ${uid}, event=${eventId}:`, redactTextForLog(e));
    }
  } else {
    ctx.log('sendgrid webhook: skipping cross-provider sync (OMEGA_ENVIRONMENT=testing)');
  }

  return { handled: true, uid, email, eventType };
}

module.exports = {
  parseWebhook,
  isSupported,
  handleEvent,
};
