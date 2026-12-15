/**
 * Which suites `omega test` runs on an extension target, by the real verb in a
 * scratch target that carries its own `test/boot/project-view.test.js`, the file
 * the framework's boot canary also is: the path typed says which of the two runs,
 * the framework's against the target. A target run refuses `--target`, the
 * package's own run `--scope`, and both a mistyped flag and a pool width but the one.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, VERB_TIMEOUT, VERB_CASE_TIMEOUT, SPAWN_TIMEOUT } = require('@omega.js/extension/test');
const { extensionTarget, runVerb, PACKAGE_ROOT } = require('../../../lib/_extension-target.js');

// The shared file as typed for the target's own, and for the framework's, through node_modules.
const SHARED_FILE = 'test/boot/project-view.test.js';
const FRAMEWORK_FILE = `node_modules/@omega.js/extension/${SHARED_FILE}`;
// The target's own suite at the shared path, and a case name of the framework's file there.
const TARGET_CASE = 'the target\'s own project-view suite ran';
const FRAMEWORK_CASE = 'the page is the project\'s views/popup/index.html';
const TARGET_SUITE = `const { test } = require('@omega.js/extension/test');

test(${JSON.stringify(TARGET_CASE)}, () => {});
`;

describe('omega test on an extension target', () => {
  test('a path in the target\'s own test/ runs there, never the framework suite of the same name', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = extensionTarget({ [SHARED_FILE]: TARGET_SUITE });
    const { status, output, timedOut } = await runVerb(dir, [SHARED_FILE], { timeout: VERB_TIMEOUT });

    assert.strictEqual(timedOut, false, output);
    assert.strictEqual(status, 0, output);
    assert.ok(output.includes(`✓ ${TARGET_CASE}`), output);
    assert.ok(!output.includes(FRAMEWORK_CASE), output);
  });

  test('a framework suite typed through node_modules runs against the target with no --scope, and the target\'s own does not', { timeout: VERB_CASE_TIMEOUT }, async () => {
    // Unbuilt, so the framework's boot file can only name this target's missing build.
    const dir = extensionTarget({ [SHARED_FILE]: TARGET_SUITE });
    const { output, timedOut } = await runVerb(dir, [FRAMEWORK_FILE], { timeout: VERB_TIMEOUT });

    assert.strictEqual(timedOut, false, output);
    assert.ok(output.includes(FRAMEWORK_CASE), output);
    assert.ok(output.includes(path.join(dir, 'packaged', 'chrome', 'raw')), output);
    assert.ok(!output.includes(TARGET_CASE), output);
  });

  test('a --target, an unknown flag and a second pool width are refused by name with what to type, and no suite runs', { timeout: SPAWN_TIMEOUT * 3 }, async () => {
    const dir = extensionTarget({ [SHARED_FILE]: TARGET_SUITE });
    for (const [flag, names] of [
      ['--target=extension', ['refuses --target', 'brand root']],
      ['--fliter=x', ['refuses --fliter', '--filter=<text>']],
      ['--pool=2', ['--pool=2', 'the one width is --pool=1']],
    ]) {
      const { status, output } = await runVerb(dir, [flag, SHARED_FILE], { timeout: SPAWN_TIMEOUT });

      assert.strictEqual(status, 1, output);
      for (const name of names) assert.ok(output.includes(name), output);
      assert.ok(!output.includes(TARGET_CASE), output);
    }
  });

  test('the package\'s own run refuses --scope, an unknown flag and a second pool width by name, and no suite runs', { timeout: SPAWN_TIMEOUT * 3 }, async () => {
    for (const [flag, refusal] of [
      ['--scope=brand', 'refuses --scope in a framework package\'s own run'],
      ['--fliter=x', 'refuses --fliter'],
      ['--pool=2', 'the one width is --pool=1'],
    ]) {
      const { status, output } = await runVerb(PACKAGE_ROOT, [flag, SHARED_FILE], { timeout: SPAWN_TIMEOUT });

      assert.strictEqual(status, 1, output);
      assert.ok(output.includes(refusal), output);
      assert.ok(!output.includes(FRAMEWORK_CASE), output);
    }
  });

  test('a framework path that matches nothing fails naming it as typed, and runs no suite', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = extensionTarget({});
    const typed = 'node_modules/@omega.js/extension/test/boot/nope.test.js';
    const { status, output, timedOut } = await runVerb(dir, ['--scope=framework', typed], { timeout: VERB_TIMEOUT });

    assert.strictEqual(timedOut, false, output);
    assert.strictEqual(status, 1, output);
    assert.ok(output.includes(`No test file matches "${typed}".`), output);
    assert.ok(!output.includes('▶ '), output);
  });
});
