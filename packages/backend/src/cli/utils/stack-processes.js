/**
 * Which processes belong to one stack: those whose environment names the temp folder that boot
 * made for itself (stack-env.js), and nobody else's. It holds for a jar whose parent has gone,
 * which no walk by parent reaches. An environment holds keys, so what is read here is matched
 * and dropped: only pids leave this file, and no error carries what was read.
 */
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { escapeRegex } = require('@omega.js/devkit/escape-regex');
const { readProcessRow, endProcesses } = require('@omega.js/devkit/process-tree');

const READ_TIMEOUT_MS = 5000;
// Every process's environment in one answer: a few MB on a busy machine.
const READ_MAX_BUFFER = 128 * 1024 * 1024;

/** The pids whose line of `ps -E` holds the folder's variable, past the command the line opens with: a shell told to look for it is no process of the stack. */
function fromPs(folder, which, { env }) {
  const carries = new RegExp(` TMPDIR=${escapeRegex(folder)}(?: |$)`);
  let text;
  try {
    text = execFileSync('ps', [...which, '-E', '-ww', '-o', 'pid=,command='], { env, encoding: 'utf8', timeout: READ_TIMEOUT_MS, maxBuffer: READ_MAX_BUFFER, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (error) {
    // A pid that is gone; anything else is named by its code alone, since the error holds the output
    if (error.status === 1) return [];
    throw new Error(`the processes' environments could not be read (${error.code || error.signal || `ps exit ${error.status}`})`);
  }
  return text.split('\n').filter((line) => carries.test(line)).map((line) => parseInt(line, 10)).filter((pid) => {
    const row = readProcessRow(pid, { env });
    return row !== null && !carries.test(` ${row.command}`);
  });
}

/** The same from Linux's /proc, where only this user's own processes can be read. */
function fromProc(folder, pids) {
  return pids.filter((pid) => {
    try {
      return fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(`TMPDIR=${folder}`);
    } catch (error) {
      return false;
    }
  });
}

/**
 * The processes of the stack that has this temp folder.
 * @param {string} folder - Its path, as the stack's env names it.
 * @param {number[]|null} [among] - Only these, every process on the machine unless given.
 * @param {object} [options]
 * @param {object} [options.env] - The environment ps runs in and is found on (default: process.env).
 * @returns {number[]} Their pids; none on Windows, where no environment can be read.
 * @throws {Error} When the read failed, never with any of what was read.
 */
function stackProcesses(folder, among = null, { env = process.env } = {}) {
  if (process.platform === 'win32' || (among !== null && among.length === 0)) return [];
  if (process.platform === 'linux') {
    return fromProc(folder, among || fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name)).map(Number));
  }
  return fromPs(folder, among === null ? ['-A'] : ['-p', among.join(',')], { env });
}

/**
 * End what is left of a stack: each process asked, then forced if it is still the stack's after the grace.
 * @param {string} folder - The stack's temp folder.
 * @param {object} [options] - `env`, as stackProcesses takes it.
 * @returns {Promise<number>} How many there were.
 * @throws {Error} As stackProcesses.
 */
async function endStack(folder, options) {
  const pids = stackProcesses(folder, null, options);
  await endProcesses(pids, { mayForce: (pid) => stackProcesses(folder, [pid], options).length > 0 });
  return pids.length;
}

module.exports = { stackProcesses, endStack };
