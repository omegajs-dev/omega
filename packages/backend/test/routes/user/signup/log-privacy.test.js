/**
 * Test: routes/user/signup/post log privacy
 * The two signup log lines name the account and the SHAPE of what moved, never the payload.
 * Contract:
 *   - `signup(): Starting` logs the uid and the settings' top-level key names, not the
 *     consent records, the request IP, or the attribution the payload carries.
 *   - `signup(): Writing user record` logs the uid and the record's top-level key names:
 *     buildUserRecord() keeps the doc's `api` keys, so the whole record would log a private key.
 * keyNames is pure; the route runs on a real instance over a project of the case's own on the
 * emulator, and the assertions read every line its ctx wrote.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const post = loadHandler(require.resolve('../../../../dist/omega/routes/user/signup/post.js'));
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');
const { recordingResponse } = require('../../../lib/_route-harness.js');

const { keyNames } = require('../../../../dist/omega/routes/user/signup/record-fields.js');

const LEAKED_KEY = 'sk_test_fake_leak';
const LEAKED_IP = '203.0.113.7';

// The merged shape buildUserRecord() writes: the existing doc's api keys survive into it.
const USER_RECORD = {
  auth: { uid: 'user-632', email: 'recipient@test.dev' },
  api: { clientId: 'client-632', privateKey: LEAKED_KEY },
  consent: { marketing: { status: 'granted', ip: LEAKED_IP } },
  attribution: { source: 'newsletter' },
  flags: { signupProcessed: true },
};

// A signup request payload carrying the same kind of material.
const SETTINGS = {
  uid: 'user-632',
  api: { privateKey: LEAKED_KEY },
  consent: { marketing: { granted: true, ip: LEAKED_IP } },
  attribution: { source: 'newsletter' },
  context: { client: { ip: LEAKED_IP } },
};

async function captureStartingLine() {
  // The account has signed up already, so the route answers right after the line under test
  const { admin } = await ownFirestore({ docs: { [`users/${SETTINGS.uid}`]: USER_RECORD } });
  const omega = ownOmega({ admin });
  const res = recordingResponse();
  const { ctx, logs } = ownContext(omega, { req: { method: 'POST', headers: {}, query: {}, body: {} }, res });
  const user = { authenticated: true, auth: { uid: SETTINGS.uid, email: 'recipient@test.dev' }, roles: {} };

  await post({ ctx, omega, user, data: SETTINGS });

  assert.strictEqual(res.sent.code, 400, 'the route read the account');
  assert.match(res.sent.body, /^Signup has already been processed/);

  return logs.find((line) => line.includes('signup(): Starting'));
}

describe('routes/user/signup/post log privacy', () => {
  test('starting-line-names-the-uid-and-the-shape-only', async () => {
    const line = await captureStartingLine();

    assert.ok(line, 'no signup(): Starting line was logged');
    assert.ok(line.includes('user-632'), `line does not name the account: ${line}`);
    assert.ok(line.includes('consent'), `line lost the payload shape: ${line}`);
  });

  test('starting-line-never-serializes-the-settings-payload', async () => {
    const line = await captureStartingLine();

    assert.ok(!line.includes('privateKey'), `nested payload serialized into the line: ${line}`);
    assert.ok(!line.includes(LEAKED_KEY), `private key written to the line: ${line}`);
    assert.ok(!line.includes(LEAKED_IP), `request IP written to the line: ${line}`);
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
