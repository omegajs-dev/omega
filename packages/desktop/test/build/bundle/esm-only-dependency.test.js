// An ESM-only dependency, bundled into main and preload. Both Node bundles are
// CommonJS, where esbuild rewrites `import.meta` to `{}`, so a dependency doing
// `createRequire(import.meta.url)` (yargs 18 does) would throw at boot;
// @omega.js/devkit's `bundle()` composes the answer for every cjs+node build.
// The proof is a RUN: devkit's `test/fixtures/esm-only-package` is installed into
// a staged project the way a brand installs a dependency, the REAL bundle task
// builds it, and the bundle runs under Node as Electron runs `dist/main.bundle.js`.

require('../../../dist/vendor/devkit/test/temp-home.js');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp } = require('@omega.js/desktop/test');
const { installEsmOnlyFixture, FIXTURE_NAME, NODE_MARKER } = require('../../../dist/vendor/devkit/test/esm-only-fixture.js');

const SRC = path.join(__dirname, '..', '..', '..', 'dist');
const TASK = path.join(SRC, 'gulp', 'tasks', 'bundle.js');

// What each entry prints once it has loaded the ESM-only dependency: the run's
// whole answer, on one line, so the test reads it out of stdout.
function probe(name) {
  return [
    `const fixture = require(${JSON.stringify(FIXTURE_NAME)});`,
    `console.log('${name}:' + JSON.stringify({ fileUrl: fixture.fileUrl, viaRequire: fixture.viaRequire, marker: fixture.marker }));`,
    '',
  ].join('\n');
}

// A desktop project with the fixture installed, built by the real task. The
// task reads its project (package.json / config / dist) from cwd at require
// time, so the module is flushed and required fresh inside the staged dir, the
// way every other build suite drives it.
async function buildStagedProject() {
  const tmp = mkTmp('desktop-esm-only-');
  fs.writeFileSync(path.join(tmp, 'package.json'), '{ "name": "staged-desktop", "version": "1.0.0" }');

  const write = (relative, contents) => {
    const full = path.join(tmp, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, contents);
  };
  write('config/omega.json5', `{
    brand: { id: 'staged', name: 'Staged' },
    cloud: { config: { apiKey: 'AIza-staged', projectId: 'demo-staged' } },
    targets: { desktop: { type: 'desktop' } },
  }`);
  write('src/main.js', probe('main'));
  write('src/preload.js', probe('preload'));

  // The dependency as npm installs one: a package directory under the
  // consumer's own node_modules, found by the bundler's normal resolution.
  installEsmOnlyFixture(tmp);

  // The process has one cwd and the build reads it with no root in its place: borrow it, hand it back.
  const oldCwd = process.cwd();
  const flush = () => {
    for (const key of Object.keys(require.cache)) {
      if (key.startsWith(SRC + path.sep)) delete require.cache[key];
    }
  };

  flush();
  try {
    process.chdir(tmp);
    const task = require(TASK);
    await new Promise((resolve, reject) => task((error) => (error ? reject(error) : resolve())));
  } finally {
    process.chdir(oldCwd);
    flush();
  }

  return tmp;
}

// Run an emitted Node bundle the way Electron runs it: a plain Node process on
// the file the build wrote.
function run(file, name) {
  const ran = spawnSync(process.execPath, [file], { encoding: 'utf8' });
  const line = (ran.stdout || '').split('\n').find((text) => text.startsWith(`${name}:`));

  return {
    status: ran.status,
    stderr: ran.stderr,
    result: line ? JSON.parse(line.slice(name.length + 1)) : null,
  };
}

describe('an ESM-only dependency bundles into main and preload, and RUNS', () => {
  const step = steps();

  test('main and preload each carry the ESM-only dependency and boot with a real import.meta.url', step(async () => {
    const tmp = await buildStagedProject();
    try {
      for (const name of ['main', 'preload']) {
        const bundleFile = path.join(tmp, 'dist', `${name}.bundle.js`);
        assert.strictEqual(fs.existsSync(bundleFile), true);

        const { status, stderr, result } = run(bundleFile, name);
        // Without the composed define this is where it ends: createRequire
        // gets `undefined` and throws before the app's first line.
        assert.strictEqual(status, 0);
        assert.ok(!stderr.includes('ERR_INVALID_ARG_VALUE'), `expected ${JSON.stringify(stderr)} not to include ${JSON.stringify('ERR_INVALID_ARG_VALUE')}`);

        assert.strictEqual(result.marker, NODE_MARKER);
        assert.strictEqual(result.fileUrl.startsWith('file://'), true);
        // The require the dependency opened for itself actually works.
        assert.strictEqual(result.viaRequire, true);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));
});
