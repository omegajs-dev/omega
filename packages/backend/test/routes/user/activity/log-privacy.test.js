/**
 * Test: routes/user/activity/post log privacy: a normal run's lines name the account and
 * never hold what the request or the record carries.
 *
 * keyNames is pure; the route runs on a real instance over a project of the case's own on
 * the emulator, and the assertions read every line its ctx wrote.
 */
const path = require('node:path');
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const post = loadHandler(require.resolve('../../../../dist/omega/routes/user/activity/post.js'));
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');
const { recordingResponse } = require('../../../lib/_route-harness.js');
const { person } = require('../../../lib/_signup-lane.js');

const { keyNames } = require('../../../../dist/omega/helpers/log-redaction.js');

const UID = 'user-632';
const LEAKED_KEY = 'sk_test_fake_leak';
const LEAKED_IP = '203.0.113.7';
const LEAKED_TEXT = 'I agree to the terms of this very test';

// The record as it stands, its private key in it.
const USER_RECORD = {
  auth: { uid: UID, email: 'user-632@example.com' },
  api: { clientId: 'client-632', privateKey: LEAKED_KEY },
  consent: { legal: { status: 'revoked' }, marketing: { status: 'granted', ip: LEAKED_IP } },
  attribution: { source: 'newsletter' },
  flags: { signupProcessed: false },
};

describe('routes/user/activity/post log privacy', () => {
  test('no line of a sign-up holds the private key, the address of the request or what was agreed to', async () => {
    const own = await ownFirestore({ docs: { [`users/${UID}`]: USER_RECORD }, authUsers: [person(UID)] });
    const omega = ownOmega({ admin: own.admin, cwd: path.join(mkTmp('omega-signup-'), 'dist'), env: { TEST_EXTENDED_MODE: undefined, OMEGA_DEBUG: undefined } });
    const res = recordingResponse();
    const { ctx, logs } = ownContext(omega, { req: { method: 'POST', headers: { 'x-forwarded-for': LEAKED_IP }, query: {}, body: {} }, res });
    const data = { consent: { source: 'signup', legal: { granted: true, text: LEAKED_TEXT }, marketing: { granted: true, text: LEAKED_TEXT } }, context: {} };

    await post({ ctx, omega, user: { ...USER_RECORD, authenticated: true }, data });

    assert.deepStrictEqual(res.sent.body, { agreed: true }, 'the request wrote the agreement');
    const leaking = logs.filter((line) => [LEAKED_KEY, LEAKED_IP, LEAKED_TEXT].some((secret) => line.includes(secret)));
    assert.deepStrictEqual(leaking, []);
  });

  test('user-record-renders-as-key-names-never-values', async () => {
    const rendered = keyNames(USER_RECORD);

    assert.ok(rendered.includes('api'), `the record shape is gone: ${rendered}`);
    assert.ok(!rendered.includes('privateKey'), `a nested key leaked: ${rendered}`);
    assert.ok(!rendered.includes(LEAKED_KEY), `the private key leaked: ${rendered}`);
    assert.ok(!rendered.includes(LEAKED_IP), `the request IP leaked: ${rendered}`);
  });

  test('nothing-to-render-says-none', async () => {
    assert.strictEqual(keyNames({}), '(none)', 'an empty payload renders as (none)');
    assert.strictEqual(keyNames(null), '(none)', 'a missing payload renders as (none)');
  });
});
