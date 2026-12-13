/**
 * Test: the Context: its shape outside HTTP, and the response door, report()
 * plus respond()'s one-door error path
 *
 * Covers:
 *   - A Context built with no req/res (an event, a cron job) has `request`
 *     null, a signed-out `User` as `ctx.user`, and `data` undefined until the
 *     pipeline sets it.
 *   - authenticate() settles ONCE per request: a second call is the same
 *     answer, never a second token verification.
 *   - report(e, {code}) decorates WITHOUT sending: returns an Error carrying
 *     code/tag/usage/schema, clamps codes into 400-599, works with no res
 *     (trigger/cron contexts).
 *   - The Sentry rule: server faults (>= 500) capture automatically; client
 *     faults (4xx) never do. No per-call flags exist.
 *   - respond(error) routes through the same machinery (one door): the wire
 *     side (status, body, omega-properties header) is pinned by the route
 *     round-trip suites; this file pins the factory/capture semantics.
 *
 * Every case builds its Context on a REAL Omega instance booted from the
 * bundled fixture (test/lib/_boot-omega.js), so the file runs with or
 * without an emulator.
 */
const Context = require('../../dist/omega/context.js');
const { User } = require('../../dist/omega/helpers/account.js');
const { bootOmega } = require('../lib/_boot-omega.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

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

  test('the-request-services-are-built-once-on-first-read', async () => {
    const ctx = new Context(omega());

    assert.strictEqual(ctx.usage, ctx.usage, 'one counter per context');
    assert.strictEqual(ctx.analytics, ctx.analytics, 'one analytics per context');
    assert.strictEqual(ctx.email, ctx.email, 'one email door per context');
    assert.strictEqual(ctx.ai, ctx.ai, 'one AI surface per context');
    assert.strictEqual(ctx.usage.ctx, ctx, 'a request service is bound to its context');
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

    const carried = Object.assign(new Error('carried'), { code: 404 });
    assert.strictEqual(ctx.report(carried).code, 404);

    const overridden = Object.assign(new Error('overridden'), { code: 404 });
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
