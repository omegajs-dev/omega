/**
 * runOk(cmd, args, options): a child run that must succeed, the one
 * run-and-check a suite reads a command's stdout through.
 */

const { run } = require('workkit-core/test');
const { describeRun } = require('./describe-run.js');

/**
 * Run <cmd> through the kit's `run` and answer its stdout, as written.
 * A nonzero status throws `<cmd> <args> failed: <describeRun(result)>`.
 * @param {string} cmd
 * @param {string[]} args
 * @param {{cwd?: string, env?: object, input?: string, deadline?: number}} [options] - The kit `run`'s options
 * @returns {string} The child's stdout, untrimmed
 */
function runOk(cmd, args, options) {
  const result = run(cmd, args, options);
  if (result.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed: ${describeRun(result)}`);
  }
  return result.stdout;
}

module.exports = { runOk };
