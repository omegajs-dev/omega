/**
 * `omega shrink` at a brand root: make the photos of the next commit light, then refuse one with a
 * file too large for git. The pre-commit hook starts it, and a person does after `git add` where
 * there is no hook. `--index=<file>` is the index to read, else GIT_INDEX_FILE, else the repo's own.
 * `--dry-run` prints the same lines and changes nothing. It ends with 0, with TOO_LARGE_EXIT for a
 * file too large, and with 1 when it could not run. The contract: docs/shared/pictures.md.
 */
const path = require('node:path');
const chalk = require('chalk').default;

const { loadConfig } = require('@omega.js/config');
const attachLogFile = require('@omega.js/devkit/attach-log-file');
const { dryRunLine } = require('@omega.js/devkit/dry-run');
const { MEDIA_ENDINGS } = require('@omega.js/devkit/gitattributes');
const { runGit } = require('@omega.js/devkit/push-folder');
const { realPath, resolveTyped } = require('@omega.js/devkit/typed-path');
const { resolveBrandRoot } = require('../lib/brand.js');
const { TOO_LARGE_EXIT, MB_BYTES, stagedFiles, shrinkStaged, tooLarge } = require('../lib/commit-files.js');

const UPLOAD = 'Upload it in the Firebase console, and link its download address.';

/** A weight as a person reads it, in kB under 1 MB. */
const weightOf = (bytes) => (bytes < MB_BYTES ? `${Math.round(bytes / 1000)} kB` : `${Number((bytes / MB_BYTES).toFixed(1))} MB`);

/** A file's name as a shell takes it, quoted only when it has to be. */
const shellName = (name) => (/^[\w.@%+=,-]+$/.test(name) ? name : `'${name.replaceAll("'", "'\\''")}'`);

/**
 * What to do with a file too large for git.
 * @param {{ path: string, unwritten?: Error }} file - As shrinkStaged answered it.
 * @returns {string}
 */
function adviceFor({ path: file, unwritten }) {
  if (unwritten) return 'unlock it, and commit again.';

  const { base, name, ext } = path.posix.parse(file);
  const ending = ext.toLowerCase();

  if (MEDIA_ENDINGS.includes(ending)) return `sound and video go into the brand's storage. ${UPLOAD}`;
  if (ending === '.png') return 'save a photo as .jpg, about a tenth as heavy.';
  if (ending === '.gif') {
    // A video's sides are even numbers, so one pixel may go
    return `make it a video, about a tenth as heavy, and show it with omega_video: ffmpeg -i ${shellName(base)} -pix_fmt yuv420p -vf "crop=trunc(iw/2)*2:trunc(ih/2)*2" ${shellName(`${name}.mp4`)}`;
  }
  return `a file this large goes into the brand's storage. ${UPLOAD}`;
}

/**
 * The limit of this brand.
 * @returns {number} In MB.
 * @throws {Error} For a `git` section the schema refuses: a limit nobody can read stops nothing.
 */
function maxFileMbOf(brandRoot, { env }) {
  // One value is read, so the machine's brand list stays as it is: a commit in a second clone would warn of it each time
  const { config, errors } = loadConfig(brandRoot, null, { record: false, env });
  const fault = errors.find((error) => /^config\.git\b/.test(error));
  if (fault) throw new Error(fault);
  return config.git.maxFileMb;
}

/**
 * Print one photo: what it weighed, what it weighs, and the command that brings the first one back.
 * One that stays as it is has the reason.
 */
function sayPhoto({ file, light, unread, unwritten }, { brandRoot, dryRun, env }) {
  if (unread) {
    const [reason] = unread.message.split('\n');
    console.log(`${file.path}: no photo could be read in it (${reason}), so it stays as it is.`);
    return;
  }
  if (unwritten) {
    // Node names the call and both paths behind the reason
    const [reason] = unwritten.message.split(', ');
    console.log(`${file.path}: it could not be written (${reason}), so it stays as it is. Unlock it, and commit again.`);
    return;
  }

  const became = `${file.path}: ${weightOf(file.size)}, now ${weightOf(light.size)}`;
  if (dryRun) {
    console.log(dryRunLine(`shrink ${became}`));
    return;
  }
  const first = runGit(['rev-parse', '--short', file.blob], { cwd: brandRoot, env });
  console.log(`${became}. The first one, kept two weeks: git cat-file blob ${first} > ${shellName(path.posix.basename(file.path))}`);
}

/** Print why nothing is committed: each file with its weight, and what to do instead. */
function sayTooLarge(files, { maxFileMb }) {
  console.error('');
  console.error(chalk.red(`✗ Nothing was committed: git is no place for a file this large. The limit is ${maxFileMb} MB.`));
  for (const file of files) {
    console.error(`  ${file.path} (${weightOf(file.size)}): ${adviceFor(file)}`);
  }

  // A photo that could not be written is light once it is unlocked, so no higher limit is for it
  const others = files.filter(({ unwritten }) => !unwritten);
  if (others.length === 0) return;
  const enough = Math.ceil(Math.max(...others.map(({ size }) => size)) / MB_BYTES);
  console.error(`  A brand that needs larger files sets git: { maxFileMb: ${enough} } in config/omega.json5.`);
}

/**
 * Shrink and weigh one commit.
 * @returns {Promise<number>} The exit code.
 */
async function shrinkCommit({ brandRoot, index, dryRun, env }) {
  if (realPath(runGit(['rev-parse', '--show-toplevel'], { cwd: brandRoot, env, stdio: 'pipe' })) !== realPath(brandRoot)) {
    console.log('This brand sits inside another repo, whose commits are not its own: nothing to shrink.');
    return 0;
  }

  const maxFileMb = maxFileMbOf(brandRoot, { env });
  const commit = { brandRoot, index, env };
  const files = await shrinkStaged(stagedFiles(commit), {
    commit,
    dryRun,
    onPhoto: (photo) => sayPhoto(photo, { brandRoot, dryRun, env }),
  });

  const large = tooLarge(files, { maxFileMb });
  if (large.length === 0) return 0;

  sayTooLarge(large, { maxFileMb });
  return TOO_LARGE_EXIT;
}

module.exports = async ({ index, dryRun = false, env = process.env } = {}) => {
  const brandRoot = resolveBrandRoot(process.cwd());
  if (!brandRoot) {
    console.error(chalk.red('✗ Not inside a brand monorepo (no config/omega.json5 up the tree): run `omega shrink` at the brand root.'));
    return 1;
  }

  // The app a person commits with may show nothing of what the hook prints
  attachLogFile(path.join(brandRoot, 'logs', 'shrink.log'), { env });

  // Git spells the index of a commit from the root of the repo, where this verb runs
  const named = index || env.GIT_INDEX_FILE;
  try {
    return await shrinkCommit({ brandRoot, index: named ? resolveTyped(named) : null, dryRun, env });
  } catch (error) {
    console.error(chalk.red(`✗ ${error.message}`));
    return 1;
  }
};
