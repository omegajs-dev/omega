// Build-layer tests for the ONE `omega` runtime each Electron process exports,
// and for the build-time module (build.js) beside them.
//
// main.js, preload.js and renderer.js each export ONE ready-made instance as the
// module and its class as `.Omega`; a consumer never writes `new`. The renderer
// extends @omega.js/client's base class and requires the preload's bridge, so here
// it is only pinned to refuse to load; its instance is the boot layer's, in a real
// window. Everything that needs a real Electron is the main layer's.

const fs = require('fs');
const path = require('path');
const build = require('../../../dist/build.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv } = require('@omega.js/desktop/test');
const { inProject } = require('../../lib/_in-project.js');

const ROOT = path.join(__dirname, '..', '..', '..', 'dist');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

// The production preload's `window.desktop` keys, in source order
const DESKTOP_KEYS = ['environment', 'ipc', 'storage', 'theme', 'fontawesome', 'logger', 'autoUpdater', 'analytics', 'context', 'usage', 'remoteConfig'];

// An env of the case's own naming one lane: the one input, the two flags that
// decide it and the ports an artifact falls back from are cleared, then `vars` set.
const lane = (vars = {}) => ({
  ...ownEnv(['OMEGA_ENVIRONMENT', 'OMEGA_BUILD_MODE', 'NODE_ENV', 'OMEGA_HOSTING_PORT', 'OMEGA_HTTPS_PORT']),
  ...vars,
});

/**
 * What build.js resolves at LOAD for a given lane. build.js sets the input
 * once, at require time, so this loads a fresh copy of it per lane.
 * @param {object} vars - the lane env.
 * @returns {Promise<string>} the resolved environment.
 */
const laneEnvironment = (vars) => inProject(process.cwd(), (fresh) => fresh.getEnvironment(), 'build.js', { env: lane(vars) });

describe('Omega runtimes (main, preload, renderer) + the build module (build.js)', () => {
  // independent tests; run all even on failure

  test('main and preload export ONE instance each, and .Omega is its constructor', () => {
    for (const file of ['main.js', 'preload.js']) {
      const omega = require(path.join(ROOT, file));
      assert.strictEqual(typeof omega.Omega, 'function');
      assert.ok(omega instanceof omega.Omega);
      assert.strictEqual(omega.constructor, omega.Omega);
      assert.strictEqual(typeof omega.initialize, 'function');
      assert.ok(omega.ready instanceof Promise);
    }
  });

  test('main carries every library as a plain property, `auth` among them and no `omega`', () => {
    const omega = require(path.join(ROOT, 'main.js'));
    assert.strictEqual(omega.auth, require(path.join(ROOT, 'lib', 'auth.js')));
    assert.strictEqual(omega.omega, undefined);
    for (const name of ['getEnvironment', 'isDevelopment', 'isProduction', 'isTesting', 'getVersion', 'getFunctionsUrl', 'getApiUrl', 'getWebsiteUrl', 'quit', 'relaunch', 'require']) {
      assert.strictEqual(typeof omega[name], 'function');
    }
    assert.strictEqual(typeof omega.Omega.require, 'function');
  });

  test('preload initialize() outside a BrowserWindow settles ready with the instance', async () => {
    const { Omega } = require(path.join(ROOT, 'preload.js'));
    const preload = new Omega();
    assert.strictEqual(await preload.initialize(), preload);
    assert.strictEqual(await preload.ready, preload);
  });

  // The preload's environment surface is the mixin main takes, so the two
  // answer alike for one baked config in every lane
  test('the preload answers getEnvironment, isTesting and getApiUrl as main does, from the one mixin', () => {
    const mixin = require(path.join(ROOT, 'lib', '_environment-mixin.js'));
    const main = new (require(path.join(ROOT, 'main.js')).Omega)();
    const preload = new (require(path.join(ROOT, 'preload.js')).Omega)();
    for (const name of ['getEnvironment', 'isTesting', 'getApiUrl']) {
      assert.strictEqual(preload[name], mixin[name], `preload.${name}`);
    }

    const baked = { environment: 'production', brand: { id: 'demo', url: 'https://demo.example.com' }, dev: { ports: { hosting: 5012 } } };
    main.config = baked;
    preload.config = baked;

    const answers = (omega, env) => [omega.getEnvironment({ env }), omega.isTesting({ env }), omega.getApiUrl(undefined, { env })];
    const testing = lane({ OMEGA_ENVIRONMENT: 'testing' });
    assert.deepStrictEqual(answers(preload, testing), ['testing', true, 'http://127.0.0.1:5012']);
    assert.deepStrictEqual(answers(preload, testing), answers(main, testing));
    const development = lane({ OMEGA_ENVIRONMENT: 'development' });
    assert.deepStrictEqual(answers(preload, development), answers(main, development));
    // No lane variable: the baked config.environment answers
    assert.deepStrictEqual(answers(preload, lane()), ['production', false, 'https://api.demo.example.com']);
    assert.deepStrictEqual(answers(preload, lane()), answers(main, lane()));
  });

  // Node has no window at all. A window with no preload, and the instance a real one
  // holds, are boot/renderer-instance.test.js's.
  test('renderer refuses to load where there is no window', () => {
    assert.throws(() => require(path.join(ROOT, 'renderer.js')), { message: /window\.desktop is missing/ });
  });

  test('each process module defines class Omega and exports its instance (source pin)', () => {
    for (const file of ['main.js', 'preload.js', 'renderer.js']) {
      const source = read(file);
      assert.match(source, /^const omega = new Omega\(\);$/m);
      assert.match(source, /^module\.exports = omega;$/m);
      assert.match(source, /^module\.exports\.Omega = Omega;$/m);
      assert.ok(!source.includes('attachTo'), `expected ${JSON.stringify(source)} not to include ${JSON.stringify('attachTo')}`);
      assert.ok(!source.includes('build.prototype'), `expected ${JSON.stringify(source)} not to include ${JSON.stringify('build.prototype')}`);
    }
    assert.match(read('main.js'), /^class Omega \{$/m);
    assert.match(read('preload.js'), /^class Omega \{$/m);
    assert.match(read('renderer.js'), /^class Omega extends ClientOmega \{$/m);
    const renderer = read('renderer.js');
    assert.ok(renderer.includes('this.shell = createShell(this);'), `expected ${JSON.stringify(renderer)} to include ${JSON.stringify('this.shell = createShell(this);')}`);
    const main = read('main.js');
    assert.ok(!main.includes('wmBridge'), `expected ${JSON.stringify(main)} not to include ${JSON.stringify('wmBridge')}`);
  });

  // The preload global keeps its name and its shape
  test('the production preload exposes window.desktop with the same namespaces (source pin)', () => {
    const source = read('preload.js');
    const start = source.indexOf("contextBridge.exposeInMainWorld('desktop', {");
    const block = source.slice(start, source.indexOf('    });\n', start));
    const keys = [...block.matchAll(/^      ([A-Za-z]+): /gm)].map((match) => match[1]);
    assert.deepStrictEqual(keys, DESKTOP_KEYS);
  });

  // `.` is the build-time entry; each process imports its instance by subpath
  test('the package root exports { version, build, require } and nothing else', () => {
    // Identity is read at run time: a suite run earlier may have purged the module cache.
    const root = require(path.join(ROOT, 'index.js'));
    assert.deepStrictEqual(Object.keys(root).sort(), ['build', 'require', 'version']);
    assert.strictEqual(root.build, require(path.join(ROOT, 'build.js')));
  });

  test('the build module is one plain object: no class, no new', () => {
    assert.strictEqual(typeof build, 'object');
    assert.strictEqual(typeof build.getConfig, 'function');
    assert.match(read('build.js'), /^module\.exports = \{$/m);
  });

  test('getMode returns the mode shape', () => {
    const mode = build.getMode();
    assert.ok(mode != null && 'build' in Object(mode));
    assert.ok(mode != null && 'publish' in Object(mode));
    assert.ok(mode != null && 'server' in Object(mode));
    assert.ok(mode != null && 'environment' in Object(mode));
    assert.ok(['development', 'testing', 'production'].includes(mode.environment), `expected ${JSON.stringify(['development', 'testing', 'production'])} to include ${JSON.stringify(mode.environment)}`);
  });

  // The environment reads ONE input, `OMEGA_ENVIRONMENT`, and the lane that
  // boots or builds this app sets it (src/build.js does, at load). Nothing
  // sniffs NODE_ENV or app.isPackaged.
  test('getEnvironment answers the one input, for each of the three names', () => {
    for (const name of ['development', 'testing', 'production']) {
      assert.strictEqual(build.getEnvironment({ env: lane({ OMEGA_ENVIRONMENT: name }) }), name);
    }
  });

  // With no signal, the build lane answers production and a dev boot answers
  // development, as @omega.js/extension does from the same inputs: a plain
  // `npm start` never bundles itself as a production artifact.
  test('the build lane resolves production, a dev boot resolves development', async () => {
    const buildLane = await laneEnvironment({ OMEGA_BUILD_MODE: 'true' });
    assert.strictEqual(buildLane, 'production');

    const devBoot = await laneEnvironment({});
    assert.strictEqual(devBoot, 'development');

    // A lane that already named one keeps it, EXCEPT a build lane: a
    // production build spawned from a test run still bakes production.
    assert.strictEqual(await laneEnvironment({ OMEGA_ENVIRONMENT: 'testing' }), 'testing');
    assert.strictEqual(await laneEnvironment({ OMEGA_ENVIRONMENT: 'testing', OMEGA_BUILD_MODE: 'true' }), 'production');
  });

  test('no input at all is a loud error naming OMEGA_ENVIRONMENT, never a default', () => {
    assert.throws(() => build.getEnvironment({ env: lane() }), { message: /OMEGA_ENVIRONMENT/ });
    assert.throws(() => build.getEnvironment({ env: lane({ OMEGA_ENVIRONMENT: 'staging' }) }), { message: /OMEGA_ENVIRONMENT/ });
  });

  // The core invariant: is*() DERIVE from getEnvironment(), so they can
  // NEVER disagree with it, and exactly one is always true.
  test('invariant: is*() exactly matches getEnvironment() + mutually exclusive (every scenario)', () => {
    for (const name of ['development', 'testing', 'production']) {
      const env = lane({ OMEGA_ENVIRONMENT: name });
      const e = build.getEnvironment({ env });
      assert.strictEqual(e, name);
      assert.strictEqual(build.isDevelopment({ env }), e === 'development');
      assert.strictEqual(build.isTesting({ env }), e === 'testing');
      assert.strictEqual(build.isProduction({ env }), e === 'production');
      const trueCount = [build.isDevelopment({ env }), build.isTesting({ env }), build.isProduction({ env })].filter(Boolean).length;
      assert.strictEqual(trueCount, 1);
    }
  });

  test('getPackage("main") resolves to @omega.js/desktop package.json', () => {
    const pkg = build.getPackage('main');
    assert.strictEqual(pkg.name, '@omega.js/desktop');
    assert.ok(pkg != null && 'version' in Object(pkg));
    assert.ok(pkg != null && 'exports' in Object(pkg));
  });

  // Every gulp task reads it as it loads, so the message is all a build prints
  test('getPackage("project") reads the target\'s package.json: `{}` for none or an empty one, and a typo is named with its file', async () => {
    const readFrom = (text) => {
      const root = mkTmp('desktop-package-');
      if (text !== undefined) fs.writeFileSync(path.join(root, 'package.json'), text);
      return inProject(root, (fresh) => fresh.getPackage('project'), 'build.js')
        .then((pkg) => ({ pkg }), (error) => ({ message: error.message.replace(fs.realpathSync(root), '<root>') }));
    };
    assert.deepStrictEqual(await readFrom(), { pkg: {} });
    assert.deepStrictEqual(await readFrom(''), { pkg: {} });
    assert.deepStrictEqual(await readFrom('{ "name": "demo" }'), { pkg: { name: 'demo' } });
    assert.deepStrictEqual(await readFrom('{ "name": Test }'), {
      message: `Failed to parse ${path.join('<root>', 'package.json')}: JSON5: invalid character 'T' at 1:11`,
    });
  });

  test('getRootPath("main") returns a non-empty string', () => {
    const root = build.getRootPath('main');
    assert.strictEqual(typeof root, 'string');
    assert.ok(root.length > (0));
  });

  test('getLiveReloadPort defaults to 35729, and publishes it into the env it is given', () => {
    const env = ownEnv(['OMEGA_LIVERELOAD_PORT']);
    assert.strictEqual(build.getLiveReloadPort({ env }), 35729);
    assert.strictEqual(Number(env.OMEGA_LIVERELOAD_PORT), 35729);
  });

  test('getWindowsSignStrategy defaults to self-hosted when no config', () => {
    // Config is the only source of the strategy: no env var sets it.
    // Run from a cwd with no omega.json5 to confirm the default.
    const tmp = mkTmp('desktop-strategy-');
    // The strategy reads the cwd, with no seam to hand it a root.
    const orig = process.cwd();
    try {
      process.chdir(tmp);
      assert.strictEqual(build.getWindowsSignStrategy(), 'self-hosted');
    } finally {
      process.chdir(orig);
    }
  });

  test('getWindowsSignStrategy reads config platforms.windows.signing.strategy', () => {
    const tmp = mkTmp('desktop-strategy-');
    fs.mkdirSync(path.join(tmp, 'config'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'config', 'omega.json5'),
      `{ brand: { id: 'acme', name: 'Acme' }, targets: { desktop: { type: 'desktop', platforms: { windows: { signing: { strategy: 'cloud' } } } } } }`);
    // The strategy reads the cwd, with no seam to hand it a root.
    const orig = process.cwd();
    try {
      process.chdir(tmp);
      assert.strictEqual(build.getWindowsSignStrategy(), 'cloud');
    } finally {
      process.chdir(orig);
    }
  });

  test('logger returns a named logger', () => {
    const logger = build.logger('test-name');
    assert.strictEqual(logger.name, 'test-name');
    assert.strictEqual(typeof logger.log, 'function');
    assert.strictEqual(typeof logger.error, 'function');
  });
});
