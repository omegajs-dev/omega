/** firestore-values tests: a document in Firestore's typed values, and back. */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { encodeFields, decodeFields } = require('@omega.js/devkit/firestore-values');

describe('firestore-values', () => {
  test('typed-value encode/decode round-trips a nested document', () => {
    const doc = {
      name: 'Contact Form',
      settings: { enabled: true },
      price: 0,
      ratio: 1.5,
      tags: ['a', 'b'],
      resourceId: null,
    };

    const encoded = encodeFields(doc);

    // REST int64s are string-encoded; nested maps/arrays use typed wrappers
    assert.deepStrictEqual(encoded.price, { integerValue: '0' });
    assert.deepStrictEqual(encoded.ratio, { doubleValue: 1.5 });
    assert.deepStrictEqual(encoded.settings, { mapValue: { fields: { enabled: { booleanValue: true } } } });
    assert.deepStrictEqual(encoded.resourceId, { nullValue: null });

    assert.deepStrictEqual(decodeFields(encoded), doc);
  });
});
