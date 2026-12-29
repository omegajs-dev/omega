// The build-time module: one plain object of functions every gulp task, verb
// and consumer hook reads (`const build = require('@omega.js/extension/build')`).
// No class and no `new`, the shape @omega.js/web's and @omega.js/desktop's
// build modules share.

// Libraries
const path = require('path');
const jetpack = require('fs-jetpack');
const fs = require('fs');
const { parseArgv } = require('@omega.js/devkit/argv');
const { spawn } = require('child_process');
const { force } = require('node-powertools');
const { setEnvironment, buildLaneEnvironment } = require('@omega.js/config/environment');
const { readConfigFile } = require('@omega.js/config/load');
const { isPlainObject } = require('@omega.js/config/merge');
const { getEnvironment, isDevelopment, isProduction, isTesting, getVersion } = require('./utils/mode-helpers.js');
const { PACKAGE_ROOT, PACKAGE_JSON } = require('./utils/package-root.js');

// Logger: a named build logger
function logger(name) {
  return new (require('./lib/logger'))(name);
}

// argv: the gulp lane's own parse. `--debug` is value-less; `--browser
// chrome,firefox` carries its value by the parse's own rule.
function getArguments() {
  const options = parseArgv(process.argv.slice(2), { booleans: ['debug'] });

  // Fix
  // browser can be: true (all), false (none), or a string like 'chrome' or 'chrome,firefox'
  options.browser = options.browser === undefined ? true : options.browser;
  options.debug = force(options.debug === undefined ? false : options.debug, 'boolean');

  // Return
  return options;
}

// The notifly argv for a build error. Build messages routinely carry apostrophes
// and parentheses, so the message is a spawn ARG, never interpolated into a shell
// string, which would mangle it and kill the notification.
function getBuildErrorNotificationArgs(plugin, message) {
  return [
    '--title', `Build Error: ${plugin}`,
    '--message', message,
    '--timeout', '3',
    '--sound', 'Sosumi',
  ];
}

// notifly is an optional local nicety, so a MISSING BINARY is one friendly note,
// never the raw `spawn notifly ENOENT` dump after a suite. Every other spawn
// failure keeps the logged-not-thrown error path.
function reportNotificationFailure(error) {
  const log = logger('build-error');

  if (error && error.code === 'ENOENT') {
    return log.warn('notifly not installed, skipping desktop notification');
  }

  return log.error('Failed to send notification', error);
}

// Report build errors with notification
function reportBuildError(error, callback) {
  const log = logger('build-error');

  // Send notification using notifly
  const errorMessage = error.message || error.toString() || 'Unknown error';
  const errorPlugin = error.plugin || 'Build';

  spawn('notifly', getBuildErrorNotificationArgs(errorPlugin, errorMessage), { shell: false, stdio: 'ignore' })
    .on('error', (e) => reportNotificationFailure(e));

  // Log the error
  log.error(`[${errorPlugin}] ${errorMessage}`);

  // If callback provided, call it with error
  if (callback) {
    return callback(error);
  }

  // Otherwise return a function that calls the callback with error
  return (cb) => cb ? cb(error) : error;
}

// isBuildMode: checks if the build mode is enabled
function isBuildMode({ env = process.env } = {}) {
  return env.OMEGA_BUILD_MODE === 'true';
}

// getMode: the build's own verdict, in the shape every OMEGA framework's
// OMEGA_BUILD_JSON wrapper records it under `mode`.
function getMode({ env = process.env } = {}) {
  return {
    build:   isBuildMode({ env }),
    publish: env.OMEGA_IS_PUBLISH === 'true',
    environment: getEnvironment({ env }),
  };
}

// actLikeProduction - determines if we should act like production mode
function actLikeProduction({ env = process.env } = {}) {
  return Boolean(isBuildMode({ env }) || env.OMEGA_AUDIT_FORCE === 'true');
}

// The build lane's ONE environment setter, at load, before any gulp task, verb
// or getConfig() asks. OMEGA_BUILD_MODE wins over an inherited variable, so a
// build spawned from a test run still bakes production. Every bundle bakes this
// word as `config.environment`: an extension context has no process.env.
setEnvironment(buildLaneEnvironment(isBuildMode()));

// getManifest: the consumer's src/manifest.json, `{}` when it is missing or empty
function getManifest() {
  const file = path.join(process.cwd(), 'src', 'manifest.json');

  return jetpack.read(file) ? readConfigFile(file) : {};
}

// getConfig: the consumer's RESOLVED config/omega.json5 via @omega.js/config:
// shared sections at the top level, targets.extension overlaid onto them (brand
// walk-up applies in brand monorepos). Secrets never live in the file; the loader
// hard-fails on secret-shaped keys.
function getConfig({ env = process.env } = {}) {
  const { hasOmegaConfig, loadConfig, assertValidConfig } = require('@omega.js/config');

  // The overlay to compose is the word this file set at load, so the config a
  // build reads and the environment its bundles bake are never two words.
  const environment = getEnvironment({ env });

  // No config at all (fresh dir, non-consumer cwd) → empty shape; callers
  // optional-chain and the defaults task scaffolds the real file on setup.
  const cwd = process.cwd();
  if (!hasOmegaConfig(cwd)) {
    return {};
  }

  const { config, errors } = loadConfig(cwd, 'extension', { environment, env });

  // Validation findings are FATAL at build time: an undeclared key reads as
  // nothing, so a build that only warned would ship a bundle missing whatever
  // lives under it. Thrown on EVERY call, never once per process, or the later
  // calls would build on the bad config in silence.
  assertValidConfig(errors);

  return config;
}

// getPackage: requires and parses package.json
function getPackage(type) {
  if (type !== 'project') return PACKAGE_JSON

  return readConfigFile(path.join(process.cwd(), 'package.json'))
}

// getRootPath: returns the root path of the project or package
function getRootPath(type) {
  return type === 'project'
    ? process.cwd()
    : PACKAGE_ROOT
}

// getLiveReloadPort: (35729)
function getLiveReloadPort({ env = process.env } = {}) {
  // Check if the port is set in the environment
  env.OMEGA_LIVERELOAD_PORT = env.OMEGA_LIVERELOAD_PORT || '35729';

  // Return the port
  return parseInt(env.OMEGA_LIVERELOAD_PORT);
}

// getDevWebsiteOrigin: where the brand's dev website answers (protocol + port),
// baked because an extension cannot probe at runtime. null when no sibling
// published one, and always for a production build: its artifact must not
// depend on a dev server that happened to run on the build machine.
function getDevWebsiteOrigin({ env = process.env } = {}) {
  const { readSiblingOrigin } = require('@omega.js/config');

  if (getEnvironment({ env }) === 'production') {
    return null;
  }

  return readSiblingOrigin(getRootPath('project'), { env });
}

// Touch files so a watcher rebuilds them
function triggerRebuild(files, log) {
  // Ensure logger is defined
  log = log || console;

  // Normalize files into an array of file names
  if (typeof files === 'string') {
    files = [files]; // Single string file name
  } else if (Array.isArray(files)) {
    // Already an array, no changes needed
  } else if (isPlainObject(files)) {
    files = Object.keys(files); // Extract keys from object
  } else {
    log.error('Invalid files for triggerRebuild()');
    return;
  }

  // Set current time
  const now = new Date();

  // Touch all files to update mtime (so the watcher notices)
  files.forEach((file) => {
    try {
      fs.utimesSync(file, now, now);
      log.log(`Triggered build: ${file}`);
    } catch (e) {
      log.error(`Failed to trigger build ${file}`, e);
    }
  });
}

// Memory monitoring utility
function getMemoryUsage() {
  const used = process.memoryUsage();
  return {
    rss: Math.round(used.rss / 1024 / 1024),
    heapTotal: Math.round(used.heapTotal / 1024 / 1024),
    heapUsed: Math.round(used.heapUsed / 1024 / 1024),
    external: Math.round(used.external / 1024 / 1024),
  };
}

function logMemory(log, label) {
  const mem = getMemoryUsage();
  log.log(`[Memory ${label}] RSS: ${mem.rss}MB | Heap Used: ${mem.heapUsed}MB / ${mem.heapTotal}MB | External: ${mem.external}MB`);
}

// Export: the environment four + getVersion() come from the same plain
// functions the runtime contexts call
module.exports = {
  logger,
  getArguments,
  getBuildErrorNotificationArgs,
  reportNotificationFailure,
  reportBuildError,
  isBuildMode,
  getMode,
  actLikeProduction,
  getManifest,
  getConfig,
  getPackage,
  getRootPath,
  getLiveReloadPort,
  getDevWebsiteOrigin,
  triggerRebuild,
  getMemoryUsage,
  logMemory,
  getEnvironment,
  isDevelopment,
  isProduction,
  isTesting,
  getVersion,
};
