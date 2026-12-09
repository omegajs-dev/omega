/**
 * parentPid(pid): the pid of a process's parent, from the one process-table
 * reader. A suite runs in Node's test child of a kit worker, so its runner is
 * `parentPid(process.ppid)`. Windows has no `ps`, so there it throws.
 */
const { readProcessTable } = require('../process-tree.js');

/**
 * @param {number} pid - A live process.
 * @returns {number} Its parent's pid.
 * @throws {Error} When the table holds no such process.
 */
function parentPid(pid) {
  const row = readProcessTable().find((each) => each.pid === pid);
  if (!row) {
    throw new Error(`parentPid: process ${pid} is not in the process table`);
  }
  return row.ppid;
}

module.exports = { parentPid };
