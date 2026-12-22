/**
 * runCommand: spawn a child in a directory, in the environment it is given,
 * streaming its output, and resolve a { success, error? } result, never reject.
 *
 * A `prefix` pipes the child's output line by line behind `[<target>] `, so
 * concurrent children read as one log. Its stdin is ignored on purpose: a
 * parallel group has no terminal to ask in, so a step that would prompt must
 * refuse instead of stalling the whole group.
 */
const { startProgram } = require('@omega.js/devkit/start-program');

/**
 * Re-emit a child stream's output line by line behind a prefix. Returns the
 * flush for whatever the child printed without a trailing newline, which is
 * every progress line a tool ends with a bare `\r` or nothing at all.
 *
 * @param {object} source - The child's piped stream.
 * @param {object} sink - The parent stream it lands on.
 * @param {string} prefix - What goes in front of every line.
 * @returns {Function} the partial-line flush, called once the child is done
 */
function prefixStream(source, sink, prefix) {
  let pending = '';

  source.setEncoding('utf8');
  source.on('data', (chunk) => {
    const lines = `${pending}${chunk}`.split('\n');
    pending = lines.pop();
    for (const line of lines) {
      sink.write(`${prefix}${line}\n`);
    }
  });

  return () => {
    if (pending) {
      sink.write(`${prefix}${pending}\n`);
      pending = '';
    }
  };
}

/**
 * Run a command in a directory, streaming output. Its environment's PATH alone picks the Node.
 * @param {string} command - Executable (no shell)
 * @param {string[]} args - Arguments
 * @param {string} cwd - Working directory
 * @param {object} [extraEnv] - Vars this run carries on top of `options.env`
 * @param {{prefix?: string, stop?: object, env?: object}} [options] - `prefix`: a label every line of the
 *   output carries, its streams piped. `stop`: the hearStop of a run this command is one step of.
 *   `env`: the environment it runs in and is found on (default: process.env).
 *   A stop that ended the command is answered as `stopped`, its exit code as `code`.
 * @returns {Promise<{ success: boolean, error?: string, code?: number, stopped?: string }>}
 */
async function runCommand(command, args, cwd, extraEnv, { prefix, stop, env = process.env } = {}) {
  const childEnv = { ...env, ...extraEnv };
  const { child, closed } = prefix
    ? startProgram(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv, ownGroup: true, stop })
    : startProgram(command, args, { cwd, stdio: 'inherit', env: childEnv, stop });

  const flush = prefix
    ? [
      prefixStream(child.stdout, process.stdout, `[${prefix}] `),
      prefixStream(child.stderr, process.stderr, `[${prefix}] `),
    ]
    : [];

  try {
    const { code, stopped } = await closed;
    if (code === 0) return { success: true, code };
    return { success: false, code, error: `exit code ${code}`, ...(stopped === null ? {} : { stopped }) };
  } catch (error) {
    return { success: false, error: error.message };
  } finally {
    for (const flushOne of flush) flushOne();
  }
}

module.exports = { runCommand };
