#!/usr/bin/env node
/**
 * The `chrome-devtools-extension` upstream's launcher. chrome-devtools-mcp needs an
 * explicit executable to drive an unpacked extension: this names the one devkit's
 * chrome.js answers and execs the MCP server against it, stdio forwarded to the router.
 * Set OMEGA_EXTENSION_PATH to the unpacked extension directory before the session
 * starts and it is loaded into that Chrome.
 */

const { spawn } = require('node:child_process');

const { resolveChrome } = require('@omega.js/devkit/chrome');
const { resolveBin } = require('./lib/env.js');
const { log } = require('./lib/log.js');

const MCP_PACKAGE = 'chrome-devtools-mcp@1.4.0';

/**
 * The chrome-devtools-mcp argv for a found executable.
 *
 * @param {string} executable - Absolute Chrome path
 * @param {object} env - Environment to read OMEGA_EXTENSION_PATH from
 * @returns {string[]} Arguments for `npx`
 */
function buildArgs(executable, env) {
  const args = [
    '-y',
    MCP_PACKAGE,
    '--isolated',
    '--acceptInsecureCerts',
    '--usage-statistics=false',
    `--executablePath=${executable}`,
  ];
  if (env.OMEGA_EXTENSION_PATH) {
    args.push(`--chromeArg=--load-extension=${env.OMEGA_EXTENSION_PATH}`);
    args.push('--ignoreDefaultChromeArg=--disable-extensions');
  }
  args.push('--categoryExtensions');
  return args;
}

/**
 * Exec the MCP server against the Chrome resolveChrome names, or exit 1 saying why there is none.
 *
 * @param {object} [options] - `{ spawn, env, exit }` seams for tests
 * @returns {void}
 */
function main(options = {}) {
  const spawnFn = options.spawn || spawn;
  const env = options.env || process.env;
  const exit = options.exit || ((code) => process.exit(code));

  let executable;
  try {
    executable = resolveChrome({ env });
  } catch (error) {
    log('fatal', error.message);
    return exit(1);
  }

  // win32 has no directly spawnable `npx`: it is npx.cmd, which Node only
  // runs through a shell; quoting keeps the resolved absolute path working
  // from the default `C:\Program Files\nodejs` install.
  const shell = process.platform === 'win32';
  const npx = resolveBin('npx');
  const child = spawnFn(shell ? `"${npx}"` : npx, buildArgs(executable, env), { stdio: 'inherit', env, shell });
  child.on('exit', (code, signal) => exit(signal ? 1 : code ?? 0));
  return undefined;
}

module.exports = { buildArgs, main };

if (require.main === module) main();
