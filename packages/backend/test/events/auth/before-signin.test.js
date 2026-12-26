/**
 * Test: events/auth/before-signin.js: what the sign-in function does while Google waits.
 * It runs the brand's own hook, and with none it does nothing at all.
 *
 * What a hook gets, and that one may refuse a sign-in with its own message, is proven on the
 * wired function in test/runtime/functions.test.js; what its process loads in
 * test/boot/late-loads.test.js; its log lines in log-privacy.test.js.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const beforeSignIn = loadHandler(require.resolve('../../../dist/omega/events/auth/before-signin.js'));
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { aroundReads } = require('../../lib/_firestore-faults.js');

const UID = '_test-signin-uid';

describe('a sign-in of a brand with no hook', () => {
  test('reads and writes nothing', async () => {
    const own = await ownFirestore({ docs: { [`users/${UID}`]: { auth: { uid: UID }, activity: { geolocation: { ip: '192.0.2.1' } } } } });
    const omega = ownOmega({ admin: own.admin });
    const { ctx } = ownContext(omega);
    const reads = [];
    aroundReads(own.admin, { before: async (docPath) => { reads.push(docPath); } });

    await beforeSignIn({ ctx, omega, user: { uid: UID }, context: { ipAddress: '203.0.113.9', userAgent: 'test', locale: 'en-US' } });

    assert.deepStrictEqual(reads, []);
    assert.deepStrictEqual(await own.changed(), []);
  });
});
