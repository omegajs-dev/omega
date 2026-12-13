// @dev-only strip, extension bundle lane: production extension bundles must not
// carry the dev-only blocks their inputs hold (@omega.js/client's src and the
// vendored theme assets both use the markers). devkit's bundle wrapper registers
// the strip for PRODUCTION builds only, so these tests build a real fixture entry
// through it from the extension framework root and read the emitted bundle back.
// The marker and the cut themselves are devkit's (one home), pinned there.

const fs = require('fs');
const path = require('path');

const FRAMEWORK_ROOT = path.join(__dirname, '..', '..', '..');
const { bundle } = require('../../../dist/vendor/devkit/bundle.js');
const build = require(path.join(FRAMEWORK_ROOT, 'dist', 'build.js'));
const assert = require('node:assert/strict');
const { describe, test, steps, withEnv, mkTmp } = require('@omega.js/extension/test');

const FIXTURE = [
  '/* @dev-only:start */',
  'console.log("DEV_ONLY_SENTINEL");',
  '/* @dev-only:end */',
  'globalThis.alwaysShips = "PROD_SENTINEL";',
  '',
].join('\n');

// Build the fixture the way the extension lane builds a component entry: `dev`
// is the ONE switch, so the strip is the only variable. Minify stays out of the
// assertion's way by reading sentinels, which minification preserves.
async function compile(isProd) {
  const dir = mkTmp('omega-extension-strip-');
  fs.writeFileSync(path.join(dir, 'entry.js'), FIXTURE);
  const outfile = path.join(dir, 'dist', 'entry.bundle.js');

  await bundle({
    frameworkRoot: FRAMEWORK_ROOT,
    entries: [path.join(dir, 'entry.js')],
    outfile,
    platform: 'browser',
    format: 'iife',
    dev: !isProd,
  });
  return fs.readFileSync(outfile, 'utf8');
}

describe('strip-dev-blocks: the extension bundle lane cuts @dev-only blocks from production bundles', () => {
  const step = steps();

  test('production bundle drops the dev-only block and keeps the real code', step(async () => {
    const built = await compile(true);
    assert.ok(built.includes('PROD_SENTINEL'), `expected ${JSON.stringify(built)} to include ${JSON.stringify('PROD_SENTINEL')}`);
    assert.strictEqual(built.includes('DEV_ONLY_SENTINEL'), false);
  }));

  test('development bundle keeps the dev-only block', step(async () => {
    const built = await compile(false);
    assert.ok(built.includes('PROD_SENTINEL'), `expected ${JSON.stringify(built)} to include ${JSON.stringify('PROD_SENTINEL')}`);
    assert.ok(built.includes('DEV_ONLY_SENTINEL'), `expected ${JSON.stringify(built)} to include ${JSON.stringify('DEV_ONLY_SENTINEL')}`);
  }));

  // `actLikeProduction()` is the rule, not `isBuildMode()`: an audit run
  // (OMEGA_AUDIT_FORCE) inspects the artifact a release would ship, so it
  // has to be built the way a release is, dev blocks cut.
  test('OMEGA_AUDIT_FORCE builds like production: the dev-only block is cut there too', step(async () => {
    await withEnv({ OMEGA_BUILD_MODE: undefined, OMEGA_AUDIT_FORCE: 'true' }, async () => {
      assert.strictEqual(build.isBuildMode(), false);
      assert.strictEqual(build.actLikeProduction(), true);

      const built = await compile(build.actLikeProduction());
      assert.ok(built.includes('PROD_SENTINEL'), `expected ${JSON.stringify(built)} to include ${JSON.stringify('PROD_SENTINEL')}`);
      assert.strictEqual(built.includes('DEV_ONLY_SENTINEL'), false);
    });
  }));

  // Pin the wiring itself, not only the strip: the task derives the production
  // rule from the same helper the rest of the build gates on, which is what
  // registers the strip inside the wrapper.
  test('the one bundle call takes the production rule', step(() => {
    const task = fs.readFileSync(path.join(FRAMEWORK_ROOT, 'dist', 'gulp', 'tasks', 'bundle.js'), 'utf8');
    assert.ok(task.includes('dev: !build.actLikeProduction()'), `expected ${JSON.stringify(task)} to include ${JSON.stringify('dev: !build.actLikeProduction()')}`);
  }));
});
