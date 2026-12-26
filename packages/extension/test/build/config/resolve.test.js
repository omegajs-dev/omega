// Build-layer tests for build.getConfig() / getManifest() / getPackage() / getEnvironment().
// Stages a temp project dir with config/omega.json5 + src/manifest.json
// + package.json, then loads the build module fresh inside it (utils/package-project.js):
// build.getConfig() / getManifest() resolve their files against process.cwd() at CALL
// time, so each body runs while the project is still the cwd.

const path    = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps, ownEnv } = require('@omega.js/extension/test');
const { SRC, stageProject, inProject } = require('../../../dist/test/utils/package-project.js');

const BUILD_PATH = path.join(SRC, 'build.js');
const PACKAGE_ROOT = path.resolve(__dirname, '..', '..', '..');

describe('build module: config / manifest / package / environment getters', () => {
  const step = steps();

  test('getConfig resolves config/omega.json5 with the targets.extension overlay', step(async () => {
    const tmp = stageProject({ config: `{
          // JSON5 comment on purpose
          brand: { id: 'somiibo', name: 'Somiibo' },
          theme: { id: 'classy' },
          ports: { livereload: 40000 },
          targets: { extension: { type: 'extension', theme: { id: 'custom' } } },
        }` });
    await inProject(tmp, (build) => {
      const cfg = build.getConfig();
      assert.strictEqual(cfg.brand.id, 'somiibo');
      assert.strictEqual(cfg.brand.name, 'Somiibo');
      // targets.extension overlays the top level
      assert.strictEqual(cfg.theme.id, 'custom');
      // a shared section the overlay does not touch passes through
      assert.strictEqual(cfg.ports.livereload, 40000);
    }, BUILD_PATH);
  }));

  test('getConfig returns {} when no omega.json5 exists', step(async () => {
    const tmp = stageProject({});
    await inProject(tmp, (build) => {
      assert.deepStrictEqual(build.getConfig(), {});
    }, BUILD_PATH);
  }));

  test('getConfig hard-fails on secret-shaped keys', step(async () => {
    const tmp = stageProject({ config: `{ brand: { id: 'x', name: 'X' }, analytics: { providers: { google: { id: '', secret: 'leak' } } }, targets: { extension: { type: 'extension' } } }` });
    await inProject(tmp, (build) => {
      let threw = null;
      try { build.getConfig(); } catch (e) { threw = e; }
      assert.match(threw ? threw.message : '', /[Ss]ecret/);
    }, BUILD_PATH);
  }));

  // A retired key's settings are silently lost, so it is fatal, on EVERY call:
  // tasks call getConfig() at require time, one after another, and a warn-once
  // flag would leave calls 2..n reading the broken config in silence.
  test('getConfig hard-fails on a retired key: every call, not once per process', step(async () => {
    const tmp = stageProject({ config: `{ brand: { id: 'x', name: 'X' }, payment: { processors: { stripe: {} } }, targets: { extension: { type: 'extension' } } }` });
    await inProject(tmp, (build) => {
      let first = null;
      try { build.getConfig(); } catch (e) { first = e; }
      assert.match(first ? first.message : '', /payment\.processors\.stripe is not a key the schema declares/);

      let second = null;
      try { build.getConfig(); } catch (e) { second = e; }
      assert.match(second ? second.message : '', /payment\.processors\.stripe is not a key the schema declares/);
    }, BUILD_PATH);
  }));

  // The environment overlay a BUILD composes is the one the lane names, never
  // the machine's: OMEGA_BUILD_MODE is the lane's word for a production bake,
  // and a dev boot is development. Same rule, same shape, in @omega.js/desktop.
  test('getConfig composes the PRODUCTION overlay in a build, the ambient one in a dev boot', step(async () => {
    const tmp = stageProject({
      config: `{ brand: { id: 'somiibo', name: 'Somiibo' }, theme: { id: 'base' }, targets: { extension: { type: 'extension' } } }`,
      files: {
        'config/omega.production.json5': `{ theme: { id: 'production' } }`,
        'config/omega.development.json5': `{ theme: { id: 'development' } }`,
      },
    });
    // A fresh lane each time: OMEGA_ENVIRONMENT is the ONE input and
    // build.js sets it at LOAD from the build-mode flag, so each
    // sub-case re-enters inProject (which loads the module fresh) on its
    // own env rather than reusing a build module loaded under the other lane.
    const freshLane = { OMEGA_ENVIRONMENT: undefined, ENVIRONMENT: undefined, FUNCTIONS_EMULATOR: undefined, TERM_PROGRAM: undefined };

    await inProject(tmp, (build) => {
      assert.strictEqual(build.getConfig().theme.id, 'production');
      assert.strictEqual(build.getEnvironment(), 'production');
    }, BUILD_PATH, { env: ownEnv({ ...freshLane, OMEGA_BUILD_MODE: 'true' }) });
    // A dev boot names nothing and resolves development, never a
    // machine-sniffed answer.
    await inProject(tmp, (build) => {
      assert.strictEqual(build.getConfig().theme.id, 'development');
      assert.strictEqual(build.getEnvironment(), 'development');
    }, BUILD_PATH, { env: ownEnv({ ...freshLane, OMEGA_BUILD_MODE: undefined }) });
  }));

  test('getManifest returns parsed JSON5 from src/manifest.json', step(async () => {
    const tmp = stageProject({ files: { 'src/manifest.json': `{ manifest_version: 3, name: 'Test', version: '1.0.0' }` } });
    await inProject(tmp, (build) => {
      const m = build.getManifest();
      assert.strictEqual(m.manifest_version, 3);
      assert.strictEqual(m.name, 'Test');
      assert.strictEqual(m.version, '1.0.0');
    }, BUILD_PATH);
  }));

  test('getManifest returns {} when src/manifest.json is absent', step(async () => {
    const tmp = stageProject({});
    await inProject(tmp, (build) => {
      assert.deepStrictEqual(build.getManifest(), {});
    }, BUILD_PATH);
  }));

  // Every gulp task reads both files as it loads, so the message is all a build prints
  for (const [reader, file] of [['getManifest', path.join('src', 'manifest.json')], ['getPackage', 'package.json']]) {
    test(`${reader} names ${file} and the reason when it holds a typo`, step(async () => {
      const tmp = stageProject({ files: { [file]: '{ "name": Test }' } });
      await inProject(tmp, (build) => {
        assert.throws(() => build[reader]('project'), {
          message: `Failed to parse ${path.join(process.cwd(), file)}: JSON5: invalid character 'T' at 1:11`,
        });
      }, BUILD_PATH);
    }));
  }

  test('getPackage("project") reads cwd package.json', step(async () => {
    const tmp = stageProject({ pkg: `{ "name": "test-ext", "version": "2.0.0" }` });
    await inProject(tmp, (build) => {
      const pkg = build.getPackage('project');
      assert.strictEqual(pkg.name, 'test-ext');
      assert.strictEqual(pkg.version, '2.0.0');
    }, BUILD_PATH);
  }));

  test('getPackage("main") reads the framework\'s own package.json', step(() => {
    const build = require(BUILD_PATH);
    const pkg = build.getPackage('main');
    assert.strictEqual(pkg.name, '@omega.js/extension');
  }));

  // The environment reads ONE input, `OMEGA_ENVIRONMENT`, and build.js sets it
  // at LOAD from the lane: OMEGA_BUILD_MODE means a production bake, an
  // inherited variable is kept, and a bare dev boot is development.
  test('getEnvironment answers the one input the lane set', step(async () => {
    const tmp = stageProject({});
    const lane = (vars) => inProject(tmp, (build) => build.getEnvironment(), BUILD_PATH, {
      env: ownEnv({ OMEGA_ENVIRONMENT: undefined, OMEGA_BUILD_MODE: undefined, NODE_ENV: undefined, ...vars }),
    });

    assert.strictEqual(await lane({ OMEGA_BUILD_MODE: 'true' }), 'production');
    assert.strictEqual(await lane({}), 'development');
    assert.strictEqual(await lane({ OMEGA_ENVIRONMENT: 'testing' }), 'testing');
    // A production build spawned from a test run still bakes production.
    assert.strictEqual(await lane({ OMEGA_ENVIRONMENT: 'testing', OMEGA_BUILD_MODE: 'true' }), 'production');
  }));

  test('the three checks derive from it, and a missing input is a loud error', step(() => {
    const build = require(BUILD_PATH);
    for (const name of ['development', 'testing', 'production']) {
      const env = ownEnv({ OMEGA_ENVIRONMENT: name });
      assert.strictEqual(build.getEnvironment({ env }), name);
      assert.strictEqual(build.isDevelopment({ env }), name === 'development');
      assert.strictEqual(build.isTesting({ env }), name === 'testing');
      assert.strictEqual(build.isProduction({ env }), name === 'production');
    }
    assert.throws(() => build.getEnvironment({ env: ownEnv(['OMEGA_ENVIRONMENT']) }), { message: /OMEGA_ENVIRONMENT/ });
  }));

  test('getLiveReloadPort defaults to 35729', step(() => {
    const build = require(BUILD_PATH);
    assert.strictEqual(build.getLiveReloadPort({ env: ownEnv(['OMEGA_LIVERELOAD_PORT']) }), 35729);
  }));

  test('getRootPath("project") returns cwd, getRootPath("main") returns the framework root', step(() => {
    const build = require(BUILD_PATH);
    assert.strictEqual(build.getRootPath('project'), process.cwd());
    assert.strictEqual(build.getRootPath('main'), PACKAGE_ROOT);
  }));
});
