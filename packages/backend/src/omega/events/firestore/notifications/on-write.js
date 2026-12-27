import { FieldValue } from 'firebase-admin/firestore';
import { shownToken } from '../../../helpers/log-redaction.js';
import { deliverConversion, delivered } from '../../../libraries/analytics/conversions.js';
import { buildAttributionContext, buildIdentity } from '../../../libraries/analytics/match-data.js';

/**
 * Notification subscription write handler
 *
 * Handles create, update, and delete events for notification subscriptions.
 * Updates stats counters and sends analytics events.
 */
export default async ({ ctx, omega, context, change }) => {
  const admin = omega.firebase.admin;

  // Shortcuts
  const dataBefore = change.before.data();
  const dataAfter = change.after.data();

  // Determine event type
  let eventType;
  if (dataAfter === undefined) {
    eventType = 'delete';
  } else if (dataBefore && dataAfter) {
    eventType = 'update';
  } else if (!dataBefore && dataAfter) {
    eventType = 'create';
  }

  // The end of the token alone, and no word of the record, which says where the device is
  ctx.log(`Notification subscription ${eventType}: ${shownToken(context.params.token)}`);
  ctx.debug(`Notification subscription ${eventType}, the record:`, {
    after: dataAfter,
    before: dataBefore,
    resource: context.resource,
    params: context.params,
  });

  // Delete event
  if (eventType === 'delete') {
    await admin.firestore().doc('meta/stats')
      .set({
        notifications: { total: FieldValue.increment(-1) },
      }, { merge: true });

    await trackNotification({
      omega: omega,
      ctx: ctx,
      event: 'notification_unsubscribe',
      token: context.params.token,
      data: dataBefore,
    });

    return dataBefore;
  }

  // Update event
  if (eventType === 'update') {
    return;
  }

  // Create event
  if (eventType === 'create') {
    await admin.firestore().doc('meta/stats')
      .set({
        notifications: { total: FieldValue.increment(1) },
      }, { merge: true });

    await trackNotification({
      omega: omega,
      ctx: ctx,
      event: 'notification_subscribe',
      token: context.params.token,
      data: dataAfter,
    });

    return dataAfter;
  }
};

/**
 * What the device's person answered about tracking, by its own record and by the account
 * that owns it: a no in either one is the answer.
 * @param {object} omega - The Omega instance.
 * @param {object} data - The subscription doc.
 * @returns {Promise<object|undefined>} Nothing where neither holds one
 */
async function answerOf(omega, data) {
  const account = data.owner
    ? await omega.firebase.admin.firestore().doc(`users/${data.owner}`).get()
    : null;
  // Google alone maps the two events, on the analytics half of an answer
  const answers = [data.trackingConsent, account?.data()?.trackingConsent]
    .filter((answer) => typeof answer?.analytics === 'boolean');

  return answers.find((answer) => !answer.analytics) ?? answers[0];
}

/**
 * Fire the canonical subscribe/unsubscribe conversion, and wait for the platforms. The
 * dedupe id is `<event>.<token>`: an anonymous subscribe has no uid to make one from.
 * @param {object} options
 * @param {object} options.omega - The Omega instance.
 * @param {object} options.ctx - The event context.
 * @param {string} options.event - The canonical event name.
 * @param {string} options.token - The doc id, which is the push token.
 * @param {object} options.data - The subscription doc this is about.
 * @returns {Promise<void>} Never rejects
 */
async function trackNotification({ omega, ctx, event, token, data }) {
  try {
    const trackingConsent = await answerOf(omega, data);

    if (!trackingConsent) {
      ctx.log(`${event} not sent: neither the device nor its account holds an answer on tracking`);
      return;
    }

    await delivered(deliverConversion({
      event: event,
      attribution: buildAttributionContext(data.attribution),
      identity: buildIdentity({ uid: data.owner }),
      trackingConsent: trackingConsent,
      eventId: `${event}.${token}`,
      shownEventId: `${event}.${shownToken(token)}`,
      ctx: ctx,
      omega: omega,
    }));
  } catch (e) {
    ctx.error(`Notification ${event} tracking failed for ${shownToken(token)}:`, e);
  }
}
