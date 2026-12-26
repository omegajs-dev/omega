/**
 * safe-install: the ONE way omega starts an install on a computer. npu where it is found
 * (its own firewall and its own wait), else Socket Firewall (`sfw`), which blocks a package
 * known to be harmful, else plain npm with a warning.
 * Stdlib plus start-program.js: a module vendored alone pushes no dependency onto its host.
 */

const { execSync } = require('node:child_process');
const { runProgram } = require('./start-program.js');

// The first words of an install on each route
const ROUTES = {
  npu: ['npu', 'install'],
  sfw: ['sfw', 'npm', 'install'],
  npm: ['npm', 'install'],
};

// The tools looked for, in this order; with neither, an install is plain npm's
const TOOLS = ['npu', 'sfw'];

// The line that ends well where a tool is there
const probeOf = (tool) => `${tool} --version`;

// Each environment's route, looked up once: its PATH decides
const routeOf = new WeakMap();

// The environments already told that nothing checks their packages
const warned = new WeakSet();

/**
 * Whether a tool runs in an environment.
 * @param {string} tool - Its command name.
 * @param {object} env - The environment it is found on.
 * @returns {boolean}
 */
function isFound(tool, env) {
  try {
    execSync(probeOf(tool), { stdio: 'ignore', env });
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Which way an install goes. It holds this process for as long as the tools take to answer.
 * @param {object} [options]
 * @param {object} [options.env] - The environment it runs in and is found on (default: process.env).
 * @returns {'npu'|'sfw'|'npm'}
 */
function installRoute({ env = process.env } = {}) {
  if (!routeOf.has(env)) {
    routeOf.set(env, TOOLS.find((tool) => isFound(tool, env)) || 'npm');
  }
  return routeOf.get(env);
}

/**
 * installRoute for a look that installs nothing: it holds nothing up, and it can be given up on.
 * @param {object} [options]
 * @param {object} [options.env] - As installRoute takes it.
 * @param {AbortSignal} [options.signal] - Ends the look, and whatever tool it waits for.
 * @returns {Promise<'npu'|'sfw'|'npm'>}
 * @throws {Error} The abort's reason, or stopError's for a stop: neither says that a tool is missing, so no route is kept.
 */
async function lookForRoute({ env = process.env, signal } = {}) {
  if (routeOf.has(env)) return routeOf.get(env);

  let route = 'npm';
  for (const tool of TOOLS) {
    try {
      await runProgram(probeOf(tool), { stdio: 'ignore', ownGroup: true, env, signal });
      route = tool;
      break;
    } catch (error) {
      if (error.stopped || error.exitCode === undefined) throw error;
    }
  }
  routeOf.set(env, route);
  return route;
}

/**
 * The first words of an install, ahead of its own arguments. Plain npm warns, once per environment.
 * @param {object} [options]
 * @param {object} [options.env] - The environment the install runs in (default: process.env).
 * @param {'npu'|'sfw'|'npm'} [options.route] - installRoute's answer (default: looked up).
 * @returns {string[]} e.g. `['npu', 'install']`.
 */
function installWords({ env = process.env, route = installRoute({ env }) } = {}) {
  if (route === 'npm' && !warned.has(env)) {
    warned.add(env);
    console.warn('Neither npu nor Socket Firewall (sfw) is on this computer: installing with plain npm, which checks no package.');
  }
  return [...ROUTES[route]];
}

/**
 * Run a shell command, an `npm install` (or `npm i`) by its route. Any other command runs as it is.
 * @param {string} command - The shell command.
 * @param {{log?: boolean, config?: object, env?: object}} [options] - `log` shows its output, else it is answered; `config` is spawn's
 *   options; `env` is the environment it runs in and is found on (default: process.env).
 * @returns {Promise<string>} What it printed, '' when it was shown.
 * @throws {Error} What it printed on stderr, or stop-signals.js's stopError for one a stop ended.
 */
async function safeInstall(command, { log = false, config = {}, env = process.env } = { log: true }) {
  const line = command.replace(/^npm\s+(install|i)(?=\s|$)/, () => installWords({ env }).join(' '));
  return runProgram(line, { ...(log ? {} : { stdio: ['ignore', 'pipe', 'pipe'], ownGroup: true }), ...config, env });
}

module.exports = { installRoute, lookForRoute, installWords, safeInstall };
