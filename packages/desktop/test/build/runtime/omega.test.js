// Build-layer tests for the ONE `omega` runtime each Electron process exports,
// and for the build-time module (build.js) beside them.
//
// main.js, preload.js and renderer.js each export ONE ready-made instance as the
// module and its class as `.Omega`; a consumer never writes `new`. The renderer
// extends @omega.js/client's base class and requires the preload's bridge, so it
// is loaded here with a `window.desktop` present (and pinned to refuse to load
// without one). Everything that needs a real Electron is the main layer's.

const fs = require('fs');
const path = require('path');
const build = require('../../../dist/build.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, withEnv } = require('@omega.js/desktop/test');

const ROOT = path.join(__dirname, '..', '..', '..', 'dist');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

/**
 * Load renderer.js fresh with `window` set to `win` (null = no window at all),
 * then put the globals back: the module reads the one global `window` at load.
 * @param {object|null} win - the window the module loads under.
 * @returns {object} the module's export.
 */
function loadRenderer(win) {
  const file = require.resolve(path.join(ROOT, 'renderer.js'));
  const saved = globalThis.window;
  delete require.cache[file];
  if (win) globalThis.window = win;
  else delete globalThis.window;
  try {
    return require(file);
  } finally {
    delete require.cache[file];
    if (saved === undefined) delete globalThis.window;
    else globalThis.window = saved;
  }
}

// The production preload's `window.desktop` keys, in source order
const DESKTOP_KEYS = ['environment', 'ipc', 'storage', 'theme', 'fontawesome', 'logger', 'autoUpdater', 'analytics', 'context', 'usage', 'remoteConfig'];

// The one input and the two lane flags that decide it, cleared around every
// case that touches them, which then sets its own lane.
const CLEARED = { OMEGA_ENVIRONMENT: undefined, OMEGA_BUILD_MODE: undefined, NODE_ENV: undefined };

/**
 * What build.js resolves at LOAD for a given lane. build.js sets the input
 * once, at require time, so this loads a fresh copy of it per lane.
 * @param {object} vars - the lane env.
 * @returns {string} the resolved environment.
 */
function laneEnvironment(vars) {
  const buildPath = require.resolve('../../../dist/build.js');
  return withEnv({ ...CLEARED, ...vars }, () => {
    const saved = require.cache[buildPath];
    delete require.cache[buildPath];
    try {
      return require(buildPath).getEnvironment();
    } finally {
      if (saved) require.cache[buildPath] = saved;
      else delete require.cache[buildPath];
    }
  });
}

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
    for (const name of ['getEnvironment', 'isDevelopment', 'isProduction', 'isTesting', 'getVersion', 'getFunctionsUrl', 'getApiUrl', 'getWebsiteUrl', 'getAuthUrl', 'openAuthFlow', 'quit', 'relaunch', 'require']) {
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

    withEnv(['OMEGA_HOSTING_PORT', 'OMEGA_HTTPS_PORT'], () => {
      const answers = (omega) => [omega.getEnvironment(), omega.isTesting(), omega.getApiUrl()];
      withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'testing' }, () => {
        assert.deepStrictEqual(answers(preload), ['testing', true, 'http://127.0.0.1:5012']);
        assert.deepStrictEqual(answers(preload), answers(main));
      });
      withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'development' }, () => {
        assert.deepStrictEqual(answers(preload), answers(main));
      });
      // No lane variable: the baked config.environment answers
      withEnv(CLEARED, () => {
        assert.deepStrictEqual(answers(preload), ['production', false, 'https://api.demo.example.com']);
        assert.deepStrictEqual(answers(preload), answers(main));
      });
    });
  });

  // A window built without the framework's preload has no bridge: a
  // programmer error, loud at load
  test('renderer refuses to load without window.desktop', () => {
    assert.throws(() => loadRenderer(null), { message: /window\.desktop is missing/ });
    assert.throws(() => loadRenderer({}), { message: /window\.desktop is missing/ });
  });

  test('renderer exports ONE instance of a subclass of the client base, with omega.desktop the bridge', async () => {
    const { Omega: ClientOmega } = require('@omega.js/client');
    const desktop = { ipc: {}, storage: {} };
    const omega = loadRenderer({ desktop });

    assert.strictEqual(typeof omega.Omega, 'function');
    assert.ok(omega instanceof omega.Omega);
    assert.ok(omega instanceof ClientOmega);
    assert.strictEqual(omega.desktop, desktop);
    assert.strictEqual(omega.storage === desktop.storage, false);
    assert.strictEqual(omega.auth.user.constructor.name, 'User');
    assert.strictEqual(omega.auth.user.authenticated, false);
    for (const name of ['signOut', 'getMainUser', 'enableFontAwesome', 'getWebsiteUrl', 'getAuthUrl', 'getVersion']) {
      assert.strictEqual(typeof omega[name], 'function');
    }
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
    withEnv(CLEARED, () => {
      for (const name of ['development', 'testing', 'production']) {
        process.env.OMEGA_ENVIRONMENT = name;
        assert.strictEqual(build.getEnvironment(), name);
      }
    });
  });

  // With no signal, the build lane answers production and a dev boot answers
  // development, as @omega.js/extension does from the same inputs: a plain
  // `npm start` never bundles itself as a production artifact.
  test('the build lane resolves production, a dev boot resolves development', () => {
    const buildLane = laneEnvironment({ OMEGA_BUILD_MODE: 'true' });
    assert.strictEqual(buildLane, 'production');

    const devBoot = laneEnvironment({});
    assert.strictEqual(devBoot, 'development');

    // A lane that already named one keeps it, EXCEPT a build lane: a
    // production build spawned from a test run still bakes production.
    assert.strictEqual(laneEnvironment({ OMEGA_ENVIRONMENT: 'testing' }), 'testing');
    assert.strictEqual(laneEnvironment({ OMEGA_ENVIRONMENT: 'testing', OMEGA_BUILD_MODE: 'true' }), 'production');
  });

  test('no input at all is a loud error naming OMEGA_ENVIRONMENT, never a default', () => {
    withEnv(CLEARED, () => {
      delete process.env.OMEGA_ENVIRONMENT;
      assert.throws(() => build.getEnvironment(), { message: /OMEGA_ENVIRONMENT/ });
      process.env.OMEGA_ENVIRONMENT = 'staging';
      assert.throws(() => build.getEnvironment(), { message: /OMEGA_ENVIRONMENT/ });
    });
  });

  // The core invariant: is*() DERIVE from getEnvironment(), so they can
  // NEVER disagree with it, and exactly one is always true.
  test('invariant: is*() exactly matches getEnvironment() + mutually exclusive (every scenario)', () => {
    withEnv(CLEARED, () => {
      for (const name of ['development', 'testing', 'production']) {
        process.env.OMEGA_ENVIRONMENT = name;
        const e = build.getEnvironment();
        assert.strictEqual(e, name);
        assert.strictEqual(build.isDevelopment(), e === 'development');
        assert.strictEqual(build.isTesting(), e === 'testing');
        assert.strictEqual(build.isProduction(), e === 'production');
        const trueCount = [build.isDevelopment(), build.isTesting(), build.isProduction()].filter(Boolean).length;
        assert.strictEqual(trueCount, 1);
      }
    });
  });

  test('getPackage("main") resolves to @omega.js/desktop package.json', () => {
    const pkg = build.getPackage('main');
    assert.strictEqual(pkg.name, '@omega.js/desktop');
    assert.ok(pkg != null && 'version' in Object(pkg));
    assert.ok(pkg != null && 'exports' in Object(pkg));
  });

  test('getRootPath("main") returns a non-empty string', () => {
    const root = build.getRootPath('main');
    assert.strictEqual(typeof root, 'string');
    assert.ok(root.length > (0));
  });

  test('getLiveReloadPort defaults to 35729', () => {
    withEnv(['OMEGA_LIVERELOAD_PORT'], () => {
      assert.strictEqual(build.getLiveReloadPort(), 35729);
    });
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
      `{ targets: { desktop: { type: 'desktop', platforms: { windows: { signing: { strategy: 'cloud' } } } } } }`);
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
