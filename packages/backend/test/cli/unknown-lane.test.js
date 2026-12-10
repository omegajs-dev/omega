/**
 * Test: `omega test --lane=<name>` on a backend target refuses a lane the
 * framework does not declare in the words every framework's verb uses, the
 * declared lanes named beside it, and answers 1. The verb's own gate is called
 * directly: a refusal opens nothing, so nothing boots.
 */
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, captureConsole } = require('@omega.js/backend/test');
const TestCommand = require('../../dist/cli/commands/test.js');

describe('omega test --lane= on a backend target', () => {
  test('a-lane-the-framework-does-not-declare-is-refused-naming-the-declared-ones', (t) => {
    const lines = captureConsole(t, ['log', 'error']);

    const gate = new TestCommand({ argv: {}, options: {} }).openLane('stripe-lvie');

    const printed = lines.map(stripVTControlCharacters);
    assert.deepStrictEqual(gate, { open: false, code: 1 }, 'an unknown lane answers 1 and opens nothing');
    assert.ok(printed.some((line) => line.endsWith('Unknown lane "stripe-lvie" (lanes: stripe-live)')), `the refusal names the lane and the declared ones:\n${printed.join('\n')}`);
  });
});
