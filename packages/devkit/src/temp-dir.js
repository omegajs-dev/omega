/**
 * The computer's temp folder. makeTempDir(prefix) is the one way runtime code makes a
 * scratch folder: it answers an fs-jetpack handle on a fresh folder; the caller runs its
 * `remove()` in its own `finally`, or keeps the folder on purpose. Suites use the kit's
 * `mkTmp`, but for the root's plugin end-to-end file and corpus-shapes suite, which use
 * this, as its release check does. isInTemp(folder) is the one check for a folder in there.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { isInside, realPath } = require('./typed-path.js');

// Temp folders whatever Node names: a program can start with a TMPDIR of its own, as
// omega's emulators do. Windows has none beside the one TEMP names.
const FIXED_TEMP_DIRS = process.platform === 'win32' ? [] : ['/tmp', '/var/tmp', '/var/folders'];

/**
 * Make a fresh folder named `<prefix><random>` under the real (symlink-free) temp folder. The random
 * part is Node's own six characters, so a program can still open a unix socket in the folder.
 * @param {string} prefix - The folder's name prefix
 * @returns {import('fs-jetpack').FSJetpack} The handle: `.path()` is the folder, `.remove()` deletes it
 */
function makeTempDir(prefix) {
  return jetpack.cwd(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix)));
}

/**
 * Whether a folder lies in a temp folder of this computer, by its real path: a link in there
 * to a folder outside does not, and neither does a temp folder itself.
 * @param {string} folder - The folder; one that is not there is judged as spelled.
 * @returns {boolean}
 */
function isInTemp(folder) {
  const at = realPath(folder);
  // Both spellings: macOS links /tmp to /private/tmp, and a path that is not there keeps either
  const temps = [os.tmpdir(), ...FIXED_TEMP_DIRS].flatMap((dir) => [dir, realPath(dir)]);
  return !temps.includes(at) && temps.some((dir) => isInside(dir, at));
}

module.exports = { makeTempDir, isInTemp };
