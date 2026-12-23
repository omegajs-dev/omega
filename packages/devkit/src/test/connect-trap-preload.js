/**
 * Arms the connect trap as it loads: a program started with `-r <this file>`,
 * Node's flag and Electron's, runs its first line with the trap in place. The trap
 * reads the run's mode itself and stays off on an extended run.
 */
const { installForPlainRun } = require('./connect-trap.js');

installForPlainRun();
