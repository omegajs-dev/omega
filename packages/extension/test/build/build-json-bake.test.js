// The OMEGA_BUILD_JSON bake, bundle lane: the snapshot an extension context reads
// is written ONCE, as `dist/build.js` (a script tag in the page template,
// importScripts in background.js, copied into every packaged raw dir). Pinned: the
// one file, the bundles carrying no copy of their own, and the facts inside it
// (`cloud` for the SW's auth, the license stamp outside `config`, the dev port map).
// The task reads its project from cwd at REQUIRE time, so each test stages a temp
// project, chdirs into it, and requires the task fresh (utils/package-project.js).

require('../../dist/vendor/devkit/test/temp-home.js');
const path = require('path');
const fs   = require('fs');
const vm   = require('vm');
const assert = require('node:assert/strict');
const { describe, test, steps, withEnv, mkTmp } = require('@omega.js/extension/test');
const { writeJson } = require('../../dist/vendor/devkit/write-json.js');
const { SRC, stageProject, inProject } = require('../../dist/test/utils/package-project.js');

const TASK_PATH = path.join(SRC, 'gulp', 'tasks', 'bundle.js');
const { readBakedBuildJson } = require(path.join(SRC, 'gulp', 'tasks', 'utils', 'build-json.js'));

// The boot lane loads the in-tree fixture consumer, which stands in for a real
// built extension, so it carries a checked-in copy of the banner.
const FIXTURE = path.join(SRC, 'test', 'fixtures', 'consumer-extension', 'dist');

// An entry that reads the snapshot off the globals `/build.js` assigned (`self`
// for background.js, `window`/`globalThis` for a page context). Guarded, so a run
// with NO build.js loaded first proves the bundle carries no copy of its own.
const PROBE_ENTRY = [
  'try { globalThis.__fromGlobal = globalThis.OMEGA_BUILD_JSON.config.brand.id; } catch (e) { globalThis.__fromGlobal = null; }',
  'try { globalThis.__fromSelf = self.OMEGA_BUILD_JSON.config.brand.id; } catch (e) { globalThis.__fromSelf = null; }',
  '',
].join('\n');

// Run an emitted bundle the way a browser would (a self-contained iife) and hand
// back what it set. `loader` is the build.js the context loaded first; without it
// the scope has no snapshot at all, which a bundle carrying its own copy would hide.
function runBundleFile(file, options = {}) {
  const scope = {};
  scope.self = scope;
  if (options.loader) vm.runInNewContext(fs.readFileSync(options.loader, 'utf8'), scope);
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), scope);
  return scope;
}

describe('OMEGA_BUILD_JSON bake: composed once, carried by every emitted bundle (#743)', () => {
  const step = steps();

  test('the build writes ONE dist/build.js, and the bundles carry no copy (#743)', step(async () => {
    const tmp = stageProject({
      config: `{
            brand: { id: 'staged', name: 'Staged' },
            targets: { extension: { type: 'extension' } },
          }`,
      files: {
        // The service worker's entry and a page entry: the two contexts that
        // read the snapshot by two different mechanisms.
        'src/assets/js/components/background/index.js': PROBE_ENTRY,
        'src/assets/js/components/popup/index.js': PROBE_ENTRY,
      },
    });
    try {
      await inProject(tmp, async (task) => {
        const failure = await new Promise((resolve) => task.bundleTask(resolve));
        assert.strictEqual(failure, undefined);

        // ONE file, at the root a page's `/build.js` and the worker's
        // importScripts both resolve against.
        const loader = path.join(tmp, 'dist', 'build.js');
        assert.strictEqual(fs.existsSync(loader), true);
        assert.strictEqual(readBakedBuildJson(loader).config.brand.id, 'staged');

        for (const name of ['background', 'popup']) {
          const emitted = path.join(tmp, 'dist', 'assets', 'js', 'components', `${name}.bundle.js`);
          assert.strictEqual(fs.existsSync(emitted), true);

          // Loaded the way the artifact loads it: build.js first, then the
          // bundle. `self` and `globalThis` both answer, the two names the
          // service worker and every page context read.
          const ran = runBundleFile(emitted, { loader });
          assert.strictEqual(ran.__fromGlobal, 'staged');
          assert.strictEqual(ran.__fromSelf, 'staged');

          // With no build.js loaded, the bundle has nothing: no banner, no
          // define, no second copy of the config in the file a store reads.
          const alone = runBundleFile(emitted);
          assert.strictEqual(alone.__fromGlobal, null);
          assert.strictEqual(alone.__fromSelf, null);
          assert.strictEqual(fs.readFileSync(emitted, 'utf8').includes('OMEGA_BUILD_JSON = {'), false);
        }
      }, TASK_PATH);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  // The boot lane proves a BROWSER resolves the snapshot against the checked-in
  // fixture, so the fixture must stay shaped like a real artifact: one build.js at
  // its root, loaded by both contexts, and neither bundle carrying its own copy.
  test('the boot fixture is a real artifact: one build.js, loaded by both contexts (#743)', step(async () => {
    const loader = path.join(FIXTURE, 'build.js');
    const source = fs.readFileSync(loader, 'utf8');

    // The same two statements devkit writes (@omega.js/devkit/build-json)
    assert.strictEqual(source.startsWith('self.OMEGA_BUILD_JSON = {'), true);
    assert.strictEqual(source.includes('\nself.OMEGA_BUILD_JSON.config.dev = '), true);
    assert.strictEqual(readBakedBuildJson(loader).config.brand.id, 'bxm-fixture');

    // The worker's first line, and the page's first script
    assert.strictEqual(fs.readFileSync(path.join(FIXTURE, 'background.js'), 'utf8').split('\n', 1)[0], "importScripts('/build.js');");
    const popup = fs.readFileSync(path.join(FIXTURE, 'popup.html'), 'utf8');
    assert.strictEqual(popup.indexOf('src="/build.js"') < popup.indexOf('src="popup.bundle.js"'), true);

    for (const file of ['background.js', 'popup.bundle.js']) {
      assert.strictEqual(fs.readFileSync(path.join(FIXTURE, file), 'utf8').includes('OMEGA_BUILD_JSON = {'), false);
    }
  }));

  test('the snapshot carries cloud from config/omega.json5 (#46)', step(async () => {
    const tmp = stageProject({
      config: `{
            brand: { id: 'staged', name: 'Staged' },
            cloud: { config: { apiKey: 'AIza-staged', projectId: 'demo-staged', appId: '1:2:web:3' } },
            targets: { extension: { type: 'extension' } },
          }`,
    });
    try {
      await inProject(tmp, async (task) => {
        const buildJson = await task.composeBuildJson();

        assert.strictEqual(buildJson.config.cloud.config.apiKey, 'AIza-staged');
        assert.strictEqual(buildJson.config.cloud.config.projectId, 'demo-staged');
        // Without it the service worker's Firebase auth never initializes.
        // `cloud.config` is the CANONICAL home @omega.js/client boots from,
        // so the bake mirrors it into no `firebase` blob.
        assert.strictEqual(buildJson.config.firebase, undefined);
      }, TASK_PATH);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('the snapshot records the build\'s license verdict, outside the client config (#320)', step(async () => {
    const tmp = stageProject({
      config: `{ brand: { id: 'staged', name: 'Staged' }, targets: { extension: { type: 'extension' } } }`,
    });
    try {
      await inProject(tmp, async (task) => {
        const buildJson = await task.composeBuildJson();

        // A test run is not a production build, so it never phones home:
        // keyless is what an unlicensed artifact records (spec call 5).
        assert.deepStrictEqual(buildJson.license, { status: 'keyless', payments: 'gated', attribution: 'shown' });
        // A fact about the BUILD: the client contract is untouched.
        assert.strictEqual(buildJson.config.license, undefined);
      }, TASK_PATH);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('a brand that declares no cloud bakes no cloud at all', step(async () => {
    const tmp = stageProject({});
    try {
      await inProject(tmp, async (task) => {
        const buildJson = await task.composeBuildJson();
        // An absent section is absent, never an empty blob the client has
        // to tell apart from a real one.
        assert.strictEqual(buildJson.config.cloud, undefined);
        assert.strictEqual(buildJson.config.firebase, undefined);
      }, TASK_PATH);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  // The wrapper and the subset are the SAME on every browser surface: one
  // declaration decides what goes public, never a per-surface allow list.
  test('the wrapper is { config, package, mode, license, builtAt }, desktop\'s shape (#894)', step(async () => {
    const tmp = stageProject({
      config: `{ brand: { id: 'staged', name: 'Staged' }, targets: { extension: { type: 'extension' } } }`,
    });
    try {
      await inProject(tmp, async (task) => {
        const buildJson = await task.composeBuildJson();

        assert.deepStrictEqual(Object.keys(buildJson).sort(), ['builtAt', 'config', 'license', 'mode', 'package']);
        assert.strictEqual(buildJson.package.name, 'staged-ext');
        assert.strictEqual(buildJson.package.version, '3.1.4');
        assert.strictEqual(buildJson.mode.environment, 'testing');
        assert.strictEqual(typeof buildJson.builtAt, 'string');
      }, TASK_PATH);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('the snapshot carries the client sections and NO credential section (#894)', step(async () => {
    const tmp = stageProject({
      config: `{
            brand: { id: 'staged', name: 'Staged' },
            theme: { id: 'classy' },
            analytics: { providers: { google: { id: 'G-STAGED' } } },
            cloud: { config: { apiKey: 'AIza-staged' }, billingAccount: '01ABCD-234567-89EFGH' },
            certificates: { providers: { apple: { bundleIdPrefix: 'com.staged' } } },
            account: { admins: [{ email: 'root@staged.com' }] },
            repo: { provider: 'github', owner: 'Staged-Org' },
            targets: { extension: { type: 'extension', listings: { chrome: { id: 'abcdefghijklmnopqrstuvwxyzabcdef' } } } },
          }`,
    });
    try {
      await inProject(tmp, async (task) => {
        const config = (await task.composeBuildJson()).config;

        assert.strictEqual(config.brand.id, 'staged');
        assert.strictEqual(config.theme.id, 'classy');
        assert.strictEqual(config.analytics.providers.google.id, 'G-STAGED');
        assert.strictEqual(config.listings.chrome.id, 'abcdefghijklmnopqrstuvwxyzabcdef');
        // The build facts every surface spells the same way
        assert.strictEqual(config.runtime, 'browser-extension');
        assert.strictEqual(config.version, '3.1.4');
        assert.strictEqual(typeof config.buildTime, 'number');
        // The live-reload port rides the local stack's own map
        assert.ok(config.dev.liveReloadPort > (0));
        assert.strictEqual(config.omega, undefined);

        // A store artifact is public: nothing that provisions the brand
        // rides in it.
        assert.strictEqual(config.certificates, undefined);
        assert.strictEqual(config.account, undefined);
        assert.strictEqual(config.repo, undefined);
        assert.strictEqual(config.cloud.billingAccount, undefined);
      }, TASK_PATH);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('the Measurement Protocol secret is baked AFTER the subset gate, the one sanctioned .env value (#626)', step(async () => {
    const tmp = stageProject({
      config: `{
            brand: { id: 'staged', name: 'Staged' },
            analytics: { providers: { google: { id: 'G-STAGED' } } },
            targets: { extension: { type: 'extension' } },
          }`,
    });
    try {
      await withEnv({ GOOGLE_ANALYTICS_SECRET: 'mp-secret' }, () => inProject(tmp, async (task) => {
        const config = (await task.composeBuildJson()).config;

        // publicAtRest (docs/shared/config.md): the SW sends Measurement
        // Protocol events itself, so this one value is sanctioned into the
        // artifact. It never travels through clientConfig, which refuses
        // secret-shaped keys outright.
        assert.strictEqual(config.analytics.providers.google.id, 'G-STAGED');
        assert.strictEqual(config.analytics.providers.google.secret, 'mp-secret');
      }, TASK_PATH));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('the bake carries the sibling backend\'s resolved emulator ports, and never in production (#300)', step(async () => {
    // An extension context has no env and no filesystem: the bake is its
    // ONLY channel to a bumped emulator. Stage the target inside a real brand
    // with a live backend ports file beside it.
    const brand = mkTmp('extension-dev-ports-brand-');
    fs.mkdirSync(path.join(brand, 'config'), { recursive: true });
    fs.writeFileSync(path.join(brand, 'config', 'omega.json5'), `{ brand: { id: 'staged', name: 'Staged' } }`);
    writeJson(path.join(brand, 'targets', 'backend', '.temp', 'ports.json'), {
      ports: { auth: 9100, firestore: 8081, hosting: 5003 }, pid: process.pid, startedAt: 'x',
    });

    // …and a live WEBSITE publishing its resolved origin beside its port:
    // bumped AND https, the pair a port number alone can never express.
    writeJson(path.join(brand, 'targets', 'web', '.temp', 'ports.json'), {
      ports: { website: 4001 }, origin: 'https://localhost:4001', pid: process.pid, startedAt: 'x',
    });

    const app = path.join(brand, 'targets', 'extension');
    fs.mkdirSync(app, { recursive: true });
    fs.writeFileSync(path.join(app, 'package.json'), `{ "name": "staged-ext", "version": "3.1.4" }`);

    // OMEGA_ENVIRONMENT is the ONE environment input and build.js WRITES it at
    // load from the lane, so each simulated lane clears it, or the first lane's
    // word outlives the case. OMEGA_LICENSE_KEY is cleared because a production
    // bake runs the license check: the suite stays offline with a real key exported.
    const bake = (mode) => withEnv({
      OMEGA_ENVIRONMENT: undefined,
      OMEGA_BUILD_MODE: mode === 'production' ? 'true' : undefined,
      NODE_ENV: undefined,
      OMEGA_LICENSE_KEY: undefined,
    }, () => inProject(app, async (task) => (await task.composeBuildJson()).config, TASK_PATH));

    const dev = await bake('development');
    assert.strictEqual(dev.dev.ports.auth, 9100);
    assert.strictEqual(dev.dev.ports.firestore, 8081);
    assert.strictEqual(dev.dev.ports.hosting, 5003);
    // The website's origin is a resolved fact in the same map
    assert.strictEqual(dev.dev.origin, 'https://localhost:4001');

    // A packaged build has no local stack to reach: no map ships
    const production = await bake('production');
    assert.strictEqual(production.dev, undefined);
  }));
});
