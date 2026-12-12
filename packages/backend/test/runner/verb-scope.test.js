/**
 * `omega test --scope` on a backend target: `framework` runs the package's own
 * suites against the target and only that scope's setups, and `all` runs the
 * target's suites, then the package's. The verb runs in a scratch custom-server target, which boots no
 * emulator, over one framework suite that needs none.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, marked, VERB_DEADLINE } = require('@omega.js/backend/test');
const { backendTarget, runVerb, MARK_SUITE } = require('./_backend-target.js');

// One framework suite as a path read against the package's test/, and one of its cases.
const FRAMEWORK_SUITE = 'helpers/sanitize.test.js';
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

describe('omega test --scope on a backend target', () => {
  test('--scope=framework with a path runs only that framework file, never the target\'s own suite', { timeout: VERB_DEADLINE }, async () => {
    const dir = backendTarget({ 'test/mark.test.js': MARK_SUITE }, { custom: true });
    const result = await runVerb(dir, ['--scope=framework', FRAMEWORK_SUITE], { deadline: VERB_DEADLINE });

    assert.strictEqual(result.status, 0, result.output);
    assert.ok(marked(result.output, '✓', FRAMEWORK_CASE), result.output);
    assert.ok(!fs.existsSync(path.join(dir, 'suite-ran.txt')), `the target's own suite never ran\n${result.output}`);
  });

  test('--scope=framework runs only the chosen scope\'s test/_init.js setup, never the target\'s', { timeout: VERB_DEADLINE }, async () => {
    const dir = backendTarget({ 'test/_init.js': INIT_MARK }, { custom: true });
    const result = await runVerb(dir, ['--scope=framework', FRAMEWORK_SUITE], { deadline: VERB_DEADLINE });

    assert.strictEqual(result.status, 0, result.output);
    assert.ok(marked(result.output, '✓', FRAMEWORK_CASE), result.output);
    assert.ok(!fs.existsSync(path.join(dir, 'init-ran.txt')), `the target's setup never ran\n${result.output}`);
  });

  test('--scope=all runs the target\'s path, then the framework\'s, each in its own scope', { timeout: VERB_DEADLINE }, async () => {
    const dir = backendTarget({ 'test/mark.test.js': MARK_SUITE }, { custom: true });
    const result = await runVerb(dir, ['--scope=all', 'mark.test.js', FRAMEWORK_SUITE], { deadline: VERB_DEADLINE });

    assert.strictEqual(result.status, 0, result.output);
    assert.ok(fs.existsSync(path.join(dir, 'suite-ran.txt')), `the target's suite ran\n${result.output}`);
    assert.ok(marked(result.output, '✓', FRAMEWORK_CASE), result.output);
    assert.ok(result.output.indexOf(TARGET_CASE) < result.output.indexOf(FRAMEWORK_CASE), `the target ran first\n${result.output}`);
  });
});
