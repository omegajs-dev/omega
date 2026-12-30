/**
 * A git hook omega keeps in a brand's own repo, of any name: which file counts, whose it is, the
 * one writer of it, and what a run prints of it. A hook of the brand's own is never touched.
 * The rules: docs/manager/workspace.md.
 */
const fs = require('node:fs');
const path = require('node:path');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');

const { readOrigin } = require('@omega.js/devkit/git-remote');
const { runGit } = require('@omega.js/devkit/push-folder');
const { shownFile } = require('@omega.js/devkit/typed-path');
const { dryRunPlan } = require('./run-gates.js');

// A hook's second line, word for word: how omega knows its own from a brand's that calls omega too
const HOOK_MARK = '# Written by omega, which rewrites and removes this file: change nothing here.';

const WORDS = { created: ['create', 'Created'], healed: ['heal', 'Healed'], removed: ['remove', 'Removed'] };

/** Is this hook file omega's own? */
const isOurs = (file) => (jetpack.read(file) || '').split('\n')[1] === HOOK_MARK;

/** Is anything at this path? A link to a missing file is, and a write would go through it. */
const isTaken = (file) => jetpack.inspect(file) !== undefined;

/** Can git start this file? */
function canRun(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The two files of a hook that count, each as git resolves it. workkit points `core.hooksPath` at its own
 * folder, whose hooks end on the repo's: the folder it saved as the brand's own, else the repo's.
 * @param {string} brandRoot - The brand root.
 * @param {string} name - The hook's name, as git knows it.
 * @param {object} options - `env`, the environment git runs in.
 * @returns {{ own: string, runs: string }|null} `own`, the one in the repo's hooks folder, and `runs`, the one
 *   git starts in this brand. Null for a brand inside another repo, whose hooks are not the brand's, and for
 *   a repo git cannot read, which starts none.
 */
function hookFiles(brandRoot, name, { env }) {
  if (readOrigin({ dir: brandRoot, env }).reason === 'no-git') return null;

  const git = (...args) => runGit(args, { cwd: brandRoot, env });
  const started = (...config) => path.join(git(...config, 'rev-parse', '--path-format=absolute', '--git-path', 'hooks'), name);

  try {
    const own = path.join(git('rev-parse', '--path-format=absolute', '--git-common-dir'), 'hooks', name);
    const runs = started();
    if (!/[\\/](workflow|workkit)[\\/]githooks$/.test(path.dirname(runs))) return { own, runs };

    const saved = git('config', '--local', '--default', '', '--get', 'workkit.hooksPath');
    return { own, runs: saved ? started('-c', `core.hooksPath=${saved}`) : own };
  } catch {
    return null;
  }
}

/**
 * Write omega's hook, or take it away. A hook of the brand's own is never touched.
 * @param {{ own: string, runs: string }|null} files - What hookFiles answered.
 * @param {string} text - The hook, HOOK_MARK its second line.
 * @param {object} options
 * @param {boolean} options.wanted - Whether the brand is to have it.
 * @param {boolean} options.dryRun - The same answer, nothing written.
 * @returns {'created'|'healed'|'present'|'removed'|'absent'|'foreign'}
 */
function ensureHook(files, text, { wanted, dryRun }) {
  if (files === null) return 'absent';

  const { own, runs } = files;
  const ours = isOurs(own);
  if (!wanted) {
    if (ours && !dryRun) jetpack.remove(own);
    return ours ? 'removed' : 'absent';
  }

  if (runs !== own || (!ours && isTaken(own))) return 'foreign';
  if (ours && jetpack.read(own) === text && canRun(own)) return 'present';

  if (!dryRun) {
    jetpack.write(own, text);
    fs.chmodSync(own, 0o755);
  }
  return ours ? 'healed' : 'created';
}

/**
 * Why a brand has no hook of omega's: the start of the line that says what to do instead.
 * @param {{ own: string, runs: string }} files - What hookFiles answered, for a hook ensureHook called `foreign`.
 * @param {string} name - The hook's name.
 * @param {object} options - `env`, as shownFile takes it, beside:
 * @param {string} options.verb - The verb of omega's the line asks for.
 * @returns {string|null} One sentence. Null where the brand's hook names that verb already, so nothing is left to do.
 */
function whyForeign({ runs }, name, { verb, env }) {
  if (jetpack.read(runs)?.includes(`omega ${verb}`)) return null;

  // A folder of the brand's own can hold no hook of that name yet
  const why = isTaken(runs)
    ? `This brand has a ${name} hook of its own (${shownFile(runs, { env })})`
    : `This brand keeps its git hooks in ${shownFile(path.dirname(runs), { env })}`;
  return `${why}, so omega adds none.`;
}

/**
 * The line a run prints for a thing it wrote, or took away.
 * @param {string} state - What its writer answered.
 * @param {string} what - The thing, in words.
 * @param {object} options - `dryRun`: what the run would do.
 * @returns {string|null} Null for a state that changed nothing.
 */
function changeLine(state, what, { dryRun }) {
  return WORDS[state] ? `${WORDS[state][dryRun ? 0 : 1]} ${what}` : null;
}

/**
 * Print what a step of the walk did for a hook.
 * @param {{ changes: string[], left: string[] }} lines - What it did, or would do, and what is left to a person.
 * @param {object} options
 * @param {boolean} options.dryRun - Whether the changes are a plan.
 * @param {string} options.fine - What to say where there is neither.
 */
function printHookStep({ changes, left }, { dryRun, fine }) {
  for (const line of changes) {
    if (dryRun) dryRunPlan(line);
    else console.log(`      ${chalk.green('✓')} ${line}`);
  }
  for (const line of left) {
    console.log(`      ${chalk.yellow('⚠')} ${line}`);
  }
  if (changes.length + left.length === 0) {
    console.log(`      ${chalk.green('✓')} ${fine}`);
  }
}

module.exports = { HOOK_MARK, isOurs, hookFiles, ensureHook, whyForeign, changeLine, printHookStep };
