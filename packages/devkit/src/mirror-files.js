/**
 * Keep one folder equal to a set of files and touch only what differs, so a watcher of the folder, or
 * another run that reads it, hears of a real change alone. `readFiles` reads such a set from a folder.
 */
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');

/**
 * Everything below a folder that is no folder itself.
 * @param {string} dir - The folder; one that is not there holds nothing.
 * @param {RegExp[]} keep - As mirrorFiles takes it.
 * @param {string} [below] - The part of the path walked so far.
 * @returns {Array<{ file: string, isLink: boolean }>} Each path from `dir`, with `/` between its parts.
 */
function entriesOf(dir, keep, below = '') {
  const folder = path.join(dir, below);
  // Another run can have removed it since its name was read
  if (jetpack.exists(folder) !== 'dir') return [];

  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const file = path.posix.join(below, entry.name);
    if (keep.some((pattern) => pattern.test(file))) return [];
    return entry.isDirectory() ? entriesOf(dir, keep, file) : [{ file, isLink: entry.isSymbolicLink() }];
  });
}

/**
 * Read a folder as the set of files `mirrorFiles` takes, a link as the file it leads to.
 * @param {string} dir - The folder; one that is not there holds none.
 * @param {object} [options]
 * @param {RegExp[]} [options.keep] - What to pass over, as mirrorFiles takes it.
 * @returns {Object<string, Buffer>} Each path from `dir`, with `/` between its parts, and its bytes.
 */
function readFiles(dir, { keep = [] } = {}) {
  return Object.fromEntries(entriesOf(dir, keep).map(({ file }) => [file, fs.readFileSync(path.join(dir, file))]));
}

// Remove one file, and each folder above it that this leaves empty
function removeFile(dir, file) {
  jetpack.remove(path.join(dir, file));
  let folder = path.dirname(path.join(dir, file));
  // A folder another run already removed lists as undefined and ends the walk
  while (folder !== dir && jetpack.list(folder)?.length === 0) {
    jetpack.remove(folder);
    folder = path.dirname(folder);
  }
}

/**
 * Make a folder hold these files and no other: write the ones whose bytes differ, and remove the rest
 * with each folder that leaves empty.
 * @param {string} dir - The folder; one that is not there is made.
 * @param {Object<string, Buffer|string>} files - Each path from `dir`, with `/` between its parts, and its bytes or text.
 * @param {object} [options]
 * @param {RegExp[]} [options.keep] - What stays though `files` has it not: asked of each path from `dir`, a folder's for all in it.
 * @param {boolean} [options.dryRun] - Report the same changes, touch nothing.
 * @returns {{ written: string[], removed: string[] }} The paths.
 */
function mirrorFiles(dir, files, { keep = [], dryRun = false } = {}) {
  const root = path.resolve(dir);
  // A link is no copy: a write to it would change the file it leads to
  const removed = entriesOf(root, keep)
    .filter(({ file, isLink }) => isLink || !Object.hasOwn(files, file))
    .map(({ file }) => file);
  // Ahead of the writes: a new file can have the name of a folder that goes
  if (!dryRun) removed.forEach((file) => removeFile(root, file));

  const written = Object.keys(files).filter((file) => {
    const place = path.join(root, file);
    return jetpack.exists(place) !== 'file' || !fs.readFileSync(place).equals(Buffer.from(files[file]));
  });
  if (!dryRun) written.forEach((file) => jetpack.write(path.join(root, file), files[file]));

  return { written, removed };
}

module.exports = { mirrorFiles, readFiles };
