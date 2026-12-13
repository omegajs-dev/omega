// Build-layer tests for lib/logger-lite.js: runtime logger surface + serialization.
// File-transport behavior needs a real Electron `app`, so it lives in the main-layer
// suite. Here: the module shape, the renderer-side serialization, and the
// outside-Electron fallback (console-only), the parts that need no running Electron.

const path = require('path');
const fs   = require('fs');
const os   = require('os');
const assert = require('node:assert/strict');
const { describe, test, steps, captureConsole } = require('@omega.js/desktop/test');

const MOD_PATH = path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'logger-lite.js');

describe('logger-lite: runtime logger module shape + serialization', () => {
  const step = steps();

  test('module exports a constructor with log/info/warn/error/debug methods', step(() => {
    // Clear cache so we get a fresh module instance.
    delete require.cache[require.resolve(MOD_PATH)];
    const Logger = require(MOD_PATH);
    assert.strictEqual(typeof Logger, 'function');
    const inst = new Logger('test');
    assert.strictEqual(typeof inst.log, 'function');
    assert.strictEqual(typeof inst.info, 'function');
    assert.strictEqual(typeof inst.warn, 'function');
    assert.strictEqual(typeof inst.error, 'function');
    assert.strictEqual(typeof inst.debug, 'function');
  }));

  test('getLogFilePath() exposed as static helper', step(() => {
    delete require.cache[require.resolve(MOD_PATH)];
    const Logger = require(MOD_PATH);
    assert.strictEqual(typeof Logger.getLogFilePath, 'function');
  }));

  test('FORWARD_CHANNEL exposed as the canonical IPC channel name', step(() => {
    delete require.cache[require.resolve(MOD_PATH)];
    const Logger = require(MOD_PATH);
    assert.strictEqual(Logger.FORWARD_CHANNEL, 'desktop:log:forward');
  }));

  test('log() always writes to console with the identity tag and no timestamp, never throws', step((t) => {
    delete require.cache[require.resolve(MOD_PATH)];
    const Logger = require(MOD_PATH);
    const inst = new Logger('test-console');
    const calls = captureConsole(t, ['log'], { raw: true });
    inst.log('hello', 'world');
    const captured = calls.log[calls.log.length - 1];
    assert.notStrictEqual(captured, undefined);
    // The ONE identity tag: devtools stamps runtime lines, so no [HH:MM:SS].
    assert.strictEqual(captured[0], '[@omega.js/desktop:test-console]');
    assert.strictEqual(captured[1], 'hello');
  }));

  test('_internals exposes isElectron + isMain booleans', step(() => {
    // In the test runner the test layer DOES run inside an Electron child for main-layer
    // tests, so isElectron may be true here. We just check the values are booleans:
    // their exact value depends on whether this happens to run in an Electron context.
    delete require.cache[require.resolve(MOD_PATH)];
    const Logger = require(MOD_PATH);
    assert.strictEqual(typeof Logger._internals.isElectron, 'boolean');
    assert.strictEqual(typeof Logger._internals.isMain, 'boolean');
  }));

  test('serializeArgs: Error → { __error, name, message, stack }', step(() => {
    delete require.cache[require.resolve(MOD_PATH)];
    const Logger = require(MOD_PATH);
    const err = new Error('boom');
    const out = Logger._internals.serializeArgs([err]);
    assert.strictEqual(out[0].__error, true);
    assert.strictEqual(out[0].name, 'Error');
    assert.strictEqual(out[0].message, 'boom');
    assert.strictEqual(typeof out[0].stack, 'string');
  }));

  test('serializeArgs: undefined → { __undefined: true }', step(() => {
    delete require.cache[require.resolve(MOD_PATH)];
    const Logger = require(MOD_PATH);
    const out = Logger._internals.serializeArgs([undefined]);
    assert.strictEqual(out[0].__undefined, true);
  }));

  test('serializeArgs: function → "[Function: name]" string', step(() => {
    delete require.cache[require.resolve(MOD_PATH)];
    const Logger = require(MOD_PATH);
    function namedFn() {}
    const out = Logger._internals.serializeArgs([namedFn]);
    assert.strictEqual(out[0], '[Function: namedFn]');
  }));

  test('serializeArgs: plain objects round-trip via JSON', step(() => {
    delete require.cache[require.resolve(MOD_PATH)];
    const Logger = require(MOD_PATH);
    const out = Logger._internals.serializeArgs([{ a: 1, b: 'x', nested: { c: true } }]);
    assert.deepStrictEqual(out[0], { a: 1, b: 'x', nested: { c: true } });
  }));

  test('serializeArgs: circular ref → falls back to String(arg)', step(() => {
    delete require.cache[require.resolve(MOD_PATH)];
    const Logger = require(MOD_PATH);
    const obj = { name: 'circ' };
    obj.self = obj;
    const out = Logger._internals.serializeArgs([obj]);
    // Either falls back to String() or returns "[object Object]": either is acceptable
    // as long as it doesn't throw.
    assert.strictEqual(typeof out[0], 'string');
  }));

  test('tryForwardToMain returns false when no IPC available', step(() => {
    delete require.cache[require.resolve(MOD_PATH)];
    const Logger = require(MOD_PATH);
    // No window.desktop, no electron → returns false.
    const result = Logger._internals.tryForwardToMain('test', 'info', ['hi']);
    assert.strictEqual(result, false);
  }));
});
