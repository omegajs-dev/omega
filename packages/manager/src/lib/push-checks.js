/**
 * push-checks: what the checks of a linked brand need to run on GitHub, and the one writer of it.
 * A pre-push hook sends the packed omega of each push (`omega snapshot`), and one line of
 * `.workkit/settings.json` lays it over the runner's checkout ahead of the install. Both go
 * once the brand is back on registry versions or turns workkit off.
 * The contract: docs/shared/deploys.md § The push checks of a linked brand.
 */
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');

const { isPlainObject } = require('@omega.js/config/merge');
const { CHECKS_REF, checksMessage, findLocalSpecs } = require('@omega.js/devkit/deploy');
const { writeJson } = require('@omega.js/devkit/write-json');
const { HOOK_MARK, isOurs, hookFiles, ensureHook, whyForeign, changeLine } = require('./git-hook.js');
const { readSettings } = require('./settings-file.js');

const SETTINGS_FILE = '.workkit/settings.json';
const HOOK_NAME = 'pre-push';

// Git hands the address it pushes to as the second argument, and each ref on a line: `<local ref>
// <local sha> <remote ref> <remote sha>`. The commit checked out going to a branch is what a check
// runs on, and a snapshot's own push is never that.
const HOOK = `#!/bin/sh
${HOOK_MARK}
# It sends the packed omega of a push to the branch ${CHECKS_REF}, where the brand's checks take it from.
# The push goes on whatever comes of that.

head=$(git rev-parse --verify --quiet HEAD)
going=
while read -r from commit to there; do
  case "$commit $to" in "$head refs/heads/"*) going=1 ;; esac
done
[ -n "$going" ] || exit 0
# The brand's own repo alone runs its checks: not a backup, a fork or a folder
git remote get-url --push --all origin 2>/dev/null | grep -Fxq -e "$2" || exit 0

# A Ctrl+C ends the push too, once omega has put the brand's files back
trap 'exit 130' INT TERM HUP
# Set by git for this repo alone, and omega runs git in its own checkout as well
unset $(git rev-parse --local-env-vars)

omega=node_modules/.bin/omega
{ [ -x "$omega" ] && "$omega" snapshot </dev/null >&2; } || echo 'omega: the push goes on without a packed omega.' >&2
`;

// What a runner starts ahead of the install, as one bash line. A merge has no snapshot when GitHub
// made it, so the commit it merges in counts too: read off the commit itself, since a checkout of
// one commit has no parents to ask git for. Unpacked and not checked out, so git's index stays
// the commit's.
const CHECKS_COMMAND = [
  'set -o pipefail',
  'head=$(git rev-parse HEAD)',
  'merged=$(git cat-file commit HEAD | sed -n \'1,/^$/s/^parent //p\' | sed -n 2p)',
  `git fetch --quiet --no-tags origin ${CHECKS_REF} && for sha in $head $merged; do snap=$(git log -1 --format=%H --fixed-strings --grep="${checksMessage('$sha')}" FETCH_HEAD) && [ -n "$snap" ] && { git archive "$snap" | tar -xf -; exit; }; done`,
  `echo "No packed omega for commit \${merged:-$head} on the branch ${CHECKS_REF}. In the brand, check that commit out and run: npx omega snapshot. Then run this check again." >&2`,
  'exit 1',
].join('; ');
// What that line does, whatever its text: on the branch it finds a commit's snapshot by its message, and unpacks it
const ENTRY_PARTS = [CHECKS_REF, checksMessage(''), 'git archive'];

const HOOK_IS = `the pre-push hook that sends the packed omega of each push to ${CHECKS_REF}`;
const ENTRY_IS = `the ${SETTINGS_FILE} line that installs it on GitHub (commit that file)`;

/**
 * The brand's workkit settings: an empty object with no file, and null for a text that is no
 * settings object, which is never ours to overwrite.
 * @param {string} file - Its absolute path.
 * @returns {object|null}
 */
function readWorkkitSettings(file) {
  const { settings } = readSettings(file);
  const hooks = settings?.hooks ?? {};
  return isPlainObject(settings) && isPlainObject(hooks) && Array.isArray(hooks.beforeInstall ?? []) ? settings : null;
}

/** Is this entry the runner's line, in any text omega gave it? A line of the brand's own may name the branch too. */
const isEntry = (entry) => typeof entry?.command === 'string' && ENTRY_PARTS.every((part) => entry.command.includes(part));

/**
 * Write the runner's line, or take it away, every other entry and key kept. A list or `hooks` left
 * empty goes with it.
 * @returns {'created'|'healed'|'present'|'removed'|'absent'}
 */
function ensureEntry(file, settings, { wanted, dryRun }) {
  const { beforeInstall = [], ...hooks } = settings.hooks ?? {};

  const at = beforeInstall.findIndex(isEntry);
  if (!wanted && at === -1) return 'absent';

  const others = beforeInstall.filter((entry) => !isEntry(entry));
  const entries = wanted ? others.toSpliced(at === -1 ? others.length : at, 0, { command: CHECKS_COMMAND }) : others;
  if (isDeepStrictEqual(entries, beforeInstall)) return 'present';

  if (!dryRun) {
    const next = { ...settings, hooks: { ...settings.hooks, beforeInstall: entries } };
    if (entries.length === 0) next.hooks = hooks;
    if (Object.keys(next.hooks).length === 0) delete next.hooks;
    writeJson(file, next);
  }
  if (!wanted) return 'removed';
  return at === -1 ? 'created' : 'healed';
}

/**
 * Keep both right: written in a brand that is linked, has a repo of its own and says
 * `"enabled": true` in its workkit settings, and gone from every other.
 * @param {string} brandRoot - The brand root.
 * @param {object} [options]
 * @param {boolean} [options.dryRun] - The same answer, nothing written.
 * @param {object} [options.env] - The environment git runs in (default: process.env).
 * @returns {{ hook: string, entry: string }} Each `created`, `healed`, `present`, `removed` or `absent`. `hook` is
 *   `foreign` where the brand has its own, and `entry` `invalid` for settings that do not read: nothing changes then.
 */
function ensurePushChecks(brandRoot, { dryRun = false, env = process.env } = {}) {
  const file = path.join(brandRoot, SETTINGS_FILE);
  const settings = readWorkkitSettings(file);
  // None for a brand inside another repo, which has no pushes of its own
  const hook = hookFiles(brandRoot, HOOK_NAME, { env });
  if (settings === null) return { hook: hook && isOurs(hook.own) ? 'present' : 'absent', entry: 'invalid' };

  const wanted = settings.enabled === true && hook !== null && findLocalSpecs({ dir: brandRoot }).length > 0;
  return {
    hook: ensureHook(hook, HOOK, { wanted, dryRun }),
    entry: ensureEntry(file, settings, { wanted, dryRun }),
  };
}

/**
 * What a run prints for an answer of ensurePushChecks.
 * @param {string} brandRoot - The brand root.
 * @param {{ hook: string, entry: string }} result - The answer.
 * @param {object} [options] - `dryRun` and `env`, as ensurePushChecks took them.
 * @returns {{ changes: string[], left: string[] }} What it did, or would do, and what is left to a person.
 */
function pushChecksLines(brandRoot, { hook, entry }, { dryRun = false, env = process.env } = {}) {
  const changes = [changeLine(hook, HOOK_IS, { dryRun }), changeLine(entry, ENTRY_IS, { dryRun })].filter(Boolean);

  const left = [];
  if (hook === 'foreign') {
    const why = whyForeign(hookFiles(brandRoot, HOOK_NAME, { env }), HOOK_NAME, { verb: 'snapshot', env });
    if (why) left.push(`${why} Run npx omega snapshot for each push, or its checks are red.`);
  }
  if (entry === 'invalid') {
    left.push(`${SETTINGS_FILE} does not read as workkit's settings (valid JSON, hooks.beforeInstall a list): fix it so omega can keep the push checks there`);
  }

  return { changes, left };
}

module.exports = { ensurePushChecks, pushChecksLines, SETTINGS_FILE };
