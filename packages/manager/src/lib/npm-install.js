/**
 * The one brand-root `npm install`: npm workspaces cover every target, so a
 * single install at the root brings every target's dependencies.
 */
const { installWords } = require('@omega.js/devkit/safe-install');
const { stopError } = require('@omega.js/devkit/stop-signals');
const commands = require('./run-command.js');

/**
 * Install a brand's dependencies at its root.
 *
 * @param {string} dir - The brand root
 * @param {Function} [runCommand] - The command runner, run-command.js's shape (a caller's test seam)
 * @param {object} [options] - `env`, as runCommand takes it
 * @returns {Promise<{ success: boolean, error?: string, code?: number }>} runCommand's answer
 * @throws {Error} stopError's, for an install a stop ended: the command ends with it
 */
async function npmInstall(dir, runCommand = commands.runCommand, { env } = {}) {
  const [command, ...words] = installWords({ env });
  const result = await runCommand(command, [...words, '--no-audit', '--no-fund'], dir, undefined, { env });
  if (result.stopped) throw stopError(result.stopped);
  return result;
}

module.exports = { npmInstall };
