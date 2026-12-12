// Build-layer tests for what the build bakes as OMEGA_BUILD_JSON: one wrapper,
// `{ config, package, mode, license, builtAt }`, on every surface.
// main / preload carry the WHOLE resolved config (an esbuild define plus the
// banner): a packaged main process boots from it, and neither is a public surface.
// The renderer gets the browser-safe subset (@omega.js/config's clientConfig) in
// the ONE `dist/build.js` every view's shell loads first, as web and the extension
// do. Its bundle is readable from DevTools, so the GCP account facts and the
// brand's provisioning sections stay out of it.

require('../../dist/vendor/devkit/test/temp-home.js');
const path = require('path');
const fs = require('fs');
const vm = require('vm');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp } = require('@omega.js/desktop/test');

const FRAMEWORK_ROOT = path.join(__dirname, '..', '..');
const DIST = path.join(FRAMEWORK_ROOT, 'dist');
const TASK = path.join(DIST, 'gulp', 'tasks', 'bundle.js');
const PAGE_TEMPLATE = path.join(DIST, 'config', 'page-template.html');

// A resolved desktop config with one section from each side of the gate.
const CONFIG = () => ({
  brand: { id: 'paperloom', name: 'Paperloom' },
  theme: { id: 'classy' },
  cloud: {
    provider: 'firebase',
    config: { apiKey: 'public-web-key', projectId: 'paperloom-prod' },
    billingAccount: '01ABCD-234567-89EFGH',
  },
  app: { productName: 'Paperloom' },
  platforms: { windows: { signing: 'cloud' } },
  certificates: { providers: { apple: { teamId: 'TEAM' } } },
  account: { admins: [{ email: 'root@paperloom.com' }] },
  repo: { provider: 'github', owner: 'Paperloom' },
});

const MODE = { environment: 'production', build: true, publish: false, server: false };

const INPUT = () => {
  const { buildFacts } = require(TASK);
  const pkg = { name: 'paperloom', version: '3.1.4' };

  return {
    config: CONFIG(),
    facts: buildFacts({ pkg, mode: MODE, dev: { ports: { backend: 5002 } } }),
    pkg,
    mode: MODE,
    license: { status: 'licensed', payments: 'live', attribution: 'removed' },
  };
};

// Run a `build.js` the way a browser does: a scope whose only global is `self`.
function loadBuildJs(file) {
  const scope = { self: {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), scope);
  return scope.self.OMEGA_BUILD_JSON;
}

// Stage a minimal desktop project and run the REAL bundle task in it: the task
// reads its project (package.json / config / dist) from cwd at require time.
async function inStagedProject(fn) {
  const tmp = mkTmp('desktop-build-json-');
  fs.writeFileSync(path.join(tmp, 'package.json'), '{ "name": "staged-desktop", "version": "3.1.4" }');
  fs.mkdirSync(path.join(tmp, 'config'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'config', 'omega.json5'), `{
    brand: { id: 'staged', name: 'Staged' },
    cloud: { config: { apiKey: 'AIza-staged', projectId: 'demo-staged' }, billingAccount: '01ABCD-234567-89EFGH' },
    targets: { desktop: { type: 'desktop' } },
  }`);

  const write = (relative, contents) => {
    const full = path.join(tmp, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, contents);
  };
  write('src/main.js', 'globalThis.__main = OMEGA_BUILD_JSON.config.brand.id;\n');
  write('src/preload.js', 'globalThis.__preload = OMEGA_BUILD_JSON.config.brand.id;\n');
  write('src/assets/js/components/main/index.js', [
    'try { globalThis.__fromWindow = window.OMEGA_BUILD_JSON.config.brand.id; } catch (e) { globalThis.__fromWindow = null; }',
    '',
  ].join('\n'));

  // The process has one cwd and the build reads it with no root in its place: borrow it, hand it back.
  const oldCwd = process.cwd();
  const flush = () => {
    for (const key of Object.keys(require.cache)) {
      if (key.startsWith(DIST + path.sep)) delete require.cache[key];
    }
  };

  flush();
  try {
    process.chdir(tmp);
    const task = require(TASK);
    await new Promise((resolve, reject) => task((error) => (error ? reject(error) : resolve())));
    return await fn(tmp);
  } finally {
    process.chdir(oldCwd);
    flush();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

describe('build json bake: one wrapper, one dist/build.js for the renderer (#894, #743)', () => {
  const step = steps();

  test('the wrapper is { config, package, mode, license, builtAt } on both halves', step(() => {
    const { composeBuildJson, composeClientBuildJson } = require(TASK);

    const input = INPUT();
    const buildJson = composeBuildJson(input);
    const clientJson = composeClientBuildJson(input);

    for (const blob of [buildJson, clientJson]) {
      assert.deepStrictEqual(Object.keys(blob).sort(), ['builtAt', 'config', 'license', 'mode', 'package']);
      assert.strictEqual(blob.package.version, '3.1.4');
      assert.strictEqual(blob.license.status, 'licensed');
      assert.strictEqual(typeof blob.builtAt, 'string');
      // The mode is the same THREE keys everywhere: desktop's own
      // `server` verdict stays inside the build module.
      assert.deepStrictEqual(Object.keys(blob.mode).sort(), ['build', 'environment', 'publish']);
      assert.strictEqual(blob.mode.environment, 'production');
      assert.strictEqual(blob.mode.build, true);
    }
  }));

  test('main and preload keep the WHOLE resolved config: the main process boots from it', step(() => {
    const { composeBuildJson } = require(TASK);

    const buildJson = composeBuildJson(INPUT());

    assert.strictEqual(buildJson.config.platforms.windows.signing, 'cloud');
    assert.strictEqual(buildJson.config.certificates.providers.apple.teamId, 'TEAM');
    assert.strictEqual(buildJson.config.cloud.billingAccount, '01ABCD-234567-89EFGH');
    // Plus the build facts main reads off it
    assert.strictEqual(buildJson.config.version, '3.1.4');
    assert.strictEqual(buildJson.config.dev.ports.backend, 5002);
  }));

  test('the RENDERER snapshot carries the client subset, and no credential section at all', step(() => {
    const { composeClientBuildJson } = require(TASK);

    const clientJson = composeClientBuildJson(INPUT());

    // What the renderer's @omega.js/client actually boots from
    assert.strictEqual(clientJson.config.brand.id, 'paperloom');
    assert.strictEqual(clientJson.config.theme.id, 'classy');
    assert.strictEqual(clientJson.config.cloud.config.apiKey, 'public-web-key');
    assert.strictEqual(clientJson.config.app.productName, 'Paperloom');
    assert.strictEqual(clientJson.config.version, '3.1.4');
    assert.strictEqual(clientJson.config.dev.ports.backend, 5002);
    // The runtime is BAKED: the client's own sniff has no Electron
    // signal to find in a renderer and would answer 'web'.
    assert.strictEqual(clientJson.config.runtime, 'electron');

    // …and nothing a public surface has no business carrying
    assert.strictEqual(clientJson.config.platforms, undefined);
    assert.strictEqual(clientJson.config.certificates, undefined);
    assert.strictEqual(clientJson.config.account, undefined);
    assert.strictEqual(clientJson.config.repo, undefined);
    assert.strictEqual(clientJson.config.cloud.billingAccount, undefined);
  }));

  // The load order the renderer depends on: the shell's FIRST script is the
  // snapshot, ahead of the view's own bundle. `../../build.js` from
  // dist/views/<view>/ is dist/build.js, and a packaged app resolves it
  // inside the asar exactly as the bundle tag beside it does.
  test('the page template loads build.js as its first script, ahead of the view bundle (#743)', step(() => {
    const template = fs.readFileSync(PAGE_TEMPLATE, 'utf8');
    const loader = template.indexOf('<script src="../../build.js');
    const bundle = template.indexOf('<script src="../../assets/js/components/');

    assert.strictEqual(loader > -1, true);
    assert.strictEqual(bundle > loader, true);
    // The FIRST script tag in the shell, full stop.
    assert.strictEqual(template.indexOf('<script'), loader);
  }));

  test('a real build writes ONE dist/build.js, and the renderer bundle carries no copy (#743)', step(async () => {
    await inStagedProject(async (tmp) => {
      const loader = path.join(tmp, 'dist', 'build.js');
      assert.strictEqual(fs.existsSync(loader), true);

      const buildJson = loadBuildJs(loader);
      assert.strictEqual(buildJson.config.brand.id, 'staged');
      assert.strictEqual(buildJson.config.runtime, 'electron');
      assert.strictEqual(buildJson.config.cloud.config.apiKey, 'AIza-staged');
      // The subset gate ran: a provisioning fact never reaches the file a
      // renderer (and anyone with DevTools) reads.
      assert.strictEqual(buildJson.config.cloud.billingAccount, undefined);

      // The renderer bundle carries neither the banner nor the define: with
      // no build.js loaded there is no snapshot in that scope at all.
      const rendererBundle = path.join(tmp, 'dist', 'assets', 'js', 'components', 'main.bundle.js');
      const source = fs.readFileSync(rendererBundle, 'utf8');
      assert.ok(!source.includes('OMEGA_BUILD_JSON={'), `expected ${JSON.stringify(source)} not to include ${JSON.stringify('OMEGA_BUILD_JSON={')}`);
      assert.ok(!source.includes('OMEGA_BUILD_JSON = {'), `expected ${JSON.stringify(source)} not to include ${JSON.stringify('OMEGA_BUILD_JSON = {')}`);

      const scope = { self: {} };
      scope.window = scope.self;
      vm.runInNewContext(source, scope);
      assert.strictEqual(scope.__fromWindow, null);

      // Loaded the way a view loads it, build.js first, it answers.
      const loaded = { self: {} };
      loaded.window = loaded.self;
      vm.runInNewContext(fs.readFileSync(loader, 'utf8'), loaded);
      vm.runInNewContext(source, loaded);
      assert.strictEqual(loaded.__fromWindow, 'staged');

      // main and preload still carry the WHOLE config as a define: they are
      // Node, and a packaged main boots from it inside the asar.
      const mainBundle = fs.readFileSync(path.join(tmp, 'dist', 'main.bundle.js'), 'utf8');
      assert.ok(mainBundle.includes('OMEGA_BUILD_JSON'), `expected ${JSON.stringify(mainBundle)} to include ${JSON.stringify('OMEGA_BUILD_JSON')}`);
      assert.ok(mainBundle.includes('01ABCD-234567-89EFGH'), `expected ${JSON.stringify(mainBundle)} to include ${JSON.stringify('01ABCD-234567-89EFGH')}`);
      assert.strictEqual(fs.existsSync(path.join(tmp, 'dist', 'preload.bundle.js')), true);
    });
  }));
});
