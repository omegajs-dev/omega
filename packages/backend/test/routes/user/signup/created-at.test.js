/**
 * Test: the moment POST /user/signup stamps on the doc and on a granted consent is the
 * account's creation second, rounded down.
 *
 * The real route over a project of the case's own on the emulators. The account's record is
 * the emulator's own but for its creation time: the Admin SDK drops the milliseconds the
 * case is about, so the read that hands the record over puts them back.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const post = loadHandler(require.resolve('../../../../dist/omega/routes/user/signup/post.js'));
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');
const { recordingResponse } = require('../../../lib/_route-harness.js');

const UID = 'uid-late-second';
const EMAIL = 'late.second@example.com';

/** The project's admin, every account read off it created at `creationTime`. */
function createdAt(admin, creationTime) {
  return {
    ...admin,
    auth: () => {
      const auth = admin.auth();

      return { getUser: async (uid) => ({ ...(await auth.getUser(uid)).toJSON(), metadata: { creationTime } }) };
    },
  };
}

describe('routes/user/signup/post creation time', () => {
  test('the-doc-and-a-granted-consent-name-the-account-s-second-rounded-down', async () => {
    const { admin, read } = await ownFirestore({ docs: { [`users/${UID}`]: { auth: { uid: UID, email: EMAIL } } }, authUids: [UID] });
    // A captured email is written beside the functions folder, so the case has a folder of its own
    const omega = ownOmega({
      admin: createdAt(admin, '2023-11-14T22:13:20.900Z'),
      cwd: path.join(mkTmp('omega-signup-'), 'dist'),
      env: { TEST_EXTENDED_MODE: undefined },
    });
    const res = recordingResponse();
    const { ctx } = ownContext(omega, { req: { method: 'POST', headers: {}, query: {}, body: {} }, res });
    const user = { authenticated: true, auth: { uid: UID, email: EMAIL }, roles: {} };

    await post({ ctx, omega, user, data: { uid: UID, consent: { legal: { granted: true }, marketing: { granted: true } } } });
    assert.deepStrictEqual(res.sent.body, { signedUp: true });

    const { metadata, consent } = await read(`users/${UID}`);
    const second = { timestamp: '2023-11-14T22:13:20.000Z', timestampUNIX: 1700000000 };
    const pairOf = ({ timestamp, timestampUNIX }) => ({ timestamp, timestampUNIX });

    assert.deepStrictEqual(metadata.created, second);
    assert.deepStrictEqual(pairOf(consent.legal.grantedAt), second);
    assert.deepStrictEqual(pairOf(consent.marketing.grantedAt), second);
  });
});
