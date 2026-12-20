/**
 * Unit tests for @omega.js/config's merge module — the one agnostic deep
 * merge every config layer composes through.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { deepMerge } = require('../../src/index.js');
const { isPlainObject, mergeValue, withoutNulls } = require('../../src/merge.js');

describe('isPlainObject', () => {
  test('an object that is neither null nor an array is plain', () => {
    assert.strictEqual(isPlainObject({}), true);
    assert.strictEqual(isPlainObject({ a: 1 }), true);
    assert.strictEqual(isPlainObject(Object.create(null)), true);
  });

  test('null, undefined, an array and every primitive are not', () => {
    assert.strictEqual(isPlainObject(null), false);
    assert.strictEqual(isPlainObject(undefined), false);
    assert.strictEqual(isPlainObject([]), false);
    assert.strictEqual(isPlainObject('x'), false);
    assert.strictEqual(isPlainObject(0), false);
    assert.strictEqual(isPlainObject(true), false);
  });
});

describe('merge', () => {
  test('objects merge recursively, later layers win', () => {
    const result = deepMerge(
      { brand: { id: 'a', name: 'A' }, theme: { id: 'classy' } },
      { brand: { name: 'B' } },
    );

    assert.deepStrictEqual(result, { brand: { id: 'a', name: 'B' }, theme: { id: 'classy' } });
  });

  test('arrays replace whole — payment.products never concatenates', () => {
    const result = deepMerge(
      { payment: { products: [{ id: 'basic' }, { id: 'premium' }] } },
      { payment: { products: [{ id: 'ultimate' }] } },
    );

    assert.deepStrictEqual(result.payment.products, [{ id: 'ultimate' }]);
  });

  test('null replaces, undefined is skipped', () => {
    const result = deepMerge(
      { monitoring: { providers: { sentry: { dsn: 'https://a' } } }, theme: { id: 'classy' } },
      { monitoring: { providers: { sentry: { dsn: null } } }, theme: { id: undefined } },
    );

    assert.strictEqual(result.monitoring.providers.sentry.dsn, null);
    assert.strictEqual(result.theme.id, 'classy');
  });

  test('falsy layers are skipped — optional brand file / target section', () => {
    const result = deepMerge(null, { brand: { id: 'a' } }, undefined, { brand: { name: 'A' } });

    assert.deepStrictEqual(result, { brand: { id: 'a', name: 'A' } });
  });

  test('inputs are never mutated and share no references with the result', () => {
    const base = { brand: { id: 'a' }, payment: { products: [{ id: 'basic' }] } };
    const overlay = { brand: { name: 'A' } };

    const result = deepMerge(base, overlay);
    result.brand.id = 'changed';
    result.payment.products[0].id = 'changed';

    assert.strictEqual(base.brand.id, 'a');
    assert.strictEqual(base.payment.products[0].id, 'basic');
    assert.deepStrictEqual(overlay, { brand: { name: 'A' } });
  });
});

describe('mergeValue', () => {
  test('two objects merge key by key, and the base is left as it was', () => {
    const base = { a: { b: 1, c: 2 } };

    assert.deepStrictEqual(mergeValue(base, { a: { b: 3 } }), { a: { b: 3, c: 2 } });
    assert.deepStrictEqual(base, { a: { b: 1, c: 2 } });
  });

  test('a null replaces, as a key and as the whole value', () => {
    assert.deepStrictEqual(mergeValue({ a: { b: 1 } }, { a: null }), { a: null });
    assert.strictEqual(mergeValue({ a: 1 }, null), null);
  });

  test('every other falsy value replaces too', () => {
    assert.deepStrictEqual(mergeValue({ a: 1 }, { a: 0 }), { a: 0 });
    assert.deepStrictEqual(mergeValue({ a: 'x' }, { a: '' }), { a: '' });
    assert.deepStrictEqual(mergeValue({ a: true }, { a: false }), { a: false });
  });

  test('an undefined value keeps the base, and leaves no key behind', () => {
    const merged = mergeValue({ a: 1 }, { b: undefined });

    assert.deepStrictEqual(merged, { a: 1 });
    assert.strictEqual('b' in merged, false);
    assert.strictEqual(mergeValue('kept', undefined), 'kept');
  });

  test('arrays and scalars replace whole, on either side', () => {
    assert.deepStrictEqual(mergeValue({ tags: ['a', 'b'] }, { tags: ['c'] }), { tags: ['c'] });
    assert.deepStrictEqual(mergeValue({ a: { b: 1 } }, { a: ['x'] }), { a: ['x'] });
    assert.deepStrictEqual(mergeValue(['a'], { b: 1 }), { b: 1 });
    assert.deepStrictEqual(mergeValue({ a: 1 }, 'scalar'), 'scalar');
    assert.deepStrictEqual(mergeValue(null, { a: 1 }), { a: 1 });
  });

  test('an untouched branch is shared, never copied', () => {
    const keep = [1];
    const merged = mergeValue({ keep, seo: { title: 'a' } }, { other: 1 });

    assert.strictEqual(merged.keep, keep);
  });

  test('a three-level chain composes left to right', () => {
    const defaults = { section: { theme: 'classy', pad: { top: 1, bottom: 1 } } };
    const data = { section: { pad: { top: 2 } } };
    const args = { section: { theme: 'newsflash', pad: { bottom: null } } };

    assert.deepStrictEqual(mergeValue(mergeValue(defaults, data), args), { section: { theme: 'newsflash', pad: { top: 2, bottom: null } } });
  });
});

describe('withoutNulls', () => {
  test('every null-valued key is left out, at every depth', () => {
    assert.deepStrictEqual(withoutNulls({ a: null, b: { c: null, d: 1 } }), { b: { d: 1 } });
  });

  test('the input is left as it was', () => {
    const value = { a: null, b: { c: null } };
    withoutNulls(value);

    assert.deepStrictEqual(value, { a: null, b: { c: null } });
  });
});
