/**
 * makeTempDir(prefix): the one way runtime code makes a scratch folder. It answers
 * an fs-jetpack handle on a fresh folder; the caller runs its `remove()` in its own
 * `finally`, or keeps the folder on purpose. Suites use the kit's `mkTmp`, but for the
 * root's plugin end-to-end file and corpus-shapes suite, which use this, as its release
 * check does.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jetpack = require('fs-jetpack');

/**
 * Make a fresh folder named `<prefix><random>` under the real (symlink-free) temp folder. The random
 * part is Node's own six characters, so a program can still open a unix socket in the folder.
 * @param {string} prefix - The folder's name prefix
 * @returns {import('fs-jetpack').FSJetpack} The handle: `.path()` is the folder, `.remove()` deletes it
 */
function makeTempDir(prefix) {
  return jetpack.cwd(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix)));
}

module.exports = { makeTempDir };
