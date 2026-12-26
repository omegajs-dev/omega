/**
 * Test: the user projection the request pipeline logs.
 *
 * The user document carries `api.privateKey`, a live credential, and log retention
 * keeps a line long after its request is gone. So the middleware's "User (...)" line
 * carries a projection built by allow-list: id, plan id/status, roles.
 *
 * The projection is pure (a doc in, a small object out), so it runs directly here,
 * against the REAL account schema's shape. The wiring half is proven by the
 * emulator: every authenticated route suite round-trips through this same line.
 * What `authenticate({ debug: true })` adds runs over a project of the case's own.
 */
const redaction = require('../../dist/omega/helpers/log-redaction.js');
const { USER_SCHEMA } = require('../../dist/vendor/account/index.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');
const { assertNoneHolds } = require('../lib/_request-lines.js');
const { idTokenOf } = require('../lib/_signup-lane.js');

const { projectUserForLog } = redaction;

// The secret the leak was about, plus its sibling under api/.
const PRIVATE_KEY = 'sk_live_275_private_key_value';
const CLIENT_ID = 'e3f1c0de-0000-4000-8000-000000000275';

// A user doc in the shape the middleware reads off ctx.user — the fields
// the projection keeps, the credential it must drop, and enough neighbors to
// prove the allow-list is not just an `api` blocklist.
function userDoc(overrides) {
  return Object.assign({
    auth: { uid: 'uid-275', email: 'user-275@example.com', temporary: false },
    subscription: {
      product: { id: 'premium', name: 'Premium' },
      status: 'active',
      payment: { provider: 'stripe', orderId: 'sub_275', resourceId: 'cus_275' },
    },
    roles: { admin: false, betaTester: true, developer: false },
    affiliate: { code: 'aff275', referrals: [] },
    api: { clientId: CLIENT_ID, privateKey: PRIVATE_KEY },
  }, overrides);
}

// Everything the projection could possibly emit, as one string — the leak test
// is "does the credential appear anywhere in what gets logged", not "is it on
// the key I remembered to check".
function serialize(value) {
  return JSON.stringify(value);
}

describe('Pipeline user log projection — no credential reaches a log line', () => {
  test('the-private-key-never-reaches-the-projection', async () => {
    const projected = serialize(projectUserForLog(userDoc()));

    assert.strictEqual(projected.includes(PRIVATE_KEY), false, `api.privateKey leaked into the log line: ${projected}`);
    assert.strictEqual(projected.includes(CLIENT_ID), false, `api.clientId leaked into the log line: ${projected}`);
    assert.strictEqual(projected.includes('privateKey'), false, `the api key field survived: ${projected}`);
  });

  test('the-projection-is-id-plan-and-roles', async () => {
    const projection = projectUserForLog(userDoc());

    assert.deepStrictEqual(Object.keys(projection).sort(), ['id', 'plan', 'roles'], serialize(projection));
    assert.strictEqual(projection.id, 'uid-275');
    assert.deepStrictEqual(projection.plan, { id: 'premium', status: 'active' });
    assert.deepStrictEqual(projection.roles, ['betaTester']);
  });

  test('roles-carry-names-only-never-values', async () => {
    // `roles` is a $passthrough group, so a consumer can hang anything off
    // it, including something secret-shaped. Only the names of enabled
    // roles are emitted, so a value can never ride along.
    const projection = projectUserForLog(userDoc({
      roles: { admin: true, betaTester: false, internalToken: 'tok_275_secret' },
    }));

    assert.deepStrictEqual(projection.roles, ['admin'], serialize(projection.roles));
    assert.strictEqual(serialize(projection).includes('tok_275_secret'), false, serialize(projection));
  });

  test('a-new-secret-shaped-schema-field-cannot-opt-itself-in', async () => {
    // The allow-list is the guarantee: a field added to the account schema
    // tomorrow is absent from the log line until somebody adds it here on
    // purpose. Proven against the REAL schema's top-level groups.
    const doc = userDoc({ secrets: { webhookSigningKey: 'whsec_275_future_field' } });
    const projected = serialize(projectUserForLog(doc));

    assert.strictEqual(projected.includes('whsec_275_future_field'), false, projected);

    for (const group of Object.keys(USER_SCHEMA)) {
      if (group === 'auth' || group === 'subscription' || group === 'roles') continue;

      assert.strictEqual(projected.includes(`"${group}"`), false, `schema group "${group}" reached the log line: ${projected}`);
    }
  });

  test('an-incomplete-doc-projects-without-throwing', async () => {
    // The line logs before any route runs, so it must survive a user the
    // resolver never filled in (an unauthenticated or partial doc).
    assert.deepStrictEqual(projectUserForLog({}), { id: null, plan: { id: null, status: null }, roles: [] });
    assert.deepStrictEqual(projectUserForLog(undefined), { id: null, plan: { id: null, status: null }, roles: [] });
  });
});

describe('A route that asks authenticate() for its debug lines', () => {
  test('a-normal-line-holds-the-id-and-a-debug-line-alone-the-address', async () => {
    const caller = { uid: 'uid-275', email: 'quentin.featherstone@example.com' };
    const doc = userDoc({ auth: { ...caller }, personal: { name: { first: 'Quentin', last: 'Featherstone' } } });
    const { admin, projectId } = await ownFirestore({ docs: { [`users/${caller.uid}`]: doc }, authUsers: [{ ...caller, emailVerified: true }] });
    const req = { method: 'GET', headers: { authorization: `Bearer ${idTokenOf(caller, projectId)}` }, query: {}, body: {} };
    const { ctx, calls, logs } = ownContext(ownOmega({ admin }), { req });

    const user = await ctx.authenticate({ debug: true });

    assert.deepStrictEqual([user.authenticated, user.auth.uid, user.auth.email], [true, caller.uid, caller.email]);
    assert.ok(logs.some((line) => line.includes(caller.uid)), `a normal line holds the id: ${logs.join('\n')}`);
    assertNoneHolds(logs, ['quentin', 'featherstone', PRIVATE_KEY]);
    assert.ok(calls.some(({ level, line }) => level === 'debug' && line.includes(caller.email)), 'a debug line holds the address');
  });
});
