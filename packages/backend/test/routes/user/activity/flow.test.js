const { TEST_ACCOUNTS } = require('../../../../dist/test/test-accounts.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { TICKS, ACTIVITY } = require('../../../lib/_signup-lane.js');

// SSOT: Affiliate code from referrer account definition
const REFERRER_AFFILIATE_CODE = TEST_ACCOUNTS.referrer.properties.affiliate.code;

const LEGAL_TEXT = 'I agree to the Terms of Service and Privacy Policy.';
const MARKETING_TEXT = 'Send me product updates and newsletters. You can unsubscribe anytime.';

/** Both boxes of the sign-up page, as its request carries them. */
const consentOf = (legal, marketing) => ({ source: 'signup', legal: { granted: legal, text: LEGAL_TEXT }, marketing: { granted: marketing, text: MARKETING_TEXT } });

/** Send the browser's one request as a seeded account, and answer whether its person has agreed. */
async function send(persona, body) {
  const { http } = await emulator();
  const response = await http.as(persona).post(ACTIVITY, body);
  assertSuccess(response, `POST ${ACTIVITY} should succeed: ${JSON.stringify(response)}`);

  return response.data.agreed;
}

/** The record of a seeded account. */
async function recordOf(persona) {
  const { accounts, firestore } = await emulator();

  return firestore.get(`users/${accounts[persona].uid}`);
}

/** Wait until the function that does the slow work of an account's sign-up has done it. */
async function worked(t, persona) {
  const { accounts, firestore } = await emulator();
  await t.waitFor(async () => {
    const job = await firestore.get(`users-signups/${accounts[persona].uid}`);
    assert.strictEqual(job?.status, 'completed', `the job of ${persona}: ${JSON.stringify(job)}`);
  }, { timeout: SPAWN_TIMEOUT, interval: 250 });
}

/** The uids on the referrer's list. */
const referred = async () => (await recordOf('referrer')).affiliate.referrals.map(({ uid }) => uid);

/**
 * Test Suite: POST /user/activity on the running stack: the browser's one request over the
 * web, and the function its job starts. The accounts are the ones the seed made for it, each
 * a person who has not agreed yet. The orders the steps may come in are orders.test.js's.
 */
describe('a sign-up through the browser\'s one request', () => {
  test('a caller who is not signed in is refused', async () => {
    const { http } = await emulator();

    assertError(await http.as('none').post(ACTIVITY, { consent: TICKS }), 401);
  });

  test('a referral code nobody has is no error, and credits nobody', async (t) => {
    const { accounts } = await emulator();

    assert.strictEqual(await send('signup-referred-invalid', { consent: TICKS, attribution: { affiliate: { code: 'INVALID_CODE_12345' } } }), true);
    await worked(t, 'signup-referred-invalid');

    assert.strictEqual((await referred()).includes(accounts['signup-referred-invalid'].uid), false);
  });

  test('a referral goes on the referrer\'s list once, however often the browser asks', async (t) => {
    const { accounts } = await emulator();
    const { uid } = accounts['signup-referred'];
    const touch = (clickIds, url) => ({
      tags: { utm_source: 'test', utm_medium: 'referral', utm_campaign: 'signup-test' }, clickIds, referrer: 'https://google.com', timestamp: '2026-08-01T00:00:00.000Z', url, page: '/',
    });
    const body = {
      consent: TICKS,
      attribution: {
        affiliate: { code: REFERRER_AFFILIATE_CODE, timestamp: '2026-08-01T00:00:00.000Z', url: `https://example.com/?ref=${REFERRER_AFFILIATE_CODE}`, page: '/' },
        first: touch({}, 'https://example.com/?utm_source=test'),
        last: touch({ gclid: 'G-SIGNUP-1' }, 'https://example.com/?utm_source=test&gclid=G-SIGNUP-1'),
      },
      context: { referrer: 'https://google.com', landingPage: 'https://example.com/' },
    };

    assert.strictEqual(await send('signup-referred', body), true);
    await worked(t, 'signup-referred');
    assert.strictEqual(await send('signup-referred', body), true, 'a second one finds its work done');

    assert.deepStrictEqual((await referred()).filter((on) => on === uid), [uid]);

    const { attribution, activity, flags } = await recordOf('signup-referred');
    assert.strictEqual(attribution.affiliate.code, REFERRER_AFFILIATE_CODE);
    assert.strictEqual(attribution.first.tags.utm_campaign, 'signup-test');
    assert.strictEqual(attribution.first.referrer, 'https://google.com');
    assert.strictEqual(attribution.last.clickIds.gclid, 'G-SIGNUP-1');
    assert.deepStrictEqual([activity.referrer, activity.landingPage], ['https://google.com', 'https://example.com/']);
    assert.strictEqual(flags.signupProcessed, true);
  });

  test('a throwaway address signs up, and credits nobody', async (t) => {
    const { accounts } = await emulator();

    assert.strictEqual(await send('signup-referred-disposable', { consent: TICKS, attribution: { affiliate: { code: REFERRER_AFFILIATE_CODE } } }), true);
    await worked(t, 'signup-referred-disposable');

    assert.strictEqual((await referred()).includes(accounts['signup-referred-disposable'].uid), false);
  });
});

describe('what an agreement leaves on the record', () => {
  test('both boxes ticked: the exact words, the server\'s time, and no time of the browser', async () => {
    const consent = consentOf(true, true);
    // An absurdly old time of the browser's own, which the server never reads
    consent.legal.timestamp = '2000-01-01T00:00:00.000Z';
    consent.marketing.timestamp = '2000-01-01T00:00:00.000Z';

    assert.strictEqual(await send('consent-granted', { consent }), true);

    const { consent: { legal, marketing }, metadata } = await recordOf('consent-granted');
    const given = (text) => ({ timestamp: metadata.created.timestamp, timestampUNIX: metadata.created.timestampUNIX, source: 'signup', text });
    const { ip: _legalIp, ...legalGiven } = legal.grantedAt;
    const { ip: _marketingIp, ...marketingGiven } = marketing.grantedAt;

    assert.deepStrictEqual([legal.status, marketing.status], ['granted', 'granted']);
    assert.deepStrictEqual(legalGiven, given(LEGAL_TEXT), 'given as the account was made');
    assert.deepStrictEqual(marketingGiven, given(MARKETING_TEXT));
    assert.deepStrictEqual([marketing.revokedAt.timestamp, marketing.revokedAt.source], [null, null], 'every leaf is there, and empty');
  });

  test('the marketing box not ticked: a refusal of its own, with its time', async () => {
    assert.strictEqual(await send('consent-declined', { consent: consentOf(true, false) }), true);

    const { consent: { legal, marketing } } = await recordOf('consent-declined');

    assert.deepStrictEqual([legal.status, marketing.status], ['granted', 'revoked']);
    assert.deepStrictEqual([marketing.grantedAt.timestamp, marketing.grantedAt.source, marketing.grantedAt.text], [null, null, null], 'never granted, whatever words came along');
    assert.strictEqual(marketing.revokedAt.source, 'signup');
    assert.strictEqual(typeof marketing.revokedAt.timestampUNIX, 'number');
  });

  test('no boxes, or a word that is not yes, is no agreement: the account stays unfinished', async () => {
    const { http, accounts, firestore } = await emulator();
    const loose = { source: 'signup', legal: { granted: 'maybe', text: LEGAL_TEXT }, marketing: { granted: false, text: MARKETING_TEXT } };

    assert.strictEqual(await send('consent-missing', {}), false);
    // Refused by its schema or read as no: either way nobody has agreed
    const answer = await http.as('consent-missing').post(ACTIVITY, { consent: loose });

    assert.notStrictEqual(answer.data?.agreed, true);
    const { consent, flags } = await recordOf('consent-missing');
    assert.deepStrictEqual([consent.legal.status, consent.legal.grantedAt.timestamp], ['revoked', null]);
    assert.strictEqual(flags.signupProcessed, false);
    assert.strictEqual(await firestore.exists(`users-signups/${accounts['consent-missing'].uid}`), false);
  });

  // An account whose sign-up was never finished: it agreed long ago, and its browser
  // holds no ticks.
  test('an agreement on the record stays as it was given, and the account is finished', async () => {
    const { accounts, firestore } = await emulator();
    const stored = (text) => ({ status: 'granted', grantedAt: { timestamp: '2025-01-01T00:00:00.000Z', timestampUNIX: 1735689600, source: 'signup', ip: null, text } });
    const consent = { legal: stored('Legacy legal grant'), marketing: { ...stored('Legacy marketing grant'), revokedAt: { timestamp: null, timestampUNIX: null, source: null, ip: null, text: null } } };
    await firestore.set(`users/${accounts['consent-preserve'].uid}`, { consent }, { merge: true });

    assert.strictEqual(await send('consent-preserve', {}), true);

    const record = await recordOf('consent-preserve');
    assert.deepStrictEqual(record.consent, consent);
    assert.strictEqual(record.flags.signupProcessed, true);
  });

  test('a browser cannot say it is a service: a source that is none of the two is refused', async () => {
    const { http } = await emulator();

    assertError(await http.as('consent-granted').post(ACTIVITY, { consent: { ...consentOf(true, true), source: 'service' } }), 400);
  });
});

describe('what a sign-up leaves alone', () => {
  test('the plan, the role, the API keys and the brand\'s own fields stay, and the browser\'s part goes beside them', async () => {
    const { accounts, firestore } = await emulator();
    const { uid } = accounts['signup-merge'];
    const before = await firestore.get(`users/${uid}`);
    await firestore.set(`users/${uid}`, {
      subscription: { product: { id: 'pro', name: 'Pro' }, status: 'active' },
      roles: { admin: true },
      attribution: { affiliate: { code: 'PARTIALONLY' } },
      myCustomIntegration: { slackWebhook: 'https://hooks.example/XXX' },
    }, { merge: true });
    const trackingConsent = { analytics: true, marketing: false, region: 'opt-in', timestamp: '2026-08-01T00:00:00.000Z', version: 1 };

    await send('signup-merge', {
      consent: consentOf(true, false),
      attribution: {
        first: { tags: { utm_source: 'newsletter' }, referrer: 'https://news.example/', page: '/' },
        last: { tags: { utm_source: 'meta' }, clickIds: { fbclid: 'FB1' }, page: '/pricing' },
      },
      trackingConsent,
    });

    const record = await firestore.get(`users/${uid}`);
    assert.deepStrictEqual(record.api, before.api);
    assert.strictEqual(record.affiliate.code, before.affiliate.code);
    assert.strictEqual(record.subscription.product.id, 'pro');
    assert.strictEqual(record.roles.admin, true);
    assert.strictEqual(record.myCustomIntegration.slackWebhook, 'https://hooks.example/XXX');

    const { affiliate, first, last } = record.attribution;
    assert.strictEqual(affiliate.code, 'PARTIALONLY', 'the request named none');
    assert.deepStrictEqual([first.tags.utm_source, first.referrer], ['newsletter', 'https://news.example/']);
    assert.deepStrictEqual([last.tags.utm_source, last.clickIds.fbclid], ['meta', 'FB1']);
    assert.deepStrictEqual([affiliate.url, first.url, last.referrer], [null, null, null], 'a field nobody filled is there, and empty');
    assert.deepStrictEqual(record.trackingConsent, trackingConsent, 'as the browser sent it, beside the agreement');
  });
});
