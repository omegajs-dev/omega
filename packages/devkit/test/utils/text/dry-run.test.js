/**
 * dryRunLine: the one line every command says what a real run would do in. A reader of
 * it, such as the repo step of `omega manage`, asks this function for its first words too.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { dryRunLine } = require('../../../src/dry-run.js');

describe('dryRunLine', () => {
  test('puts the plan behind the one opening, which it answers alone for no plan', () => {
    assert.strictEqual(dryRunLine('send it'), '⊘ Dry run: would send it');
    assert.strictEqual(dryRunLine(''), '⊘ Dry run: would ');
  });
});
