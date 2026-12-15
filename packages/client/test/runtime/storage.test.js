const assert = require('node:assert/strict');
const { describe, test, clientPage } = require('../lib/door.js');

describe('storage', () => {
  test('Storage Module > should set and get values', async () => {
    const { call } = await clientPage();
    const value = await call(({ omega }) => {
      omega.storage.set('testKey', 'testValue');
      return omega.storage.get('testKey');
    });
    assert.strictEqual(value, 'testValue');
  });

  test('Storage Module > should handle nested dot-notation paths', async () => {
    const { call } = await clientPage();
    const value = await call(({ omega }) => {
      omega.storage.set('user.profile.name', 'John Doe');
      return omega.storage.get('user.profile.name');
    });
    assert.strictEqual(value, 'John Doe');
  });

  test('Storage Module > should return default when key missing', async () => {
    const { call } = await clientPage();
    assert.strictEqual(await call(({ omega }) => omega.storage.get('nonexistent', 'fallback')), 'fallback');
  });

  test('Storage Module > should return entire storage when no path given', async () => {
    const { call } = await clientPage();
    const all = await call(({ omega }) => {
      omega.storage.set('a', 1);
      return omega.storage.get();
    });
    assert.strictEqual(typeof all, 'object');
    assert.strictEqual(all.a, 1);
  });

  test('Storage Module > should remove a key', async () => {
    const { call } = await clientPage();
    const seen = await call(({ omega }) => {
      omega.storage.set('removeMe', 'value');
      const before = omega.storage.get('removeMe');
      omega.storage.remove('removeMe');
      return { before, after: omega.storage.get('removeMe') };
    });
    assert.strictEqual(seen.before, 'value');
    assert.strictEqual(seen.after, undefined);
  });

  test('Storage Module > should clear all storage', async () => {
    const { call } = await clientPage();
    const all = await call(({ omega }) => {
      omega.storage.set('key1', 'a');
      omega.storage.set('key2', 'b');
      omega.storage.clear();
      return omega.storage.get();
    });
    assert.deepStrictEqual(all, {});
  });

  test('Storage Module > should work with session storage', async () => {
    const { call } = await clientPage();
    const value = await call(({ omega }) => {
      omega.storage.session.set('sessionKey', 'sessionValue');
      return omega.storage.session.get('sessionKey');
    });
    assert.strictEqual(value, 'sessionValue');
  });

  test('Storage Module > should remove session storage key', async () => {
    const { call } = await clientPage();
    const value = await call(({ omega }) => {
      omega.storage.session.set('temp', 'data');
      omega.storage.session.remove('temp');
      return omega.storage.session.get('temp');
    });
    assert.strictEqual(value, undefined);
  });

  test('Storage Module > should clear session storage', async () => {
    const { call } = await clientPage();
    const all = await call(({ omega }) => {
      omega.storage.session.set('a', 1);
      omega.storage.session.set('b', 2);
      omega.storage.session.clear();
      return omega.storage.session.get();
    });
    assert.deepStrictEqual(all, {});
  });
});
