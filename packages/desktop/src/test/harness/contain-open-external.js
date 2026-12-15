/**
 * containOpenExternal(): a test app hands no address to the developer's real
 * browser. Both harness entries call it before any case runs; it replaces
 * `shell.openExternal` with a call that settles and prints the address's origin
 * alone, since a path can carry a token. A case may still swap in a recorder.
 */

'use strict';

/**
 * Replace `shell.openExternal` in this Electron main process.
 */
function containOpenExternal() {
  const { shell } = require('electron');
  shell.openExternal = async (address) => {
    console.log(`Test run: not opened in the browser: ${new URL(address).origin}`);
  };
}

module.exports = { containOpenExternal };
