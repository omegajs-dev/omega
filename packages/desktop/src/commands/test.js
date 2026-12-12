/**
 * `omega test [--scope=brand|framework|all] [--filter=<text>] [paths]` in a
 * desktop target: check the target, then through devkit's one entry check the
 * paths against each chosen scope's suites, do the run's once-only work (stage
 * and build the boot app when the run selects a `test/boot/` suite), run each
 * chosen scope's `test/_init.js` setup once, write the run's
 * facts, then start the kit's runner over each scope one suite at a time and exit
 * with its code. In the package itself (`npm test`) the run is its own `test/`,
 * its paths read from the cwd, its boot suites booting the bundled fixture app.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const build = require('../build.js');
const attachLogFile = require('@omega.js/devkit/attach-log-file');
const { readTestArgs } = require('@omega.js/devkit/test/scope');
const { runScopes, suitePaths } = require('@omega.js/devkit/test/run-kit');
const { exitFlushed } = require('@omega.js/devkit/test/exit');
const { startExtendedMode } = require('@omega.js/devkit/test/extended-mode-warning');
const { fixtureScratchHome } = require('@omega.js/devkit/test/scratch-home');
const { setEnvironment } = require('@omega.js/config/environment');
const { ensureTarget } = require('./lib/ensure-target.js');
const { bootFacts, FIXTURE_PROJECT } = require('../test/runners/boot-app.js');
const { PACKAGE_ROOT } = require('../utils/package-root.js');

const logger = build.logger('test');

// Every suite file holds the app, one at a time.
const POOL = 1;

// The boot layer's folder in every scope, as a planned run spells a path from its scope's root.
const BOOT_DIR = path.join('test', 'boot');

// Why a run that selects no boot suite skips a boot call.
const NO_BOOT_SUITE = 'this run selects no test/boot/ suite, so it built no test app: a boot call runs from a file under test/boot/';

const EXTENDED_MODE_LINES = [
  'Tests that hit real external services (Firebase, analytics, update feeds) are ENABLED!',
  'This will make real network calls against live backends.',
];

/**
 * Whether a run selects a boot suite, so the boot app is built: one naming
 * `test/boot/` or a path in it does, and so does one naming a folder holding it
 * (a run with no path names `test/`) when it holds a suite. A boot call outside
 * that folder skips with NO_BOOT_SUITE instead.
 * @param {Array<{root: string, paths: string[]}>} runs - The planned runs runScopes hands its prepare, each path from its scope's root.
 * @returns {boolean}
 */
function bootsApp(runs) {
  const within = (inner, outer) => outer === '.' || `${inner}${path.sep}`.startsWith(`${outer}${path.sep}`);
  return runs.some((run) => run.paths.some((each) => within(each, BOOT_DIR)
    || (within(BOOT_DIR, each) && suitePaths(run.root, [BOOT_DIR]).length > 0)));
}

module.exports = async function (options) {
  const cwd = process.cwd();
  const manifest = jetpack.read(path.join(cwd, 'package.json'), 'json');
  const selfTest = Boolean(manifest) && manifest.name === '@omega.js/desktop';

  // Desktop owns no lane runner, so it declares no lane and every one is refused.
  const { scope, paths, filter, refused } = readTestArgs(options, selfTest ? 'package' : 'target', []);
  if (refused !== null) {
    logger.error(refused);
    return exitFlushed(1);
  }

  // Every suite and every app child reads `testing`; the runner verbs read it
  // too (utils/runner-env.js) and refuse to touch a real runner home.
  setEnvironment('testing');

  attachLogFile(path.join(cwd, 'logs', 'test.log'));

  if (options.extended) startExtendedMode((line) => logger.warn(line), EXTENDED_MODE_LINES);

  if (selfTest) {
    // The package has no consumer app of its own: its boot suites boot the bundled fixture.
    if (!process.env.OMEGA_TEST_BOOT_PROJECT) process.env.OMEGA_TEST_BOOT_PROJECT = FIXTURE_PROJECT;
    fixtureScratchHome(process.env.OMEGA_TEST_BOOT_PROJECT, FIXTURE_PROJECT);
  } else {
    await ensureTarget({ projectDir: cwd, log: (line) => logger.log(line), warn: (line) => logger.warn(line) });
  }

  const projectRoot = selfTest ? PACKAGE_ROOT : cwd;
  // OMEGA_TEST_BOOT_PROJECT boots another project than the run's (the package's bundled fixture).
  const bootRoot = process.env.OMEGA_TEST_BOOT_PROJECT ? path.resolve(process.env.OMEGA_TEST_BOOT_PROJECT) : projectRoot;

  exitFlushed(await runScopes({
    scope,
    own: selfTest,
    targetRoot: selfTest ? bootRoot : cwd,
    frameworkRoot: PACKAGE_ROOT,
    paths,
    filter,
    pool: POOL,
    log: (line) => logger.log(line),
    error: (line) => logger.error(line),
    prepare: async (runs) => {
      const { boot, done } = bootsApp(runs) ? bootFacts(bootRoot) : { boot: { skip: NO_BOOT_SUITE } };
      return { facts: { projectRoot, boot }, done };
    },
  }));
};

module.exports.bootsApp = bootsApp;
