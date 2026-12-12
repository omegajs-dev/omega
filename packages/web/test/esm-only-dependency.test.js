/**
 * An ESM-only dependency, through @omega.js/web's two bundle lanes
 * ([#906](https://github.com/Omega-JS-Stack/omega/issues/906)).
 *
 * The bug that opened the issue is CommonJS-only (esbuild rewrites
 * `import.meta` to `{}` there, and @omega.js/devkit's `bundle()` composes the
 * answer for every cjs+node build); web emits browser output, esm for page
 * assets and iife for the service worker. What these cases pin is the other
 * half of the same promise, on this target: a package that ships ESM ONLY
 * resolves, bundles and RUNS.
 *
 * The dependency is the ONE fixture every target proves this with
 * (@omega.js/devkit's `test/esm-only-fixture`), installed into a temp site the
 * way npm installs a dependency. Its BROWSER entry is what a web bundle gets,
 * by export condition.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/web/test');
const { buildAssets } = require('../dist/assets.js');
const { buildServiceWorker } = require('../dist/service-worker.js');
const { installEsmOnlyFixture, FIXTURE_NAME, BROWSER_MARKER } = require('../dist/vendor/devkit/test/esm-only-fixture.js');

const { CORE_DIR, THEMES_DIR, CLIENT_ENTRY } = require('./lib/web-target.js');

// One temp site per process (#182's rule for this suite's out dirs), holding
// the installed dependency, the page module that imports it and the service
// worker that imports it.
const SITE = mkTmp('web-esm-only-');
const OUT = path.join(SITE, 'out');

function write(relative, contents) {
  const full = path.join(SITE, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, contents);
  return full;
}

write('js/pages/index.js', [
  `import { describeFixture, marker } from '${FIXTURE_NAME}';`,
  'export default function initialize() {',
  '  return { described: describeFixture(), marker };',
  '}',
  '',
].join('\n'));

write('sw/service-worker.js', [
  `import { describeFixture, marker } from '${FIXTURE_NAME}';`,
  'self.__described = describeFixture();',
  'self.__marker = marker;',
  '',
].join('\n'));

installEsmOnlyFixture(SITE);

describe('esm-only-dependency', () => {
  test('the page-asset lane bundles an ESM-only dependency (esm + splitting, browser)', async () => {
    const manifest = await buildAssets({
      layers: [SITE],
      themeRoots: [],
      sectionRoots: [],
      themesDir: THEMES_DIR,
      coreDir: CORE_DIR,
      outDir: OUT,
      clientEntry: CLIENT_ENTRY,
      only: 'js',
      dev: true,
    });

    const urls = manifest.js.pages.index;
    assert.ok(urls && urls.length, `the page module is an entry (${JSON.stringify(manifest.js.pages)})`);

    // The dependency's own code is IN the output graph: its text lands in the
    // entry chunk or in a shared chunk beside it, which is esbuild's call.
    const emitted = fs.readdirSync(path.join(OUT, 'assets', 'js'), { recursive: true })
      .map((rel) => path.join(OUT, 'assets', 'js', String(rel)))
      .filter((file) => file.endsWith('.js') && fs.statSync(file).isFile())
      .map((file) => fs.readFileSync(file, 'utf8'));

    assert.ok(emitted.some((source) => source.includes(BROWSER_MARKER)), 'the ESM-only dependency was bundled into the page assets');
  });

  test('the service worker bundles an ESM-only dependency and RUNS it (iife, browser)', async () => {
    const url = await buildServiceWorker({
      consumerDir: path.join(SITE, 'sw'),
      outDir: OUT,
      clientEntry: CLIENT_ENTRY,
      dev: true,
    });
    assert.strictEqual(url, '/service-worker.js');

    // Evaluated the way a browser evaluates a classic worker script: one
    // self-contained iife, against a worker global and nothing else.
    const scope = {};
    scope.self = scope;
    scope.globalThis = scope;
    vm.runInNewContext(fs.readFileSync(path.join(OUT, 'service-worker.js'), 'utf8'), scope);

    assert.strictEqual(scope.__marker, BROWSER_MARKER);
    assert.strictEqual(scope.__described, `${BROWSER_MARKER}:browser`);
  });
});
