/**
 * `omega test [paths] [--filter=<text>]` in a web target: scaffold the target,
 * run its production build (a path run too), await its `test/_init.js`
 * `setup()` once, then start the kit's runner in the target root and exit
 * with its code. The scaffolded `test/smoke.test.js` holds the smoke cases.
 * Under a brand fan-out, a scope word or forwarded paths this target does not
 * carry answer the no-match code before the build, and each path it does not
 * carry is named in the walk's unmatched file.
 */
const path = require('node:path');
const Logger = require('@omega.js/devkit/logger');
const attachLogFile = require('@omega.js/devkit/attach-log-file');
const { runKit, kitArgs, suitePaths } = require('@omega.js/devkit/test/run-kit');
const { runInitSetups, InitHookError } = require('@omega.js/devkit/test/init-hooks');
const { exitFlushed } = require('@omega.js/devkit/test/exit');
const { startExtendedMode } = require('@omega.js/devkit/test/extended-mode-warning');
const { FANOUT_ENV, noMatchExitCode, noMatchMessage, reportUnmatched } = require('@omega.js/devkit/test/scope');
const { setEnvironment } = require('@omega.js/config/environment');
const { ensureTarget } = require('./lib/ensure-target.js');
const { consumerPaths } = require('../consumer.js');

const logger = new Logger('test');

module.exports = async function (options) {
  const { paths, filter, refused, exitCode } = kitArgs(options);
  if (refused !== null) {
    logger.error(refused);
    return exitFlushed(exitCode);
  }
  // Web serves no opt-in lane.
  if (options.lane !== undefined) {
    logger.error(`Unknown lane "${options.lane}" (lanes: none declared)`);
    return exitFlushed(1);
  }

  // Every suite, the project `_init.js` and the runner's children read
  // `testing`; the in-process build names production for itself and puts this back.
  setEnvironment('testing');

  const root = consumerPaths().root;
  attachLogFile(path.join(root, 'logs', 'test.log'));

  if (options.extended) startExtendedMode((line) => logger.warn(line));

  ensureTarget({ projectDir: root, log: (line) => logger.log(line), warn: (line) => logger.warn(line) });

  // A path is typed from the cwd; the runner reads it from the target root.
  let fromRoot = paths.map((each) => path.relative(root, path.resolve(each)) || '.');
  // A fan-out forwards every path to every target: this one runs those it carries and names the rest to the walk.
  if (process.env[FANOUT_ENV] && fromRoot.length > 0) {
    const carried = suitePaths(root, fromRoot);
    const unmatched = paths.filter((each, at) => !carried.includes(fromRoot[at]));
    unmatched.forEach((each) => logger.log(noMatchMessage(each)));
    reportUnmatched(unmatched);
    fromRoot = carried;
    if (fromRoot.length === 0) return exitFlushed(noMatchExitCode());
  }

  // logFile: false, since this run already owns logs/test.log.
  await require('./build.js')({ ...options, logFile: false });

  try {
    await runInitSetups([{ dir: path.join(root, 'test'), label: 'project' }], root);
  } catch (e) {
    if (!(e instanceof InitHookError)) throw e;
    logger.error(e.message);
    return exitFlushed(1);
  }

  exitFlushed(await runKit({ cwd: root, paths: fromRoot, filter }));
};
