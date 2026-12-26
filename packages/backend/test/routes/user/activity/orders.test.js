/**
 * Test: a new account is whole in whatever order its steps come.
 *
 * Google tells the backend that an account exists whenever it likes, or never, and the
 * browser sends its one request once, twice, or not at all. Each case runs the real
 * functions in one of those orders, and two at the same moment where they have to meet.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { signupLane, assertMailedOnce, TICKS, CREATED, BROWSER } = require('../../../lib/_signup-lane.js');
const { aroundReads, meetAtReads } = require('../../../lib/_firestore-faults.js');

const UID = 'ada';

// What the page after the sign-up sends: the ticks, and how the person came.
const SIGNUP = {
  consent: TICKS,
  attribution: { first: { tags: { utm_source: 'newsletter' }, page: '/' }, last: { tags: { utm_source: 'meta' }, page: '/pricing' } },
  trackingConsent: { analytics: true, marketing: false, region: 'opt-in', timestamp: CREATED.timestamp, version: 1 },
  context: { referrer: 'https://news.example/', landingPage: 'https://example.com/' },
};

// The brand's own hook, which writes down each account it ran for
const COUNTS_ACCOUNTS = `export default async ({ omega, user }) => {
  omega.hookRan = [...(omega.hookRan || []), user.uid];
};
`;

/** That the record holds what the backend knows of an account by itself. */
function assertBase(record) {
  assert.ok(record, 'the account has its record');
  assert.deepStrictEqual([record.auth.uid, record.auth.email], [UID, `${UID}@example.com`]);
  assert.ok(record.api.clientId && record.api.privateKey, 'its API keys');
  assert.ok(record.affiliate.code, 'its referral code');
  assert.strictEqual(record.subscription.product.id, 'basic');
  assert.deepStrictEqual(record.metadata.created, CREATED, 'the time the account was made');
}

/** That the record holds the base, the browser's part, and says the sign-up is finished. */
function assertWhole(record) {
  assertBase(record);
  assert.strictEqual(record.consent.legal.status, 'granted');
  assert.strictEqual(record.consent.legal.grantedAt.source, 'signup');
  assert.strictEqual(record.consent.legal.grantedAt.text, TICKS.legal.text);
  assert.strictEqual(record.consent.legal.grantedAt.timestampUNIX, CREATED.timestampUNIX, 'agreed as the account was made');
  assert.strictEqual(record.consent.marketing.status, 'revoked');
  assert.strictEqual(record.attribution.first.tags.utm_source, 'newsletter');
  assert.strictEqual(record.attribution.last.tags.utm_source, 'meta');
  assert.deepStrictEqual(record.trackingConsent, SIGNUP.trackingConsent);
  assert.strictEqual(record.activity.geolocation.ip, BROWSER['x-forwarded-for']);
  assert.strictEqual(record.personal.location.country, 'DE');
  assert.strictEqual(record.flags.signupProcessed, true);
}

/** Hold two requests together as each finds out who asks, and again as each looks at what to write. */
const meetTwice = (lane) => meetAtReads(lane.admin, 2, [`users/${UID}`, `users/${UID}`]);

/** Each account with a job, by uid. */
async function jobsOf(lane) {
  return [...(await lane.all()).keys()].filter((docPath) => docPath.startsWith('users-signups/')).map((docPath) => docPath.split('/')[1]);
}

describe('one order after another', () => {
  test('the account, then its browser: one record holds the base and the browser\'s part', async (t) => {
    const lane = await signupLane(t);

    await lane.created(UID);
    const answer = await lane.browser(UID, SIGNUP);

    assert.deepStrictEqual(answer, { agreed: true });
    assertWhole(await lane.record(UID));
    assert.deepStrictEqual([...(await lane.all()).keys()].filter((docPath) => docPath.startsWith('users/')), [`users/${UID}`]);
  });

  test('the browser first: its request makes the whole record, and the account\'s event changes nothing but runs the brand\'s hook', async (t) => {
    const lane = await signupLane(t, { files: { 'hooks/auth/on-create.js': COUNTS_ACCOUNTS } });

    await lane.browser(UID, SIGNUP);
    const before = await lane.record(UID);
    assertWhole(before);

    await lane.created(UID);

    assert.deepStrictEqual(await lane.record(UID), before);
    assert.deepStrictEqual(lane.omega.hookRan, [UID]);
  });

  test('the account\'s event a second time leaves the agreement, the attribution and the API key', async (t) => {
    const lane = await signupLane(t);

    await lane.created(UID);
    await lane.browser(UID, SIGNUP);
    const before = await lane.record(UID);

    await lane.created(UID);

    assert.deepStrictEqual(await lane.record(UID), before);
  });

  test('the account\'s event never comes: the browser\'s request makes the whole record, and each mail goes out once', async (t) => {
    const lane = await signupLane(t);

    await lane.browser(UID, SIGNUP);
    await lane.work(UID);

    assertWhole(await lane.record(UID));
    assertMailedOnce(await lane.mails(UID), lane);
  });

  test('the browser\'s request never comes: the record is whole, not agreed and not finished, with no job and no mail', async (t) => {
    const lane = await signupLane(t);

    await lane.created(UID);

    const record = await lane.record(UID);
    assertBase(record);
    assert.strictEqual(record.consent.legal.status, 'revoked');
    assert.strictEqual(record.flags.signupProcessed, false);
    assert.strictEqual(record.metadata.tag, 'auth:on-create');
    assert.deepStrictEqual(await jobsOf(lane), []);
    assert.deepStrictEqual(await lane.mails(UID), []);
  });

  test('the request again once the work is done: the same answer, one job, each mail once', async (t) => {
    const lane = await signupLane(t);

    await lane.created(UID);
    await lane.browser(UID, SIGNUP);
    await lane.work(UID);
    const answer = await lane.browser(UID, SIGNUP);
    await lane.work(UID);

    assert.deepStrictEqual(answer, { agreed: true });
    assert.deepStrictEqual(await jobsOf(lane), [UID]);
    assert.strictEqual((await lane.job(UID)).status, 'completed', 'the second request starts no work again');
    assertMailedOnce(await lane.mails(UID), lane);
  });

  test('a request without the ticks, then one with them: the second agrees and finishes', async (t) => {
    const lane = await signupLane(t);
    const { consent: _ticks, ...unticked } = SIGNUP;

    await lane.created(UID);
    const first = await lane.browser(UID, unticked);
    const between = await lane.record(UID);
    const jobsBetween = await jobsOf(lane);
    const second = await lane.browser(UID, SIGNUP);

    assert.deepStrictEqual(first, { agreed: false });
    assert.strictEqual(between.consent.legal.status, 'revoked');
    assert.strictEqual(between.flags.signupProcessed, false);
    assert.deepStrictEqual(jobsBetween, [], 'no work for a person who has not agreed');
    assert.deepStrictEqual(second, { agreed: true });
    assertWhole(await lane.record(UID));
    assert.deepStrictEqual(await jobsOf(lane), [UID]);
  });

  test('a finished account signs in again: the last active time, the address and the browser change, and nothing else', async (t) => {
    const lane = await signupLane(t);
    await lane.created(UID);
    await lane.browser(UID, SIGNUP);
    await lane.work(UID);
    const before = await lane.record(UID);
    const job = await lane.job(UID);

    // Two hours on: the stamp is a whole second, and the case is about it moving
    const later = Date.now() + 2 * 60 * 60 * 1000;
    t.mock.timers.enable({ apis: ['Date'], now: later });
    const [{ body }] = await lane.requests([[UID, {
      body: { context: { referrer: 'https://search.example/' } },
      headers: { 'x-forwarded-for': '198.51.100.7', 'user-agent': 'Mozilla/5.0 (Another Browser)' },
    }]]);

    assert.deepStrictEqual(body, { agreed: true });
    const { activity, metadata, ...rest } = await lane.record(UID);
    const { activity: _activity, metadata: metadataBefore, ...restBefore } = before;
    assert.strictEqual(activity.geolocation.ip, '198.51.100.7');
    assert.strictEqual(activity.client.userAgent, 'Mozilla/5.0 (Another Browser)');
    assert.strictEqual(metadata.updated.timestampUNIX, Math.floor(later / 1000));
    assert.deepStrictEqual(metadata.created, metadataBefore.created);
    assert.deepStrictEqual(rest, restBefore);
    assert.deepStrictEqual(await lane.job(UID), job, 'and its work is not started again');
  });
});

describe('two at the same moment', () => {
  test('the account\'s event and the browser\'s request: one record, agreed and finished', async (t) => {
    const lane = await signupLane(t);
    meetAtReads(lane.admin, 2, [`users/${UID}`]);

    await Promise.all([lane.created(UID), lane.browser(UID, SIGNUP)]);

    assertWhole(await lane.record(UID));
    assert.deepStrictEqual(await jobsOf(lane), [UID]);
  });

  test('the browser\'s request twice: one job, each mail once, and both are told yes', async (t) => {
    const lane = await signupLane(t);
    await lane.created(UID);
    meetTwice(lane);

    const answers = await lane.requests([[UID, { body: SIGNUP }], [UID, { body: SIGNUP }]]);
    await lane.work(UID);

    assert.deepStrictEqual(answers, [{ status: 200, body: { agreed: true } }, { status: 200, body: { agreed: true } }]);
    assert.deepStrictEqual(await jobsOf(lane), [UID]);
    assertWhole(await lane.record(UID));
    assertMailedOnce(await lane.mails(UID), lane);
  });

  test('a browser with the ticks and one without: the account ends agreed and finished', async (t) => {
    const lane = await signupLane(t);
    await lane.created(UID);
    meetTwice(lane);

    const answers = await lane.requests([[UID, { body: SIGNUP }], [UID, { body: { context: SIGNUP.context } }]]);

    assert.deepStrictEqual(answers.map(({ status }) => status), [200, 200]);
    assert.deepStrictEqual(answers[0].body, { agreed: true });
    assertWhole(await lane.record(UID));
    assert.deepStrictEqual(await jobsOf(lane), [UID]);
  });

  test('a payment written while the request runs: the plan stays', async (t) => {
    const lane = await signupLane(t);
    await lane.created(UID);

    // A payment lands at each look the request takes at the record. It is not waited for there: a
    // transaction holds the record, and the payment goes in once it lets go.
    const payments = [];
    const paid = { subscription: { product: { id: 'premium', name: 'Premium' }, status: 'active' } };
    aroundReads(lane.admin, {
      after: async (docPath) => {
        if (docPath === `users/${UID}`) payments.push(lane.admin.firestore().doc(docPath).set(paid, { merge: true }));
      },
    });

    await lane.browser(UID, SIGNUP);
    assert.ok(payments.length > 0, 'a payment came in between');
    await Promise.all(payments);

    const record = await lane.record(UID);
    assert.deepStrictEqual(record.subscription.product, paid.subscription.product);
    assert.deepStrictEqual([record.consent.legal.status, record.flags.signupProcessed], ['granted', true]);
  });
});
