/**
 * The SERVER half of `sign_up`, the one home for the registration conversion.
 * `sign_up` fires on both halves, so they share the dedupe id `sign_up.<uid>`:
 * the uid is the one thing both sides hold before either fires.
 *
 * This half goes only to the providers whose row dedupes on event_id; GA4 has
 * no cross-source event_id dedupe, so the browser half owns it. It is a part of
 * the sign-up job (libraries/signup), which runs once per account, and reads the
 * IP, the user agent and the platform cookies off the record the browser's request
 * filled. The contract: docs/shared/analytics.md (The placement rule).
 */
const { signInMethod } = require('@omega.js/client/modules/sign-in-method.js');
const { ANALYTICS_PROVIDERS } = require('@omega.js/config/analytics-providers');
const { deliverConversion, delivered } = require('./conversions.js');
const { buildAttributionContext, buildIdentity } = require('./match-data.js');

/**
 * Everything the fire is made of — pure, so the payload can be read without a
 * route, a request or a platform.
 *
 * @param {object} options
 * @param {object} options.authUser - The Firebase Auth record (uid, email, providerData).
 * @param {object} [options.userRecord] - The user doc as it was just written —
 *   the attribution (cookies included), the consent snapshot, and every personal
 *   match parameter the shared reader takes off it.
 * @param {object} [options.request] - The post-auth request's `{ ip, userAgent }`.
 * @returns {object} The `deliverConversion` payload, minus its ctx + omega.
 */
function buildSignupFire({ authUser, userRecord, request }) {
  const uid = authUser.uid;

  return {
    event: 'sign_up',
    params: {
      // An account that names no provider counts as an email one
      method: signInMethod(authUser) || 'email',
    },
    attribution: buildAttributionContext(userRecord?.attribution),
    identity: buildIdentity({
      uid: uid,
      user: userRecord,
      // Auth's own record beats the doc for these two: on a fresh signup the
      // doc's email came FROM it, and a phone-provider account has a number
      // Auth holds and the doc's `personal.telephone` does not.
      email: authUser.email,
      telephone: authUser.phoneNumber,
      request: request,
    }),
    trackingConsent: userRecord?.trackingConsent || null,
    // The providers that deduplicate on event_id (see the header): the rest are
    // the browser half's to fire.
    providers: Object.values(ANALYTICS_PROVIDERS).filter((row) => row.dedupesOnEventId).map((row) => row.id),
    eventId: `sign_up.${uid}`,
  };
}

/**
 * Fire it, and wait for the platforms' answers. One that is down is a log line: a
 * registration that already happened must not fail because an ad platform did.
 *
 * It needs the person's own answer: a website always sends the one in effect, so a record
 * without one was finished where nobody asked (an app, code, the seed), and nothing is sent.
 *
 * @param {object} options - What a sign-up part is run with (libraries/signup/index.js)
 * @returns {Promise<void>}
 */
async function trackSignup({ omega, ctx, authUser, record }) {
  if (typeof record.trackingConsent?.marketing !== 'boolean') {
    ctx.log(`sign_up of ${authUser.uid} not sent: the account holds no answer on tracking`);
    return;
  }

  const fire = buildSignupFire({
    authUser,
    userRecord: record,
    request: {
      ip: record.activity?.geolocation?.ip,
      userAgent: record.activity?.client?.userAgent,
    },
  });

  await delivered(deliverConversion({ ...fire, ctx, omega }));
}

module.exports = {
  trackSignup,
  // Exported for testing — the payload IS the contract with the browser half
  buildSignupFire,
};
