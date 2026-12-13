/**
 * Capturing a child and everything it started, so the router can force the
 * whole tree after its grace. The pid the router holds is often only the ROOT
 * of a tree (`npx` starts npm, which starts the real server, which starts a
 * browser), and signalling that one pid REPARENTS the rest to init, out of
 * reach of anything the router knows. So the tree is read whole, with each
 * process's command line, while it is still a tree, and a captured pid is
 * forced later only while its live row still shows the same command: a number
 * the OS has handed to another program is never signalled.
 */

const { readProcessTable, descendantsOf } = require('@omega.js/devkit/process-tree');

/**
 * One process and every descendant, with their command lines, deepest first
 * and the root last. One level is never enough: the MIDDLE of a tree exits with
 * the root above it, and the browser it started is out of every later walk.
 *
 * @param {number} pid - Root pid
 * @param {Array<{pid: number, ppid: number, command: string}>} [rows] - A readProcessTable snapshot, read now unless given
 * @returns {Array<{pid: number, command: string}>} The tree, empty when the snapshot does not hold it
 */
const captureTree = (pid, rows = readProcessTable()) => {
  const commands = new Map(rows.map((row) => [row.pid, row.command]));
  return [...descendantsOf(rows, pid).reverse(), pid]
    .filter((member) => commands.has(member))
    .map((member) => ({ pid: member, command: commands.get(member) }));
};

/**
 * Is a captured process still the same process in a live table?
 *
 * @param {{pid: number, command: string}} captured - One row from captureTree
 * @param {Array<{pid: number, command: string}>} rows - A live readProcessTable snapshot
 * @returns {boolean} True only when that pid is listed with the same command line
 */
const sameProcess = (captured, rows) => rows.some((row) => row.pid === captured.pid && row.command === captured.command);

module.exports = { captureTree, sameProcess };
