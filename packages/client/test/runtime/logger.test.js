/**
 * logger tests, the client's runtime tag shape: every module logs
 * `[@omega.js/client:<module>] message` with NO timestamp (devtools stamps
 * runtime lines; only the build-time devkit logger prefixes [HH:MM:SS]).
 */
const assert = require('node:assert/strict');
const { describe, test, before } = require('../lib/door.js');

describe('logger', () => {
  let createLogger;

  before(async () => {
    ({ createLogger } = await import('../../src/modules/logger.js'));
  });

  // The raw args of each console[method] call of the case, by method.
  const capturedConsole = (t) => {
    const captured = {};
    ['log', 'info', 'warn', 'error', 'debug'].forEach((method) => {
      t.mock.method(console, method, (...args) => { captured[method] = args; });
    });
    return captured;
  };

  test('Logger Module > prefixes exactly [@omega.js/client:<module>] with no timestamp', (t) => {
    const captured = capturedConsole(t);
    createLogger('push').log('Subscribed');
    assert.strictEqual(captured.log[0], '[@omega.js/client:push]');
    assert.strictEqual(captured.log[1], 'Subscribed');
  });

  test('Logger Module > carries sub-module segments verbatim', (t) => {
    const captured = capturedConsole(t);
    createLogger('push:sync').log('Synced');
    assert.strictEqual(captured.log[0], '[@omega.js/client:push:sync]');
  });

  test('Logger Module > exposes log/info/warn/error/debug, each routed to its own console method', (t) => {
    const captured = capturedConsole(t);
    const logger = createLogger('verts');
    ['log', 'info', 'warn', 'error', 'debug'].forEach((method) => {
      logger[method]('m', { a: 1 });
      assert.strictEqual(captured[method][0], '[@omega.js/client:verts]');
      assert.strictEqual(captured[method][1], 'm');
      assert.deepStrictEqual(captured[method][2], { a: 1 });
    });
  });

  test('Logger Module > exposes the tag itself', () => {
    assert.strictEqual(createLogger('device').tag, '[@omega.js/client:device]');
  });
});
