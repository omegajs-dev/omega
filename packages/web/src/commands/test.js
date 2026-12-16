/**
 * `omega test [--scope=brand|framework|all] [--filter=<text>] [--pool=<n>] [paths]` in a web
 * target: scaffold the target, then through devkit's one entry check the paths,
 * read from the cwd, against each scope, run the production build (a path run
 * too) on saved translations only, so no run calls a translation provider,
 * await each chosen scope's `test/_init.js` `setup()` once, and start the
 * kit's runner over each scope (the target's own `test/`, the framework's shipped
 * `test/` against the target), exiting with its code. The scaffolded
 * `test/smoke.test.js` holds the smoke cases. A path naming no suite in any
 * scope ends the run before the build.
 */
const Logger = require('@omega.js/devkit/logger');
const { runScopes } = require('@omega.js/devkit/test/run-kit');
const { openTestRun } = require('@omega.js/devkit/test/open-run');
const { exitFlushed } = require('@omega.js/devkit/test/exit');
const { ensureTarget } = require('./lib/ensure-target.js');
const { consumerPaths } = require('../consumer.js');
const { PACKAGE_ROOT } = require('../utils/package-root.js');

const logger = new Logger('test');

module.exports = async function (options) {
  // `env` comes off first: the run refuses every name that is no flag of its own
  const { env = process.env, ...argv } = options;
  const { root } = consumerPaths();
  const asked = openTestRun(argv, { root, logger, env });
  if (asked === null) return exitFlushed(1);
  const { scope, paths, filter, pool } = asked;

  ensureTarget({ projectDir: root, env, log: (line) => logger.log(line), warn: (line) => logger.warn(line) });

  exitFlushed(await runScopes({
    scope,
    targetRoot: root,
    frameworkRoot: PACKAGE_ROOT,
    paths,
    filter,
    pool,
    env,
    log: (line) => logger.log(line),
    error: (line) => logger.error(line),
    // The build names production for itself and puts `testing` back; logFile:
    // false, since this run already owns logs/test.log. cachedOnly in every
    // mode, --extended too: a live pass would write the committed translations/.
    prepare: async () => {
      await require('./build.js')({ ...argv, env, logFile: false, cachedOnly: true });
      return {};
    },
  }));
};
