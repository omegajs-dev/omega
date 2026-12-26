// @dev-only strip, desktop bundle lane: production desktop bundles must not carry
// the dev-only blocks their inputs hold. devkit's bundle wrapper registers the
// strip for PRODUCTION builds only, so these tests build a real fixture entry
// through it and read the bundle back; the marker and cut are pinned in devkit.

const fs = require('fs');
const path = require('path');

const FRAMEWORK_ROOT = path.join(__dirname, '..', '..', '..');
const { bundle } = require('../../../dist/vendor/devkit/bundle.js');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp } = require('@omega.js/desktop/test');
const { builtApp } = require('../../lib/_built-app.js');

// Each entry of an app, and the bundle the real task writes from it into `dist/`.
const BUNDLES = {
  'src/main.js': 'main.bundle.js',
  'src/preload.js': 'preload.bundle.js',
  'src/assets/js/components/main/index.js': 'assets/js/components/main.bundle.js',
};

const FIXTURE = [
  '/* @dev-only:start */',
  'console.log("DEV_ONLY_SENTINEL");',
  '/* @dev-only:end */',
  'module.exports = { alwaysShips: "PROD_SENTINEL" };',
  '',
].join('\n');

// Build the fixture the way the desktop lane builds its main bundle for `isProd`:
// `dev` is the ONE switch, so the strip is the only variable. Minify stays off
// the assertion's way by reading sentinels, which minification preserves.
async function compile(isProd) {
  const dir = mkTmp('omega-desktop-strip-');
  fs.writeFileSync(path.join(dir, 'entry.js'), FIXTURE);
  const outfile = path.join(dir, 'dist', 'entry.bundle.js');

  await bundle({
    frameworkRoot: FRAMEWORK_ROOT,
    entries: [path.join(dir, 'entry.js')],
    outfile,
    platform: 'node',
    format: 'cjs',
    dev: !isProd,
  });
  return fs.readFileSync(outfile, 'utf8');
}

describe('strip-dev-blocks: the desktop bundle lane cuts @dev-only blocks from production bundles', () => {
  const step = steps();

  test('production bundle drops the dev-only block and keeps the real code', step(async () => {
    const built = await compile(true);
    assert.ok(built.includes('PROD_SENTINEL'), `expected ${JSON.stringify(built)} to include ${JSON.stringify('PROD_SENTINEL')}`);
    assert.ok(!built.includes('DEV_ONLY_SENTINEL'), `expected ${JSON.stringify(built)} not to include ${JSON.stringify('DEV_ONLY_SENTINEL')}`);
  }));

  test('development bundle keeps the dev-only block', step(async () => {
    const built = await compile(false);
    assert.ok(built.includes('PROD_SENTINEL'), `expected ${JSON.stringify(built)} to include ${JSON.stringify('PROD_SENTINEL')}`);
    assert.ok(built.includes('DEV_ONLY_SENTINEL'), `expected ${JSON.stringify(built)} to include ${JSON.stringify('DEV_ONLY_SENTINEL')}`);
  }));

  // The strip existing is not enough: the real task has to ask for it on each bundle it writes.
  test('a production run of the bundle task cuts the block from main, preload and renderer alike', step(async () => {
    const root = await builtApp({ environment: 'production', files: Object.fromEntries(Object.keys(BUNDLES).map((entry) => [entry, FIXTURE])) });

    const left = Object.values(BUNDLES).map((file) => {
      const built = fs.readFileSync(path.join(root, 'dist', file), 'utf8');
      return { file, ships: built.includes('PROD_SENTINEL'), devOnly: built.includes('DEV_ONLY_SENTINEL') };
    });
    assert.deepStrictEqual(left, Object.values(BUNDLES).map((file) => ({ file, ships: true, devOnly: false })));
  }));

  test('the strip comes from the one home (@omega.js/devkit), production only', step(async () => {
    const seen = { prod: [], dev: [] };
    const spy = (into) => ({ name: 'spy', setup: (build) => { into.push(...build.initialOptions.plugins.map((p) => p.name)); } });
    const dir = mkTmp('omega-desktop-strip-plugins-');
    fs.writeFileSync(path.join(dir, 'entry.js'), FIXTURE);

    for (const [lane, dev] of [['prod', false], ['dev', true]]) {
      await bundle({
        frameworkRoot: FRAMEWORK_ROOT,
        entries: [path.join(dir, 'entry.js')],
        outfile: path.join(dir, lane, 'entry.bundle.js'),
        platform: 'node',
        format: 'cjs',
        dev,
        plugins: [spy(seen[lane])],
      });
    }

    assert.ok(seen.prod.includes('omega-strip-dev-blocks'), `expected ${JSON.stringify(seen.prod)} to include ${JSON.stringify('omega-strip-dev-blocks')}`);
    assert.ok(!seen.dev.includes('omega-strip-dev-blocks'), `expected ${JSON.stringify(seen.dev)} not to include ${JSON.stringify('omega-strip-dev-blocks')}`);
  }));
});
