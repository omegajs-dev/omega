/**
 * The one thing every stand-in `firebase` of a suite answers alike: its version. A verb
 * that needs the Firebase CLI asks for it first, and refuses one too old for it.
 * `_`-prefixed: a helper, never a suite.
 */

// A version every verb takes
const FIREBASE_VERSION = '15.40.0';

/**
 * A stand-in's whole shell script.
 * @param {string} body - What it does on any other call
 * @returns {string} The script, to write executable as `firebase` in a folder put first on a PATH
 */
function firebaseScript(body) {
  return `#!/bin/sh\n[ "$1" = "--version" ] && { echo '${FIREBASE_VERSION}'; exit 0; }\n${body}`;
}

module.exports = { FIREBASE_VERSION, firebaseScript };
