/**
 * logger tests — the client's runtime tag shape: every module logs
 * `[@omega.js/client:<module>] message` with NO timestamp (devtools stamps
 * runtime lines; only the build-time devkit logger prefixes [HH:MM:SS]).
 */
const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/devkit/test');
require('../lib/setup.js');
const { createOmega, clearStorage, disposeOmega } = require('../lib/helpers.js');

const beforeEachHook = clearStorage;

describe('logger', () => {
  before(() => createOmega());
  after(() => disposeOmega());

  {
    let createLogger;

    let beforeHookRun;
    const beforeHook = () => (beforeHookRun ||= Promise.resolve().then(() => (async () => {
      ({ createLogger } = await import('../../src/modules/logger.js'));
    })()));

    // Capture one console[method] call; returns its raw args.
    const captured = {};
    const beforeEachHook2 = (t) => {
      ['log', 'info', 'warn', 'error', 'debug'].forEach((method) => {
        t.mock.method(console, method, (...args) => { captured[method] = args; });
      });
    };

    test('Logger Module > prefixes exactly [@omega.js/client:<module>] with no timestamp', async (t) => {
      await beforeHook();
      await beforeEachHook();
      beforeEachHook2(t);
      createLogger('push').log('Subscribed');
      assert.strictEqual(captured.log[0], '[@omega.js/client:push]');
      assert.strictEqual(captured.log[1], 'Subscribed');
    });

    test('Logger Module > carries sub-module segments verbatim', async (t) => {
      await beforeHook();
      await beforeEachHook();
      beforeEachHook2(t);
      createLogger('push:sync').log('Synced');
      assert.strictEqual(captured.log[0], '[@omega.js/client:push:sync]');
    });

    test('Logger Module > exposes log/info/warn/error/debug, each routed to its own console method', async (t) => {
      await beforeHook();
      await beforeEachHook();
      beforeEachHook2(t);
      const logger = createLogger('verts');
      ['log', 'info', 'warn', 'error', 'debug'].forEach((method) => {
        logger[method]('m', { a: 1 });
        assert.strictEqual(captured[method][0], '[@omega.js/client:verts]');
        assert.strictEqual(captured[method][1], 'm');
        assert.deepStrictEqual(captured[method][2], { a: 1 });
      });
    });

    test('Logger Module > exposes the tag itself', async (t) => {
      await beforeHook();
      await beforeEachHook();
      beforeEachHook2(t);
      assert.strictEqual(createLogger('device').tag, '[@omega.js/client:device]');
    });
  }
});
