/**
 * escapeRegex: the one regex-escape line every package imports. Each case
 * builds a real RegExp from the escaped text and checks it matches that text
 * literally, never as a pattern.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { escapeRegex } = require('@omega.js/devkit/escape-regex');

describe('escapeRegex', () => {
  test('a.b*c matches itself and not a string its dot would match as a pattern', () => {
    const re = new RegExp(escapeRegex('a.b*c'));
    assert.equal(re.test('a.b*c'), true);
    assert.equal(re.test('aXb*c'), false);
  });

  test('every metacharacter matches literally inside a larger pattern', () => {
    const re = new RegExp(`^start<${escapeRegex('.*+?^${}()|[]\\')}>end$`);
    assert.equal(re.test('start<.*+?^${}()|[]\\>end'), true);
    assert.equal(re.test('start<X*+?^${}()|[]\\>end'), false);
    assert.equal(re.test('start<>end'), false);
  });
});
