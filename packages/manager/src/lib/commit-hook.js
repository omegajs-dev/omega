/**
 * commit-hook: the pre-commit hook of a brand, and the one writer of it. It starts `omega shrink`
 * for a commit with a heavy file in it, which makes the photos light and stops one too large for
 * git. Every brand with a repo of its own has it. The contract: docs/shared/pictures.md.
 */
const { LIGHT_BYTES } = require('@omega.js/devkit/shrink-photo');
const { TOO_LARGE_EXIT } = require('./commit-files.js');
const { HOOK_MARK, hookFiles, ensureHook, whyForeign, changeLine } = require('./git-hook.js');

const HOOK_NAME = 'pre-commit';
const HOOK_IS = 'the pre-commit hook that makes the photos of a commit light, and stops one with a file too large for git';

// git names the commit's index in GIT_INDEX_FILE, a second one under `git commit <file>`. The
// bracket ahead of `100*` stays: the `sh` of a Mac stops on the line without it.
const HOOK = `#!/bin/sh
${HOOK_MARK}
# It makes the photos of a commit light, and stops a commit with a file too large for git.

# What a merge brings is in git already
[ -e "$(git rev-parse --git-path MERGE_HEAD)" ] && exit 0
# With nothing over ${LIGHT_BYTES / 1000} kB in the commit, omega is not started
heavy=$(
  git diff --cached --raw --no-abbrev -M100% --diff-filter=AMT |
    while read -r _ mode _ blob _; do case "$mode" in (100*) echo "$blob" ;; esac; done |
    git cat-file --batch-check='%(objectsize)' |
    while read -r size; do [ "$size" -gt ${LIGHT_BYTES} ] && echo yes && break; done
)
[ -n "$heavy" ] || exit 0
# Nor with nothing but texts, whose lines git counts: it shows a dash for any other file
other=$(
  git diff --cached --numstat -M100% --diff-filter=AMT |
    while read -r lines _; do [ "$lines" = - ] && echo yes && break; done
)
[ -n "$other" ] || exit 0

trap 'exit 130' INT TERM HUP
index=$GIT_INDEX_FILE
# Set by git for this repo alone, and omega runs git in its own checkout as well
unset $(git rev-parse --local-env-vars)

omega=node_modules/.bin/omega
[ -x "$omega" ] && "$omega" shrink --index="$index" </dev/null >&2
case $? in
  0) ;;
  ${TOO_LARGE_EXIT}) exit 1 ;;
  *) echo 'omega: the commit goes on, its photos and large files unchecked.' >&2 ;;
esac
exit 0
`;

/**
 * Keep the hook right in a brand with a repo of its own, linked or not, with workkit or without.
 * @param {string} brandRoot - The brand root.
 * @param {object} [options]
 * @param {boolean} [options.dryRun] - The same answer, nothing written.
 * @param {object} [options.env] - The environment git runs in (default: process.env).
 * @returns {'created'|'healed'|'present'|'foreign'|'absent'} `foreign` where the brand has its own, and
 *   `absent` where it has no repo of its own.
 */
function ensureCommitHook(brandRoot, { dryRun = false, env = process.env } = {}) {
  return ensureHook(hookFiles(brandRoot, HOOK_NAME, { env }), HOOK, { wanted: true, dryRun });
}

/**
 * What a run prints for an answer of ensureCommitHook.
 * @param {string} brandRoot - The brand root.
 * @param {string} state - The answer.
 * @param {object} [options] - `dryRun` and `env`, as ensureCommitHook took them.
 * @returns {{ changes: string[], left: string[] }} What it did, or would do, and what is left to a person.
 */
function commitHookLines(brandRoot, state, { dryRun = false, env = process.env } = {}) {
  const changes = [changeLine(state, HOOK_IS, { dryRun })].filter(Boolean);
  if (state !== 'foreign') return { changes, left: [] };

  const why = whyForeign(hookFiles(brandRoot, HOOK_NAME, { env }), HOOK_NAME, { verb: 'shrink', env });
  return { changes, left: why ? [`${why} Call npx omega shrink in it and stop the commit on exit code ${TOO_LARGE_EXIT}, or photos go into git at their full size.`] : [] };
}

module.exports = { ensureCommitHook, commitHookLines };
