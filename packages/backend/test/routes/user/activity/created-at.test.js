/**
 * Test: the moment POST /user/activity stamps on an agreement. One given at the sign-up is
 * as old as the account, to its creation second rounded down; one given on the terms page
 * is given now.
 *
 * The real route over a project of the case's own on the emulators. The account's record is
 * the emulator's own but for its creation time: the Admin SDK drops the milliseconds the
 * case is about, so the read that hands the record over puts them back.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const { ensureUserDoc } = require('../../../../dist/omega/libraries/user-doc.js');
const post = loadHandler(require.resolve('../../../../dist/omega/routes/user/activity/post.js'));
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');
const { recordingResponse } = require('../../../lib/_route-harness.js');
const { person } = require('../../../lib/_signup-lane.js');

const UID = 'late-second';
const SECOND = { timestamp: '2023-11-14T22:13:20.000Z', timestampUNIX: 1700000000 };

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

/** The record of an account made late in SECOND, once it has agreed to both boxes from `source`. */
async function agreed(source) {
  const { admin: own, read } = await ownFirestore({ docs: { 'meta/stats': { users: { total: 0 } } }, authUsers: [person(UID)] });
  const admin = createdAt(own, '2023-11-14T22:13:20.900Z');
  const omega = ownOmega({ admin, cwd: path.join(mkTmp('omega-signup-'), 'dist'), env: { TEST_EXTENDED_MODE: undefined } });
  const res = recordingResponse();
  const { ctx } = ownContext(omega, { req: { method: 'POST', headers: {}, query: {}, body: {} }, res });

  const { doc } = await ensureUserDoc({ ctx, admin, uid: UID, tag: 'auth:on-create' });
  await post({ ctx, omega, user: { ...doc, authenticated: true }, data: { consent: { source, legal: { granted: true, text: 'Terms' }, marketing: { granted: true, text: 'Mails' } } } });
  assert.deepStrictEqual(res.sent.body, { agreed: true });

  return read(`users/${UID}`);
}

const pairOf = ({ timestamp, timestampUNIX }) => ({ timestamp, timestampUNIX });

describe('when an agreement was given', () => {
  test('the record and an agreement of the sign-up name the account\'s second, rounded down', async () => {
    const { metadata, consent } = await agreed('signup');

    assert.deepStrictEqual(metadata.created, SECOND);
    assert.deepStrictEqual(pairOf(consent.legal.grantedAt), SECOND);
    assert.deepStrictEqual(pairOf(consent.marketing.grantedAt), SECOND);
  });

  test('an agreement of the terms page names the present', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-05T12:00:00.000Z') });

    const { metadata, consent } = await agreed('agree');

    const now = { timestamp: '2026-03-05T12:00:00.000Z', timestampUNIX: 1772712000 };
    assert.deepStrictEqual(metadata.created, SECOND);
    assert.deepStrictEqual({ ...pairOf(consent.legal.grantedAt), source: consent.legal.grantedAt.source }, { ...now, source: 'agree' });
    assert.deepStrictEqual(pairOf(consent.marketing.grantedAt), now);
  });
});
