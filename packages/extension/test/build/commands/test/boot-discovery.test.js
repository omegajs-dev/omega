/**
 * Where a run finds the target's built extension: only a STRICT JSON manifest
 * qualifies, `packaged/chrome/raw` before `dist/`, so an unbuilt target's boot
 * cases skip naming `npm run build`, and an OMEGA_TEST_BOOT_DIR naming a broken
 * manifest fails them naming the file. The rule in-process, then by the real verb.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, before, ownEnv, writeTree, fileBlock, VERB_TIMEOUT, VERB_CASE_TIMEOUT,
} = require('@omega.js/extension/test');
const { bootFacts } = require('../../../../dist/test/runners/boot-app.js');
const { OFFLINE_ARGS } = require('../../../../dist/vendor/devkit/test/offline-args.js');
const { buildJsSource } = require('../../../../dist/vendor/devkit/build-json.js');
const { readBakedBuildJson } = require('../../../../dist/gulp/tasks/utils/build-json.js');
const { extensionTarget, runVerb } = require('../../../lib/_extension-target.js');

const JSON5_MANIFEST = `{
  // the framework-authored source style Chrome refuses
  manifest_version: 3,
  name: 'Staged',
}
`;
const STRICT_MANIFEST = JSON.stringify({ manifest_version: 3, name: 'Staged', version: '1.0.0' }, null, 2);

// Each case sees only the boot dirs it staged, never a run's own, and a normal
// run's mode whatever the shell's is.
const NO_BOOT = ownEnv(['OMEGA_TEST_BOOT_PROJECT', 'OMEGA_TEST_BOOT_DIR', 'TEST_EXTENDED_MODE']);

const VIEW_SUITE = `const { inApp } = require('@omega.js/extension/test');

inApp('boot', { view: 'popup' }, ({ test }) => {
  test('view case one', () => {});
  test('view case two', () => {});
});
`;
const NODE_SUITE = `const { test, extension } = require('@omega.js/extension/test');

test('node-side case', async () => {
  await extension();
});
`;
const ONLY_SUITE = `const { test, extension } = require('@omega.js/extension/test');

test.only('node-side only case', async () => {
  await extension();
});
`;

describe('the built extension a run finds', () => {
  test('a JSON5 dist/ is passed over: the run skips, naming it and npm run build', () => {
    const dir = writeTree({ 'dist/manifest.json': JSON5_MANIFEST }, 'extension-boot-discovery-');
    const { boot } = bootFacts(dir, { env: NO_BOOT });

    assert.strictEqual(boot.dir, undefined);
    assert.ok(boot.skip.includes('npm run build'), boot.skip);
    assert.ok(boot.skip.includes(path.join(dir, 'dist', 'manifest.json')), boot.skip);
  });

  test('a strict-JSON packaged/chrome/raw wins over dist/, and a strict-JSON dist/ alone qualifies', () => {
    const both = writeTree({ 'packaged/chrome/raw/manifest.json': STRICT_MANIFEST, 'dist/manifest.json': JSON5_MANIFEST }, 'extension-boot-discovery-');
    const distOnly = writeTree({ 'dist/manifest.json': STRICT_MANIFEST }, 'extension-boot-discovery-');

    assert.strictEqual(bootFacts(both, { env: NO_BOOT }).boot.dir, path.join(both, 'packaged', 'chrome', 'raw'));
    assert.strictEqual(bootFacts(distOnly, { env: NO_BOOT }).boot.dir, path.join(distOnly, 'dist'));
  });

  test('the built extension names the project it belongs to', () => {
    const dir = writeTree({ 'packaged/chrome/raw/manifest.json': STRICT_MANIFEST }, 'extension-boot-discovery-');

    assert.strictEqual(bootFacts(dir, { env: NO_BOOT }).boot.projectRoot, dir);
  });

  test('a build that `npm start` left is run as a copy that says testing, and stays as it was', () => {
    const built = (environment) => ({
      'packaged/chrome/raw/manifest.json': STRICT_MANIFEST,
      'packaged/chrome/raw/build.js': buildJsSource({ config: { environment, dev: { ports: { auth: 9099 } } } }),
    });
    const environmentIn = (dir) => readBakedBuildJson(path.join(dir, 'build.js')).config.environment;
    const inDevelopment = writeTree(built('development'), 'extension-boot-discovery-');
    const inProduction = writeTree(built('production'), 'extension-boot-discovery-');
    const raw = path.join(inDevelopment, 'packaged', 'chrome', 'raw');

    const { boot } = bootFacts(inDevelopment, { env: NO_BOOT });
    assert.strictEqual(environmentIn(boot.dir), 'testing');
    assert.strictEqual(fs.existsSync(boot.manifestPath), true);
    assert.strictEqual(environmentIn(raw), 'development');

    assert.strictEqual(bootFacts(inDevelopment, { env: { ...NO_BOOT, OMEGA_TEST_BOOT_DIR: raw } }).boot.dir, raw);
    assert.strictEqual(bootFacts(inProduction, { env: NO_BOOT }).boot.dir, path.join(inProduction, 'packaged', 'chrome', 'raw'));
  });

  test('an OMEGA_TEST_BOOT_DIR at a broken manifest is an error naming the file, never a dir walked past', () => {
    const dir = writeTree({ 'dist/manifest.json': JSON5_MANIFEST }, 'extension-boot-discovery-');
    const { boot } = bootFacts(dir, { env: { ...NO_BOOT, OMEGA_TEST_BOOT_DIR: path.join(dir, 'dist') } });

    assert.ok(boot.error.includes(path.join(dir, 'dist', 'manifest.json')), boot.error);
  });

  test('a normal run\'s Chrome gets the offline switch, and an extended run\'s gets none', () => {
    const dir = writeTree({ 'packaged/chrome/raw/manifest.json': STRICT_MANIFEST }, 'extension-boot-discovery-');

    const { args } = bootFacts(dir, { env: NO_BOOT }).boot;
    assert.strictEqual(args.length, 1);
    assert.ok(args[0].startsWith('--host-resolver-rules='), args[0]);
    assert.deepStrictEqual(args, OFFLINE_ARGS);
    assert.deepStrictEqual(bootFacts(dir, { env: { ...NO_BOOT, TEST_EXTENDED_MODE: 'true' } }).boot.args, []);
  });
});

describe('boot files on an unbuilt target', () => {
  let run = null;

  before(async () => {
    const dir = extensionTarget({
      'dist/manifest.json': JSON5_MANIFEST,
      'test/boot/view.test.js': VIEW_SUITE,
      'test/boot/node.test.js': NODE_SUITE,
      'test/boot/only.test.js': ONLY_SUITE,
    });
    run = await runVerb(dir, ['test/boot/view.test.js', 'test/boot/node.test.js', 'test/boot/only.test.js'], { timeout: VERB_TIMEOUT });
  }, { timeout: VERB_CASE_TIMEOUT });

  test('a boot file naming a view skips every case, naming npm run build', () => {
    const lines = fileBlock(run.output, 'test/boot/view.test.js').split('\n');

    assert.strictEqual(run.timedOut, false, run.output);
    for (const name of ['view case one', 'view case two']) {
      const line = lines.find((each) => each.trim().startsWith(`⊘ ${name}:`));
      assert.ok(line && line.includes('npm run build'), run.output);
    }
  });

  test('a boot file on extension() skips its case, naming npm run build', () => {
    const line = fileBlock(run.output, 'test/boot/node.test.js').split('\n').find((each) => each.trim().startsWith('⊘ node-side case:'));

    assert.ok(line && line.includes('npm run build'), run.output);
  });

  test('a test.only case on extension() skips too, naming npm run build', () => {
    const line = fileBlock(run.output, 'test/boot/only.test.js').split('\n').find((each) => each.trim().startsWith('⊘ node-side only case:'));

    assert.ok(line && line.includes('npm run build'), run.output);
  });
});
