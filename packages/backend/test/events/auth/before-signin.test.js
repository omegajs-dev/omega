/**
 * Test: events/auth/before-signin.js: what a sign-in stores on the user document.
 *
 * Its log lines are log-privacy.test.js's.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const beforeSignIn = loadHandler(require.resolve('../../../dist/omega/events/auth/before-signin.js'));
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { stamp } = require('../../../dist/omega/libraries/stamp.js');

const UID = '_test-signin-uid';

describe('before-signin stores the sign-in', () => {
  test('both-halves-of-the-update-stamp-name-the-same-second', async (t) => {
    const own = await ownFirestore();
    const omega = ownOmega({ admin: own.admin });
    const { ctx } = ownContext(omega);

    // Past the half second, where a rounded UNIX half would name the next one
    const second = Math.floor(Date.now() / 1000);
    t.mock.timers.enable({ apis: ['Date'], now: (second * 1000) + 700 });

    await beforeSignIn({ ctx, omega, user: { uid: UID }, context: { ipAddress: '203.0.113.9', userAgent: 'test', locale: 'en-US' } });

    const { metadata } = await own.read(`users/${UID}`);

    assert.deepStrictEqual(metadata.updated, stamp(second));
  });
});
