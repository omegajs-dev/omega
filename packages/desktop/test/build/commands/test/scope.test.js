// The desktop test verb's scopes, run for real on the playground's desktop target:
// a path into this package's own `test/` runs there against the target, and one into
// the target's runs in the target. CI declines the verb's log tee, so the target's
// logs/test.log is left as it was. Beside them, the rule that builds the boot app,
// read over scratch scopes.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, writeTree, verbEnv, runTestVerb, VERB_TIMEOUT, VERB_CASE_TIMEOUT, SPAWN_TIMEOUT } = require('@omega.js/desktop/test');
const { bootsApp } = require('../../../../dist/commands/test.js');

const PKG = path.join(__dirname, '..', '..', '..', '..');
const CLI = path.join(PKG, 'dist', 'cli-run.js');
const PLAYGROUND = path.join(PKG, '..', '..', 'brands', 'playground-omega', 'targets', 'desktop');
// A suite only the framework holds, through the linked package's folder, and one only the
// playground target holds, each as typed in the playground's desktop target.
const FRAMEWORK_SUITE = '../../../../packages/desktop/test/build/runner/electron-args.test.js';
const TARGET_SUITE = 'test/build/config.test.js';

/**
 * `omega test` in `cwd` (the playground's desktop target by default), as a plain
 * target run leading its own process group: the self-test's fixture project is not handed down.
 * @param {string[]} args - The verb's flags and paths.
 * @param {{cwd?: string, timeout?: number}} [options] - Where it runs, and its timeout.
 * @returns {Promise<{status: number|null, output: string}>} The run.
 */
function testVerb(args, { cwd = PLAYGROUND, timeout = VERB_TIMEOUT } = {}) {
  return runTestVerb(CLI, cwd, args, { env: verbEnv({ CI: 'true', NO_COLOR: '1' }), timeout });
}

const skip = fs.existsSync(PLAYGROUND) ? false : 'needs the monorepo\'s playground brand, which an installed package has not';

describe('the boot app the desktop test verb builds', () => {
  // A scope whose boot suite calls no boot helper by name, and a build suite that names one.
  const root = writeTree({
    'test/boot/helper-boots.test.js': "const { bootTheApp } = require('./_boot-helper.js');\ntest('boots', () => bootTheApp());\n",
    'test/build/mentions.test.js': "// secondLaunch( and inApp('boot' only in a comment\ntest('builds', () => {});\n",
  }, 'omega-desktop-boot-rule-');
  // A planned run of <paths> from the scope's root; a run with no path, or `.`, plans `test`.
  const planned = (paths) => [{ scope: 'brand', root, env: {}, paths }];

  test('a run with no path builds it when a chosen scope holds a boot suite', () => {
    assert.strictEqual(bootsApp(planned(['test'])), true);
  });

  test('a run with no path never builds it when no chosen scope holds a boot suite', () => {
    const bootless = writeTree({ 'test/build/only.test.js': "test('builds', () => {});\n" }, 'omega-desktop-boot-rule-');
    assert.strictEqual(bootsApp([{ scope: 'brand', root: bootless, env: {}, paths: ['test'] }]), false);
  });

  test('a run selecting test/boot/ or a file in it builds it, whatever the file calls', () => {
    assert.strictEqual(bootsApp(planned([path.join('test', 'boot', 'helper-boots.test.js')])), true);
    assert.strictEqual(bootsApp(planned([path.join('test', 'boot')])), true);
  });

  test('a run selecting nothing under test/boot/ never builds it, whatever its files name', () => {
    assert.strictEqual(bootsApp(planned([path.join('test', 'build', 'mentions.test.js')])), false);
    assert.strictEqual(bootsApp(planned([path.join('test', 'build')])), false);
  });
});

describe('the desktop test verb refuses what its place does not take', () => {
  test('the package\'s own run refuses --scope, an unknown flag and a second pool width by name, and runs nothing', { timeout: SPAWN_TIMEOUT * 3 }, async () => {
    for (const [flag, refusal] of [
      ['--scope=brand', 'refuses --scope in a framework package\'s own run'],
      ['--fliter=x', 'refuses --fliter'],
      ['--pool=2', 'the one width is --pool=1'],
    ]) {
      const { status, output } = await testVerb([flag, 'test/build/runner/electron-args.test.js'], { cwd: PKG, timeout: SPAWN_TIMEOUT });

      assert.equal(status, 1, output);
      assert.ok(output.includes(refusal), output);
      assert.ok(!output.includes('GITHUB_ACTIONS=true on linux launches with --no-sandbox'), output);
    }
  });

  test('a target run refuses --target, an unknown flag and a second pool width by name, with what to type, and runs nothing', { skip, timeout: SPAWN_TIMEOUT * 3 }, async () => {
    for (const [flag, names] of [
      ['--target=desktop', ['refuses --target', 'brand root']],
      ['--fliter=x', ['refuses --fliter', '--filter=<text>']],
      ['--pool=2', ['--pool=2', 'the one width is --pool=1']],
    ]) {
      const { status, output } = await testVerb([flag, TARGET_SUITE], { timeout: SPAWN_TIMEOUT });

      assert.equal(status, 1, output);
      for (const name of names) assert.ok(output.includes(name), output);
      assert.ok(!output.includes('resolves this brand and the product name the app is built under'), output);
    }
  });
});

describe('the desktop test verb\'s scopes on the playground target', { skip }, () => {
  test('with no --scope, the framework\'s own suite, typed by its path, runs against the target', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const { status, output } = await testVerb([FRAMEWORK_SUITE]);

    assert.equal(status, 0, output);
    assert.ok(output.includes('GITHUB_ACTIONS=true on linux launches with --no-sandbox'), output);
  });

  test('with --scope=brand, a framework suite\'s path matches nothing and the run fails naming it', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const { status, output } = await testVerb(['--scope=brand', FRAMEWORK_SUITE]);

    assert.equal(status, 1, output);
    assert.ok(output.includes(`No test file matches "${FRAMEWORK_SUITE}".`), output);
    assert.ok(!output.includes('GITHUB_ACTIONS=true on linux launches with --no-sandbox'), output);
  });

  test('with no --scope, the target\'s own suite runs', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const { status, output } = await testVerb([TARGET_SUITE]);

    assert.equal(status, 0, output);
    assert.ok(output.includes('resolves this brand and the product name the app is built under'), output);
  });
});
