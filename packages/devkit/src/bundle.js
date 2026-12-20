/**
 * bundle: the ONE esbuild wrapper every OMEGA framework builds through. It owns
 * the shared composition: the framework-deps resolve hook, the production
 * `@dev-only` strip, the browser floor (`BROWSER_TARGET`) for a browser build
 * naming no target, minify by mode, an external source map in every mode,
 * `bundle` + `metafile` on, one timing line per build, and `import.meta.url`
 * kept answering in CommonJS output.
 *
 * esbuild is required LAZILY from the CALLING framework (`frameworkRoot`, so a
 * missing one throws): this file runs vendored in each framework's dist with no
 * node_modules of its own, and the framework is where the pinned esbuild lives.
 */

const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');

const Logger = require('./logger.js');
const { shownFile } = require('./typed-path.js');
const { nearestManifest } = require('./scaffold-guard.js');
const { frameworkDependencyNames, frameworkDepsPattern } = require('./framework-deps.js');
const { stripDevBlocksPlugin } = require('./strip-dev-blocks-plugin.js');
const { BROWSER_TARGET } = require('./browser-floor.js');

const logger = new Logger('bundle');

// The esbuild options bundle() OWNS: `minify` is the mode rule, `sourcemap` is
// on in every mode, and the rest are the composition itself. A caller passing
// one would get a build that silently is not a bundle() build, so it crashes.
const RESERVED_OPTIONS = ['bundle', 'metafile', 'minify', 'sourcemap', 'plugins', 'entryPoints'];

// The lanes. A typo'd mode would otherwise fall through to the one-shot branch and
// hand back a result with no `dispose`, which a watch caller only discovers
// when it tries to shut down.
const MODES = ['build', 'watch'];

// esbuild rewrites `import.meta` to `{}` in cjs output, so a dependency calling
// `createRequire(import.meta.url)` would throw at boot. A define onto an IDENTIFIER
// plus a banner declaring it, because esbuild refuses an expression as a define
// value; the banner rides every emitted file, so each answers with its OWN path.
const IMPORT_META_URL = 'import.meta.url';
const IMPORT_META_URL_NAME = '__omegaImportMetaUrl';
const IMPORT_META_URL_SHIM = `var ${IMPORT_META_URL_NAME} = require('url').pathToFileURL(__filename).href;`;

/**
 * esbuild as the CALLING FRAMEWORK resolves it (see the header).
 * @param {string} frameworkRoot - the framework package's root (the dir holding its package.json)
 * @returns {object} the framework's esbuild
 */
function requireEsbuild(frameworkRoot) {
  return createRequire(path.join(frameworkRoot, 'package.json'))('esbuild');
}

/**
 * Whether the importing file's own package has a `browser` map naming this import:
 * the package turned it off for browsers (`"fs-jetpack": false`) or swapped it, and
 * esbuild applies the map only to an import no plugin answers.
 * @param {object} args - esbuild's onResolve arguments
 * @param {Map<string, object>} browserMaps - the maps this build has read, by package.json path, filled here
 * @returns {boolean}
 */
function browserMapNames({ path: specifier, importer, namespace }, browserMaps) {
  // An entry point has no importer, and a plugin's virtual module sits in no package.
  if (!importer || namespace !== 'file') return false;

  const nearest = nearestManifest(path.dirname(importer));
  if (!nearest) return false;

  const { manifestPath } = nearest;
  if (!browserMaps.has(manifestPath)) {
    browserMaps.set(manifestPath, JSON.parse(fs.readFileSync(manifestPath, 'utf8')).browser || {});
  }
  return Object.hasOwn(browserMaps.get(manifestPath), specifier);
}

/**
 * The resolve hook behind the framework-dependency contract: a consumer
 * module lives outside the framework, so `import '@tanstack/charts'` would otherwise
 * fail, or ship the library twice. Re-resolving from the framework root makes the
 * framework's copy win, except where `browserMapNames` leaves the import to esbuild.
 * Anything the framework does not declare is untouched and fails with esbuild's
 * normal resolution error. Build-time-only dependencies (esbuild, sass, sharp) need
 * no exclusion: nothing enters a bundle unless bundled code imports it by name.
 * @param {string} frameworkRoot - the framework package's root
 * @returns {object|null} the plugin, or null when the package declares no deps
 */
function frameworkDepsPlugin(frameworkRoot) {
  const names = frameworkDependencyNames(frameworkRoot);
  if (!names.length) return null;
  // A filter built from the declared names (bare specifier + subpaths) keeps
  // the hook off every other import esbuild resolves.
  const filter = frameworkDepsPattern(names);

  return {
    name: 'omega-framework-deps',
    setup(build) {
      const forBrowser = build.initialOptions.platform !== 'node';
      const browserMaps = new Map();

      build.onResolve({ filter }, (args) => {
        // build.resolve re-runs every onResolve hook — the marker stops the loop.
        if (args.pluginData && args.pluginData.frameworkDep) return null;
        if (forBrowser && browserMapNames(args, browserMaps)) return null;
        return build.resolve(args.path, {
          kind: args.kind,
          resolveDir: frameworkRoot,
          pluginData: { frameworkDep: true },
        });
      });
    },
  };
}

/**
 * The one timing line, as a plugin rather than a stopwatch around the call:
 * watch-mode rebuilds never come back through the caller, and a lane that
 * rebuilds on every save is exactly where the number is wanted.
 * @param {string} destination - where the build writes (the outdir, or the outfile — the line names it)
 * @param {number} entryCount - how many entries the build was handed
 * @param {object} options - `watching`, watch mode, where a failed build has no rejection to carry its
 *   errors, and `env`, which names the folder the command was typed in
 * @returns {object} the plugin
 */
function timingPlugin(destination, entryCount, { watching, env }) {
  let started = 0;

  return {
    name: 'omega-bundle-timing',
    setup(build) {
      build.onStart(() => { started = Date.now(); });
      build.onEnd((result) => {
        const seconds = ((Date.now() - started) / 1000).toFixed(2);
        const label = `${entryCount} ${entryCount === 1 ? 'entry' : 'entries'}`;
        const failed = result.errors.length ? ` — ${result.errors.length} error(s)` : '';
        logger.log(`${label} → ${shownFile(destination, { env }) || destination} in ${seconds}s${failed}`);

        // esbuild's own printer is OFF (`logLevel` below), so this is where its
        // findings reach a human. Errors only while WATCHING: a one-shot build
        // rejects with every error formatted, and would print each one twice.
        result.warnings.forEach((warning) => logger.warn(describe(warning)));
        if (watching) result.errors.forEach((error) => logger.error(describe(error)));
      });
    },
  };
}

/**
 * Keep `import.meta.url` answering in a CommonJS bundle (see IMPORT_META_URL).
 * Composed from the OUTPUT SHAPE rather than wired per caller: every cjs+node
 * build has the hole, and no other output format has it (a browser bundle is
 * iife or esm, and esm keeps `import.meta` natively).
 * @param {object} config - the composed esbuild options, edited in place
 * @throws {Error} when the caller defines the same key, the RESERVED_OPTIONS rule:
 *   two answers for one reference is a programmer error, not a merge
 */
function keepImportMetaUrl(config) {
  if (config.format !== 'cjs' || config.platform !== 'node') return;

  if (config.define && IMPORT_META_URL in config.define) {
    throw new Error(`[devkit bundle] \`${IMPORT_META_URL}\` is composed by bundle() for CommonJS output and cannot be defined by a caller: a cjs+node build always gets \`pathToFileURL(__filename)\`, so a second answer would silently win or lose depending on merge order`);
  }

  config.define = { ...config.define, [IMPORT_META_URL]: IMPORT_META_URL_NAME };
  // The shim is declared FIRST and the caller's banner rides below it,
  // unchanged: anything the banner itself does could read the reference, and a
  // declaration has to come before its readers.
  config.banner = {
    ...config.banner,
    js: [IMPORT_META_URL_SHIM, config.banner && config.banner.js].filter(Boolean).join('\n'),
  };
}

/**
 * One esbuild message as a line: what, and where.
 * @param {object} message - an esbuild warning or error
 * @returns {string}
 */
function describe(message) {
  const at = message.location
    ? ` (${message.location.file}:${message.location.line}:${message.location.column})`
    : '';
  return `${message.text}${at}`;
}

/**
 * Bundle with esbuild through the shared composition.
 * @param {object} options - `frameworkRoot` (required), `entries`, exactly one of `outdir` or
 *   `outfile` (a single entry that owns its name), and esbuild's `target` (a non-node build
 *   naming none gets `BROWSER_TARGET`), `format`, `splitting`, `define`; `plugins` are the
 *   caller's own, composed first. `mode` is the lane, `'build'` (default) or `'watch'`; `dev`
 *   is the OUTPUT rule (no minify, dev blocks kept), defaulting to `mode === 'watch'`, since a
 *   dev lane is not always a watching one. `env` (default process.env) never reaches esbuild.
 * @returns {Promise<object>} in `'build'` mode, esbuild's result (metafile on); in `'watch'` mode, `{ context,
 *   dispose }`: the startup build lands after this resolves, its results arriving through a plugin's `onEnd`.
 */
async function bundle(options) {
  const {
    frameworkRoot,
    entries,
    outdir,
    outfile,
    target,
    format,
    splitting,
    mode = 'build',
    dev = mode === 'watch',
    define,
    plugins = [],
    env = process.env,
    ...passthrough
  } = options || {};

  if (!frameworkRoot) {
    throw new Error('[devkit bundle] frameworkRoot is required — it is where esbuild and the declared dependency set are resolved from');
  }
  // Exactly one destination: both is unanswerable, and neither reaches esbuild
  // as a build with nowhere to write (and a timing line naming `undefined`).
  if (Boolean(outdir) === Boolean(outfile)) {
    throw new Error(`[devkit bundle] name exactly one destination — \`outdir\` (many entries) or \`outfile\` (one entry that owns its name), not ${outdir ? 'both' : 'neither'}`);
  }
  if (!MODES.includes(mode)) {
    throw new Error(`[devkit bundle] unknown mode '${mode}' — expected one of: ${MODES.join(', ')}`);
  }
  const reserved = RESERVED_OPTIONS.filter((key) => key in passthrough);
  if (reserved.length) {
    throw new Error(`[devkit bundle] ${reserved.join(', ')} ${reserved.length === 1 ? 'is' : 'are'} owned by bundle() and cannot be passed through: it composes them (see RESERVED_OPTIONS). Use \`dev\` for the minify rule (source maps are always on), \`plugins\` for your own plugins, and \`entries\` for the entry points`);
  }

  const esbuild = requireEsbuild(frameworkRoot);
  const entryCount = Array.isArray(entries) ? entries.length : Object.keys(entries || {}).length;

  const config = {
    entryPoints: entries,
    bundle: true,
    metafile: true,
    minify: !dev,
    // An external map beside every output, linked by its `sourceMappingURL`
    // comment, in every mode: production stack traces read the real source.
    sourcemap: true,
    // esbuild's own printer is off and the timing plugin reports its findings
    // through the devkit logger instead, so a build prints in one voice. Errors
    // still ride the rejection esbuild throws, so nothing is swallowed.
    logLevel: 'silent',
    // Pinned PER CALL: esbuild snapshots `process.cwd()` once at MODULE LOAD and
    // sends it with every later build. If that directory is deleted since (a temp
    // project), esbuild resolves NO entry point at all, absolute ones included.
    // A caller can still override it through the passthrough.
    absWorkingDir: process.cwd(),
    // The caller's plugins run FIRST — web's boot stub creates the virtual
    // entries the shared hooks then resolve through.
    plugins: [
      ...plugins,
      frameworkDepsPlugin(frameworkRoot),
      dev ? null : stripDevBlocksPlugin,
      timingPlugin(outdir || outfile, entryCount, { watching: mode === 'watch', env }),
    ].filter(Boolean),
    ...passthrough,
  };

  // Assigned only when they HAVE a value: esbuild reads undefined as absent but
  // REJECTS an explicit null, which is what an optional lookup hands back when it
  // has no answer (@omega.js/desktop's syntax floor, when the Electron binary
  // cannot be probed). That case must build, not crash.
  for (const [key, value] of Object.entries({ outdir, outfile, target, format, splitting, define })) {
    if (value != null) config[key] = value;
  }
  // A browser build naming no syntax floor gets the one floor; a node build
  // runs on a runtime its caller knows, so it keeps esbuild's own default.
  if (config.target == null && config.platform !== 'node') config.target = BROWSER_TARGET;

  keepImportMetaUrl(config);

  if (mode !== 'watch') {
    return esbuild.build(config);
  }

  // `context.watch()` does the startup build ITSELF and resolves before it ends, so
  // no `rebuild()` here: that would build twice, and a failing first build would
  // throw and leak this context, which keeps the host alive. A broken first build
  // is reported like any rebuild's; a caller reads results from a plugin's `onEnd`.
  const context = await esbuild.context(config);
  try {
    await context.watch();
  } catch (error) {
    await context.dispose();
    throw error;
  }

  return { context, dispose: () => context.dispose() };
}

/**
 * A byte count as a build log says it (`948B`, `1.5kB`, `1.53MB`) — the ONE
 * size vocabulary every build lane prints, so a framework's "what did it
 * produce" line reads the same everywhere. It lives beside `bundle()` because
 * the metafile those lines read is what this module turns on.
 * @param {number} bytes - the size
 * @returns {string} the formatted size
 */
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}kB`;
  return `${(bytes / 1024 / 1024).toFixed(2)}MB`;
}

module.exports = { bundle, formatBytes };
