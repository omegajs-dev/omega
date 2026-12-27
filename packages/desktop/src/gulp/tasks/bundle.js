// bundle: three bundles (main / preload / renderer), built in parallel, and in a
// development build the DEV panel's page. The NODE pair (main / preload) gets
// `OMEGA_BUILD_JSON` baked in as a define; the renderer reads the ONE `dist/build.js`
// the page template loads.

// Every shared part comes from @omega.js/devkit's ONE bundle wrapper: the
// framework-deps resolve hook (a bare-name framework dependency gets the
// FRAMEWORK's copy), the production `@dev-only` strip, a source map in every
// mode with minify by mode, and one timing line per build.

// What lives here is only what is genuinely desktop's: the three entry shapes,
// the Electron platform/target pair, the externals, the renderer's Node-builtin
// shim, and the OMEGA_BUILD_JSON bake.

const build = require('../../build.js');
const logger = build.logger('bundle');
const path = require('path');
const glob = require('glob').globSync;
const jetpack = require('fs-jetpack');
const { CLASSIC_PORTS, CLASSIC_DEV_ORIGIN, readSiblingPorts, readSiblingOrigin, envPorts, targetNameFromDir, hasTargetOfType, missingEnvKeys, mainConfig } = require('@omega.js/config');
const { bakeKeys } = require('@omega.js/config/env-delivery');
const { resolveLicenseStamp } = require('@omega.js/devkit/license');
const { bundle, formatBytes } = require('@omega.js/devkit/bundle');
const { BROWSER_TARGET } = require('@omega.js/devkit/browser-floor');
const buildJsonKit = require('@omega.js/devkit/build-json');
const { emptyModulesPlugin } = require('@omega.js/devkit/empty-modules-plugin');
const electronTargets = require('../../utils/electron-targets.js');

const projectRoot   = build.getRootPath('project');
const frameworkRoot = build.getRootPath();
const outputRoot    = require('../../utils/dist-root.js')(projectRoot);

// Node built-ins the bundled libraries IMPORT on paths their browser builds never
// take; devkit's `emptyModulesPlugin` answers each with an empty module. `electron`
// is here because a renderer reaching the real one is a security hole, so the
// plugin never resolves first: `electron` DOES resolve from a desktop project.
const RENDERER_EMPTY_MODULES = [
  'fs', 'path', 'os', 'crypto', 'http', 'https', 'http2', 'net', 'tls', 'dns',
  'child_process', 'stream', 'zlib', 'util', 'url', 'assert', 'events', 'buffer',
  'querystring', 'string_decoder', 'electron',
];

// The build FACTS composed onto the resolved config. The VERSION rides INSIDE it
// because the client tags error reports with it and never sees the sibling
// `package` key. `runtime` is baked because the client's own sniff finds no
// Electron signal in a renderer and would answer `'web'`.
function buildFacts({ config, pkg, mode, dev }) {
  return {
    runtime: 'electron',
    environment: mode.environment,
    version: pkg.version,
    buildTime: Date.now(),
    // WHICH target this artifact IS, by name
    target: targetNameFromDir(projectRoot) || 'desktop',
    // Whether the brand runs a backend this app can call
    backend: hasTargetOfType(config, 'backend'),
    ...(dev ? { dev } : {}),
  };
}

// The wrapper's `mode`, the same three keys on every OMEGA surface.
// Desktop's own `server` verdict stays inside the build module, which is the only
// thing that reads it: an artifact records what it WAS BUILT as.
function artifactMode(mode) {
  return { environment: mode.environment, build: mode.build, publish: mode.publish };
}

// The config blob the NODE bundles read as OMEGA_BUILD_JSON.config (main and
// preload): @omega.js/config's cut for them, plus this build's facts. The packaged
// main process boots from it, and anyone can unpack an app and read it.
function composeBuildConfig(config, facts) {
  return mainConfig({ ...config, ...facts });
}

// OMEGA_BUILD_JSON for the NODE half. `license` rides beside `config`, never in
// it: it is a fact about the build, not part of the client contract.
function composeBuildJson({ config, facts, pkg, mode, license }) {
  return {
    config: composeBuildConfig(config, facts),
    package: pkg,
    mode: artifactMode(mode),
    license,
    builtAt: new Date().toISOString(),
  };
}

// The BROWSER half's snapshot, cut to @omega.js/config's browser subset: it lands
// in `dist/build.js`, which every view loads with one script tag ahead of its own
// bundle. Same file and shape on web, desktop and the extension.
function composeClientBuildJson({ config, facts, pkg, mode, license }) {
  return buildJsonKit.composeBuildJson({ config, pkg, mode, license, facts });
}

module.exports = function bundleTask(done) {
  const mode = build.getMode();
  const isProd = mode.environment === 'production';
  const config = build.getConfig();

  // A renderer has no env and no filesystem, so the local stack's ports and dev
  // origin are BAKED into `config.dev`, resolved on every build so a rebuild
  // picks up a restarted emulator. Never in production: `dev` is null there, so
  // a dev read throws by name instead of reaching a localhost port.
  const devOrigin = isProd ? null : readSiblingOrigin(projectRoot);
  const dev = isProd ? null : {
    // The classic map is the FLOOR, and a live stack's numbers land on top of it:
    // a dev artifact always carries a COMPLETE map, so no browser-side code needs
    // a second copy of the defaults. The origin works the same way.
    ports: { ...CLASSIC_PORTS, ...readSiblingPorts(projectRoot), ...envPorts() },
    origin: devOrigin || CLASSIC_DEV_ORIGIN,
  };

  // The license check, once per build: a PRODUCTION build asks the
  // license server (a key that cannot be answered for THROWS, which is what
  // gates a bad-key release); a dev build is keyless by definition and never
  // phones home. The answer is stamped into the build blob below.
  const projectPackage = build.getPackage('project');
  resolveLicenseStamp({ config, production: isProd })
    .then((license) => {
      // OMEGA_BUILD_JSON: frozen at build time. The NODE pair reads it as a
      // define; the renderer reads the file written below.
      const input = { config, facts: buildFacts({ config, pkg: projectPackage, mode, dev }), pkg: projectPackage, mode, license };
      const buildJson = composeBuildJson(input);

      // The ONE build.js, at dist/: the web root every view's shell resolves
      // `../../build.js` against, inside a packaged asar exactly as on disk.
      buildJsonKit.writeBuildJs(outputRoot, composeClientBuildJson(input));

      logger.log(`bundling — environment=${mode.environment}, license=${license.status}`);
      runBundles(buildJson, config, isProd).then(() => done()).catch(done);
    })
    .catch(done);
};

/**
 * Build the bundles the consumer has entries for, in parallel.
 * @param {object} buildJson - The blob every bundle bakes.
 * @param {object} config - The WHOLE resolved config: which keys the brand owes is asked of it.
 * @param {boolean} isProd - Production build.
 * @returns {Promise<void>}
 */
async function runBundles(buildJson, config, isProd) {
  // Composed ONCE and handed down: `buildJsonDefines` runs the env-schema bake
  // guard, so building it per bundle repeated the same warning three times for
  // one missing key, and `resolveTargets` spawns the Electron probe.
  const shared = {
    define: buildJsonDefines(buildJson, config, isProd),
    banner: buildJsonBanner(buildJson),
    targets: resolveTargets(),
    dev: !isProd,
  };

  // The renderer takes the same defines MINUS the snapshot: it reads the one
  // build.js the page template loads ahead of it, so nothing is copied
  // into a bundle a user can read.
  const { OMEGA_BUILD_JSON, ...rendererDefine } = shared.define;
  const { banner, ...rendererShared } = { ...shared, define: rendererDefine };

  const builds = [
    mainBundle(shared),
    preloadBundle(shared),
    rendererBundle(rendererShared),
    build.isDevelopment() ? devPaletteBundle(rendererShared) : null,
  ].filter(Boolean);

  if (builds.length === 0) {
    logger.warn('No bundles to build.');
    return;
  }

  // esbuild rejects with every error already formatted, so a failed build
  // surfaces through gulp's own callback rather than a hand-rolled reporter.
  const results = await Promise.all(builds.map(async (entry) => ({
    name: entry.name,
    result: await bundle(entry.options),
  })));

  // The metafile is what the wrapper turns on for exactly this: what each
  // bundle produced, and how big.
  results.forEach(({ name, result }) => {
    logger.log(`built ${name}:`);
    Object.entries(result.metafile.outputs).filter(([file]) => !file.endsWith('.map')).forEach(([file, meta]) => {
      logger.log(`  ${path.basename(file)} (${formatBytes(meta.bytes)})`);
    });
  });
}

// The Electron the CONSUMER pinned decides the syntax floor of all three
// bundles (utils/electron-targets.js), resolved from the FRAMEWORK's module
// context like build-config's `electronVersion`: the Electron that RUNS them.
// Unprobed, the node pair gets no floor and the renderer devkit's browser one.
function resolveTargets() {
  try {
    return electronTargets(require('electron'), { logger });
  } catch (e) {
    logger.warn(`Could not resolve electron (${e.message}): main and preload compile with no syntax floor, the renderer to the ${BROWSER_TARGET} browser floor.`);
    return { node: null, chrome: null, electron: null };
  }
}

// The NODE bundles' `define`s: the bare `OMEGA_BUILD_JSON` identifier (the banner
// also sets it on globalThis, for DevTools), and the schema's build-time secrets
// as `process.env.<KEY>`, because a packaged app ships no .env. A key unset at
// build time is left as a live process.env read.
function buildJsonDefines(buildJson, config, isProd) {
  return {
    OMEGA_BUILD_JSON: JSON.stringify(buildJson),
    // webpack derived this from its `mode`; esbuild has no modes, so the switch
    // every bundled library reads is stated here instead. Dropping it would
    // ship every library's DEVELOPMENT branch into a packaged app.
    'process.env.NODE_ENV': isProd ? '"production"' : '"development"',
    // The bake is guarded by the schema's presence rules: the brand's
    // own resolved config says which keys it owes, and the mode says what a
    // violation costs.
    ...bakeDefinitions(process.env, { config, mode: buildJson.mode }),
  };
}

/**
 * The globalThis/window assignment the NODE bundles carry. The renderer takes
 * no banner at all: its snapshot is the one `dist/build.js` its shell loads.
 * @param {object} buildJson - The blob the node bundles bake.
 * @returns {object} an esbuild banner
 */
function buildJsonBanner(buildJson) {
  const literal = JSON.stringify(buildJson);
  return {
    js: `(function(){var __em=${literal};if(typeof globalThis!=='undefined'){globalThis.OMEGA_BUILD_JSON=__em;}if(typeof window!=='undefined'){window.OMEGA_BUILD_JSON=__em;}})();`,
  };
}

// The keys the env schema says this build writes INTO the shipped artifact.
// A new baked key is one schema entry and nothing here.
const BAKED_KEYS = bakeKeys('desktop');

/**
 * The last moment a missing key is still fixable: a packaged app ships no `.env`,
 * so an unbaked key is a feature silently off forever. Only keys this build BAKES
 * count (signing credentials are the deploy lane's). A development build warns.
 *
 * @param {object} config - The target's resolved omega.json5 config.
 * @param {object} env - The build env.
 * @param {object} [options]
 * @param {object} [options.mode] - The build module's mode (`{ build, publish, … }`).
 * @param {object} [options.logger] - Logger with `warn` (default: this task's).
 * @throws {Error} in build/publish mode, naming every brand-level key and the config path that requires it.
 */
function assertBakeRules(config, env, options) {
  options = options || {};
  const mode = options.mode || build.getMode({ env });
  const warn = (options.logger || logger).warn.bind(options.logger || logger);

  // A `build` owes only what it bakes: @omega.js/config's one answer
  const missing = missingEnvKeys(config, env, { target: 'desktop', verb: 'build' });
  if (missing.length === 0) return;

  // The BRAND-LEVEL key name (GOOGLE_ANALYTICS_SECRET_DESKTOP, not the
  // GOOGLE_ANALYTICS_SECRET it is delivered as): that is the name a human puts
  // in the brand .env and in the repo's Actions secrets.
  const named = missing.map((row) => row.text).join(', ');
  const message = `${missing.length} env ${missing.length === 1 ? 'key this brand\'s config requires is' : 'keys this brand\'s config requires are'} missing from the build env: ${named}. `
    + 'Set it in the brand .env (a CI build reads it as a repo Actions secret, which `omega deploy`\'s precheck pushes), then build again.';

  if (mode.build || mode.publish) {
    throw new Error(message);
  }

  warn(message);
}

/**
 * The `define` replacements for the baked keys the build env carries. A key
 * with no value is left OUT, so the bundle keeps its live `process.env` read —
 * that is how a local dev run still picks the value up from the cascade.
 *
 * The presence guard runs FIRST: a build that would ship an unreplaced
 * reference over a configured stream refuses here rather than shipping the hole.
 *
 * @param {object} env - The build env.
 * @param {object} [options] - `{ config, mode, logger }` — the guard's inputs; without a config there is no rule to answer.
 * @returns {Object<string, string>} `process.env.KEY` → JSON literal.
 */
function bakeDefinitions(env, options) {
  if (options && options.config) {
    assertBakeRules(options.config, env, options);
  }

  const definitions = {};
  for (const key of BAKED_KEYS) {
    if (env[key]) definitions[`process.env.${key}`] = JSON.stringify(env[key]);
  }

  return definitions;
}

/**
 * The main process bundle: CommonJS on Node, electron and every native module
 * left external.
 * @param {object} shared - `{ define, banner, targets, dev }`, composed once per run
 * @returns {object|null} `{ name, options }`, or null when the consumer has no entry
 */
function mainBundle(shared) {
  const entry = path.join(projectRoot, 'src', 'main.js');
  if (!jetpack.exists(entry)) {
    logger.warn('No src/main.js in consumer — skipping main bundle.');
    return null;
  }

  return {
    name: 'main',
    options: {
      frameworkRoot,
      entries: [entry],
      outfile: path.join(outputRoot, 'main.bundle.js'),
      platform: 'node',
      format: 'cjs',
      target: shared.targets.node,
      // Native modules stay OUT of the bundle so electron-builder's afterPack
      // rebuilds them; electron is provided by the runtime itself.
      external: ['electron', ...nativeExternals()],
      dev: shared.dev,
      define: shared.define,
      banner: shared.banner,
    },
  };
}

/**
 * The preload bundle: same shape as main. `platform: 'node'` leaves every Node
 * built-in external exactly as it does for main, so the only name worth stating
 * is electron — and a preload rebuilds no native module of its own.
 * @param {object} shared - `{ define, banner, targets, dev }`, composed once per run
 * @returns {object|null} `{ name, options }`, or null when the consumer has no entry
 */
function preloadBundle(shared) {
  const entry = path.join(projectRoot, 'src', 'preload.js');
  if (!jetpack.exists(entry)) {
    logger.warn('No src/preload.js in consumer — skipping preload bundle.');
    return null;
  }

  return {
    name: 'preload',
    options: {
      frameworkRoot,
      entries: [entry],
      outfile: path.join(outputRoot, 'preload.bundle.js'),
      platform: 'node',
      format: 'cjs',
      target: shared.targets.node,
      external: ['electron'],
      dev: shared.dev,
      define: shared.define,
      banner: shared.banner,
    },
  };
}

/**
 * The output name of a component entry: the directory holding its `index.js`.
 * Either separator, because glob answers `settings/index.js` on macOS and
 * Linux and `settings\index.js` on Windows, and a strip that assumed the
 * forward slash keys EVERY Windows entry `index.js`, collapsing all three
 * renderer bundles onto one output file.
 * @param {string} rel - The entry's path relative to the components dir, as glob returned it
 * @returns {string} the key esbuild's `[name]` writes the bundle under
 */
function rendererEntryKey(rel) {
  return rel.replace(/[\\/]index\.js$/, '');
}

/**
 * One browser bundle per `src/assets/js/components/<name>/index.js`, loaded by
 * the page template as a plain `<script src>` — so iife, not esm.
 * @param {object} shared - `{ define, targets, dev }`, composed once per run (no banner)
 * @returns {object|null} `{ name, options }`, or null when the consumer has no entries
 */
function rendererBundle(shared) {
  const componentsDir = path.join(projectRoot, 'src', 'assets', 'js', 'components');
  if (!jetpack.exists(componentsDir)) {
    logger.warn('No src/assets/js/components/ in consumer — skipping renderer bundles.');
    return null;
  }

  // One bundle per components/<name>/index.js
  const indexFiles = glob('*/index.js', { cwd: componentsDir });
  if (indexFiles.length === 0) {
    logger.warn('No component index.js entries found.');
    return null;
  }

  // Keys name the outputs: components/settings/index.js → settings.bundle.js,
  // which is the file the page template's <script src> asks for.
  const entries = {};
  indexFiles.forEach((rel) => {
    entries[rendererEntryKey(rel)] = path.join(componentsDir, rel);
  });

  return browserBundle('renderer', entries, shared);
}

/**
 * The DEV panel's page (src/assets/js/dev-palette.js), made in a development build alone.
 * The brand's own sections ride in front of it: its src/integrations/dev-palette/index.js
 * registers them, and nothing else of the app loads that file.
 * @param {object} shared - `{ define, targets, dev }`, composed once per run (no banner)
 * @returns {object} `{ name, options }`
 */
function devPaletteBundle(shared) {
  const page = path.join(frameworkRoot, 'dist', 'assets', 'js', 'dev-palette.js');
  const integration = path.join(projectRoot, 'src', 'integrations', 'dev-palette', 'index.js');
  const { name, options } = browserBundle('dev-palette', { 'dev-palette': page }, shared);

  return { name, options: { ...options, inject: jetpack.exists(integration) ? [integration] : [] } };
}

/**
 * What every bundle a page loads is built with.
 * @param {string} name - what the build log calls it
 * @param {object} entries - output name → entry file
 * @param {object} shared - `{ define, targets, dev }`, composed once per run (no banner)
 * @returns {object} `{ name, options }`
 */
function browserBundle(name, entries, shared) {
  return {
    name,
    options: {
      frameworkRoot,
      entries,
      outdir: path.join(outputRoot, 'assets', 'js', 'components'),
      entryNames: '[name].bundle',
      platform: 'browser',
      format: 'iife',
      target: shared.targets.chrome,
      dev: shared.dev,
      // Vendored core assets: the same alias extension and web use, so
      // renderer code imports shared core modules by a stable name:
      //   import appShell from '__main_assets__/js/core/app-shell.js';
      alias: {
        '__main_assets__': path.join(frameworkRoot, 'dist', 'assets'),
      },
      define: {
        ...shared.define,
        // Libraries like lodash/@firebase/util reference the Node-ism `global`;
        // a browser bundle leaves it undefined, so it is rewritten textually.
        global: 'globalThis',
      },
      // No banner and no snapshot define: the renderer reads the ONE
      // `dist/build.js` its page template loads ahead of it.
      plugins: [emptyModulesPlugin(RENDERER_EMPTY_MODULES)],
    },
  };
}

/**
 * The consumer's truly native (C++) modules — they must stay out of the bundle
 * so electron-builder's afterPack rebuilds them against Electron's ABI.
 * electron-store is pure JS (ESM) so it bundles fine.
 * @returns {string[]} module names to leave external
 */
function nativeExternals() {
  const NATIVE = [
    'better-sqlite3',
    'keytar',
    'node-mac-permissions',
    'node-notifier',
    'sharp',
    'sqlite3',
  ];

  const consumerPkg = build.getPackage('project');
  const declared = Object.assign({}, consumerPkg.dependencies || {}, consumerPkg.devDependencies || {});

  return Object.keys(declared).filter((name) => NATIVE.includes(name));
}

// The list behind the renderer's Node-builtin shim, pinned by
// test/build/bundle/renderer-node-shims.test.js.
module.exports.RENDERER_EMPTY_MODULES = RENDERER_EMPTY_MODULES;
module.exports.buildFacts = buildFacts;
module.exports.composeBuildConfig = composeBuildConfig;
module.exports.composeBuildJson = composeBuildJson;
module.exports.composeClientBuildJson = composeClientBuildJson;
module.exports.rendererEntryKey = rendererEntryKey;
// The schema-derived bake set and its reader.
module.exports.BAKED_KEYS = BAKED_KEYS;
module.exports.bakeDefinitions = bakeDefinitions;
