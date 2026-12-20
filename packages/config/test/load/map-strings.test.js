/**
 * Unit tests for @omega.js/config's map-strings module: the one walk that changes
 * every text in a nested value.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { mapStrings } = require('../../src/map-strings.js');

const trim = (text) => text.trim();

describe('mapStrings', () => {
  test('every text is changed, at every depth, in a copy', () => {
    const value = { a: ' x ', b: [' y ', { c: ' z ' }] };

    assert.deepStrictEqual(mapStrings(value, trim), { a: 'x', b: ['y', { c: 'z' }] });
    assert.deepStrictEqual(value, { a: ' x ', b: [' y ', { c: ' z ' }] });
  });

  test('a lone text answers its changed text', () => {
    assert.strictEqual(mapStrings(' x ', trim), 'x');
  });

  test('anything that is no text comes back as it was, never handed to the change', () => {
    const seen = [];
    const note = (text) => {
      seen.push(text);
      return text;
    };
    const others = [1, true, null, undefined];

    for (const other of others) {
      assert.strictEqual(mapStrings(other, note), other);
    }
    assert.deepStrictEqual(mapStrings({ others, key: 'text' }, note), { others, key: 'text' });
    assert.deepStrictEqual(seen, ['text']);
  });

  test('a key named __proto__ stays an own key, its text changed, and the copy\'s prototype ordinary', () => {
    const copy = mapStrings(JSON.parse('{ "__proto__": " x " }'), trim);

    assert.deepStrictEqual(Object.entries(copy), [['__proto__', 'x']]);
    assert.strictEqual(Object.getPrototypeOf(copy), Object.prototype);
  });
});
