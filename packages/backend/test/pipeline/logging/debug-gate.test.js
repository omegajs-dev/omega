/**
 * Test: `debug` is an opt-in level.
 *
 * Every other level writes unconditionally. `debug` writes NOTHING unless
 * `OMEGA_DEBUG` is set in the instance's env: that is what makes "demote it to
 * debug" a real reduction rather than a rename: nothing is deleted, it is one
 * env var away.
 *
 * The only stand-in here is `console` (the sink the logger writes to); the ctx is
 * a real Context, on an instance of the case's own.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, ownEnv, captureConsole } = require('@omega.js/backend/test');
const Context = require('../../../dist/omega/context.js');
const { omegaOn } = require('../../lib/_staged-omega.js');

// The console methods a case records, by their raw arguments.
const RECORDED = ['log', 'debug', 'warn', 'error'];

/** A ctx on an instance of the case's own, its debug switch at `debug`. */
async function ctxWithDebug(debug) {
  const { omega } = await emulator();

  return new Context(omegaOn(omega, ownEnv({ OMEGA_DEBUG: debug })), {}, { functionName: 'debug-gate' });
}

describe('ctx.debug writes only when OMEGA_DEBUG is set', () => {
  test('debug-is-silent-by-default', async (t) => {
    const ctx = await ctxWithDebug(undefined);

    const calls = captureConsole(t, RECORDED, { raw: true });
    ctx.debug('a big payload', { secret: 'sauce' });

    assert.strictEqual(calls.debug.length, 0, 'a debug line must not reach console.debug by default');
    assert.strictEqual(calls.log.length, 0, 'a debug line must not fall through to console.log either');
  });

  test('debug-writes-when-omega-debug-is-set', async (t) => {
    const ctx = await ctxWithDebug('1');

    const calls = captureConsole(t, RECORDED, { raw: true });
    ctx.debug('a big payload', { secret: 'sauce' });

    assert.strictEqual(calls.debug.length, 1, 'OMEGA_DEBUG should let the line through');
    assert.strictEqual(calls.debug[0][0].endsWith(`[@omega.js/backend:debug-gate] ${ctx.id}:`), true, calls.debug[0][0]);
    assert.strictEqual(calls.debug[0][1], 'a big payload', calls.debug[0][1]);
  });

  test('every-other-level-is-untouched-by-the-gate', async (t) => {
    const ctx = await ctxWithDebug(undefined);

    const calls = captureConsole(t, RECORDED, { raw: true });
    ctx.log('log line');
    ctx.warn('warn line');
    ctx.error('error line');

    assert.strictEqual(calls.log.length, 1, 'ctx.log must still write with the debug gate closed');
    assert.strictEqual(calls.warn.length, 1, 'ctx.warn must still write with the debug gate closed');
    assert.strictEqual(calls.error.length, 1, 'ctx.error must still write with the debug gate closed');
  });
});
