/**
 * The files of a commit, as git's index holds them: which ones, the photos among them made light,
 * and those too large for git. `omega shrink` asks all three. A commit can have an index of its
 * own, so each call says which: `commit` is `{ brandRoot, index, env }`, the brand root, the index's
 * absolute path (null for the repo's own) and the environment git runs in.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const jetpack = require('fs-jetpack');

const { COMPANY_DIR } = require('@omega.js/config');
const { inSizedFolder } = require('@omega.js/devkit/post-picture');
const { runGit } = require('@omega.js/devkit/push-folder');
const { LIGHT_BYTES, shrinkPhoto } = require('@omega.js/devkit/shrink-photo');

// How `omega shrink` ends for a file too large, which the hook tells from an omega that failed
const TOO_LARGE_EXIT = 2;
const MB_BYTES = 1_000_000;

// A picture under a target's `src/` is at the same path on its website
const PHOTO = /^targets\/[^/]+\/src(\/.+\.(?:jpe?g|webp))$/i;
// Where omega asks a brand, and a company, to keep the Photoshop templates
const TEMPLATE_DIRS = ['assets/templates/', `${COMPANY_DIR}/assets/templates/`];

/** How every git of a commit is started: on its index, with no limit on what it prints. */
function gitOptions({ brandRoot, index, env }) {
  return {
    cwd: brandRoot,
    env: index ? { ...env, GIT_INDEX_FILE: index } : env,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: Infinity,
  };
}

/** Where git keeps a file of this name: in the repo's git folder, where no `git add` sees it. */
const inGitFolder = (name, commit) => runGit(['rev-parse', '--path-format=absolute', '--git-path', name], gitOptions(commit));

/**
 * Hand `use` a file of this run's own that holds `contents`, and remove what is left of it. Git reads from one
 * whatever omega has for it: Node's `input` is a socket, and now and then the rest of it never comes.
 */
function withScratch(contents, commit, use) {
  const scratch = inGitFolder(`omega-shrink-${process.pid}`, commit);
  try {
    fs.writeFileSync(scratch, contents);
    return use(scratch);
  } finally {
    fs.rmSync(scratch, { force: true });
  }
}

/** Run a git that reads a list. */
function gitOnList(args, list, commit) {
  return withScratch(list, commit, (scratch) => {
    const input = fs.openSync(scratch);
    try {
      return runGit(args, { ...gitOptions(commit), stdio: [input, 'pipe', 'pipe'] });
    } finally {
      fs.closeSync(input);
    }
  });
}

/**
 * The files a commit adds or changes. One that only moved is none of them, and a merge has none:
 * what it brings is in git already.
 * @param {object} commit
 * @returns {Array<{ path: string, mode: string, blob: string, size: number, isText: boolean }>} `path` from the brand
 *   root, `blob` the id of what git holds, `size` in bytes.
 */
function stagedFiles(commit) {
  if (jetpack.exists(inGitFolder('MERGE_HEAD', commit))) return [];

  const changes = (...form) => runGit(['diff', '--cached', ...form, '-z', '-M100%', '--diff-filter=AMT'], gitOptions(commit)).split('\0').filter(Boolean);
  // `:<mode> <mode> <blob> <blob> <A|M|T>`, then the path. A link and a repo inside this one have other modes
  const files = [];
  const rows = changes('--raw', '--no-abbrev');
  for (let at = 0; at < rows.length; at += 2) {
    const [, mode, , blob] = rows[at].split(' ');
    if (mode.startsWith('100')) files.push({ path: rows[at + 1], mode, blob });
  }
  if (files.length === 0) return [];

  const sizes = gitOnList(['cat-file', '--batch-check=%(objectsize)'], files.map(({ blob }) => `${blob}\n`).join(''), commit).split('\n');
  // Git counts the lines of a text, and shows two dashes for any other file
  const noText = new Set(changes('--numstat').filter((row) => row.startsWith('-\t-\t')).map((row) => row.slice(4)));
  return files.map((file, at) => ({ ...file, size: Number(sizes[at]), isText: !noText.has(file.path) }));
}

/** Is this file a photo a commit makes light? */
function isHeavyPhoto({ path: file, size }) {
  const [, address] = PHOTO.exec(file) ?? [];
  return address !== undefined && inSizedFolder(address) && size > LIGHT_BYTES;
}

/**
 * Every index a photo has to go into. Under `git commit <file>` git makes a second one and keeps the
 * repo's in `index.lock` beside it, which takes over once the commit is made.
 */
function indexesOf(index) {
  const isSecond = index !== null && /^next-index-\d+\.lock$/.test(path.basename(index));
  return isSecond ? [index, path.join(path.dirname(index), 'index.lock')] : [index];
}

/**
 * Put the scratch file in the place of a photo, its mode kept. A rename, so one that fails changes nothing,
 * and another name of the same photo elsewhere keeps its bytes.
 */
function takePlace(scratch, photo, mode) {
  // Set on its own: the umask of this process takes bits off the mode a file is made with
  fs.chmodSync(scratch, mode & 0o777);
  try {
    fs.renameSync(scratch, photo);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    // The git folder is on another disk, which no rename leaves
    fs.copyFileSync(scratch, photo);
  }
}

/**
 * Put the light photo in the place of the first one in the folder, unless the file there changed
 * after `git add`. A link somebody put there is such a change: it stays, and so does what it leads to.
 * Git holds the light one before that: an object that no index names yet, which harms nobody.
 * @returns {{ blob: string }|{ unwritten: Error }} Its id in git, or why the folder still has the first one.
 */
function putInFolder(file, { first, light, commit }) {
  const inFolder = path.join(commit.brandRoot, file.path);

  return withScratch(light, commit, (scratch) => {
    const blob = runGit(['hash-object', '-w', '--no-filters', '--', scratch], gitOptions(commit));
    try {
      const { type, mode } = jetpack.inspect(inFolder, { mode: true }) ?? {};
      if (type === 'file' && jetpack.read(inFolder, 'buffer').equals(first)) takePlace(scratch, inFolder, mode);
      return { blob };
    } catch (unwritten) {
      return { unwritten };
    }
  });
}

/** Put the light photo in git's index. */
function putInIndex(file, { blob, commit }) {
  for (const index of indexesOf(commit.index)) {
    gitOnList(['update-index', '-z', '--index-info'], `${file.mode} ${blob}\t${file.path}\0`, { ...commit, index });
  }
}

/**
 * Make the photos of a commit light, one after the other. The folder comes ahead of the index: a photo that
 * cannot be written there stays the first one in the commit too.
 * @param {Array<object>} files - What stagedFiles answered.
 * @param {object} options
 * @param {object} options.commit
 * @param {boolean} [options.dryRun] - The same answer, nothing written.
 * @param {function({ file: object, light?: object, unread?: Error, unwritten?: Error }): void} options.onPhoto - Told of each
 *   photo made light, the file as it was and as it is, and of each one that cannot be read or written, with the error.
 * @returns {Promise<Array<object>>} The files, each photo as it is now: a light one, or `unwritten` with the error.
 * @throws {Error} When git cannot write.
 */
async function shrinkStaged(files, { commit, dryRun = false, onPhoto }) {
  const heavy = files.filter(isHeavyPhoto);
  // Ahead of the loop, which takes an error for the photo's: one that does not load is omega's own
  if (heavy.length > 0) require('sharp');

  const asTheyAre = new Map();
  for (const file of heavy) {
    const first = execFileSync('git', ['cat-file', 'blob', file.blob], gitOptions(commit));
    const { bytes, isShrunk, unread } = await shrinkPhoto(first).catch((error) => ({ unread: error }));
    if (unread) onPhoto({ file, unread });
    if (!isShrunk) continue;

    const { blob, unwritten } = dryRun ? file : putInFolder(file, { first, light: bytes, commit });
    if (unwritten) {
      asTheyAre.set(file, { ...file, unwritten });
      onPhoto({ file, unwritten });
      continue;
    }

    if (!dryRun) putInIndex(file, { blob, commit });
    const light = { ...file, size: bytes.length, blob };
    asTheyAre.set(file, light);
    onPhoto({ file, light });
  }
  return files.map((file) => asTheyAre.get(file) ?? file);
}

/** Is this one of the Photoshop templates omega asks for? */
const isTemplate = ({ path: file }) => file.toLowerCase().endsWith('.psd') && TEMPLATE_DIRS.some((dir) => file.startsWith(dir));

/**
 * The files too large for git. A text never is: git stores only what changed in it.
 * @param {Array<object>} files - What stagedFiles or shrinkStaged answered.
 * @param {object} options
 * @param {number} options.maxFileMb - The brand's `git.maxFileMb`.
 * @returns {Array<object>}
 */
function tooLarge(files, { maxFileMb }) {
  return files.filter((file) => file.size > maxFileMb * MB_BYTES && !file.isText && !isTemplate(file));
}

module.exports = { TOO_LARGE_EXIT, MB_BYTES, stagedFiles, shrinkStaged, tooLarge };
