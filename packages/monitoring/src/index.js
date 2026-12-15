/**
 * The @omega.js/monitoring entry: the Electron context-aware delegator. Desktop requires
 * this file from whichever process it is in, and every call forwards to the renderer
 * module or, for anything else (no `process.type` included, as in tests), the main one.
 *
 * The preload module is a different lifecycle, so it is never auto-detected: reach it at
 * `@omega.js/monitoring/preload`. A server process takes `/node`, and a web bundle takes
 * `/browser` and must never `require` this file: it would pull the Electron SDK into a
 * page bundle.
 */

function detectContext() {
  if (typeof process !== 'undefined' && process.type === 'renderer') return 'renderer';
  return 'main';
}

const impl = detectContext() === 'renderer'
  ? require('./renderer.js')
  : require('./main.js');

module.exports = impl;
