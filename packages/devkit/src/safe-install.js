// safeInstall(command) — run a shell command, routing `npm install` through Socket
// Firewall (sfw) when it's available so dependency trees are scanned for malware,
// typosquats, and supply-chain attacks before download. Non-install commands and
// machines without sfw pass through unchanged.

const { execute } = require('node-powertools');
const { runProgram } = require('./start-program.js');

// Whether sfw runs, asked once per environment: its PATH decides.
const sfwFound = new WeakMap();

/**
 * @param {string} command - The shell command.
 * @param {{log?: boolean, config?: object, env?: object}} [options] - `log` shows its output, else it is answered; `config` is spawn's
 *   options; `env` is the environment it runs in and is found on (default: process.env).
 * @returns {Promise<string>} What it printed, '' when it was shown.
 * @throws {Error} What it printed on stderr, or stop-signals.js's stopError for one a stop ended.
 */
async function safeInstall(command, { log = false, config = {}, env = process.env } = { log: true }) {
  if (!sfwFound.has(env)) {
    sfwFound.set(env, await execute('sfw --version', { log: false, config: { env } }).then(() => true).catch(() => false));
  }
  const isInstall = /^npm\s+(install|i)\b/.test(command);
  const prefix = (sfwFound.get(env) && isInstall) ? 'sfw ' : '';
  return runProgram(`${prefix}${command}`, { ...(log ? {} : { stdio: ['ignore', 'pipe', 'pipe'], ownGroup: true }), ...config, env });
}

module.exports = { safeInstall };
