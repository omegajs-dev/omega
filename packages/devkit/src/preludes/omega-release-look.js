/**
 * The worker thread of omega-release.js: newerRelease on the target it is handed, answered
 * as the one line that names it. Nothing newer answers nothing, and a fault ends the thread.
 */

const { parentPort, workerData } = require('node:worker_threads');
const { newerRelease, releaseLine } = require('../update.js');

newerRelease(workerData).then((release) => {
  if (release) parentPort.postMessage(releaseLine(release));
}, (error) => {
  // Offline, refused or too slow: said here, it would stand on every run of a person with no network
  if (!error.unanswered) throw error;
});
