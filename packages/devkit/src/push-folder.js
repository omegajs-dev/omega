/**
 * push-folder: the one way a folder reaches a branch, as a commit on top of what the
 * branch holds, pushed without force, so only the changed objects travel. `pushTree`
 * takes a tree git already holds (the deploy snapshot); `pushFolder` builds the tree
 * of a plain folder first (the built site, a brand's own publisher). The token travels
 * in the environment through `git-auth.js`, never in argv.
 * The contract: docs/shared/deploys.md § The snapshot push.
 */

// Libraries
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const jetpack = require('fs-jetpack');
const { gitAuthEnv, scrubToken, scrubbedFailure } = require('./git-auth.js');
const { repoUrl } = require('./git-remote.js');
const { NO_TOKEN, fetchUntilStop, gitData, shortSha } = require('./github-api.js');
const { pollUntil } = require('./poll.js');
const { startProgram } = require('./start-program.js');
const { stopError } = require('./stop-signals.js');
const { makeTempDir } = require('./temp-dir.js');

// Constants
// A ref update GitHub has accepted can still read as the previous tip for a
// moment, and a fetch then misses the root: a short poll, then a loud failure.
const REROOT_POLL_ATTEMPTS = 10;
const REROOT_POLL_INTERVAL_MS = 1000;
// The tip's list of files and none of their contents: enough to commit on, and
// a large site is never downloaded to save its upload.
const TIP_WITHOUT_CONTENTS = ['--depth', '1', '--filter=blob:none'];
// Tells every process under a push of omega's, the repo's own hooks first, whose push it is.
const OWN_PUSH_ENV = 'OMEGA_PUSH';

/**
 * Whether this process runs under a push of omega's own: a pre-push hook that starts omega meets it.
 * @param {object} [options]
 * @param {object} [options.env] - The environment it was started in (default: process.env).
 * @returns {boolean}
 */
function underOwnPush({ env = process.env } = {}) {
  return Boolean(env[OWN_PUSH_ENV]);
}

/**
 * Run a git of this disk alone and answer what it printed, trimmed (an argument array, never a shell string).
 * @param {string[]} args - Git's arguments.
 * @param {object} options - Where it runs: `cwd` and `env`.
 * @param {Function} [execFn] - Injectable `(file, args, options) => stdout` (tests).
 * @returns {string} The trimmed stdout.
 */
function runGit(args, options, execFn = execFileSync) {
  return String(execFn('git', args, { encoding: 'utf8', ...options })).trim();
}

/**
 * Start a git that reaches a remote, to its end: a blocking one would hold every timer and signal
 * of this process for as long as the remote takes.
 * @param {string[]} args - Git's arguments.
 * @param {object} options - startProgram's: `cwd`, `env`, `stop` and `finishes`.
 * @returns {Promise<{ code: number, stopped: string|null, stdout: string, stderr: string }>} How it ended, and what it printed.
 */
async function startGit(args, options) {
  const { child, closed } = startProgram('git', args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  const printed = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) child[name].on('data', (data) => { printed[name] += data; });
  return { ...await closed, ...printed };
}

/**
 * runGit for a git that reaches a remote.
 * @param {string[]} args - Git's arguments.
 * @param {object} options - Where it runs: `cwd` and `env`.
 * @param {object} [run]
 * @param {object} [run.stop] - The run's hearStop: an ask ends git.
 * @param {Function} [run.execFn] - As runGit takes it (tests).
 * @returns {Promise<string>} The trimmed stdout.
 * @throws {Error} What git said, its exit code as `status`; stopError's for a stop.
 */
async function askRemote(args, options, { stop, execFn } = {}) {
  if (execFn) return runGit(args, options, execFn);

  const { code, stopped, stdout, stderr } = await startGit(args, { ...options, stop });
  if (stopped !== null) throw stopError(stopped);
  if (code !== 0) throw Object.assign(new Error(`Command failed: git ${args.join(' ')}\n${stderr}`), { status: code });
  return stdout.trim();
}

/**
 * Put a plain folder on a branch, refusing a missing one and one with no file to push. Its tree
 * is built in a git directory of its own in the temp folder, so nothing is written into the folder.
 * @param {object} options - `dir`, the folder; `owner`, `name` and `branch`, where it goes; `message`, the commit's.
 * @param {string} [options.token] - The GitHub token, needed unless `keepHistory`, where git falls back to the machine's own sign-in.
 * @param {boolean} [options.keepHistory] - Commit on the branch's tip, and only a change. Else the branch is re-rooted
 *   first, so it holds two commits, and an unchanged folder lands a new one.
 * @param {boolean} [options.dryRun] - Read and compare, write nothing.
 * @param {object} [options.env] - The environment git runs in (default: process.env).
 * @param {object} [options.stop] - The run's hearStop; the seams are `fetchFn` and `execFn` (tests).
 * @returns {Promise<{ sha: string|null, tree: string, changed: boolean, stopped: string|null }>} As pushTree answers.
 */
async function pushFolder(options) {
  const { dir, owner, name, branch, message, token, keepHistory = false, dryRun = false, env = process.env, stop, fetchFn, execFn } = options;

  for (const key of ['dir', 'owner', 'name', 'branch', 'message']) {
    if (!options[key]) throw new Error(`pushFolder: missing ${key}`);
  }
  if (!token && !keepHistory) throw new Error(NO_TOKEN);

  const folder = path.resolve(dir);
  const refused = `Pushing to ${owner}/${name}#${branch} refused:`;
  if (jetpack.exists(folder) !== 'dir') throw new Error(`${refused} there is no folder at ${folder}`);

  const scratch = makeTempDir('omega-push-');
  const git = {
    cwd: folder,
    env: { ...env, GIT_DIR: scratch.path('git'), GIT_WORK_TREE: folder, GIT_INDEX_FILE: scratch.path('index') },
  };

  try {
    runGit(['init', '-q'], git, execFn);
    // A fetch would start it in the background, on a folder about to be removed.
    runGit(['config', 'maintenance.auto', 'false'], git, execFn);
    const emptyTree = runGit(['write-tree'], git, execFn);
    runGit(['add', '-A'], git, execFn);
    const tree = runGit(['write-tree'], git, execFn);
    if (tree === emptyTree) throw new Error(`${refused} ${folder} has no file git would take, and an empty push would clear the branch`);

    return await pushTree({
      git,
      remote: git,
      owner,
      repo: name,
      ref: branch,
      tree,
      message,
      token,
      keepHistory,
      dryRun,
      fetchFlags: TIP_WITHOUT_CONTENTS,
      stop,
      fetchFn,
      execFn,
    });
  } finally {
    scratch.remove();
  }
}

/**
 * Put a tree git already holds on a branch: re-root it, fetch it, commit on the root, push the commit by its sha.
 * @param {object} options - `owner`, `repo` (its bare name) and `ref`, the branch; `tree`; and `message`, `token`, `keepHistory`,
 *   `dryRun` and `stop`, as pushFolder takes them. `fetchFn`, `execFn` and `refWait` (`{ attempts, delayMs }`) are the seams (tests).
 * @param {{ cwd: string, env: object }} options.git - Where a local git command runs.
 * @param {{ cwd: string, env: object }} options.remote - Where one that reaches GitHub runs; the token is added to it here.
 * @param {string[]} [options.fetchFlags] - pushFolder's alone: a shallow fetch would change a developer's own repo.
 * @returns {Promise<{ sha: string|null, tree: string, changed: boolean, stopped: string|null }>} `sha` is the commit the branch
 *   holds, null on a dry run; `changed`, whether it held another tree; `stopped`, the stop the push heard, which the caller
 *   ends on once it recorded what it published.
 * @throws {Error} Naming the failed step, the token scrubbed; stopError's for a stop ahead of the push.
 */
async function pushTree(options) {
  const { git, owner, repo, ref, tree, message, token, keepHistory = false, dryRun = false, fetchFlags = [], refWait = {}, stop, execFn } = options;
  const remote = { ...options.remote, env: { ...options.remote.env, ...gitAuthEnv(token) } };
  const url = repoUrl(owner, repo);
  const reroot = !keepHistory && !dryRun;
  const fetchFn = fetchUntilStop(stop, options.fetchFn);
  const read = async (...args) => {
    try {
      return await askRemote(args, remote, { stop, execFn });
    } catch (error) {
      throw error.stopped ? error : scrubbedFailure(`Reading ${owner}/${repo}#${ref}`, error, token);
    }
  };

  // The re-root writes to GitHub, so a stop that came while the tree was built ends it here
  if (stop) await stop.throwIfAsked();

  // Committed on the root the re-root answered, never on what the fetch then found: a
  // branch that moved in between refuses the push, which is not forced.
  const root = reroot ? await rerootDeployRef({ owner, repo, ref, token, fetchFn, ...refWait }) : null;
  const held = await fetchTip({ read, url, ref, fetchFlags });
  const tip = held && !reroot ? await read('rev-parse', 'FETCH_HEAD') : null;
  const parent = reroot ? root : tip;
  // Read with the token: git fetches here a root that a shallow fetch of a moved branch missed
  const changed = !parent || await read('rev-parse', `${parent}^{tree}`) !== tree;

  if (dryRun) return { sha: null, tree, changed, stopped: null };
  if (keepHistory && !changed) return { sha: parent, tree, changed, stopped: null };

  const sha = runGit(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message], git, execFn);
  if (stop) await stop.throwIfAsked();

  // Pushed BY SHA, so no local branch is ever created. A tip fetched without its contents
  // has no old version to send a file's difference against: thin would download each one.
  const args = ['push', ...(fetchFlags.length ? ['--no-thin'] : []), url, `${sha}:refs/heads/${ref}`];
  const own = { ...remote, env: { ...remote.env, [OWN_PUSH_ENV]: '1' } };
  const stopped = await publish(args, own, { what: `Pushing to ${owner}/${repo}#${ref}`, token, stop, execFn });
  return { sha, tree, changed, stopped };
}

/**
 * Run the push as a publish step: a stop lets it go on to its end. What GitHub says of a
 * push it takes, a warning about a large file say, is printed.
 * @param {string[]} args - Git's arguments.
 * @param {object} options - Where it runs: `cwd` and `env`.
 * @param {object} push - `what`, the push as its failure names it; `token`, scrubbed from all it prints; `stop`, the
 *   run's hearStop; and `execFn`, which stands in for the program (tests).
 * @returns {Promise<string|null>} The stop it heard, null without one.
 * @throws {Error} What git said, for a push that failed. After a stop that is printed, and stopError's is thrown.
 */
async function publish(args, options, { what, token, stop, execFn }) {
  if (execFn) {
    try {
      await execFn('git', args, options);
    } catch (error) {
      throw scrubbedFailure(what, error, token);
    }
    return null;
  }

  const { code, stopped, stderr } = await startGit(args, { ...options, finishes: true, stop });

  if (code !== 0) {
    const failure = scrubbedFailure(what, new Error(stderr.trim() || `git exited ${code}`), token);
    if (stopped === null) throw failure;
    console.error(`omega: ${failure.message}`);
    throw stopError(stopped);
  }

  const remarks = stderr.match(/^remote:.*\S/gm);
  if (remarks) console.error(scrubToken(remarks.join('\n'), token));
  return stopped;
}

/**
 * Re-root the deploy ref server-side: a tip with a parent is copied as a parentless commit of its
 * own tree under its own message, the ref force-moved there, then read until it answers the root.
 * @param {object} options - Required: `owner`, `repo`, `ref` and `token` (scrubbed from a failure).
 * @param {Function} [options.fetchFn] - Injectable fetch (tests).
 * @param {number} [options.attempts] - The poll budget of the wait for the root.
 * @param {number} [options.delayMs] - The wait between those polls.
 * @returns {Promise<string|null>} The root's sha (the tip itself when parentless), null with no ref.
 * @throws {Error} Naming the failed step, the wait running out included.
 */
async function rerootDeployRef(options) {
  const {
    owner, repo, ref, token,
    fetchFn = fetch,
    attempts = REROOT_POLL_ATTEMPTS,
    delayMs = REROOT_POLL_INTERVAL_MS,
  } = options;
  const { call, read, refHead } = gitData({ owner, repo, token, fetchFn });

  const head = await refHead(ref);
  if (!head) return null;

  const tip = await read(await call(`/git/commits/${head}`), [200], `Reading the ${ref} tip commit`);
  if (tip.parents.length === 0) return tip.sha;

  const root = await read(
    await call('/git/commits', { method: 'POST', body: JSON.stringify({ message: tip.message, tree: tip.tree.sha, parents: [] }) }),
    [201],
    `Re-rooting ${ref}: creating the root commit`,
  );
  await read(
    await call(`/git/refs/heads/${encodeURIComponent(ref)}`, { method: 'PATCH', body: JSON.stringify({ sha: root.sha, force: true }) }),
    [200],
    `Re-rooting ${ref}: moving the ref to the root commit`,
  );

  let seen = null;
  await pollUntil({
    attempts,
    delayMs,
    check: async () => {
      seen = await refHead(ref);
      return seen === root.sha;
    },
    failure: (seconds) => `Re-rooting ${ref}: ${owner}/${repo}#${ref} still reads ${seen ? shortSha(seen) : 'no sha'} ${seconds}s after the ref update, not the root ${shortSha(root.sha)}, so the snapshot has nothing to chain on. Check https://github.com/${owner}/${repo}/commits/${ref} and run it again.`,
  });

  return root.sha;
}

/**
 * Fetch the branch's tip, so the commit it holds exists here to commit on:
 * FETCH_HEAD only, no local ref.
 * @param {object} options - `ref` and `fetchFlags`, as pushTree takes them.
 * @param {Function} options.read - pushTree's git: it carries the token and names the branch in a failure.
 * @param {string} options.url - The repo's address.
 * @returns {Promise<boolean>} Whether the repo has that branch: one that does not leaves nothing to fetch.
 */
async function fetchTip({ read, url, ref, fetchFlags }) {
  try {
    await read('ls-remote', '--exit-code', url, `refs/heads/${ref}`);
  } catch (error) {
    // `--exit-code` answers 2 for a branch the repo does not have: a first push.
    if (error.status === 2) return false;
    throw error;
  }

  await read('fetch', ...fetchFlags, url, `refs/heads/${ref}`);
  return true;
}

module.exports = { pushFolder, pushTree, rerootDeployRef, runGit, askRemote, underOwnPush };
