/**
 * Test: events.js, event trigger handler dispatch
 *
 * events.run() is the door every auth/firestore/cron trigger enters: resolve a
 * handler path, build the event's Context, run pre/post hooks around it, and
 * translate failures. All of that is decidable without an emulator —
 * the trigger PAYLOAD (snapshot/change/context) is just data the middleware
 * forwards, and the handler is a real file on disk here.
 *
 * What is NOT unit-testable and deliberately stays at the integration layer:
 * whether Firebase actually invokes these with the right payload (proven by
 * the events/* route suites against the real emulator).
 */
const fs = require('node:fs');
const path = require('node:path');
const events = require('../../dist/omega/events.js');
const { bootOmega } = require('../lib/_boot-omega.js');
const { settle } = require('../lib/_handler-cases.js');
const assert = require('node:assert/strict');
const { describe, test, writeTree, withEnv } = require('@omega.js/backend/test');

// Write a handler file and return its absolute path.
function handlerFile(source) {
  return path.join(writeTree({ 'handler.js': source }, 'omega-backend-events-'), 'handler.js');
}

// A REAL Omega instance (booted fresh from the bundled fixture) aimed at this
// case's events dir and hooks, with its capture handle recording every report()
// of a server fault: the real report() logs AND captures, returning the
// decorated Error, so `reported` is what went through the one door.
function makeOmega({ cwd, handlers } = {}) {
  const instance = bootOmega();

  instance.cwd = cwd || '/nonexistent-cwd';
  instance.handlers = handlers || {};
  instance.reported = [];
  instance.sentry = { captureException: (e) => instance.reported.push(e) };

  return instance;
}

// Run a trigger under a Cloud Functions target name: the event's Context takes
// its name from FUNCTION_TARGET, and the hook is keyed by that name.
const asFunction = (name, fn) => withEnv({ FUNCTION_TARGET: name }, fn);

// Run a thunk with a recording Sentry transport injected on the REAL omega —
// the same seam pipeline/context.test.js uses, so a trigger's capture is proven
// against the framework's actual chokepoint, not a stub of it.
async function withSentryRecorder(omega, fn) {
  const captured = [];
  const original = omega.sentry;

  omega.sentry = { captureException: (e) => captured.push(e) };

  try {
    // AWAITED inside the swap: a handler's throw lands after the first await in
    // events.run(), so restoring on the synchronous return would put the real
    // (null) transport back before the capture ever happened.
    await fn();
    return captured;
  } finally {
    omega.sentry = original;
  }
}

describe('events.run() handler dispatch + hooks', () => {
  // ─── Handler resolution ───
  test('an-absolute-handler-name-is-used-verbatim', async () => {
    const file = handlerFile('export default async () => "ran";');

    const outcome = await settle(events.run(makeOmega(), file, {}));

    assert.strictEqual(outcome.resolved, 'ran');
  });

  test('a-relative-handler-name-resolves-under-the-consumer-events-dir', async () => {
    const file = handlerFile('export default async () => "from-events-dir";');
    const cwd = path.dirname(path.dirname(file));
    fs.mkdirSync(path.join(cwd, 'events'), { recursive: true });
    fs.copyFileSync(file, path.join(cwd, 'events', 'users__on-create.js'));

    const outcome = await settle(
      events.run(makeOmega({ cwd }), 'users__on-create', {}),
    );

    assert.strictEqual(outcome.resolved, 'from-events-dir');
  });

  test('a-missing-handler-rejects-and-is-reported-not-swallowed', async () => {
    const omega = makeOmega();

    const outcome = await settle(events.run(omega, 'does/not/exist', {}));

    assert.strictEqual(outcome.rejected instanceof Error, true);
    assert.strictEqual(outcome.rejected.message.includes('Failed to load handler'), true);
    assert.strictEqual(outcome.rejected.cause.code, 'MODULE_NOT_FOUND', 'the require failure survives as the cause');
    assert.strictEqual(omega.reported.length, 1, 'the load failure goes through report(): logged AND captured');
    assert.strictEqual(omega.reported[0], outcome.rejected);
  });

  // ─── The context handed to a handler ───
  test('the-handler-receives-omega-ctx-and-the-event-payload', async () => {
    const file = handlerFile(`export default async (context) => ({
          hasOmega: !!context.omega,
          hasCtx: typeof context.ctx.log === 'function',
          noRequest: context.ctx.request === null,
          user: context.user,
          eventId: context.context && context.context.eventId,
          change: context.change,
          snapshot: context.snapshot,
        });`);
    const payload = {
      user: { uid: 'uid_1' },
      context: { eventId: 'evt_1' },
      change: { before: 'a', after: 'b' },
      snapshot: { id: 'doc_1' },
    };

    const outcome = await settle(events.run(makeOmega(), file, payload));

    assert.deepStrictEqual(outcome.resolved, {
      hasOmega: true,
      hasCtx: true,
      noRequest: true,
      user: { uid: 'uid_1' },
      eventId: 'evt_1',
      change: { before: 'a', after: 'b' },
      snapshot: { id: 'doc_1' },
    });
  });

  test('event-keys-absent-from-the-payload-arrive-undefined-not-missing', async () => {
    const file = handlerFile(`export default async (context) => Object.keys(context).sort().join(',');`);

    const outcome = await settle(events.run(makeOmega(), file, {}));

    assert.strictEqual(outcome.resolved, 'change,context,ctx,omega,snapshot,user');
  });

  // ─── Hooks ───
  test('the-named-hook-runs-pre-then-handler-then-post', async () => {
    const order = [];
    const file = handlerFile('export default async () => "handled";');
    const omega = makeOmega({
      handlers: { 'users/on-create': async (context, phase) => order.push(phase) },
    });

    const outcome = await asFunction('users/on-create', () => settle(events.run(omega, file, {})));

    assert.deepStrictEqual(order, ['pre', 'post']);
    assert.strictEqual(outcome.resolved, 'handled');
  });

  test('only-the-hook-registered-under-this-events-name-runs', async () => {
    const called = [];
    const file = handlerFile('export default async () => "handled";');
    const omega = makeOmega({
      handlers: {
        'users/on-create': async () => called.push('mine'),
        'users/on-delete': async () => called.push('theirs'),
      },
    });

    await asFunction('users/on-create', () => settle(events.run(omega, file, {})));

    assert.deepStrictEqual(called, ['mine', 'mine']);
  });

  test('a-throwing-pre-hook-blocks-the-handler', async () => {
    const file = handlerFile('export default async () => { throw new Error("handler ran"); };');
    const omega = makeOmega({
      handlers: {
        'users/on-create': async (context, phase) => {
          if (phase === 'pre') throw new Error('blocked by pre hook');
        },
      },
    });

    const outcome = await asFunction('users/on-create', () => settle(events.run(omega, file, {})));

    assert.strictEqual(outcome.rejected.message, 'blocked by pre hook');
  });

  // ─── Failure translation ───
  test('a-plain-handler-error-rejects-and-is-reported', async () => {
    const file = handlerFile('export default async () => { throw new Error("handler blew up"); };');
    const omega = makeOmega();

    const outcome = await settle(events.run(omega, file, {}));

    assert.strictEqual(outcome.rejected.message, 'handler blew up', 'the rejection value is the handler\'s own error');
    assert.strictEqual(omega.reported.length, 1, 'a thrown trigger error is a server fault, reported');
    assert.strictEqual(omega.reported[0], outcome.rejected);
  });

  test('an-auth-style-error-rethrows-untouched-and-unreported', async () => {
    // The HttpsError shape verbatim: its constructor sets `httpErrorCode`
    // from the code, which is how a deliberate block is recognized here.
    const file = handlerFile(`export default async () => {
          const e = new Error('permission-denied');
          e.code = 'permission-denied';
          e.httpErrorCode = { canonicalName: 'PERMISSION_DENIED', status: 403 };
          throw e;
        };`);
    const omega = makeOmega();

    const outcome = await settle(events.run(omega, file, {}));

    assert.strictEqual(outcome.rejected.code, 'permission-denied');
    assert.strictEqual(omega.reported.length, 0, 'a blocking auth error is not a framework fault');
  });

  test('a-string-code-server-fault-is-reported-not-mistaken-for-a-block', async () => {
    // ENOENT, ECONNREFUSED, messaging/invalid-token: a string `.code` is a
    // SERVER fault. respond.js parseInts it to NaN and lands it on the 500
    // lane, so a trigger must report it too.
    const file = handlerFile(`export default async () => {
          const e = new Error('ENOENT: no such file or directory');
          e.code = 'ENOENT';
          throw e;
        };`);
    const omega = makeOmega();

    const outcome = await settle(events.run(omega, file, {}));

    assert.strictEqual(outcome.rejected.message.includes('ENOENT'), true);
    assert.strictEqual(omega.reported.length, 1, 'a string-code system error is a framework fault, reported');
    assert.strictEqual(omega.reported[0], outcome.rejected);
  });

  test('a-numeric-4xx-code-error-rethrows-unreported', async () => {
    const file = handlerFile(`export default async () => {
          const e = new Error('bad request');
          e.code = 400;
          throw e;
        };`);
    const omega = makeOmega();

    const outcome = await settle(events.run(omega, file, {}));

    assert.strictEqual(outcome.rejected.code, 400, 'the client-fault code survives untouched');
    assert.strictEqual(omega.reported.length, 0, 'an explicit 4xx is the client lane, never captured');
  });

  test('a-numeric-5xx-code-error-is-reported', async () => {
    const file = handlerFile(`export default async () => {
          const e = new Error('upstream exploded');
          e.code = 503;
          throw e;
        };`);
    const omega = makeOmega();

    const outcome = await settle(events.run(omega, file, {}));

    assert.strictEqual(omega.reported.length, 1, 'a 5xx code is a server fault, exactly as respond.js rules it');
    assert.strictEqual(omega.reported[0], outcome.rejected);
  });

  test('an-httpErrorCode-error-also-rethrows-unreported', async () => {
    const file = handlerFile(`export default async () => {
          const e = new Error('unauthenticated');
          e.httpErrorCode = { status: 401 };
          throw e;
        };`);
    const omega = makeOmega();

    const outcome = await settle(events.run(omega, file, {}));

    assert.strictEqual(outcome.rejected.message, 'unauthenticated');
    assert.strictEqual(omega.reported.length, 0);
  });

  // ─── The capture seam, against the real omega ───
  test('a-thrown-trigger-error-captures-to-sentry', async () => {
    const omega = bootOmega();

    const file = handlerFile('export default async () => { throw new Error("trigger blew up"); };');

    const captured = await withSentryRecorder(omega, () => settle(events.run(omega, file, {})));

    assert.strictEqual(captured.length, 1, 'an event trigger that throws reaches Sentry, same as a 5xx route');
    assert.strictEqual(captured[0].message, 'trigger blew up');
  });

  test('a-handler-that-will-not-load-captures-to-sentry', async () => {
    const omega = bootOmega();

    const captured = await withSentryRecorder(omega, () => settle(events.run(omega, '/nonexistent/handler/path', {})));

    assert.strictEqual(captured.length, 1);
    assert.strictEqual(captured[0].message.includes('Failed to load handler'), true);
  });

  test('a-blocking-auth-error-never-reaches-sentry', async () => {
    const omega = bootOmega();

    const file = handlerFile(`export default async () => {
          const e = new Error('permission-denied');
          e.code = 'permission-denied';
          e.httpErrorCode = { canonicalName: 'PERMISSION_DENIED', status: 403 };
          throw e;
        };`);

    const captured = await withSentryRecorder(omega, () => settle(events.run(omega, file, {})));

    assert.strictEqual(captured.length, 0, 'the trigger\'s 4xx lane never captures: the same rule respond.js runs');
  });

  test('a-string-code-system-error-still-reaches-sentry', async () => {
    const omega = bootOmega();

    const file = handlerFile(`export default async () => {
          const e = new Error('connect ECONNREFUSED');
          e.code = 'ECONNREFUSED';
          throw e;
        };`);

    const captured = await withSentryRecorder(omega, () => settle(events.run(omega, file, {})));

    assert.strictEqual(captured.length, 1, 'a string .code is not a block, so the server fault reaches Sentry');
    assert.strictEqual(captured[0].message.includes('ECONNREFUSED'), true);
  });

  test('a-synchronous-handler-return-value-resolves-too', async () => {
    const file = handlerFile('export default () => ({ ok: true });');

    const outcome = await settle(events.run(makeOmega(), file, {}));

    assert.deepStrictEqual(outcome.resolved, { ok: true });
  });
});
