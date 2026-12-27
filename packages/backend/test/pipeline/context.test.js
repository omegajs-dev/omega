/**
 * Test: the Context: its shape outside HTTP (an event, a cron job), and the
 * response door, report() plus respond()'s one-door error path
 *
 * The Sentry rule: server faults (>= 500) capture automatically, client faults
 * (4xx) never do, and no per-call flag exists. The wire side of respond(error)
 * (status, body, omega-properties header) is the route round-trip suites'.
 *
 * Every case builds its Context on a REAL Omega instance booted from the
 * bundled fixture (test/lib/_boot-omega.js). The cases of a signed-in request
 * alone read a project of their own on the emulator.
 */
const Context = require('../../dist/omega/context.js');
const { User } = require('../../dist/omega/helpers/account.js');
const { Omega: ClientOmega } = require('@omega.js/client');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { bootOmega } = require('../lib/_boot-omega.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega } = require('../lib/_own-omega.js');
const { buildUser, recordingResponse } = require('../lib/_route-harness.js');
const { idTokenOf } = require('../lib/_signup-lane.js');
const assert = require('node:assert/strict');
const { describe, test, captureConsole } = require('@omega.js/backend/test');

let booted = null;
const omega = () => (booted = booted || bootOmega());

// Run a thunk with a recording Sentry transport injected (the transport is the
// external boundary: the seam the framework itself null-checks in production
// when Sentry is disabled), restoring the original afterward.
function withSentryRecorder(instance, fn) {
  const captured = [];
  const original = instance.sentry;

  instance.sentry = { captureException: (e) => captured.push(e) };

  try {
    return fn(captured);
  } finally {
    instance.sentry = original;
  }
}

describe('Context shape + report() + one-door error semantics', () => {
  test('a-context-with-no-request-is-signed-out-with-no-input', async () => {
    const ctx = new Context(omega());

    assert.strictEqual(ctx.request, null, 'no req means no request');
    assert.strictEqual(ctx.user instanceof User, true, 'ctx.user is a User');
    assert.strictEqual(ctx.user.authenticated, false, 'signed out');
    assert.strictEqual(ctx.user.plan, 'basic');
    assert.strictEqual(ctx.data, undefined, 'data waits for the pipeline');

    ctx.data = { name: 'set' };
    assert.strictEqual(ctx.data.name, 'set');
  });

  test('the-query-wins-over-the-body-a-list-whole-and-the-body-stays-as-sent', async () => {
    const dataOf = (query) => {
      const body = { ids: [1, 2, 3], filter: { name: 'kept' } };
      const { request } = new Context(omega(), { req: { method: 'POST', headers: {}, path: '', body, query } });

      request.data.filter.name = 'changed by the route';

      assert.deepStrictEqual(request.body, { ids: [1, 2, 3], filter: { name: 'kept' } }, 'request.data shares nothing with request.body');

      return request.data;
    };

    assert.strictEqual(dataOf({ ids: '9' }).ids, '9');
    assert.deepStrictEqual(dataOf({ ids: ['9'] }).ids, ['9'], 'a query that repeats the key');
  });

  test('a-body-of-raw-bytes-stays-out-of-the-request-data', async () => {
    // Cloud Functions hands an upload's body over as the bytes it received
    const body = Buffer.from('--x\r\nContent-Disposition: form-data; name="file"\r\n');
    const { request } = new Context(omega(), {
      req: { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x' }, path: '', body, query: { folder: 'a' } },
    });

    assert.deepStrictEqual(request.data, { folder: 'a' });
    assert.strictEqual(request.body, body, 'the body is the bytes as sent');
  });

  test('the-request-services-are-built-once-on-first-read', async () => {
    const ctx = new Context(omega());

    // Compared as booleans: each service holds the ctx, and a failed compare of it prints the env its instance runs on
    for (const name of ['usage', 'analytics', 'email', 'ai']) {
      const first = ctx[name];

      assert.strictEqual(ctx[name] === first, true, `one ctx.${name} per context`);
    }

    assert.strictEqual(ctx.usage.ctx === ctx, true, 'a request service is bound to its context');
  });

  test('authenticate-settles-once-per-request', async () => {
    const ctx = new Context(omega());

    const first = ctx.authenticate();
    const second = ctx.authenticate();

    assert.strictEqual(first, second, 'the second call is the first answer');

    const user = await first;

    assert.strictEqual(user, ctx.user, 'the answer is ctx.user');
    assert.strictEqual(user.authenticated, false, 'no credential, no account');
  });

  test('report-returns-decorated-error-without-sending', async () => {
    const ctx = new Context(omega());

    const error = ctx.report('Something broke', { code: 502 });

    if (!(error instanceof Error)) assert.fail('report() must return an Error');
    assert.strictEqual(error.message, 'Something broke');
    assert.strictEqual(error.code, 502);
    assert.strictEqual(typeof error.tag, 'string');
    assert.strictEqual(typeof error.usage, 'object');
  });

  test('report-clamps-codes-into-error-range', async () => {
    const ctx = new Context(omega());

    assert.strictEqual(ctx.report('x', { code: 200 }).code, 500);
    assert.strictEqual(ctx.report('x', { code: 999 }).code, 500);
    assert.strictEqual(ctx.report('x').code, 500);
    assert.strictEqual(ctx.report('x', { code: 429 }).code, 429);
  });

  test('report-preserves-an-existing-error-code-unless-overridden', async () => {
    const ctx = new Context(omega());

    const carried = errorWithCode('carried', 404);
    assert.strictEqual(ctx.report(carried).code, 404);

    const overridden = errorWithCode('overridden', 404);
    assert.strictEqual(ctx.report(overridden, { code: 410 }).code, 410);
  });

  test('server-faults-capture-to-sentry-automatically', async () => {
    const ctx = new Context(omega());

    withSentryRecorder(omega(), (captured) => {
      ctx.report('boom', { code: 500 });
      assert.strictEqual(captured.length, 1);
      assert.strictEqual(captured[0].message, 'boom');
    });
  });

  test('client-faults-never-capture-to-sentry', async () => {
    const ctx = new Context(omega());

    withSentryRecorder(omega(), (captured) => {
      ctx.report('bad input', { code: 400 });
      ctx.report('limited', { code: 429 });
      assert.strictEqual(captured.length, 0);
    });
  });

  test('report-survives-a-null-sentry-handle', async () => {
    const instance = omega();
    const ctx = new Context(instance);
    const original = instance.sentry;

    instance.sentry = null;
    try {
      const error = ctx.report('no sentry wired', { code: 503 });
      assert.strictEqual(error.code, 503);
    } finally {
      instance.sentry = original;
    }
  });

  test('the-context-carries-no-second-name-for-what-it-hands-a-route', async () => {
    const ctx = new Context(omega());

    assert.strictEqual(ctx.errorify, undefined);
    assert.strictEqual(ctx.errorManager, undefined);
    assert.strictEqual(ctx.logProd, undefined);
    assert.strictEqual(ctx.parseRepo, undefined);
    assert.strictEqual(ctx.getHeaderIp, undefined);
    assert.strictEqual(ctx.ref, undefined, 'ctx.req/res/omega replace ctx.ref');
    assert.strictEqual(ctx.getUser, undefined, 'ctx.user replaces getUser()');
    assert.strictEqual(ctx.Manager, undefined, 'ctx.omega replaces ctx.Manager');
    assert.strictEqual(ctx.resolvedUser, undefined, 'authenticate() settles once instead');
    assert.strictEqual(ctx.constant, undefined, 'the pastTime constant is gone');
    assert.strictEqual(ctx.settings, undefined, 'ctx.data replaces ctx.settings');
    assert.strictEqual(ctx.parseMultipartFormData, undefined, 'parseMultipart() replaces it');
  });
});

describe('ctx.forUser(): the same request, for somebody else', () => {
  /** The ctx of a request `caller` is signed in to. */
  function requestOf(caller) {
    const req = { method: 'POST', headers: {}, path: '/accounts', query: {}, body: {} };
    const ctx = new Context(omega(), { req, res: recordingResponse() }, { functionName: 'accounts' });

    // Where authenticate() lands the caller
    ctx._services.user = buildUser({ auth: { uid: caller } });

    return ctx;
  }

  test('lines written in turns each name their own account, and the first ctx still names the caller', (t) => {
    const ctx = requestOf('caller-1');
    ctx.setLogPrefix('walk()');
    const ada = ctx.forUser('ada');
    const grace = ctx.forUser('grace');
    const lines = captureConsole(t);

    for (const one of [ada, grace, ctx, ada, ctx, grace]) one.log('here');

    // Without the time a local line opens with
    assert.deepStrictEqual(
      lines.map((line) => line.replace(/^\[[\d:]+\] /, '')),
      ['ada', 'grace', 'caller-1', 'ada', 'caller-1', 'grace'].map((uid) => `[@omega.js/backend:accounts] ${ctx.id} uid=${uid} walk(): here`),
    );
  });

  test('the request, the caller, the usage counter and the answer are the same ones', () => {
    const ctx = requestOf('caller-1');
    const others = [ctx.forUser('ada'), ctx.forUser('grace')];

    // Compared as booleans, since a failed compare of a part prints the env its instance runs on, and
    // read off the others first, since a counter is built on its first read
    for (const part of ['usage', 'user', 'request', 'res']) {
      assert.deepStrictEqual(others.map((other) => other[part] === ctx[part]), [true, true], `one ${part}`);
    }
    assert.strictEqual(ctx.user.uid, 'caller-1');
  });

  test('no id, or the one it names already, answers the same ctx', () => {
    const ctx = requestOf('caller-1');
    const ada = ctx.forUser('ada');

    assert.deepStrictEqual([undefined, null, 'caller-1'].map((uid) => ctx.forUser(uid) === ctx), [true, true, true]);
    assert.deepStrictEqual([undefined, null, 'ada'].map((uid) => ada.forUser(uid) === ada), [true, true, true]);
  });

  test('ctx.uid is the account the lines name, and null with nobody', () => {
    const ctx = requestOf('caller-1');

    assert.deepStrictEqual([ctx.uid, ctx.forUser('ada').uid, new Context(omega()).uid], ['caller-1', 'ada', null]);
  });
});

describe('the profile of a request\'s person', () => {
  // An account with no name and no picture
  const ADA = { uid: 'ada-lovelace', email: 'ada@example.com' };
  const API_KEY = 'the-api-key-of-the-case';

  /** Who `ctx.user` is on a request that carries the credential `bearerOf` answers for the case's project. */
  async function personBehind(bearerOf) {
    const { admin, projectId } = await ownFirestore({
      docs: { [`users/${ADA.uid}`]: { auth: { ...ADA }, api: { clientId: 'client-of-ada', privateKey: API_KEY } } },
      authUsers: [{ ...ADA, emailVerified: true }],
    });
    const req = { method: 'GET', headers: { authorization: `Bearer ${bearerOf(projectId)}` }, path: '', query: {}, body: {} };
    const ctx = new Context(ownOmega({ admin }), { req });
    await ctx.authenticate();

    return ctx.user;
  }

  test('a-person-with-no-picture-has-the-one-a-page-shows-them', async () => {
    const { profile } = await personBehind((projectId) => idTokenOf(ADA, projectId));
    const onPage = new ClientOmega().auth._identity({ ...ADA, displayName: null, photoURL: null, emailVerified: true, providerData: [] });

    assert.strictEqual(new URL(profile.photoURL).hostname, 'ui-avatars.com');
    assert.deepStrictEqual([profile.displayName, profile.photoURL], [onPage.displayName, onPage.photoURL]);
  });

  test('a-request-with-an-api-key-has-an-empty-profile', async () => {
    const user = await personBehind(() => API_KEY);

    assert.strictEqual(user.uid, ADA.uid, 'the key names the account');
    assert.deepStrictEqual(user.profile, { displayName: null, photoURL: null, emailVerified: false });
  });
});
