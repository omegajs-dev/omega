/**
 * The one reader of which processes listen on a port. Only `lsof` maps a port
 * to a process. A failed read throws, never an empty answer: that would read as
 * nobody listening. Stdlib-only on purpose, as process-tree.js.
 */

const { execFileSync } = require('child_process');

// A healthy answer takes about 100 ms.
const PORT_READ_TIMEOUT_MS = 5000;

/**
 * The processes listening on a TCP port right now.
 * @param {number} port - The port to read.
 * @param {object} [options]
 * @param {object} [options.env] - The environment lsof runs in and is found on (default: process.env).
 * @returns {number[]} Their pids, none when nothing listens (lsof's exit 1 with nothing printed), and on
 *   Windows. A process of another user is not listed unless this one is root.
 * @throws {Error} When lsof could not be run, failed or ran past its limit, with node's own error as the cause.
 */
function readPortHolders(port, { env = process.env } = {}) {
  if (process.platform === 'win32') return [];

  let text;
  try {
    // `-b` keeps lsof off the calls a stalled network mount blocks, and `-w` drops its warnings about the mounts it then skips.
    text = execFileSync('lsof', ['-b', '-w','-nP', '-ti', `TCP:${port}`, '-sTCP:LISTEN'], {
      env,
      encoding: 'utf8',
      timeout: PORT_READ_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    if (error.status === 1 && `${error.stdout}${error.stderr}`.trim() === '') return [];
    throw new Error(`the process on port ${port} could not be read: ${error.message.trim()}`, { cause: error });
  }
  return text.split('\n').filter(Boolean).map(Number);
}

module.exports = { readPortHolders };
