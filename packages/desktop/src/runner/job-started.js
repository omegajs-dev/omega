// The self-hosted signer's job-started hook: the box refuses any job that is not a
// trusted dispatch from a listed repo by a listed actor (docs/desktop/runner.md § The
// job guard). A nonzero exit fails the job and NOTHING of it runs, no signtool call
// included. GitHub's docs name `.sh` and `.ps1`; the runner ALSO runs a `.js`, with its
// OWN bundled node.
//
// Node BUILTINS only, on purpose: this file is copied into the runner home, where there
// is no `node_modules` to resolve `fs-jetpack` from.
const fs   = require('fs');
const path = require('path');

// ONE trusted event (#923): every publish path (`omega deploy`, a CMS button, a
// plain HTTP call) dispatches `workflow_dispatch` at the deploy ref, and its
// actor is the deploy token's user, the same account the box owner signs in as.
const DISPATCH_EVENTS = ['workflow_dispatch'];

const REPOS_FILE  = 'allowed-repos.txt';
const ACTORS_FILE = 'allowed-actors.txt';

// One entry per line, `#` comments and blank lines dropped. An unreadable file
// reads as NO entries, which refuses every job: a guard that cannot read its
// allow list allows nothing.
function readList(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return [];
  }
  return raw.split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean);
}

// `owner/name`, or `owner/*` for every repo of one owner, which is the scope a
// runner registration already has, and the line `omega runner install` writes.
// Narrowing it to individual repos is an edit of the file, by hand.
function repoMatches(repository, entry) {
  const listed = entry.toLowerCase();
  const seen   = String(repository || '').toLowerCase();
  if (listed.endsWith('/*')) return seen.startsWith(listed.slice(0, -1));
  return seen === listed;
}

// The verdict, as data: `{ allowed, line }`, one line whatever the answer, so
// the caller below is only an exit code and a `console.log`.
function checkJob(env, lists) {
  const { repos = [], actors = [], reposFile = REPOS_FILE, actorsFile = ACTORS_FILE } = lists || {};
  const event      = env.GITHUB_EVENT_NAME || '';
  const repository = env.GITHUB_REPOSITORY || '';
  const actor      = env.GITHUB_ACTOR || '';

  if (!DISPATCH_EVENTS.includes(event)) {
    return { allowed: false, line: `Refusing this job: GITHUB_EVENT_NAME is "${event}", and this runner serves ${DISPATCH_EVENTS.join(' and ')} only.` };
  }
  if (repos.length === 0) {
    return { allowed: false, line: `Refusing this job: ${reposFile} lists no repository, so this runner allows none. Run \`npx omega runner start\` on the box, or add one \`owner/name\` per line.` };
  }
  if (!repos.some((entry) => repoMatches(repository, entry))) {
    return { allowed: false, line: `Refusing this job: GITHUB_REPOSITORY is "${repository}", which is not listed in ${reposFile}.` };
  }
  if (actors.length === 0) {
    return { allowed: false, line: `Refusing this job: ${actorsFile} lists no actor, so this runner allows none. Run \`npx omega runner install\` on the box, or add one login per line.` };
  }
  if (!actors.some((entry) => entry.toLowerCase() === actor.toLowerCase())) {
    return { allowed: false, line: `Refusing this job: GITHUB_ACTOR is "${actor}", which is not listed in ${actorsFile}.` };
  }

  return { allowed: true, line: `Allowing this job: ${event} on ${repository} by ${actor}.` };
}

// The allow lists sit BESIDE this file, in the runner home the install writes
// them to, so the hook needs no configuration of its own to find them.
function loadLists(dir) {
  const reposFile  = path.join(dir, REPOS_FILE);
  const actorsFile = path.join(dir, ACTORS_FILE);
  return { repos: readList(reposFile), actors: readList(actorsFile), reposFile, actorsFile };
}

if (require.main === module) {
  const verdict = checkJob(process.env, loadLists(__dirname));
  console.log(verdict.line);
  process.exit(verdict.allowed ? 0 : 1);
}

module.exports = { checkJob, loadLists, readList, repoMatches, DISPATCH_EVENTS, REPOS_FILE, ACTORS_FILE };
