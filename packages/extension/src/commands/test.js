/**
 * `omega test [--scope=brand|framework|all] [--filter=<text>] [paths]` in an
 * extension target: scaffold the target, then through devkit's one entry check
 * the paths, read from the cwd, against each scope's suites, find the built
 * extension and the harness once for the run's facts, await each chosen scope's
 * `test/_init.js` `setup()` once, then start the kit's runner one suite at a time
 * (each in-app call and each file's `extension()` opens its own Chrome) and exit
 * with its code. In the package itself, its own `test/` runs against the bundled
 * fixture extension.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const attachLogFile = require('@omega.js/devkit/attach-log-file');
const { runScopes } = require('@omega.js/devkit/test/run-kit');
const { readTestArgs } = require('@omega.js/devkit/test/scope');
const { exitFlushed } = require('@omega.js/devkit/test/exit');
const { startExtendedMode } = require('@omega.js/devkit/test/extended-mode-warning');
const { setEnvironment } = require('@omega.js/config/environment');
const build = require('../build.js');
const { ensureTarget } = require('./lib/ensure-target.js');
const { bootFacts, FIXTURE_PROJECT } = require('../test/runners/boot.js');
const { PACKAGE_ROOT } = require('../utils/package-root.js');

const logger = build.logger('test');

const HARNESS_DIR = path.join(__dirname, '..', 'test', 'harness', 'extension');

// One Chrome at a time: each file's own launches never overlap another's.
const POOL = 1;

const EXTENDED_MODE_LINES = [
  'Tests that hit real external services (Firebase via @omega.js/client, push, any network call) are ENABLED!',
  'This makes real network calls from the background service worker, popup, and content scripts against live backends.',
];

module.exports = async function (options) {
  const cwd = process.cwd();
  const manifest = jetpack.read(path.join(cwd, 'package.json'), 'json');
  const selfTest = Boolean(manifest) && manifest.name === '@omega.js/extension';

  // Extension owns no lane runner, so it declares no lane and every one is refused.
  const { scope, paths, filter, refused } = readTestArgs(options, selfTest ? 'package' : 'target', [], { pool: POOL });
  if (refused !== null) {
    logger.error(refused);
    return exitFlushed(1);
  }

  // Every suite, the project `_init.js` and the bundles a build case makes read `testing`.
  setEnvironment('testing');

  attachLogFile(path.join(cwd, 'logs', 'test.log'));

  if (options.extended) startExtendedMode((line) => logger.warn(line), EXTENDED_MODE_LINES);

  if (selfTest) {
    // The framework has no project extension of its own: boot the bundled fixture.
    if (!process.env.OMEGA_TEST_BOOT_PROJECT) process.env.OMEGA_TEST_BOOT_PROJECT = FIXTURE_PROJECT;
  } else {
    await ensureTarget({ projectDir: cwd, log: (line) => logger.log(line), warn: (line) => logger.warn(line) });
  }
  const targetRoot = selfTest ? process.env.OMEGA_TEST_BOOT_PROJECT : cwd;

  exitFlushed(await runScopes({
    scope,
    own: selfTest,
    targetRoot,
    frameworkRoot: PACKAGE_ROOT,
    paths,
    filter,
    pool: POOL,
    log: (line) => logger.log(line),
    error: (line) => logger.error(line),
    prepare: async () => {
      const { boot } = bootFacts(targetRoot);
      return { facts: { harness: HARNESS_DIR, boot } };
    },
  }));
};
