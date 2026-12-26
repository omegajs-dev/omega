/**
 * cli-boot: the ONE boot sequence of the five framework CLIs, everything that happens
 * before a CLI builds its own command table. The contract: docs/devkit/index.md, Boot preludes.
 */

/**
 * Boot a CLI: rebuild a stale linked dist and start the command again on it, run the
 * preludes the verb selects, then read the command line. The last two load only once the
 * first is done, so nothing is read from a build about to be replaced.
 * @param {object} options
 * @param {string} options.packageName - The framework whose CLI boots.
 * @param {string[]} [options.booleans] - The CLI's own value-less flags, as parseArgv takes them.
 * @param {string[]} [options.multiples] - Its value flags that accumulate, as parseArgv takes them.
 * @param {string} [options.fromDir] - Where freshnessBoot resolves the package from (tests).
 * @returns {Promise<object>} The parsed command line.
 * @throws {Error} parseArgv's refusal of the line, which `exitWith` prints alone.
 */
async function bootCli({ packageName, booleans, multiples, fromDir }) {
  await require('./local.js').freshnessBoot({ packageName, fromDir });

  const args = process.argv.slice(2);
  require('./preludes/index.js').runPreludes({ args, packageName, targetDir: process.cwd() });
  return require('./argv.js').parseArgv(args, { booleans, multiples });
}

module.exports = { bootCli };
