/**
 * Test: `omega test --lane=<name>` on a backend target refuses a lane the
 * framework does not declare in the words every framework's verb uses, the
 * declared lanes named beside it, and answers 1 before the run tees, stages or boots.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, captureConsole, writeTree } = require('@omega.js/backend/test');
const TestCommand = require('../../../dist/cli/commands/test.js');

describe('omega test --lane= on a backend target', () => {
  test('a-lane-the-framework-does-not-declare-is-refused-naming-the-declared-ones', async (t) => {
    const lines = captureConsole(t, ['log', 'error']);
    // A firebase.json makes the folder a target, so the verb reads its flags as one.
    const target = writeTree({ 'firebase.json': '{}' }, 'omega-unknown-lane-');

    const code = await new TestCommand({ argv: { _: ['test'], lane: 'stripe-lvie' }, options: {}, firebaseProjectPath: target }).run();

    const printed = lines.map(stripVTControlCharacters);
    assert.strictEqual(code, 1, 'an unknown lane answers 1');
    assert.ok(printed.some((line) => line.endsWith('Unknown lane "stripe-lvie" (lanes: stripe-live)')), `the refusal names the lane and the declared ones:\n${printed.join('\n')}`);
    assert.strictEqual(fs.existsSync(path.join(target, 'logs')), false, 'the refusal comes before the run tees its log');
  });
});
