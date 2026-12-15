/**
 * `omega test` with paths on a backend target: `--scope=framework` runs the
 * package's own suite against the target and only that scope's setups, and with no
 * `--scope` each path runs in the scope that holds it, the target's first. The verb
 * runs in a scratch custom-server target, which boots no emulator, over one
 * framework suite that needs none.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, marked, VERB_TIMEOUT, VERB_CASE_TIMEOUT } = require('@omega.js/backend/test');
const { backendTarget, runVerb, MARK_SUITE } = require('../../lib/_backend-target.js');

// One framework suite as typed in a target that has it installed, and one of its cases.
const FRAMEWORK_SUITE = 'node_modules/@omega.js/backend/test/runtime/sanitize.test.js';
const FRAMEWORK_CASE = 'strips-script-tags';

// MARK_SUITE's one case.
const TARGET_CASE = 'the suite ran';

// A target setup that leaves `init-ran.txt` at the target root when it runs.
const INIT_MARK = `import fs from 'node:fs';
import path from 'node:path';

export default () => ({
  setup() {
    fs.writeFileSync(path.join(import.meta.dirname, '..', 'init-ran.txt'), 'ran');
  },
});
`;

describe('omega test with paths on a backend target', () => {
  test('--scope=framework with a path runs only that framework file, never the target\'s own suite', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = backendTarget({ 'test/mark.test.js': MARK_SUITE }, { custom: true });
    const result = await runVerb(dir, ['--scope=framework', FRAMEWORK_SUITE], { timeout: VERB_TIMEOUT });

    assert.strictEqual(result.status, 0, result.output);
    assert.ok(marked(result.output, '✓', FRAMEWORK_CASE), result.output);
    assert.ok(!fs.existsSync(path.join(dir, 'suite-ran.txt')), `the target's own suite never ran\n${result.output}`);
  });

  test('--scope=framework runs only the chosen scope\'s test/_init.js setup, never the target\'s', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = backendTarget({ 'test/_init.js': INIT_MARK }, { custom: true });
    const result = await runVerb(dir, ['--scope=framework', FRAMEWORK_SUITE], { timeout: VERB_TIMEOUT });

    assert.strictEqual(result.status, 0, result.output);
    assert.ok(marked(result.output, '✓', FRAMEWORK_CASE), result.output);
    assert.ok(!fs.existsSync(path.join(dir, 'init-ran.txt')), `the target's setup never ran\n${result.output}`);
  });

  test('with no --scope, the target\'s path runs, then the framework\'s, each in its own scope', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = backendTarget({ 'test/mark.test.js': MARK_SUITE }, { custom: true });
    const result = await runVerb(dir, ['test/mark.test.js', FRAMEWORK_SUITE], { timeout: VERB_TIMEOUT });

    assert.strictEqual(result.status, 0, result.output);
    assert.ok(fs.existsSync(path.join(dir, 'suite-ran.txt')), `the target's suite ran\n${result.output}`);
    assert.ok(marked(result.output, '✓', FRAMEWORK_CASE), result.output);
    assert.ok(result.output.indexOf(TARGET_CASE) < result.output.indexOf(FRAMEWORK_CASE), `the target ran first\n${result.output}`);
  });
});
