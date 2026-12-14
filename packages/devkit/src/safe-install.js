// safeInstall(command) — run a shell command, routing `npm install` through Socket
// Firewall (sfw) when it's available so dependency trees are scanned for malware,
// typosquats, and supply-chain attacks before download. Non-install commands and
// machines without sfw pass through unchanged.

const { execute } = require('node-powertools');
const { runProgram } = require('./start-program.js');

let _hasSfw;

/**
 * @param {string} command - The shell command.
 * @param {{log?: boolean, config?: object}} [options] - `log` shows its output, else it is answered; `config` is spawn's options.
 * @returns {Promise<string>} What it printed, '' when it was shown.
 * @throws {Error} What it printed on stderr, or stop-signals.js's stopError for one a stop ended.
 */
async function safeInstall(command, { log = false, config = {} } = { log: true }) {
  if (_hasSfw === undefined) {
    _hasSfw = await execute('sfw --version', { log: false }).then(() => true).catch(() => false);
  }
  const isInstall = /^npm\s+(install|i)\b/.test(command);
  const prefix = (_hasSfw && isInstall) ? 'sfw ' : '';
  return runProgram(`${prefix}${command}`, { ...(log ? {} : { stdio: ['ignore', 'pipe', 'pipe'], ownGroup: true }), ...config });
}

module.exports = { safeInstall };
