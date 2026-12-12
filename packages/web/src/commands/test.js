/**
 * `omega test [--scope=brand|framework|all] [--filter=<text>] [paths]` in a web
 * target: scaffold the target, then through devkit's one entry check the paths
 * against each chosen scope, run the production build (a path run too), await
 * each chosen scope's `test/_init.js` `setup()` once, and start the kit's runner
 * over each scope (the target's own `test/`, the framework's shipped `test/`
 * against the target), exiting with its code. The scaffolded
 * `test/smoke.test.js` holds the smoke cases. A path naming no suite in any
 * scope fails the run before the build; under a brand fan-out, forwarded paths
 * this target does not carry answer the no-match code instead, and each is
 * named in the walk's unmatched file.
 */
const path = require('node:path');
const Logger = require('@omega.js/devkit/logger');
const attachLogFile = require('@omega.js/devkit/attach-log-file');
const { runScopes } = require('@omega.js/devkit/test/run-kit');
const { readTestArgs } = require('@omega.js/devkit/test/scope');
const { exitFlushed } = require('@omega.js/devkit/test/exit');
const { startExtendedMode } = require('@omega.js/devkit/test/extended-mode-warning');
const { setEnvironment } = require('@omega.js/config/environment');
const { ensureTarget } = require('./lib/ensure-target.js');
const { consumerPaths } = require('../consumer.js');
const { PACKAGE_ROOT } = require('../utils/package-root.js');

const logger = new Logger('test');

module.exports = async function (options) {
  // Web owns no lane runner, so it declares no lane and every one is refused.
  const { scope, paths, filter, refused } = readTestArgs(options, 'target', []);
  if (refused !== null) {
    logger.error(refused);
    return exitFlushed(1);
  }

  // Every suite, the project `_init.js` and the runner's children read
  // `testing`; the in-process build names production for itself and puts this back.
  setEnvironment('testing');

  const root = consumerPaths().root;
  attachLogFile(path.join(root, 'logs', 'test.log'));

  if (options.extended) startExtendedMode((line) => logger.warn(line));

  ensureTarget({ projectDir: root, log: (line) => logger.log(line), warn: (line) => logger.warn(line) });

  exitFlushed(await runScopes({
    scope,
    targetRoot: root,
    frameworkRoot: PACKAGE_ROOT,
    paths,
    filter,
    log: (line) => logger.log(line),
    error: (line) => logger.error(line),
    // logFile: false, since this run already owns logs/test.log.
    prepare: async () => {
      await require('./build.js')({ ...options, logFile: false });
      return {};
    },
  }));
};
