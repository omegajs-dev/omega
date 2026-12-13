const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/devkit/test');
require('../lib/setup.js');
const { getOmega, TEST_CONFIG, createOmega, clearStorage, disposeOmega } = require('../lib/helpers.js');

const beforeEachHook = clearStorage;

describe('storage', () => {
  before(() => createOmega());
  after(() => disposeOmega());

  {
    let beforeHookRun;
    const beforeHook = () => (beforeHookRun ||= Promise.resolve().then(() => (async () => {
      await getOmega().initialize(TEST_CONFIG);
    })()));

    test('Storage Module > should set and get values', async () => {
      await beforeHook();
      await beforeEachHook();
      const storage = getOmega().storage;
      storage.set('testKey', 'testValue');
      assert.strictEqual(storage.get('testKey'), 'testValue');
    });

    test('Storage Module > should handle nested dot-notation paths', async () => {
      await beforeHook();
      await beforeEachHook();
      const storage = getOmega().storage;
      storage.set('user.profile.name', 'John Doe');
      assert.strictEqual(storage.get('user.profile.name'), 'John Doe');
    });

    test('Storage Module > should return default when key missing', async () => {
      await beforeHook();
      await beforeEachHook();
      const storage = getOmega().storage;
      assert.strictEqual(storage.get('nonexistent', 'fallback'), 'fallback');
    });

    test('Storage Module > should return entire storage when no path given', async () => {
      await beforeHook();
      await beforeEachHook();
      const storage = getOmega().storage;
      storage.set('a', 1);
      const all = storage.get();
      assert.strictEqual(typeof all, 'object');
      assert.strictEqual(all.a, 1);
    });

    test('Storage Module > should remove a key', async () => {
      await beforeHook();
      await beforeEachHook();
      const storage = getOmega().storage;
      storage.set('removeMe', 'value');
      assert.strictEqual(storage.get('removeMe'), 'value');
      storage.remove('removeMe');
      assert.strictEqual(storage.get('removeMe'), undefined);
    });

    test('Storage Module > should clear all storage', async () => {
      await beforeHook();
      await beforeEachHook();
      const storage = getOmega().storage;
      storage.set('key1', 'a');
      storage.set('key2', 'b');
      storage.clear();
      const all = storage.get();
      assert.deepStrictEqual(all, {});
    });

    test('Storage Module > should work with session storage', async () => {
      await beforeHook();
      await beforeEachHook();
      const session = getOmega().storage.session;
      session.set('sessionKey', 'sessionValue');
      assert.strictEqual(session.get('sessionKey'), 'sessionValue');
    });

    test('Storage Module > should remove session storage key', async () => {
      await beforeHook();
      await beforeEachHook();
      const session = getOmega().storage.session;
      session.set('temp', 'data');
      session.remove('temp');
      assert.strictEqual(session.get('temp'), undefined);
    });

    test('Storage Module > should clear session storage', async () => {
      await beforeHook();
      await beforeEachHook();
      const session = getOmega().storage.session;
      session.set('a', 1);
      session.set('b', 2);
      session.clear();
      assert.deepStrictEqual(session.get(), {});
    });
  }
});
