/**
 * Starting a child on a host whose shell you do not know.
 *
 * spawnShell takes a command LINE, spawnOnPath a bare NAME plus an argv; the host's
 * own resolver finds the binary, never an absolute path we worked out.
 *
 * On Unix a bare name spawns with no shell, which keeps the returned child the REAL
 * process: callers pipe its stdout and kill it by pid. On Windows both go through
 * `cmd.exe /c`, since only a shell can run npm's `.cmd` shims. Never `shell: true`:
 * with an array of args it trips Node's DEP0190 warning.
 */
const { startProgram } = require('@omega.js/devkit/start-program');

/**
 * What actually runs, for a composed command LINE. Pure — the test seam.
 *
 * @param {string} command - The command line
 * @param {string} [platform] - Host platform
 * @returns {[string, string[]]} [binary, args]
 */
function shellInvocation(command, platform = process.platform) {
  return platform === 'win32'
    ? ['cmd.exe', ['/c', command]]
    : ['sh', ['-c', command]];
}

/**
 * What actually runs, for a bare command NAME plus an argv. Pure — the test seam.
 *
 * @param {string} name - Bare command name, never a resolved path
 * @param {string[]} [args] - Its arguments, unquoted
 * @param {string} [platform] - Host platform
 * @returns {[string, string[]]} [binary, args]
 */
function pathInvocation(name, args = [], platform = process.platform) {
  return platform === 'win32'
    ? ['cmd.exe', ['/c', name, ...args]]
    : [name, args];
}

/**
 * Start a composed command LINE through the host's shell.
 *
 * @param {string} command - The command line to run
 * @param {object} [options] - As startProgram takes them
 * @returns {{child: import('child_process').ChildProcess, closed: Promise<object>}} startProgram's answer
 */
function spawnShell(command, options = {}) {
  const [bin, args] = shellInvocation(command);

  return startProgram(bin, args, options);
}

/**
 * Start a command by BARE NAME, letting the host resolve it off PATH.
 *
 * `commandOnPath()` answers whether a tool is installed, never what to run: on
 * Windows `where` prints the extensionless shell shim first, and neither that
 * shim nor the `.cmd` beside it is executable by CreateProcess.
 *
 * @param {string} name - Bare command name, e.g. 'nodemon'
 * @param {string[]} [args] - Its arguments
 * @param {object} [options] - As startProgram takes them
 * @returns {{child: import('child_process').ChildProcess, closed: Promise<object>}} startProgram's answer
 */
function spawnOnPath(name, args = [], options = {}) {
  const [bin, spawnArgs] = pathInvocation(name, args);

  return startProgram(bin, spawnArgs, options);
}

module.exports = { spawnShell, spawnOnPath, shellInvocation, pathInvocation };
