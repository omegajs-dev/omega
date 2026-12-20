/**
 * camelTwins: the camel spellings the argv parse mints beside each kebab flag,
 * the set every flag reader skips so a twin never counts as a flag of its own.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { camelTwins } = require('@omega.js/devkit/camel-case');

describe('camelTwins', () => {
  test('names the camel twin of each kebab key, never a key the camel rule leaves as typed', () => {
    const options = { _: ['test'], 'dry-run': true, dryRun: true, 'foo-2x': '1', foo2x: '1', target: 'web', 'trailing-': true };
    assert.deepStrictEqual([...camelTwins(options)].sort(), ['dryRun', 'foo2x']);
  });
});
