/**
 * Test: Context logging, the ONE identity tag and the local timestamp.
 *
 * Every ctx line carries `[@omega.js/backend:<module>]`, the module being the
 * invocation's function name; the invocation id and any log prefix follow it.
 *
 * In production Cloud Logging stamps every entry, so the tag opens the line. Nothing
 * stamps a local run, so there a short `[HH:MM:SS]` bracket comes first.
 *
 * The only stand-ins are the sinks the logger writes to: `console`, and the
 * process's own writers.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, captureConsole, captureWrites } = require('@omega.js/backend/test');
const Context = require('../../../dist/omega/context.js');
const { bootOmega } = require('../../lib/_boot-omega.js');
const { signalEnv, productionEnv } = require('../../lib/_signal-env.js');
const { omegaOn } = require('../../lib/_staged-omega.js');

// The console methods a case records, by their raw arguments.
const RECORDED = ['log', 'error'];

// [HH:MM:SS] followed by the identity tag.
const LOCAL_LINE = /^\[\d{2}:\d{2}:\d{2}\] \[@omega\.js\/backend:/;

describe('ctx.log carries the [@omega.js/backend:<module>] identity tag', () => {
  test('ctx-log-opens-with-the-identity-tag', async (t) => {
    const { omega } = await emulator();
    const ctx = new Context(omega, {}, { functionName: 'user-signup' });

    const calls = captureConsole(t, RECORDED, { raw: true });
    ctx.log('Created user');

    assert.strictEqual(calls.log[0][0].endsWith(`[@omega.js/backend:user-signup] ${ctx.id}:`), true, calls.log[0][0]);
    assert.strictEqual(calls.log[0][1], 'Created user');
  });

  test('outside-production-the-line-opens-with-a-local-timestamp', async (t) => {
    const { omega } = await emulator();
    const ctx = new Context(omega, {}, { functionName: 'user-signup' });

    // The suite's own environment is non-production: that IS the local branch.
    assert.strictEqual(ctx.isProduction(), false, 'the suite must run outside production for this test');

    const calls = captureConsole(t, RECORDED, { raw: true });
    ctx.log('Created user');

    const prefix = calls.log[0][0];

    // Nothing stamps a plain local run, so the logger does it.
    assert.strictEqual(LOCAL_LINE.test(prefix), true, `local line should open with [HH:MM:SS] then the tag, got: ${prefix}`);
    assert.strictEqual(prefix.endsWith(`[@omega.js/backend:user-signup] ${ctx.id}:`), true, prefix);
  });

  test('in-production-the-tag-stands-alone-no-timestamp-bracket', async (t) => {
    const { omega } = await emulator();
    const ctx = new Context(omegaOn(omega, productionEnv()), {}, { functionName: 'user-signup' });

    assert.strictEqual(ctx.isProduction(), true, 'the production branch was not reached');

    const calls = captureConsole(t, RECORDED, { raw: true });
    ctx.log('Created user');

    const prefix = calls.log[0][0];

    // Cloud Logging stamps the entry; a hand-written time would be a second one.
    assert.strictEqual(prefix, `[@omega.js/backend:user-signup] ${ctx.id}:`, prefix);
    assert.strictEqual(/^\[\d{2}:\d{2}:\d{2}\]/.test(prefix), false, `production line carries a timestamp: ${prefix}`);
    assert.strictEqual(/^\[\d{4}-\d{2}-\d{2}T/.test(prefix), false, `production line carries a timestamp: ${prefix}`);
  });

  test('under-the-emulator-the-line-is-stamped-like-any-local-run', async (t) => {
    const { omega } = await emulator();
    // An emulator run is a DEVELOPMENT lane, and the boot names the input
    // from exactly that ambient answer: no lane's `testing` is on this
    // instance's env, so this does not duplicate the local-run case.
    const own = omegaOn(omega, signalEnv({ FUNCTIONS_EMULATOR: 'true' }));
    const ctx = new Context(own, {}, { functionName: 'user-signup' });

    // The emulator's `>` functions prefix carries no time, so emulator lines
    // are stamped exactly like any other non-production run.
    assert.strictEqual(own.getEnvironment(), 'development', 'the emulator branch must resolve as development');

    const calls = captureConsole(t, RECORDED, { raw: true });
    ctx.log('Created user');

    const prefix = calls.log[0][0];
    assert.strictEqual(LOCAL_LINE.test(prefix), true, `emulator line should open with [HH:MM:SS], got: ${prefix}`);
    assert.strictEqual(prefix.endsWith(`[@omega.js/backend:user-signup] ${ctx.id}:`), true, prefix);
  });

  test('a-log-prefix-follows-the-tag', async (t) => {
    const { omega } = await emulator();
    const ctx = new Context(omega, {}, { functionName: 'cron' });

    ctx.setLogPrefix('cron/daily()');

    const calls = captureConsole(t, RECORDED, { raw: true });
    ctx.log('Starting...');

    assert.strictEqual(calls.log[0][0].endsWith(`[@omega.js/backend:cron] ${ctx.id} cron/daily():`), true, calls.log[0][0]);
  });

  test('every-level-carries-the-same-tag', async (t) => {
    const { omega } = await emulator();
    const ctx = new Context(omega, {}, { functionName: 'user-signup' });

    const calls = captureConsole(t, RECORDED, { raw: true });
    ctx.error('Something broke');

    assert.strictEqual(calls.error[0][0].endsWith(`[@omega.js/backend:user-signup] ${ctx.id}:`), true, calls.error[0][0]);
    assert.strictEqual(LOCAL_LINE.test(calls.error[0][0]), true, `every level gets the local stamp: ${calls.error[0][0]}`);
    assert.strictEqual(calls.error[0][1], 'Something broke');
  });
});

describe('ctx.notice() in production', () => {
  test('on-a-custom-server-writes-one-entry-marked-notice', (t) => {
    // This backend loads no functions library, and Cloud Logging reads the mark off its output
    const ctx = new Context(bootOmega(undefined, { projectType: 'custom', env: productionEnv() }), {}, { functionName: 'user-signup' });
    assert.strictEqual(ctx.isProduction(), true, 'the production branch was not reached');

    const written = captureWrites(t);
    ctx.notice('Plan changed');
    written.stop();

    const entries = written.stdout.join('').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepStrictEqual(entries.map(({ severity }) => severity), ['NOTICE']);
    assert.match(JSON.stringify(entries[0]), /Plan changed/);
  });
});
