/**
 * deploy-snapshot: push a brand folder to its repo as a MIRROR, then wait for
 * GitHub to see the workflow there. The commit is built out of a temporary
 * index on the deploy ref's re-rooted previous snapshot, its root the brand
 * folder, and pushed as a fast-forward; the one write to a DEFAULT branch is
 * `pushWorkflowFiles`. What rides is what the brand's ignore rules allow, plus
 * the paths force-added past them (the staged install, the resolved company
 * layer). The token travels in the environment through
 * `@omega.js/devkit/git-auth`, never in argv.
 * The full contract: docs/shared/deploys.md § The snapshot push.
 */

// Libraries
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const jetpack = require('fs-jetpack');
const { resolveCompany, companySection, BRANDMARK_SOURCE, COMPANY_RESOLVED_DIR, COMPANY_RESOLVED_FILE } = require('@omega.js/config');
const { gitAuthEnv, scrubToken, scrubbedFailure } = require('./git-auth.js');
const { composedWorkflowOwner } = require('./ci-workflows.js');
const { formatJson } = require('./write-json.js');
const { makeTempDir } = require('./temp-dir.js');

// Constants
const API_BASE = 'https://api.github.com';
const SNAPSHOT_MESSAGE = 'chore(deploy): snapshot the brand for this run';
const REROOT_MESSAGE = 'chore(deploy): re-root the snapshot chain on the previous snapshot';
// What a target's build reads off the company tree, so all of it a runner is handed.
const COMPANY_SHARED = ['themes', BRANDMARK_SOURCE];
// Where GitHub reads a workflow from, in the repo and on disk alike.
const WORKFLOWS_DIR = '.github/workflows';
// GitHub indexes a freshly pushed workflow a few seconds after the push, and a
// dispatch before that 404s: about a minute of polling, then a loud failure.
const POLL_ATTEMPTS = 20;
const POLL_INTERVAL_MS = 3000;
// A ref update GitHub has accepted can still read as the previous tip for a
// moment, and a fetch then misses the root: a short poll, then a loud failure.
const REROOT_POLL_ATTEMPTS = 10;
const REROOT_POLL_INTERVAL_MS = 1000;

/** Run a command and capture its stdout (a file and an argument array, never a shell string). */
function execCommand(file, args, options = {}) {
  return execFileSync(file, args, { encoding: 'utf8', ...options });
}

/**
 * A sha as every GitHub surface shows it: the first seven characters. Spelled
 * ONCE here, in the leaf every deploy module already imports, so a snapshot sha
 * reads the same in a dispatch line, a follow line and a brand root's log.
 *
 * @param {string} sha - The full commit sha.
 * @returns {string} its short form
 */
function shortSha(sha) {
  return String(sha).slice(0, 7);
}

/**
 * Push the brand folder to `<owner>/<repo>` at `ref` as a snapshot chained on the re-rooted tip.
 * @param {object} options - Required: `brandRoot`, `owner`, `repo`, `ref` and `token` (carried in the env).
 * @param {string} [options.message] - The snapshot commit's message.
 * @param {string[]} [options.require] - Brand-relative paths force-added when present.
 * @param {object} [options.refWait] - `{ attempts, delayMs }`, bounding the re-root's wait (tests).
 * @param {Function} [options.execFn] - The command runner (tests).
 * @param {Function} [options.fetchFn] - Injectable fetch, for the re-root (tests).
 * @param {object} [options.env] - The environment git runs in and the company layer resolves by (default: process.env).
 * @returns {Promise<string>} The pushed commit sha.
 */
async function pushSnapshot(options) {
  const {
    brandRoot,
    owner,
    repo,
    ref,
    token,
    message = SNAPSHOT_MESSAGE,
    execFn = execCommand,
    fetchFn = fetch,
    refWait = {},
    env = process.env,
  } = options;

  for (const key of ['brandRoot', 'owner', 'repo', 'ref', 'token']) {
    if (!options[key]) {
      throw new Error(`pushSnapshot: missing ${key}`);
    }
  }

  // The folder the temporary index and git's lock beside it live in.
  const scratch = makeTempDir('omega-snapshot-');
  const git = (...args) => execFn('git', args, { cwd: brandRoot, env: { ...env, GIT_INDEX_FILE: scratch.path('index') } });
  // The network calls run on the real index: a fetch can start git's auto
  // maintenance, which must never see the temporary one.
  const remote = (...args) => execFn('git', args, { cwd: brandRoot, env: { ...env, ...gitAuthEnv(token) } });
  const url = `https://github.com/${owner}/${repo}.git`;

  const companyLayer = [];
  try {
    // Resolved HERE, received THERE: generated before the tree is staged, removed
    // the moment the push is done.
    writeCompanyLayer(brandRoot, companyLayer, { env });

    const toplevel = git('rev-parse', '--show-toplevel').trim();
    // Index paths are always repo-root relative, so the prefix is what turns
    // the enclosing repo's tree into the brand's own.
    const prefix = path.relative(toplevel, path.resolve(brandRoot)).split(path.sep).join('/');

    // Seed the temporary index from HEAD, then stage the brand folder into it:
    // `git add` writes only the index GIT_INDEX_FILE names, and seeding is what
    // keeps a tracked-but-ignored file (there ON PURPOSE) in the snapshot.
    // A brand whose repo has no commit yet has nothing to seed from.
    if (hasCommit(git)) {
      git('read-tree', 'HEAD');
    }
    git('add', '-A', '--', '.');

    // What the runner cannot make rides by force past any ignore rule: the
    // staged install and the company answer.
    const required = (options.require || []).filter((entry) => jetpack.exists(path.join(brandRoot, entry)));
    const forced = [...required, ...companyLayer];
    if (forced.length) {
      git('add', '-f', '--', ...forced);
    }

    const tree = git('write-tree').trim();
    const brandTree = prefix ? subtreeOf(git, tree, prefix) : tree;
    // Chained on the previous snapshot made parentless, never on HEAD: the ref
    // holds the root, this snapshot and any admin publishes since, and the tree
    // it was cut from stays off the brand's repo. The fetch brings the root's
    // objects here; a ref moved since the re-root refuses the non-forced push.
    const root = await rerootDeployRef({ owner, repo, ref, token, fetchFn, attempts: refWait.attempts, delayMs: refWait.delayMs });
    remoteTip({ remote, url, owner, repo, ref, token });
    const sha = git('commit-tree', brandTree, ...(root ? ['-p', root] : []), '-m', message).trim();

    // Pushed BY SHA, so no local branch is ever created here. Not forced: a
    // chained snapshot fast-forwards, and a ref moved since the read refuses.
    try {
      remote('push', url, `${sha}:refs/heads/${ref}`);
    } catch (error) {
      throw scrubbedFailure(`Pushing the snapshot to ${owner}/${repo}`, error, token);
    }

    return sha;
  } finally {
    for (const entry of companyLayer) jetpack.remove(path.join(brandRoot, entry));
    scratch.remove();
  }
}

/**
 * Re-root the deploy ref server-side: a tip with a parent is copied as a parentless commit
 * of its own tree, the ref force-moved there, then read until it answers the root.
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
    await call('/git/commits', { method: 'POST', body: JSON.stringify({ message: REROOT_MESSAGE, tree: tip.tree.sha, parents: [] }) }),
    [201],
    `Re-rooting ${ref}: creating the root commit`,
  );
  await read(
    await call(`/git/refs/heads/${encodeURIComponent(ref)}`, { method: 'PATCH', body: JSON.stringify({ sha: root.sha, force: true }) }),
    [200],
    `Re-rooting ${ref}: moving the ref to the root commit`,
  );

  let seen = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    seen = await refHead(ref);
    if (seen === root.sha) return root.sha;
    // The last attempt has nothing left to wait for.
    if (attempt < attempts) await delay(delayMs);
  }

  throw new Error(`Re-rooting ${ref}: ${owner}/${repo}#${ref} still reads ${seen ? shortSha(seen) : 'no sha'} ${Math.round((attempts * delayMs) / 1000)}s after the ref update, not the root ${shortSha(root.sha)}, so the snapshot has nothing to chain on. Check https://github.com/${owner}/${repo}/commits/${ref} and deploy again.`);
}

/**
 * Fetch the deploy ref's tip from the mirror, so the root the re-root just left
 * exists locally for the snapshot to chain on: FETCH_HEAD only, no local ref. A
 * mirror with no such ref has nothing to fetch.
 * @param {object} options - Options.
 * @param {Function} options.remote - The bound git runner carrying the auth env.
 * @param {string} options.url - The mirror's url.
 * @param {string} options.owner - The mirror repo's owner.
 * @param {string} options.repo - The mirror repo's bare name.
 * @param {string} options.ref - The deploy branch.
 * @param {string} options.token - The GitHub token, scrubbed from a failure.
 */
function remoteTip({ remote, url, owner, repo, ref, token }) {
  const what = `Reading ${owner}/${repo}#${ref}`;

  try {
    remote('ls-remote', '--exit-code', url, `refs/heads/${ref}`);
  } catch (error) {
    // `--exit-code` answers 2 for a ref the mirror does not have: a first snapshot.
    if (error && error.status === 2) return;
    throw scrubbedFailure(what, error, token);
  }

  try {
    remote('fetch', url, `refs/heads/${ref}`);
  } catch (error) {
    throw scrubbedFailure(what, error, token);
  }
}

/**
 * Generate the resolved company layer beside the brand config, for a brand that
 * HAS a company somewhere else: the resolved file, and the shared files a build
 * reads off the company tree. A brand with no company, and the company brand itself
 * (`company: { id: 'self' }`, whose `company/` folder is part of its own repo), both
 * resolve off-laptop with no help and get nothing.
 *
 * @param {string} brandRoot - The brand folder being snapshotted.
 * @param {string[]} written - The caller's list, brand-root relative: each path is added before
 *   it is written, so a write that fails halfway is still the caller's to remove.
 * @param {object} options - `env`, as pushSnapshot takes it.
 */
function writeCompanyLayer(brandRoot, written, { env }) {
  const resolved = resolveCompany(brandRoot, undefined, { env });
  const company = companySection(resolved);
  if (!company.id || company.id === 'self') return;

  const layer = { config: resolved.config || {}, company };
  written.push(COMPANY_RESOLVED_FILE);
  jetpack.write(path.join(brandRoot, COMPANY_RESOLVED_FILE), `// GENERATED by omega deploy: the company layer this run resolved.\n// Never edit, never commit: the snapshot carries it and then removes it.\n${formatJson(layer)}`);

  // A root is the company's own repo on this machine, so there is a tree to copy from
  const shared = resolved.root && resolved.dir
    ? COMPANY_SHARED.filter((entry) => jetpack.exists(path.join(resolved.dir, entry)))
    : [];
  if (!shared.length) return;

  const carried = path.join(brandRoot, COMPANY_RESOLVED_DIR);
  written.push(COMPANY_RESOLVED_DIR);
  jetpack.remove(carried);
  for (const entry of shared) jetpack.copy(path.join(resolved.dir, entry), path.join(carried, entry));
}

/** Does this repo have a commit to seed the index from? */
function hasCommit(git) {
  try {
    git('rev-parse', '--verify', 'HEAD');
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * The tree object of one directory inside a tree: the brand folder, promoted to
 * the root of what gets committed.
 * @param {Function} git - The bound git runner.
 * @param {string} tree - The enclosing tree's id.
 * @param {string} prefix - The brand folder, repo-root relative.
 * @returns {string} The subtree's id.
 */
function subtreeOf(git, tree, prefix) {
  // `--full-tree`: a path is read from the REPO ROOT, and this runs inside the
  // brand folder, where the prefix names nothing.
  const entry = git('ls-tree', '--full-tree', tree, '--', prefix).trim();
  const match = entry.match(/^\d+ tree ([0-9a-f]+)\t/);

  if (!match) {
    throw new Error(`Could not read the brand folder ${prefix} out of the snapshot tree (got: ${entry || 'nothing'})`);
  }

  return match[1];
}

/** The headers every GitHub REST call here carries. */
function ghHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'omega-deploy',
  };
}

/**
 * A failed GitHub call's status and response body, the body being where GitHub
 * says why (a token without admin scope explains itself there).
 *
 * @param {Response} response - The failed response.
 * @returns {Promise<string>} `(<status>): <body>`.
 */
async function failureDetail(response) {
  const body = await response.text().catch(() => '');
  return `(${response.status}): ${body || response.statusText || 'unknown error'}`;
}

/**
 * The git data API call shape every call here shares, bound to one repo and token.
 * @param {object} options - Options.
 * @param {string} options.owner - The repo's owner.
 * @param {string} options.repo - The repo's bare name.
 * @param {string} options.token - The GitHub token, scrubbed from a failure.
 * @param {Function} [options.fetchFn] - Injectable fetch (tests).
 * @returns {object} `call(route, init)` answers the response; `read(response, expected, what)` its
 *   json, null for an accepted non-2xx, else throws `<what> on <owner>/<repo> failed`; `fail(response,
 *   compose)` the scrubbed Error `compose(detail)` words; `refHead(name)` the branch's sha or null.
 */
function gitData({ owner, repo, token, fetchFn = fetch }) {
  const call = (route, init) => fetchFn(`${API_BASE}/repos/${owner}/${repo}${route}`, { headers: ghHeaders(token), ...init });
  const fail = async (response, compose) => new Error(scrubToken(compose(await failureDetail(response)), token));
  const read = async (response, expected, what) => {
    if (!expected.includes(response.status)) {
      throw await fail(response, (detail) => `${what} on ${owner}/${repo} failed ${detail}`);
    }
    // Every ACCEPTED non-2xx reads as "not there": a 404 for a file the branch
    // does not hold, a 409 for a repo with no commits at all.
    return response.status < 300 ? response.json() : null;
  };

  // A repo with no such branch answers 404, and a freshly created one 409 `Git
  // Repository is empty.`: both are no head.
  const refHead = async (name) => {
    const ref = await read(await call(`/git/ref/heads/${encodeURIComponent(name)}`), [200, 404, 409], `Reading ${name}`);
    return ref ? ref.object.sha : null;
  };

  return { call, read, fail, refHead };
}

/**
 * The composed workflow files a brand carries, which GitHub has to have on its
 * DEFAULT branch before any dispatch of them resolves. Read from disk, never from
 * git: the scaffold composes them before the delivery runs.
 *
 * @param {string} brandRoot - The brand folder being deployed.
 * @returns {Array<{ name: string, path: string, content: string }>} One entry
 *   per composed workflow, its `path` repo-root relative.
 */
function composedWorkflowFiles(brandRoot) {
  const dir = path.join(brandRoot, ...WORKFLOWS_DIR.split('/'));

  return (jetpack.list(dir) || [])
    .filter((name) => name.endsWith('.yml'))
    .sort()
    .map((name) => ({
      name,
      path: `${WORKFLOWS_DIR}/${name}`,
      content: jetpack.read(path.join(dir, name)),
    }))
    .filter((file) => typeof file.content === 'string');
}

/**
 * A repo's DEFAULT branch: the ONE read of it, shared by every step that needs it.
 * @param {object} options - Options.
 * @param {string} options.owner - The repo's owner.
 * @param {string} options.repo - The repo's bare name.
 * @param {string} options.token - The GitHub token.
 * @param {Function} [options.fetchFn] - Injectable fetch (tests).
 * @returns {Promise<string|null>} The branch name, and null for a repo GitHub
 *   does not have yet (the snapshot push that follows says so loudly enough).
 * @throws {Error} On any answer but 200 or 404: never a guessed branch.
 */
async function defaultBranchOf({ owner, repo, token, fetchFn = fetch }) {
  const { call, fail } = gitData({ owner, repo, token, fetchFn });
  const response = await call('');

  if (response.status === 404) {
    return null;
  }
  if (response.status !== 200) {
    throw await fail(response, (detail) => `Could not read ${owner}/${repo}'s default branch ${detail}. The deploy needs it to know where the composed workflows go.`);
  }

  return (await response.json()).default_branch || null;
}

/**
 * Push the composed workflow files to the repo's DEFAULT branch, and ONLY them:
 * GitHub registers a workflow from that branch, and it is the only write a
 * deploy ever makes there. Only differing files are written. A branch file with
 * the GENERATED header that this brand does not compose is RETIRED in the same
 * commit; a hand-written one never is.
 * @param {object} options - `owner`, `repo` (its bare name), `token`, `fetchFn` (the test seam).
 * @param {string} options.brandRoot - The brand folder whose workflows these are.
 * @param {string} options.branch - The repo's default branch.
 * @param {object} [options.logger] - Logger with `log` (silent when omitted).
 * @returns {Promise<{ pushed: string[], removed: string[], sha: string|null }>} What was written.
 */
async function pushWorkflowFiles({ brandRoot, owner, repo, branch, token, fetchFn = fetch, logger }) {
  const files = composedWorkflowFiles(brandRoot);

  if (files.length === 0) {
    if (logger) logger.log(`No composed workflow in ${brandRoot}/${WORKFLOWS_DIR}: ${branch} is untouched.`);
    return { pushed: [], removed: [], sha: null };
  }

  const { call, read, refHead } = gitData({ owner, repo, token, fetchFn });

  // What the branch is missing or holds differently. The contents API answers
  // per file, which is also how a 404 tells the two apart from a whole branch
  // that is not there yet.
  const changed = [];

  for (const file of files) {
    const current = await read(
      await call(`/contents/${file.path}?ref=${encodeURIComponent(branch)}`),
      [200, 404],
      `Reading ${file.name}`,
    );

    if (!current) {
      changed.push({ ...file, reason: 'missing' });
    } else if (Buffer.from(current.content || '', 'base64').toString('utf8') !== file.content) {
      changed.push({ ...file, reason: 'changed' });
    }
  }

  // What the branch holds that this brand does not compose now. The same double
  // lock as the local prune: the GENERATED header and the composed naming, so
  // a hand-written workflow is never a candidate. No listing means no files.
  const composed = new Set(files.map((file) => file.name));
  const listing = await read(
    await call(`/contents/${WORKFLOWS_DIR}?ref=${encodeURIComponent(branch)}`),
    [200, 404],
    `Listing ${WORKFLOWS_DIR}`,
  );
  const retired = [];

  for (const entry of listing || []) {
    if (entry.type !== 'file' || !entry.name.endsWith('.yml') || composed.has(entry.name)) {
      continue;
    }

    const held = await read(await call(`/contents/${entry.path}?ref=${encodeURIComponent(branch)}`), [200], `Reading ${entry.name}`);
    if (composedWorkflowOwner(entry.name, Buffer.from(held.content || '', 'base64').toString('utf8'))) {
      retired.push({ name: entry.name, path: entry.path });
    }
  }

  if (changed.length === 0 && retired.length === 0) {
    if (logger) logger.log(`${owner}/${repo}#${branch} already carries ${files.map((file) => file.name).join(', ')}: nothing pushed to ${branch}.`);
    return { pushed: [], removed: [], sha: null };
  }

  // The head this commit sits on. No head means the first commit is
  // parentless with no base tree to build on.
  const head = await refHead(branch);
  const parents = head ? [head] : [];
  const baseTree = head
    ? (await read(await call(`/git/commits/${head}`), [200], 'Reading the head commit')).tree.sha
    : null;

  const tree = [];
  for (const file of changed) {
    const blob = await read(
      await call('/git/blobs', { method: 'POST', body: JSON.stringify({ content: Buffer.from(file.content).toString('base64'), encoding: 'base64' }) }),
      [201],
      `Writing ${file.name}`,
    );
    tree.push({ path: file.path, mode: '100644', type: 'blob', sha: blob.sha });
  }
  for (const file of retired) {
    tree.push({ path: file.path, mode: '100644', type: 'blob', sha: null });
  }

  const names = [
    ...(changed.length ? [`compose ${changed.map((file) => file.name).join(', ')}`] : []),
    ...(retired.length ? [`retire ${retired.map((file) => file.name).join(', ')}`] : []),
  ].join(', ');
  const written = await read(
    await call('/git/trees', { method: 'POST', body: JSON.stringify({ ...(baseTree ? { base_tree: baseTree } : {}), tree }) }),
    [201],
    'Writing the tree',
  );
  const commit = await read(
    await call('/git/commits', { method: 'POST', body: JSON.stringify({ message: `chore(ci): ${names}`, tree: written.sha, parents }) }),
    [201],
    'Writing the commit',
  );

  await read(
    head
      ? await call(`/git/refs/heads/${encodeURIComponent(branch)}`, { method: 'PATCH', body: JSON.stringify({ sha: commit.sha }) })
      : await call('/git/refs', { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commit.sha }) }),
    head ? [200] : [201],
    `Updating ${branch}`,
  );

  if (logger) {
    const touched = [
      ...changed.map((file) => `${file.name} (${file.reason})`),
      ...retired.map((file) => `${file.name} (retired)`),
    ];
    logger.log(`Pushed ${touched.join(', ')} to ${owner}/${repo}#${branch} as ${shortSha(commit.sha)}: GitHub registers a workflow from the default branch.`);
  }

  return { pushed: changed.map((file) => file.name), removed: retired.map((file) => file.name), sha: commit.sha };
}

/**
 * Point a repo's DEFAULT branch back at `main` when published output has taken it
 * over: a first web deploy that creates `gh-pages` on an empty repo leaves it the
 * default, and the next web deploy's force-push would wipe the workflows composed
 * there. Run it before any workflow file is written.
 * @param {object} options - `owner`, `repo` (its bare name), `token`, `fetchFn` (the test seam).
 * @param {string|null} options.current - The default branch already read.
 * @param {object} [options.logger] - Logger with `log` (silent when omitted).
 * @returns {Promise<string|null>} The branch the rest of the lane uses: `current`, or `main` once healed.
 * @throws {Error} When the heal fails: the deploy never goes on to compose onto gh-pages.
 */
async function healDefaultBranch({ owner, repo, current, token, fetchFn = fetch, logger }) {
  if (current !== 'gh-pages') {
    return current;
  }

  const { call, fail } = gitData({ owner, repo, token, fetchFn });
  const byHand = 'Set the default branch by hand and re-run the deploy.';

  // The branch the default moves TO may not exist at all: a repo whose first
  // web deploy created gh-pages on an empty repo carries that one branch, so
  // `main` is created from the head it holds.
  const existing = await call('/git/ref/heads/main');

  if (existing.status === 404) {
    const source = await call('/git/ref/heads/gh-pages');

    if (source.status !== 200) {
      throw await fail(source, (detail) => `${owner}/${repo} has no main branch and reading gh-pages to create one from failed ${detail}. ${byHand}`);
    }

    const created = await call('/git/refs', {
      method: 'POST',
      body: JSON.stringify({ ref: 'refs/heads/main', sha: (await source.json()).object.sha }),
    });

    if (created.status !== 201) {
      throw await fail(created, (detail) => `${owner}/${repo} has no main branch and creating one from gh-pages failed ${detail}. ${byHand}`);
    }
  } else if (existing.status !== 200) {
    throw await fail(existing, (detail) => `Could not read ${owner}/${repo}'s main branch ${detail}, so the deploy cannot tell whether the default branch can move there. ${byHand}`);
  }

  const patch = await call('', { method: 'PATCH', body: JSON.stringify({ default_branch: 'main' }) });

  if (patch.status !== 200) {
    throw await fail(patch, (detail) => `${owner}/${repo}'s default branch is gh-pages, where no workflow lives, and moving it back to main failed ${detail}. ${byHand}`);
  }

  if (logger) {
    logger.log(`${owner}/${repo}'s default branch was gh-pages (published output), and GitHub registers workflows from the default branch: moved it back to main.`);
  }

  return 'main';
}

/**
 * Wait for GitHub to REGISTER a workflow on the repo the snapshot just reached: it
 * takes a few seconds to index one, and a dispatch before that answers a 404.
 * @param {object} options - `owner`, `repo` (its bare name), `token`, `fetchFn` (the test seam).
 * @param {string} options.workflow - The workflow file name.
 * @param {string} options.ref - The ref the snapshot went to (for the failure).
 * @param {number} [options.attempts] - The poll budget.
 * @param {number} [options.delayMs] - The wait between polls.
 * @param {object} [options.logger] - Logger with `log` (silent when omitted).
 * @returns {Promise<void>} Resolves once GitHub answers for the workflow.
 * @throws {Error} When the budget runs out.
 */
async function waitForWorkflow(options) {
  const {
    owner, repo, workflow, ref, token, logger,
    fetchFn = fetch,
    attempts = POLL_ATTEMPTS,
    delayMs = POLL_INTERVAL_MS,
  } = options;

  const url = `${API_BASE}/repos/${owner}/${repo}/actions/workflows/${workflow}`;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const response = await fetchFn(url, { headers: ghHeaders(token) });

    if (response.status === 200) {
      return;
    }

    if (logger) {
      logger.log(`[${attempt}/${attempts}] ${workflow} is not registered on ${owner}/${repo} yet...`);
    }

    // The last attempt has nothing left to wait for.
    if (attempt < attempts) {
      await delay(delayMs);
    }
  }

  throw new Error(`${workflow} is still not registered on ${owner}/${repo} (pushed to ${ref}) ${Math.round((attempts * delayMs) / 1000)}s after the push. GitHub indexes a pushed workflow within seconds, so this is a push that did not carry the file, or a repo whose default branch is not where the workflow landed. Check https://github.com/${owner}/${repo}/actions`);
}

/**
 * Wait for a ref to RESOLVE to the sha this run just pushed: a dispatch sent right
 * after a push can still resolve to the PREVIOUS commit and build it, green.
 * @param {object} options - `owner`, `repo` (its bare name), `token`, `fetchFn` (the test seam).
 * @param {string} options.ref - The branch the snapshot went to.
 * @param {string} options.sha - The sha the push returned.
 * @param {number} [options.attempts] - The poll budget.
 * @param {number} [options.delayMs] - The wait between polls.
 * @param {object} [options.logger] - Logger with `log` (silent when omitted).
 * @returns {Promise<void>} Resolves once the ref carries the pushed sha.
 * @throws {Error} When the budget runs out on another sha.
 */
async function waitForRef(options) {
  const {
    owner, repo, ref, sha, token, logger,
    fetchFn = fetch,
    attempts = POLL_ATTEMPTS,
    delayMs = POLL_INTERVAL_MS,
  } = options;

  const url = `${API_BASE}/repos/${owner}/${repo}/git/ref/heads/${ref}`;
  let last = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const response = await fetchFn(url, { headers: ghHeaders(token) });

    // A ref GitHub has not created yet (a first push) answers 404, which is a
    // miss like any other resolution that is not this run's.
    if (response.status === 200) {
      const seen = ((await response.json()).object || {}).sha;

      if (seen === sha) {
        return;
      }

      last = seen ? `sha ${seen}` : 'no sha at all';

      if (logger) {
        logger.log(`[${attempt}/${attempts}] ${owner}/${repo}#${ref} still resolves to ${shortSha(seen)}, waiting for ${shortSha(sha)}...`);
      }
    } else {
      last = `status ${response.status}`;

      if (logger) {
        logger.log(`[${attempt}/${attempts}] ${owner}/${repo}#${ref} answered ${response.status}, waiting for ${shortSha(sha)}...`);
      }
    }

    // The last attempt has nothing left to wait for.
    if (attempt < attempts) {
      await delay(delayMs);
    }
  }

  throw new Error(`${owner}/${repo}#${ref} still does not carry the snapshot this deploy pushed (${sha}) ${Math.round((attempts * delayMs) / 1000)}s after the push: GitHub last reported ${last}. Dispatching now would build a tree this deploy did not push. Check https://github.com/${owner}/${repo}/commits/${ref}`);
}

module.exports = {
  pushSnapshot,
  rerootDeployRef,
  gitData,
  pushWorkflowFiles,
  composedWorkflowFiles,
  defaultBranchOf,
  healDefaultBranch,
  waitForWorkflow,
  waitForRef,
  ghHeaders,
  shortSha,
  SNAPSHOT_MESSAGE,
};
