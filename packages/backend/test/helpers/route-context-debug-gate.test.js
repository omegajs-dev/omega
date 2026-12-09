/**
 * Test: `debug` is an opt-in level
 * ([#230](https://github.com/Omega-JS-Stack/omega/issues/230)).
 *
 * Every other level writes unconditionally. `debug` writes NOTHING unless
 * `OMEGA_DEBUG` is set in the environment — that is what makes "demote it to
 * debug" a real reduction rather than a rename: nothing is deleted, it is one
 * env var away.
 *
 * The only stand-in here is `console` (the sink the logger writes to); the ctx is
 * a real one, a real Context.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, withEnv, captureConsole } = require('@omega.js/backend/test');
const Context = require('../../dist/omega/context.js');

// The console methods a case records, by their raw arguments.
const RECORDED = ['log', 'debug', 'warn', 'error'];

// Run the thunk with the debug switch in a known state. The logger reads it live
// on every line, so flipping the var IS the switch.
const withDebug = (value, fn) => withEnv({ OMEGA_DEBUG: value }, fn);

describe('ctx.debug writes only when OMEGA_DEBUG is set', () => {
  test('debug-is-silent-by-default', async (t) => {
    const { omega } = await emulator();
    const ctx = new Context(omega, {}, { functionName: 'debug-gate' });

    const calls = captureConsole(t, RECORDED, { raw: true });
    withDebug(undefined, () => {
      ctx.debug('a big payload', { secret: 'sauce' });
    });

    assert.strictEqual(calls.debug.length, 0, 'a debug line must not reach console.debug by default');
    assert.strictEqual(calls.log.length, 0, 'a debug line must not fall through to console.log either');
  });

  test('debug-writes-when-omega-debug-is-set', async (t) => {
    const { omega } = await emulator();
    const ctx = new Context(omega, {}, { functionName: 'debug-gate' });

    const calls = captureConsole(t, RECORDED, { raw: true });
    withDebug('1', () => {
      ctx.debug('a big payload', { secret: 'sauce' });
    });

    assert.strictEqual(calls.debug.length, 1, 'OMEGA_DEBUG should let the line through');
    assert.strictEqual(calls.debug[0][0].endsWith(`[@omega.js/backend:debug-gate] ${ctx.id}:`), true, calls.debug[0][0]);
    assert.strictEqual(calls.debug[0][1], 'a big payload', calls.debug[0][1]);
  });

  test('every-other-level-is-untouched-by-the-gate', async (t) => {
    const { omega } = await emulator();
    const ctx = new Context(omega, {}, { functionName: 'debug-gate' });

    const calls = captureConsole(t, RECORDED, { raw: true });
    withDebug(undefined, () => {
      ctx.log('log line');
      ctx.warn('warn line');
      ctx.error('error line');
    });

    assert.strictEqual(calls.log.length, 1, 'ctx.log must still write with the debug gate closed');
    assert.strictEqual(calls.warn.length, 1, 'ctx.warn must still write with the debug gate closed');
    assert.strictEqual(calls.error.length, 1, 'ctx.error must still write with the debug gate closed');
  });
});
