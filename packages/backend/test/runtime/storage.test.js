/**
 * Test: omega.storage()
 * Unit tests for the lowdb-backed local JSON storage wrapper
 *
 * Covers:
 * - get/set/write operations
 * - Nested path access
 * - Default values
 * - setState/getState
 * - Persistence across reads
 * - Chaining API (.set().write(), .get().value())
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

// Create a minimal omega mock with storage()
const STORAGE_DIR = mkTmp('backend-storage-test-');

function createStorage(name) {
  const _ = require('lodash');
  const { LowSync } = require('lowdb');
  const { JSONFileSync } = require('lowdb/node');
  const location = path.join(STORAGE_DIR, `${name}.json`);

  jetpack.write(location, {});

  const db = new LowSync(new JSONFileSync(location), {});
  db.read();

  return {
    _db: db,
    _location: location,
    get(p, defaultValue) {
      const result = _.get(db.data, p, defaultValue);
      return { value() { return result; } };
    },
    set(p, value) { _.set(db.data, p, value); return this; },
    write() { db.write(); return this; },
    getState() { return db.data; },
    setState(data) { db.data = data; return this; },
  };
}

describe('omega.storage()', () => {
  test('set-and-get-simple', async () => {
    const storage = createStorage('simple');
    storage.set('key', 'value').write();
    const result = storage.get('key').value();
    assert.strictEqual(result, 'value', 'Should get what was set');
  });

  test('get-returns-default-for-missing', async () => {
    const storage = createStorage('defaults');
    const result = storage.get('nonexistent', 'fallback').value();
    assert.strictEqual(result, 'fallback', 'Should return default for missing key');
  });

  test('get-returns-undefined-without-default', async () => {
    const storage = createStorage('nodefault');
    const result = storage.get('nonexistent').value();
    assert.strictEqual(result, undefined, 'Should return undefined without default');
  });

  test('set-nested-path', async () => {
    const storage = createStorage('nested');
    storage.set('a.b.c', 42).write();
    const result = storage.get('a.b.c').value();
    assert.strictEqual(result, 42, 'Should handle nested paths');
  });

  test('set-preserves-existing-data', async () => {
    const storage = createStorage('preserve');
    storage.set('first', 1).write();
    storage.set('second', 2).write();
    assert.strictEqual(storage.get('first').value(), 1, 'First key should still exist');
    assert.strictEqual(storage.get('second').value(), 2, 'Second key should exist');
  });

  test('set-chaining', async () => {
    const storage = createStorage('chain');
    storage.set('a', 1).set('b', 2).write();
    assert.strictEqual(storage.get('a').value(), 1, 'First chained set');
    assert.strictEqual(storage.get('b').value(), 2, 'Second chained set');
  });

  test('set-object-value', async () => {
    const storage = createStorage('object');
    storage.set('user.usage', { daily: 5, monthly: 10 }).write();
    const usage = storage.get('user.usage', {}).value();
    assert.strictEqual(usage.daily, 5, 'Should store object values');
    assert.strictEqual(usage.monthly, 10, 'Should store nested object values');
  });

  test('getState-returns-all-data', async () => {
    const storage = createStorage('getstate');
    storage.set('x', 1).set('y', 2).write();
    const state = storage.getState();
    assert.strictEqual(state.x, 1, 'getState should include x');
    assert.strictEqual(state.y, 2, 'getState should include y');
  });

  test('setState-replaces-all-data', async () => {
    const storage = createStorage('setstate');
    storage.set('old', 'data').write();
    storage.setState({}).write();
    const result = storage.get('old').value();
    assert.strictEqual(result, undefined, 'setState({}) should clear all data');
  });

  test('write-persists-to-disk', async () => {
    const storage = createStorage('persist');
    storage.set('persisted', true).write();

    // Read the file directly to verify
    const raw = JSON.parse(jetpack.read(storage._location));
    assert.strictEqual(raw.persisted, true, 'Data should be written to disk');
  });

  test('data-survives-re-read', async () => {
    const _ = require('lodash');
    const { LowSync } = require('lowdb');
    const { JSONFileSync } = require('lowdb/node');

    // Write with one instance
    const storage1 = createStorage('reread');
    storage1.set('survivor', 'yes').write();

    // Read with a fresh instance from the same file
    const db2 = new LowSync(new JSONFileSync(storage1._location), {});
    db2.read();
    const result = _.get(db2.data, 'survivor');
    assert.strictEqual(result, 'yes', 'Data should survive a fresh read');
  });

  test('get-default-object-for-usage-pattern', async () => {
    const storage = createStorage('usage-pattern');
    // Mimics usage.js: storage.get(`${path}.usage`, {}).value()
    const usage = storage.get('nonexistent-user.usage', {}).value();
    assert.strictEqual(typeof usage, 'object', 'Should return empty object default');
    assert.strictEqual(Object.keys(usage).length, 0, 'Default object should be empty');
  });
});
