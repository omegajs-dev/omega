/**
 * `omega test [paths] [--filter=<text>]` in a web target: scaffold the target,
 * run its production build (a path run too), await its `test/_init.js`
 * `setup()` once, then start the kit's runner in the target root and exit
 * with its code. The scaffolded `test/smoke.test.js` holds the smoke cases.
 * A path naming no suite fails the run before the build; under a brand
 * fan-out, a scope word or forwarded paths this target does not carry answer
 * the no-match code instead, and each path it does not carry is named in the
 * walk's unmatched file.
 */
const path = require('node:path');
const Logger = require('@omega.js/devkit/logger');
const attachLogFile = require('@omega.js/devkit/attach-log-file');
const { runKit, kitArgs, carriedPaths } = require('@omega.js/devkit/test/run-kit');
const { runInitSetups, InitHookError } = require('@omega.js/devkit/test/init-hooks');
const { exitFlushed } = require('@omega.js/devkit/test/exit');
const { startExtendedMode } = require('@omega.js/devkit/test/extended-mode-warning');
const { unknownLane } = require('@omega.js/devkit/test/unknown-lane');
const { declaredLanes } = require('@omega.js/devkit/test/declared-lanes');
const { setEnvironment } = require('@omega.js/config/environment');
const { ensureTarget } = require('./lib/ensure-target.js');
const { consumerPaths } = require('../consumer.js');

const logger = new Logger('test');

// The opt-in lanes web serves: its manifest's `omega.testLanes`, which the
// brand-root fan-out reads too. Web declares none today.
const LANES = declaredLanes(require('../../package.json'));

module.exports = async function (options) {
  const { paths, filter, refused, exitCode } = kitArgs(options);
  if (refused !== null) {
    logger.error(refused);
    return exitFlushed(exitCode);
  }
  if (options.lane !== undefined && !LANES.includes(options.lane)) {
    logger.error(unknownLane(options.lane, LANES));
    return exitFlushed(1);
  }

  // Every suite, the project `_init.js` and the runner's children read
  // `testing`; the in-process build names production for itself and puts this back.
  setEnvironment('testing');

  const root = consumerPaths().root;
  attachLogFile(path.join(root, 'logs', 'test.log'));

  if (options.extended) startExtendedMode((line) => logger.warn(line));

  ensureTarget({ projectDir: root, log: (line) => logger.log(line), warn: (line) => logger.warn(line) });

  // A path is typed from the cwd; the runner reads it from the target root, checked before the build.
  const carried = carriedPaths(root, paths, (line) => logger.log(line));
  if (carried.exitCode !== null) return exitFlushed(carried.exitCode);

  // logFile: false, since this run already owns logs/test.log.
  await require('./build.js')({ ...options, logFile: false });

  try {
    await runInitSetups([{ dir: path.join(root, 'test'), label: 'project' }], root);
  } catch (e) {
    if (!(e instanceof InitHookError)) throw e;
    logger.error(e.message);
    return exitFlushed(1);
  }

  exitFlushed(await runKit({ cwd: root, paths: carried.paths, filter }));
};
