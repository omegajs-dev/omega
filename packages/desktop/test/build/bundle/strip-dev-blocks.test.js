// @dev-only strip, desktop bundle lane: production desktop bundles must not carry
// the dev-only blocks their inputs hold. devkit's bundle wrapper registers the
// strip for PRODUCTION builds only, so these tests build a real fixture entry
// through it and read the bundle back; the marker and cut are pinned in devkit.

const fs = require('fs');
const os = require('os');
const path = require('path');

const FRAMEWORK_ROOT = path.join(__dirname, '..', '..', '..');
const { bundle } = require('../../../dist/vendor/devkit/bundle.js');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-desktop-strip-'));
  fs.writeFileSync(path.join(dir, 'entry.js'), FIXTURE);
  const outfile = path.join(dir, 'dist', 'entry.bundle.js');

  try {
    await bundle({
      frameworkRoot: FRAMEWORK_ROOT,
      entries: [path.join(dir, 'entry.js')],
      outfile,
      platform: 'node',
      format: 'cjs',
      dev: !isProd,
    });
    return fs.readFileSync(outfile, 'utf8');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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

  // The strip existing is not enough: pin the wiring itself. The run derives
  // the production rule once and ALL THREE bundles take it, which is what
  // registers the strip inside the wrapper.
  test('main, preload, and renderer bundles all take the production rule', step(() => {
    const task = fs.readFileSync(path.join(FRAMEWORK_ROOT, 'dist', 'gulp', 'tasks', 'bundle.js'), 'utf8');
    assert.ok(task.includes('dev: !isProd'), `expected ${JSON.stringify(task)} to include ${JSON.stringify('dev: !isProd')}`);
    assert.strictEqual(task.split('dev: shared.dev').length - 1, 3);
  }));

  test('the strip comes from the one home (@omega.js/devkit), production only', step(async () => {
    const seen = { prod: [], dev: [] };
    const spy = (into) => ({ name: 'spy', setup: (build) => { into.push(...build.initialOptions.plugins.map((p) => p.name)); } });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-desktop-strip-plugins-'));
    fs.writeFileSync(path.join(dir, 'entry.js'), FIXTURE);

    try {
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
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }

    assert.ok(seen.prod.includes('omega-strip-dev-blocks'), `expected ${JSON.stringify(seen.prod)} to include ${JSON.stringify('omega-strip-dev-blocks')}`);
    assert.ok(!seen.dev.includes('omega-strip-dev-blocks'), `expected ${JSON.stringify(seen.dev)} not to include ${JSON.stringify('omega-strip-dev-blocks')}`);
  }));
});
