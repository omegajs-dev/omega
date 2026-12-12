// Background-layer smoke: verifies the test harness actually executes
// inside a real MV3 service worker context with `chrome` + `self` globals
// wired up. If this fails, no other background-layer test can be trusted.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/extension/test');

describe('background SW: context smoke', () => {
  inApp('background', ({ test, steps }) => {
    const step = steps();

    test('chrome global is defined', step(async () => {
      return { type: typeof chrome, isNull: chrome === null };
    }), ({ type, isNull }) => {
      assert.strictEqual(type, 'object');
      assert.strictEqual(isNull, false);
    });

    test('chrome.runtime.id is a non-empty string', step(async () => {
      return { type: typeof chrome.runtime.id, length: chrome.runtime.id.length };
    }), ({ type, length }) => {
      assert.strictEqual(type, 'string');
      assert.ok(length > 0);
    });

    test('chrome.runtime.getManifest reports manifest_version 3', step(async () => {
      const m = chrome.runtime.getManifest();
      return { m };
    }), ({ m }) => {
      assert.strictEqual(m.manifest_version, 3);
      assert.strictEqual(m.name, 'OMEGA Test Harness');
    });

    // A test run is named by OMEGA_ENVIRONMENT=testing and read by isTesting();
    // the harness wires no test-mode global of its own beside it.
    test('the harness sets no OMEGA_TEST_* global on boot', step(async () => {
      return Object.getOwnPropertyNames(globalThis).filter((key) => key.startsWith('OMEGA_TEST_'));
    }), (value) => assert.deepStrictEqual(value, []));

    test('service worker globals (self, fetch, Promise) are present', step(async () => {
      return { self: typeof self, fetch: typeof fetch, Promise: typeof Promise };
    }), (types) => {
      assert.strictEqual(types.self, 'object');
      assert.strictEqual(types.fetch, 'function');
      assert.strictEqual(types.Promise, 'function');
    });
  });
});
