/**
 * readCodes: the one reader of the codes HTML writes a character in, for the website's
 * page checks and the backend's email links alike. Text in, the text a browser reads out.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { readCodes } = require('@omega.js/devkit/read-codes');

describe('readCodes', () => {
  test('an & in an address is read from its name, its number and its hex number', () => {
    for (const code of ['&amp;', '&#38;', '&#x26;']) {
      assert.equal(readCodes(`/plans?product=premium${code}frequency=monthly`), '/plans?product=premium&frequency=monthly', code);
    }
  });

  test('a code is read once, so one that is written out as text stays text', () => {
    assert.equal(readCodes('a &amp;lt; b'), 'a &lt; b');
  });

  test('an & written as it is begins no code, even before a word that names one', () => {
    assert.equal(readCodes('/plans?product=premium&copy=2&lt=5'), '/plans?product=premium&copy=2&lt=5');
  });
});
