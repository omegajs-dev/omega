/**
 * Which suites `omega test` runs on an extension target, by the real verb in a
 * scratch target that carries its own `test/boot/project-view.test.js`, the file
 * the framework's boot canary also is: with no `--scope` only the target's runs,
 * with `--scope=framework` only the framework's, against the target. A target
 * run refuses `--target`, and the package's own run refuses `--scope`.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, VERB_DEADLINE, SPAWN_DEADLINE } = require('@omega.js/extension/test');
const { extensionTarget, runVerb, PACKAGE_ROOT } = require('./_extension-target.js');

// The shared file, as typed (read against each scope's test/), and where the target holds it.
const SHARED = 'boot/project-view.test.js';
const SHARED_FILE = `test/${SHARED}`;
// The target's own suite at the shared path, and a case name of the framework's file there.
const TARGET_CASE = 'the target\'s own project-view suite ran';
const FRAMEWORK_CASE = 'the page is the project\'s views/popup/index.html';
const TARGET_SUITE = `const { test } = require('@omega.js/extension/test');

test(${JSON.stringify(TARGET_CASE)}, () => {});
`;

describe('omega test on an extension target', () => {
  test('with no --scope only the target\'s own test/ runs, never a framework suite', { timeout: VERB_DEADLINE }, async () => {
    const dir = extensionTarget({ [SHARED_FILE]: TARGET_SUITE });
    const { status, output, timedOut } = await runVerb(dir, [SHARED], { deadline: VERB_DEADLINE });

    assert.strictEqual(timedOut, false, output);
    assert.strictEqual(status, 0, output);
    assert.ok(output.includes(`✓ ${TARGET_CASE}`), output);
    assert.ok(!output.includes(FRAMEWORK_CASE), output);
  });

  test('with --scope=framework the framework\'s test/ runs against the target, and the target\'s own does not', { timeout: VERB_DEADLINE }, async () => {
    // Unbuilt, so the framework's boot file can only name this target's missing build.
    const dir = extensionTarget({ [SHARED_FILE]: TARGET_SUITE });
    const { output, timedOut } = await runVerb(dir, ['--scope=framework', SHARED], { deadline: VERB_DEADLINE });

    assert.strictEqual(timedOut, false, output);
    assert.ok(output.includes(FRAMEWORK_CASE), output);
    assert.ok(output.includes(path.join(dir, 'packaged', 'chrome', 'raw')), output);
    assert.ok(!output.includes(TARGET_CASE), output);
  });

  test('a --target is refused by name, saying it picks targets at the brand root, and no suite runs', { timeout: SPAWN_DEADLINE }, async () => {
    const dir = extensionTarget({ [SHARED_FILE]: TARGET_SUITE });
    const { status, output } = await runVerb(dir, ['--target=extension', SHARED], { deadline: SPAWN_DEADLINE });

    assert.strictEqual(status, 1, output);
    assert.ok(output.includes('refuses --target') && output.includes('brand root'), output);
    assert.ok(!output.includes(TARGET_CASE), output);
  });

  test('the package\'s own run refuses --scope by name, and no suite runs', { timeout: SPAWN_DEADLINE }, async () => {
    const { status, output } = await runVerb(PACKAGE_ROOT, ['--scope=brand', `test/${SHARED}`], { deadline: SPAWN_DEADLINE });

    assert.strictEqual(status, 1, output);
    assert.ok(output.includes('refuses --scope in a framework package\'s own run'), output);
    assert.ok(!output.includes(FRAMEWORK_CASE), output);
  });

  test('a framework path that matches nothing fails naming it, and runs no suite', { timeout: VERB_DEADLINE }, async () => {
    const dir = extensionTarget({});
    const { status, output, timedOut } = await runVerb(dir, ['--scope=framework', 'boot/nope.test.js'], { deadline: VERB_DEADLINE });

    assert.strictEqual(timedOut, false, output);
    assert.strictEqual(status, 1, output);
    assert.ok(output.includes('boot/nope.test.js'), output);
    assert.ok(!output.includes('▶ '), output);
  });
});
