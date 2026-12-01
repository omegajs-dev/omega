const { describe, test, before, after, expect } = require('@omega.js/devkit/test');
require('./setup.js');
const { getOmega, TEST_CONFIG, createOmega, clearStorage, disposeOmega } = require('./helpers.js');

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
      expect(storage.get('testKey')).toBe('testValue');
    });

    test('Storage Module > should handle nested dot-notation paths', async () => {
      await beforeHook();
      await beforeEachHook();
      const storage = getOmega().storage;
      storage.set('user.profile.name', 'John Doe');
      expect(storage.get('user.profile.name')).toBe('John Doe');
    });

    test('Storage Module > should return default when key missing', async () => {
      await beforeHook();
      await beforeEachHook();
      const storage = getOmega().storage;
      expect(storage.get('nonexistent', 'fallback')).toBe('fallback');
    });

    test('Storage Module > should return entire storage when no path given', async () => {
      await beforeHook();
      await beforeEachHook();
      const storage = getOmega().storage;
      storage.set('a', 1);
      const all = storage.get();
      expect(typeof all).toBe('object');
      expect(all.a).toBe(1);
    });

    test('Storage Module > should remove a key', async () => {
      await beforeHook();
      await beforeEachHook();
      const storage = getOmega().storage;
      storage.set('removeMe', 'value');
      expect(storage.get('removeMe')).toBe('value');
      storage.remove('removeMe');
      expect(storage.get('removeMe')).toBe(undefined);
    });

    test('Storage Module > should clear all storage', async () => {
      await beforeHook();
      await beforeEachHook();
      const storage = getOmega().storage;
      storage.set('key1', 'a');
      storage.set('key2', 'b');
      storage.clear();
      const all = storage.get();
      expect(all).toStrictEqual({});
    });

    test('Storage Module > should work with session storage', async () => {
      await beforeHook();
      await beforeEachHook();
      const session = getOmega().storage.session;
      session.set('sessionKey', 'sessionValue');
      expect(session.get('sessionKey')).toBe('sessionValue');
    });

    test('Storage Module > should remove session storage key', async () => {
      await beforeHook();
      await beforeEachHook();
      const session = getOmega().storage.session;
      session.set('temp', 'data');
      session.remove('temp');
      expect(session.get('temp')).toBe(undefined);
    });

    test('Storage Module > should clear session storage', async () => {
      await beforeHook();
      await beforeEachHook();
      const session = getOmega().storage.session;
      session.set('a', 1);
      session.set('b', 2);
      session.clear();
      expect(session.get()).toStrictEqual({});
    });
  }
});
