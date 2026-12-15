/**
 * openTestRun(options, run): how the web, desktop and extension `omega test`
 * open. It reads the arguments, prints a refusal, names the environment
 * `testing`, tees the run to `logs/test.log` and starts extended mode. Backend
 * keeps its own order, its lane check sitting between the refusal and the rest.
 */

const path = require('node:path');
const { setEnvironment } = require('@omega.js/config/environment');
const attachLogFile = require('../attach-log-file.js');
const { readTestArgs } = require('./scope.js');
const { startExtendedMode } = require('./extended-mode-warning.js');

/**
 * Open one `omega test` run. It declares no lane, so every `--lane` is refused.
 * @param {object} options - The verb's parsed argv alone: a caller takes `env` off it first, since any name a run does not take is refused as a flag.
 * @param {object} run - The run.
 * @param {object} [run.env] - The run's environment, which `testing` and extended mode are set on (default: process.env).
 * @param {string} run.root - The folder whose `logs/test.log` holds the run.
 * @param {object} run.logger - The verb's logger (`error` and `warn`).
 * @param {'target'|'package'} [run.place] - Where the run is, as `readTestArgs` takes it.
 * @param {number|null} [run.pool] - The one width the suites run at, null for any.
 * @param {string[]} [run.extendedLines] - What `--extended` reaches here, as `startExtendedMode` takes it.
 * @returns {object|null} `readTestArgs`' fields, or null once the refusal is printed: the verb then ends on `exitFlushed(1)`.
 */
function openTestRun(options, { root, logger, place = 'target', pool = null, extendedLines, env = process.env }) {
  const asked = readTestArgs(options, place, [], { pool });
  if (asked.refused !== null) {
    logger.error(asked.refused);
    return null;
  }

  // Before anything else runs: every suite, setup and child reads `testing`.
  setEnvironment('testing', { env });
  attachLogFile(path.join(root, 'logs', 'test.log'), { env });
  if (options.extended) startExtendedMode((line) => logger.warn(line), extendedLines, { env });

  return asked;
}

module.exports = { openTestRun };
