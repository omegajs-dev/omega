/**
 * openExternal(target, { env }): hand an address or a file to the system's own opener,
 * the one way every omega command opens a browser page or a file. It answers whether
 * the opener started and never throws, so a machine with none leaves the caller to
 * print the address. Callers read it off the module, so a test replaces that one property.
 */
const { spawn } = require('node:child_process');

/**
 * The opener a platform runs for a target. Windows' rundll32 takes the target whole
 * and runs no shell, which would cut an address at its first `&`.
 * @param {string} target - The address or file path to open.
 * @param {string} platform - A `process.platform` value.
 * @returns {[string, string[]]} The program and its arguments.
 */
function openCommand(target, platform) {
  if (platform === 'darwin') {
    return ['open', [target]];
  }
  if (platform === 'win32') {
    return ['rundll32', ['url.dll,FileProtocolHandler', target]];
  }
  return ['xdg-open', [target]];
}

/**
 * Open an address or a file with the system's opener.
 * @param {string} target - The address or file path to open.
 * @param {object} [options]
 * @param {object} [options.env] - The opener's environment, its PATH included (default: process.env).
 * @returns {Promise<boolean>} True once the opener started, false when it could not.
 */
function openExternal(target, { env = process.env } = {}) {
  const [program, args] = openCommand(target, process.platform);

  return new Promise((resolve) => {
    const child = spawn(program, args, { stdio: 'ignore', detached: true, env });
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
    child.once('error', () => resolve(false));
  });
}

module.exports = { openExternal, openCommand };
