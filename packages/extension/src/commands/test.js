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
const { runScopes } = require('@omega.js/devkit/test/run-kit');
const { openTestRun } = require('@omega.js/devkit/test/open-run');
const { exitFlushed } = require('@omega.js/devkit/test/exit');
const { fixtureScratchHome } = require('@omega.js/devkit/test/scratch-home');
const build = require('../build.js');
const { ensureTarget } = require('./lib/ensure-target.js');
const { bootFacts, FIXTURE_PROJECT } = require('../test/runners/boot-app.js');
const { chromeArgs } = require('../test/runners/helpers.js');
const { PACKAGE_ROOT, PACKAGE_JSON } = require('../utils/package-root.js');

const logger = build.logger('test');

const HARNESS_DIR = path.join(__dirname, '..', 'test', 'harness', 'extension');

// One Chrome at a time: each file's own launches never overlap another's.
const POOL = 1;

const EXTENDED_MODE_LINES = [
  'Tests that hit real external services (Firebase via @omega.js/client, push, any network call) are ENABLED!',
  'This makes real network calls from the background service worker, popup, and content scripts against live backends.',
];

// `env` comes off first: openTestRun refuses every name a run does not take as a typed flag
module.exports = async function ({ env = process.env, ...options }) {
  const cwd = process.cwd();
  const manifest = jetpack.read(path.join(cwd, 'package.json'), 'json');
  const selfTest = Boolean(manifest) && manifest.name === PACKAGE_JSON.name;

  const asked = openTestRun(options, { root: cwd, logger, place: selfTest ? 'package' : 'target', pool: POOL, extendedLines: EXTENDED_MODE_LINES, env });
  if (asked === null) return exitFlushed(1);
  const { scope, paths, filter } = asked;

  if (selfTest) {
    // The framework has no project extension of its own: boot the bundled fixture.
    if (!env.OMEGA_TEST_BOOT_PROJECT) env.OMEGA_TEST_BOOT_PROJECT = FIXTURE_PROJECT;
    fixtureScratchHome(env.OMEGA_TEST_BOOT_PROJECT, [FIXTURE_PROJECT], { env });
  } else {
    await ensureTarget({ projectDir: cwd, log: (line) => logger.log(line), warn: (line) => logger.warn(line), env });
  }
  const targetRoot = selfTest ? env.OMEGA_TEST_BOOT_PROJECT : cwd;

  exitFlushed(await runScopes({
    scope,
    own: selfTest,
    targetRoot,
    frameworkRoot: PACKAGE_ROOT,
    paths,
    filter,
    pool: POOL,
    env,
    log: (line) => logger.log(line),
    error: (line) => logger.error(line),
    prepare: async () => {
      const { boot } = bootFacts(targetRoot, { env });
      return { facts: { harness: { dir: HARNESS_DIR, args: chromeArgs(env) }, boot } };
    },
  }));
};
