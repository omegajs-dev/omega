/**
 * The TRACKING consent record (`core/js/libs/tracking-consent.js`): what the
 * banner writes and every gate reads.
 *
 * It lives under `trackingConsent`, NOT `consent`: that key is the signup form's
 * LEGAL consent (`libs/auth/forms.js`, read by the backend signup route), so a
 * shared key would read a tracking answer as a revoked terms agreement.
 */
const assert = require('node:assert/strict');
const { describe, test, casePage } = require('@omega.js/web/test');
const path = require('node:path');
const { CORE_DIR } = require('../../lib/web-target.js');

const ENTRY = path.join(CORE_DIR, 'js', 'libs', 'tracking-consent.js');

/** A visitor's browser in one region, over what it already stored, on its first page load. */
async function visitor({ timeZone, stored = {} }) {
  const { load, call, page } = await casePage({ timeZone });
  await load({ consent: ENTRY });
  await call(({ omega }, blob) => { omega.storage.set('', blob); }, stored);

  return {
    call,
    /** The next page load, in the same browser; `timeZone` is where the visitor has travelled to. */
    nextLoad: async (moved = timeZone) => {
      await page.emulateTimezone(moved);
      await page.reload();
      await load({ consent: ENTRY });
    },
  };
}

describe('tracking-consent', () => {
  test('no decision, opt-out region: both categories granted, and it is not a decision', async () => {
    const { call } = await visitor({ timeZone: 'America/New_York' });
    const seen = await call(({ consent }) => ({ decided: consent.hasTrackingDecision(), inEffect: consent.getTrackingConsent() }));

    assert.strictEqual(seen.decided, false, 'nobody has answered: the banner still shows');
    assert.deepStrictEqual(seen.inEffect, {
      analytics: true,
      marketing: true,
      region: 'opt-out',
      timestamp: null,
      version: 1,
    });
  });

  test('no decision, opt-in region: nothing is granted', async () => {
    const { call } = await visitor({ timeZone: 'Europe/Berlin' });
    const seen = await call(({ consent }) => ({ decided: consent.hasTrackingDecision(), inEffect: consent.getTrackingConsent() }));

    assert.strictEqual(seen.decided, false);
    assert.deepStrictEqual(seen.inEffect, {
      analytics: false,
      marketing: false,
      region: 'opt-in',
      timestamp: null,
      version: 1,
    });
  });

  test('a saved answer is stored whole and honored on the next load', async () => {
    const { call, nextLoad } = await visitor({ timeZone: 'Europe/Berlin' });

    const { written, stored } = await call(({ consent, omega }) => ({
      written: consent.setTrackingConsent({ analytics: true, marketing: false }),
      stored: omega.storage.get('trackingConsent'),
    }));

    assert.strictEqual(written.analytics, true);
    assert.strictEqual(written.marketing, false);
    assert.strictEqual(written.region, 'opt-in', 'the record remembers where it was made');
    assert.strictEqual(written.version, 1);
    assert.match(written.timestamp, /^\d{4}-\d{2}-\d{2}T/, 'an ISO timestamp, not a Date object');

    // Stored under `trackingConsent`, which is the path other packages read.
    assert.deepStrictEqual(stored, written);

    // The next page load reads it back instead of re-applying the region default,
    // which in an opt-in region would silently revoke what was just granted.
    await nextLoad();
    const second = await call(({ consent }) => ({ decided: consent.hasTrackingDecision(), inEffect: consent.getTrackingConsent() }));

    assert.strictEqual(second.decided, true);
    assert.deepStrictEqual(second.inEffect, written);
  });

  test('an answer survives a region the visitor is no longer in', async () => {
    const { call, nextLoad } = await visitor({ timeZone: 'Europe/Berlin' });
    await call(({ consent }) => { consent.setTrackingConsent({ analytics: false, marketing: false }); });

    // Travelling does not re-grant anything: the ANSWER wins over the default.
    await nextLoad('America/New_York');
    const second = await call(({ consent }) => ({
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      decided: consent.hasTrackingDecision(),
      inEffect: consent.getTrackingConsent(),
    }));

    assert.strictEqual(second.zone, 'America/New_York', 'precondition: the browser itself moved');
    assert.strictEqual(second.decided, true);
    assert.strictEqual(second.inEffect.analytics, false);
    assert.strictEqual(second.inEffect.marketing, false);
  });

  test('a record from an older version is no decision at all', async () => {
    const { call } = await visitor({
      timeZone: 'Europe/Berlin',
      stored: {
        trackingConsent: { analytics: true, marketing: true, region: 'opt-in', timestamp: '2026-01-01T00:00:00.000Z', version: 0 },
      },
    });
    const seen = await call(({ consent }) => ({ decided: consent.hasTrackingDecision(), inEffect: consent.getTrackingConsent() }));

    assert.strictEqual(seen.decided, false, 'a version bump re-prompts');
    assert.strictEqual(seen.inEffect.analytics, false, 'and grants nothing until it is answered again');
  });

  test('clearing the decision puts the region default back', async () => {
    const { call } = await visitor({ timeZone: 'Europe/Berlin' });
    const seen = await call(({ consent, omega }) => {
      consent.setTrackingConsent({ analytics: true, marketing: true });
      const before = consent.hasTrackingDecision();
      const now = consent.clearTrackingDecision();
      return { before, now, decided: consent.hasTrackingDecision(), keys: Object.keys(omega.storage.get()) };
    });

    assert.strictEqual(seen.before, true, 'precondition: there was an answer to clear');
    assert.strictEqual(seen.decided, false, 'reopening the banner is a fresh question');
    assert.strictEqual(seen.now.analytics, false);
    assert.deepStrictEqual(seen.keys, [], 'nothing of the answer stays stored');
  });

  test('listeners are told what is in effect, and one throwing never costs the others', async () => {
    const { call } = await visitor({ timeZone: 'Europe/Berlin' });
    const { first, all } = await call(({ consent }) => {
      const heard = [];
      consent.onTrackingConsentChange(() => { throw new Error('a listener with a bug'); });
      consent.onTrackingConsentChange((record) => heard.push(record));
      const unsubscribe = consent.onTrackingConsentChange((record) => heard.push({ second: record.analytics }));

      consent.setTrackingConsent({ analytics: true, marketing: false });
      const told = [...heard];

      unsubscribe();
      consent.setTrackingConsent({ analytics: false, marketing: false });

      return { first: told, all: heard };
    });

    assert.strictEqual(first.length, 2, 'the throw did not stop the notification');
    assert.strictEqual(first[0].analytics, true);
    assert.strictEqual(first[0].marketing, false);
    assert.deepStrictEqual(first[1], { second: true });

    assert.strictEqual(all.length, 3, 'an unsubscribed listener stops hearing');
    assert.strictEqual(all[2].analytics, false);
  });

  test('the signup form\'s legal `consent` key is never touched', async () => {
    // captureSignupConsent (libs/auth/forms.js) writes `consent: { legal, marketing }`
    // and the backend signup route interprets THAT shape. A tracking record written
    // over it would read as a revoked terms agreement.
    const legal = {
      legal: { granted: true, text: 'I agree to the Terms' },
      marketing: { granted: false, text: 'Send me email' },
    };

    const { call } = await visitor({ timeZone: 'Europe/Berlin', stored: { consent: legal } });
    const seen = await call(({ consent, omega }) => {
      const decided = consent.hasTrackingDecision();
      consent.setTrackingConsent({ analytics: true, marketing: true });
      consent.clearTrackingDecision();
      return { decided, stored: omega.storage.get('consent') };
    });

    assert.strictEqual(seen.decided, false, 'a legal consent is not a tracking decision');
    assert.deepStrictEqual(seen.stored, legal, 'writing AND clearing the tracking record leave the legal one exactly as it was');
  });
});
