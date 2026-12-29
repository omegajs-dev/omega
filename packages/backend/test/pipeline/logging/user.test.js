/**
 * Test: the user projection the request pipeline logs.
 *
 * The user document carries `api.privateKey`, a live credential, and log retention
 * keeps a line long after its request is gone. So the middleware's "User (...)" line
 * carries a projection built by allow-list: id, plan id/status, roles.
 *
 * The projection is pure (a doc in, a small object out), so it runs directly here,
 * against the REAL account schema's shape. What `authenticate({ debug: true })` adds
 * runs over a project of the case's own, and whom the front of a request's lines
 * names is read off whole requests.
 */
const redaction = require('../../../dist/omega/helpers/log-redaction.js');
const { USER_SCHEMA } = require('../../../dist/vendor/account/index.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, writeTree } = require('@omega.js/backend/test');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { ADMIN, ownBackend, frontsOf, assertNoneHolds } = require('../../lib/_request-lines.js');
const { idTokenOf } = require('../../lib/_signup-lane.js');

const { projectUserForLog } = redaction;

// The secret the leak was about, plus its sibling under api/.
const PRIVATE_KEY = 'sk_live_275_private_key_value';
const CLIENT_ID = 'e3f1c0de-0000-4000-8000-000000000275';

// A user doc in the shape the middleware reads off ctx.user: the fields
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

// Everything the projection could possibly emit, as one string: the leak test
// is "does the credential appear anywhere in what gets logged", not "is it on
// the key I remembered to check".
function serialize(value) {
  return JSON.stringify(value);
}

describe('Pipeline user log projection: no credential reaches a log line', () => {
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

describe('Whom the front of a request\'s lines names', () => {
  const READER = 'reader-1';
  const DOCS = { [`users/${READER}`]: userDoc({ auth: { uid: READER, email: 'reader@example.com' }, subscription: { product: { id: 'basic' }, status: 'active' } }), ...ADMIN.docs };

  // The line of the caller, the first after the sign-in, and the last one before the route's own
  const CALLER = 'Middleware.process(): User (';
  const LAST_BEFORE_THE_ROUTE = 'Middleware.process(): Resolved settings';

  /** Where the one line that holds `part` stands. */
  function at(lines, part) {
    const index = lines.findIndex((line) => line.includes(part));

    assert.notStrictEqual(index, -1, `no line holds "${part}": ${lines.join('\n')}`);
    return index;
  }

  test('somebody signed in: them, from the sign-in to the answer, and every line one request', async (t) => {
    const { ask } = await ownBackend(t, { docs: DOCS });

    const { status, text, lines } = await ask({ path: '/omega/user/subscription', key: PRIVATE_KEY });
    const fronts = frontsOf(lines);
    const signedIn = fronts.slice(at(lines, CALLER));

    assert.strictEqual(status, 200, text);
    assert.ok(at(lines, 'Sending response (200)') > at(lines, CALLER), 'the answer has its line');
    assert.deepStrictEqual(signedIn, signedIn.map(({ id }) => ({ id, uid: READER })));
    assert.deepStrictEqual([fronts[0].uid, new Set(fronts.map(({ id }) => id)).size], [undefined, 1], 'the lines before it carry the same request\'s id');
  });

  test('a visitor: nobody', async (t) => {
    const { ask } = await ownBackend(t);

    const { status, lines } = await ask({ path: '/omega/user' });

    assert.strictEqual(status, 401);
    assert.deepStrictEqual(frontsOf(lines).filter(({ uid }) => uid), []);
  });

  test('the admin key, which names no account: nobody', async (t) => {
    const { ask } = await ownBackend(t, { env: { OMEGA_ADMIN_KEY: 'admin-key-of-the-case' } });

    const { lines } = await ask({ path: '/omega/user', headers: { 'omega-admin-key': 'admin-key-of-the-case' } });

    assert.match(lines[at(lines, CALLER)], /"roles":\["admin"\]/, 'the key was taken');
    assert.deepStrictEqual(frontsOf(lines).filter(({ uid }) => uid), []);
  });

  // Whoever sends a request writes its headers
  for (const header of ['x-cloud-trace-context', 'function-execution-id']) {
    test(`a visitor whose ${header} says it is somebody: nobody, and the request goes by the first part of it`, async (t) => {
      const { ask } = await ownBackend(t);

      const { lines } = await ask({ path: '/omega/user', headers: { [header]: 'a1b2-c3 uid=eve/17;o=1' } });

      assert.deepStrictEqual(frontsOf(lines), lines.map(() => ({ id: 'a1b2-c3', uid: undefined })));
    });
  }

  /** A backend that holds READER and an admin. It answers `act(request)`: one request of the admin's, whose route has to name READER on every line. */
  async function adminsBackend(t) {
    const { admin, omega, ask } = await ownBackend(t, { docs: DOCS });
    const { admin: run } = await emulator();
    const realFetch = globalThis.fetch;

    await admin.auth().importUsers([{ uid: READER, email: 'reader@example.com' }]);
    // The sessions stand in the Realtime Database, of which the run has one
    admin.database = () => run.database();
    omega.cwd = writeTree({ 'defaults.js': 'export default () => ({ app: { all: { theme: { type: \'string\', default: \'dark\' } } } });\n' }, 'omega-user-log-');
    // A deletion asks the deployed backend to end the sessions, and the case has none
    t.mock.method(globalThis, 'fetch', async (address, init) => (
      new URL(address).origin === new URL(omega.getApiUrl()).origin ? Response.json({}) : realFetch(address, init)
    ));

    return async (request, { isPrinted = true } = {}) => {
      const { status, text, lines: written } = await ask({ ...request, key: ADMIN.key });
      // The client of the Realtime Database writes lines of its own
      const lines = written.filter((line) => !line.includes('@firebase/database'));
      const uids = frontsOf(lines).map(({ uid }) => uid);
      const routes = lines.map((line, index) => ({ line, uid: uids[index] })).slice(at(lines, LAST_BEFORE_THE_ROUTE) + 1);

      assert.strictEqual(status, 200, text);
      assert.strictEqual(routes.some(({ line }) => line.includes('Sending response (200)')), isPrinted, 'the answer has its line, but for one that is never printed');
      assert.deepStrictEqual(routes.filter(({ uid }) => uid !== READER), [], `every line of ${request.method} ${request.path} names the account it acts on`);
      assert.strictEqual(uids[at(lines, CALLER)], 'admin-1', 'and one line of the request names the admin');
    };
  }

  const ACTS = {
    'deletes it': { path: '/omega/user', method: 'DELETE', body: { uid: READER } },
    'ends its sessions': { path: '/omega/user/sessions', method: 'DELETE', body: { uid: READER } },
    'makes it a sign-in token': { path: '/omega/user/token', method: 'POST', body: { uid: READER } },
    'checks its connection': { path: `/omega/user/connections?provider=google&uid=${READER}`, method: 'GET' },
  };

  for (const [what, request] of Object.entries(ACTS)) {
    test(`an admin who ${what}: the account, on every line of the route`, async (t) => {
      const act = await adminsBackend(t);

      await act(request);
    });
  }

  test('an admin on the other routes that take a uid: the account too', async (t) => {
    const act = await adminsBackend(t);

    await act({ path: '/omega/user/api-keys', method: 'POST', body: { uid: READER } });
    await act({ path: `/omega/user/subscription?uid=${READER}`, method: 'GET' });
    await act({ path: `/omega/user/orders?uid=${READER}`, method: 'GET' });
    await act({ path: `/omega/user/sessions?uid=${READER}`, method: 'GET' }, { isPrinted: false });
    await act({ path: '/omega/user/settings/validate', method: 'POST', body: { uid: READER, defaultsPath: 'app', existingSettings: {}, newSettings: { theme: 'light' } } });
    await act({ path: '/omega/admin/users', method: 'PUT', body: { uid: READER, disabled: true } }, { isPrinted: false });
  });
});
