/**
 * What the providers are told of a sign-in and of a sign-up. No event names the
 * person: GA4's `user_id` is the derived one `@omega.js/client` has set for every
 * event of the page, so a raw uid in an event would make them a second person.
 * The one place the uid stays is the dedupe id of `sign_up`, which the backend's
 * half sends too and which only the ad platforms are handed.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, PAGE_CONFIG } = require('@omega.js/web/test');

const { brandPage } = require('../lib/brand-page.js');
const { CORE_DIR } = require('../lib/web-target.js');

const MODULES = {
  tracking: path.join(CORE_DIR, 'js', 'libs', 'auth', 'tracking.js'),
  pixels: path.join(__dirname, '..', 'lib', 'page', 'pixels.js'),
};

describe('analytics-auth-events', () => {
  test('a sign-in and a sign-up carry how they were made and no uid, but for the id both halves of a sign-up share', async () => {
    const { call } = await brandPage({
      // An opt-out region grants everything; a denied category is consent/gating.test.js.
      timeZone: 'America/New_York',
      modules: MODULES,
      config: PAGE_CONFIG,
    });

    const told = await call(({ tracking, pixels }) => {
      pixels.install();
      tracking.trackLogin('email');
      tracking.trackSignup('google', { uid: 'RAW-uid-1' });
      return pixels.told;
    });

    assert.deepStrictEqual(told, [
      ['gtag', 'event', 'login', { method: 'email' }],
      ['fbq', 'trackCustom', 'Login', { method: 'email' }],
      ['ttq', 'track', 'Login', { method: 'email' }],
      ['gtag', 'event', 'sign_up', { method: 'google' }],
      ['fbq', 'track', 'CompleteRegistration', { method: 'google' }, { eventID: 'sign_up.RAW-uid-1' }],
      ['ttq', 'track', 'CompleteRegistration', { method: 'google' }, { event_id: 'sign_up.RAW-uid-1' }],
    ]);
  });
});
