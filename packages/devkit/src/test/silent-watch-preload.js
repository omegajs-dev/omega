/**
 * A program started with `-r <this file>` runs from its first line on a system that
 * tells its watches nothing by itself (`silent-watch.js`). Each line written to its
 * stdin is a file, and its watches are told of that file then.
 */
const fs = require('node:fs');
const { createInterface } = require('node:readline');
const { silentSystem } = require('./silent-watch.js');

const { watch, tell } = silentSystem();
fs.watch = watch;

createInterface({ input: process.stdin }).on('line', (file) => tell(file));
// An open stdin keeps no program running: it ends when its own work does
process.stdin.unref?.();
