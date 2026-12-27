// Build-layer tests for what the build bakes as OMEGA_BUILD_JSON: one wrapper,
// `{ config, package, mode, license, builtAt }`, on every surface.
// The renderer gets the browser-safe subset (@omega.js/config's clientConfig) in
// the ONE `dist/build.js` every view's shell loads first, as web and the extension
// do. main / preload carry that subset and what the main process reads beside it
// (mainConfig), as an esbuild define plus the banner. Anyone can unpack a packaged
// app, so the GCP account facts and the brand's provisioning sections stay out of all three.

const path = require('path');
const fs = require('fs');
const vm = require('vm');
const assert = require('node:assert/strict');
const { describe, test, before, inApp, steps, mkTmp } = require('@omega.js/desktop/test');
const { SRC: DIST, inProject, endOf } = require('../../lib/_in-project.js');
const { builtApp, bootBuiltApp } = require('../../lib/_built-app.js');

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
    facts: buildFacts({ config: CONFIG(), pkg, mode: MODE, dev: { ports: { backend: 5002 } } }),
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
// `others` are the brand's targets beside the app.
async function inStagedProject(fn, others = {}) {
  const tmp = mkTmp('desktop-build-json-');
  fs.writeFileSync(path.join(tmp, 'package.json'), '{ "name": "staged-desktop", "version": "3.1.4" }');
  fs.mkdirSync(path.join(tmp, 'config'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'config', 'omega.json5'), `{
    brand: { id: 'staged', name: 'Staged' },
    cloud: { config: { apiKey: 'AIza-staged', projectId: 'demo-staged' }, billingAccount: '01ABCD-234567-89EFGH' },
    targets: ${JSON.stringify({ desktop: { type: 'desktop' }, ...others })},
  }`);

  const write = (relative, contents) => {
    const full = path.join(tmp, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, contents);
  };
  write('src/assets/js/components/main/index.js', [
    'try { globalThis.__fromWindow = window.OMEGA_BUILD_JSON.config.brand.id; } catch (e) { globalThis.__fromWindow = null; }',
    '',
  ].join('\n'));

  return inProject(tmp, async (task) => {
    assert.strictEqual(await endOf(task), null);
    return fn(tmp);
  }, TASK);
}

describe('build json bake: one wrapper, one dist/build.js for the renderer', () => {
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
  test('the page template loads build.js as its first script, ahead of the view bundle', step(() => {
    const template = fs.readFileSync(PAGE_TEMPLATE, 'utf8');
    const loader = template.indexOf('<script src="../../build.js');
    const bundle = template.indexOf('<script src="../../assets/js/components/');

    assert.strictEqual(loader > -1, true);
    assert.strictEqual(bundle > loader, true);
    // The FIRST script tag in the shell, full stop.
    assert.strictEqual(template.indexOf('<script'), loader);
  }));

  test('a real build writes ONE dist/build.js, and the renderer bundle carries no copy', step(async () => {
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
    });
  }));

  for (const [named, others, backend] of [
    ['no target of the type `backend`', { web: { type: 'web' } }, false],
    ['one, named `api`', { api: { type: 'backend' } }, true],
  ]) {
    test(`the build.js of a brand with ${named} says \`backend: ${backend}\``, step(async () => {
      await inStagedProject((tmp) => {
        assert.strictEqual(loadBuildJs(path.join(tmp, 'dist', 'build.js')).config.backend, backend);
      }, others);
    }));
  }
});

// What a brand's config says that no part of its app reads: one value of each path, found nowhere else.
const OWNERS_ONLY = {
  'cloud.billingAccount': 'billingAccounts/01FEDC-765432-10ABCD',
  'cloud.organizationId': '987654321012',
  'account.admins': 'owner@whole-brand.test',
  certificates: 'WHOLE_BRAND_CERTIFICATE',
  marketing: 'whole-brand-campaign-list',
  targets: 'whole-brand-storefront',
};

const WHOLE_BRAND = {
  brand: { id: 'whole-brand', name: 'Whole Brand', url: 'https://whole-brand.test', contact: { email: 'support@whole-brand.test' } },
  cloud: {
    provider: 'firebase',
    config: { projectId: 'demo-whole-brand' },
    billingAccount: OWNERS_ONLY['cloud.billingAccount'],
    organizationId: OWNERS_ONLY['cloud.organizationId'],
  },
  account: { admins: [{ email: OWNERS_ONLY['account.admins'], account: true }] },
  certificates: { providers: { apple: { certificates: [{ type: OWNERS_ONLY.certificates }] } } },
  marketing: { campaigns: { providers: { sendgrid: { listId: OWNERS_ONLY.marketing } } } },
  targets: {
    [OWNERS_ONLY.targets]: { type: 'web' },
    desktop: {
      type: 'desktop',
      windows: { main: { width: 910 } },
      startup: { mode: 'hidden' },
      autoUpdate: { enabled: false },
      releases: { enabled: false },
    },
  },
};

describe('build json bake: a production app of a brand whose config says more than the app needs', () => {
  let root = null;

  before(async () => {
    root = await builtApp({ environment: 'production', files: { 'config/omega.json5': JSON.stringify(WHOLE_BRAND) } });
    bootBuiltApp(root);
  });

  test('neither node bundle holds a value of a section the app never reads', () => {
    const heldBy = (bundle) => {
      const source = fs.readFileSync(path.join(root, 'dist', bundle), 'utf8');
      return Object.keys(OWNERS_ONLY).filter((at) => source.includes(OWNERS_ONLY[at]));
    };

    assert.deepStrictEqual({ main: heldBy('main.bundle.js'), preload: heldBy('preload.bundle.js') }, { main: [], preload: [] });
  });

  inApp('boot', ({ test, waitFor, omega }) => {
    test('the app starts on the config it was packed with: its check passes and its window opens as the brand set it', async () => {
      const win = await waitFor(() => omega.windows.get('main'));
      return { initialized: omega._initialized, width: win.getBounds().width };
    }, (value) => assert.deepStrictEqual(value, { initialized: true, width: 910 }));

    test('its main process has the sections it reads, the web config of its cloud, the brand and the build facts', () => {
      const { windows, startup, autoUpdate, cloud, brand, runtime, environment, version, target, backend, buildTime } = omega.config;
      return {
        windows, mode: startup.mode, updates: autoUpdate.enabled, project: cloud.config.projectId, name: brand.name,
        facts: { runtime, environment, version, target, backend, buildTime: typeof buildTime },
      };
    }, (value) => assert.deepStrictEqual(value, {
      windows: { main: { width: 910 } },
      mode: 'hidden',
      updates: false,
      project: 'demo-whole-brand',
      name: 'Whole Brand',
      facts: { runtime: 'electron', environment: 'production', version: '1.0.0', target: 'desktop', backend: false, buildTime: 'number' },
    }));
  });
});
