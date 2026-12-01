/**
 * logger tests — the client's runtime tag shape ([#12]): every module logs
 * `[@omega.js/client:<module>] message` with NO timestamp (devtools stamps
 * runtime lines; only the build-time devkit logger prefixes [HH:MM:SS]).
 */
const { describe, test, before, after, expect } = require('@omega.js/devkit/test');
require('./setup.js');
const { createOmega, clearStorage, disposeOmega } = require('./helpers.js');

const beforeEachHook = clearStorage;

describe('logger', () => {
  before(() => createOmega());
  after(() => disposeOmega());

  {
    let createLogger;

    let beforeHookRun;
    const beforeHook = () => (beforeHookRun ||= Promise.resolve().then(() => (async () => {
      ({ createLogger } = await import('../src/modules/logger.js'));
    })()));

    // Capture one console[method] call; returns its raw args.
    const captured = {};
    const originals = {};
    const beforeEachHook2 = () => {
      ['log', 'info', 'warn', 'error', 'debug'].forEach((method) => {
        originals[method] = console[method];
        console[method] = (...args) => { captured[method] = args; };
      });
    };
    const afterEachHook = () => {
      Object.keys(originals).forEach((method) => { console[method] = originals[method]; });
    };

    test('Logger Module > prefixes exactly [@omega.js/client:<module>] with no timestamp', async (t) => {
      await beforeHook();
      await beforeEachHook();
      beforeEachHook2();
      t.after(afterEachHook);
      createLogger('push').log('Subscribed');
      expect(captured.log[0]).toBe('[@omega.js/client:push]');
      expect(captured.log[1]).toBe('Subscribed');
    });

    test('Logger Module > carries sub-module segments verbatim', async (t) => {
      await beforeHook();
      await beforeEachHook();
      beforeEachHook2();
      t.after(afterEachHook);
      createLogger('push:sync').log('Synced');
      expect(captured.log[0]).toBe('[@omega.js/client:push:sync]');
    });

    test('Logger Module > exposes log/info/warn/error/debug, each routed to its own console method', async (t) => {
      await beforeHook();
      await beforeEachHook();
      beforeEachHook2();
      t.after(afterEachHook);
      const logger = createLogger('verts');
      ['log', 'info', 'warn', 'error', 'debug'].forEach((method) => {
        logger[method]('m', { a: 1 });
        expect(captured[method][0]).toBe('[@omega.js/client:verts]');
        expect(captured[method][1]).toBe('m');
        expect(captured[method][2]).toStrictEqual({ a: 1 });
      });
    });

    test('Logger Module > exposes the tag itself', async (t) => {
      await beforeHook();
      await beforeEachHook();
      beforeEachHook2();
      t.after(afterEachHook);
      expect(createLogger('device').tag).toBe('[@omega.js/client:device]');
    });
  }
});
