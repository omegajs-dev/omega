/**
 * What a suite puts in the place of the real thing for a verb that boots a stack: the
 * `firebase` it finds, with the `java` it asks for beside it, and its own CLI with the
 * steps changed that reach past the target.
 * `_`-prefixed: a helper, never a suite.
 */
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { mkTmp } = require('@omega.js/backend/test');

// A version every verb takes
const FIREBASE_VERSION = '15.40.0';

// The path of a file of the package's dist/, as a string inside a script
const distFile = (name) => JSON.stringify(require.resolve(`../../dist/${name}`));

/**
 * A stand-in's whole shell script. A verb that needs the Firebase CLI asks for its version
 * first, and refuses one too old for it, so each answers that alike.
 * @param {string} body - What it does on any other call
 * @returns {string} The script, to write executable as `firebase` in a folder put first on a PATH
 */
function firebaseScript(body) {
  return `#!/bin/sh\n[ "$1" = "--version" ] && { echo '${FIREBASE_VERSION}'; exit 0; }\n${body}`;
}

/**
 * A folder of tools whose `firebase` is `script`, and whose `java` is there and does nothing.
 * @param {string} script - The `firebase`, as firebaseScript answers it
 * @returns {{bin: string, PATH: string}} The folder, and a PATH that finds it first
 */
function standInTools(script) {
  const bin = mkTmp('omega-stand-in-tools-');
  jetpack.file(path.join(bin, 'firebase'), { content: script, mode: '755' });
  jetpack.file(path.join(bin, 'java'), { content: '#!/bin/sh\nexit 0\n', mode: '755' });

  return { bin, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
}

/**
 * The backend's CLI as a file of a suite's own, with `change` run ahead of the verb.
 * @param {string} change - JavaScript, its requires by full path (`distFile`)
 * @returns {string} The file's text
 */
function changedCli(change) {
  return `${change}\nrequire(${distFile('vendor/devkit/omega-bin.js')}).exitWith(require(${distFile('cli/run.js')}).run());\n`;
}

module.exports = { FIREBASE_VERSION, distFile, firebaseScript, standInTools, changedCli };
