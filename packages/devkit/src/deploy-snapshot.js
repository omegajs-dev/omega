/**
 * deploy-snapshot: push a brand folder to its repo as a MIRROR, then wait for
 * GitHub to see the workflow there. The tree is built out of a temporary index,
 * its root the brand folder, and `push-folder.js` puts it on the deploy ref; the
 * one write to a DEFAULT branch is `pushWorkflowFiles`. What rides is what the
 * brand's ignore rules allow, plus the paths force-added past them (the staged
 * install, the resolved company layer), or for a push check those paths alone.
 * The full contract: docs/shared/deploys.md § The snapshot push.
 */

// Libraries
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { resolveCompany, companySection, companyCodePaths, targetType, BRANDMARK_SOURCE, COMPANY_RESOLVED_DIR, COMPANY_RESOLVED_FILE } = require('@omega.js/config');
const { listTargetPackages } = require('./brand-version.js');
const { API_BASE, ghHeaders, gitData, shortSha } = require('./github-api.js');
const { composedWorkflowOwner } = require('./ci-workflows.js');
const { frameworkPackagesOf } = require('./local.js');
const { pollUntil } = require('./poll.js');
const { pushTree, runGit } = require('./push-folder.js');
const { stopError } = require('./stop-signals.js');
const { isEnvFile } = require('./env-file.js');
const { formatJson } = require('./write-json.js');
const { makeTempDir } = require('./temp-dir.js');

// Constants
const SNAPSHOT_MESSAGE = 'chore(deploy): snapshot the brand for this run';
// What every target's build reads off the company tree. A runner is handed these and the
// backend code of each target (companyCodePaths), by name, so nothing else there rides along.
const COMPANY_SHARED = ['themes', BRANDMARK_SOURCE];
// Where GitHub reads a workflow from, in the repo and on disk alike.
const WORKFLOWS_DIR = '.github/workflows';
// GitHub indexes a freshly pushed workflow a few seconds after the push, and a
// dispatch before that 404s: about a minute of polling, then a loud failure.
const POLL_ATTEMPTS = 20;
const POLL_INTERVAL_MS = 3000;

/**
 * Push the brand folder to `<owner>/<repo>` at `ref` as a snapshot chained on the re-rooted tip.
 * @param {object} options - Required: `brandRoot`, `owner`, `repo`, `ref` and `token` (carried in the env).
 *   The commit's `message`, and `stop`, the run's hearStop, are pushTree's; so are the seams `execFn`, `fetchFn`
 *   and `refWait` (tests).
 * @param {string[]} [options.require] - Brand-relative paths force-added when present.
 * @param {boolean} [options.packedOnly] - The snapshot holds those paths and the company layer alone.
 * @param {function(): Promise<void>} [options.onTree] - Run once git holds it all, ahead of the first call to GitHub.
 * @param {object} [options.env] - The environment git runs in and the company layer resolves by (default: process.env).
 * @returns {Promise<string>} The pushed commit sha.
 * @throws {Error} As pushTree; for a stop that came during a push that landed, stopError's, with `finished` on it.
 */
async function pushSnapshot(options) {
  const {
    brandRoot,
    owner,
    repo,
    ref,
    token,
    message = SNAPSHOT_MESSAGE,
    packedOnly = false,
    onTree = async () => {},
    stop,
    execFn,
    fetchFn,
    refWait,
    env = process.env,
  } = options;

  for (const key of ['brandRoot', 'owner', 'repo', 'ref', 'token']) {
    if (!options[key]) {
      throw new Error(`pushSnapshot: missing ${key}`);
    }
  }

  // The folder the temporary index and git's lock beside it live in.
  const scratch = makeTempDir('omega-snapshot-');
  const local = { cwd: brandRoot, env: { ...env, GIT_INDEX_FILE: scratch.path('index') } };
  const git = (...args) => runGit(args, local, execFn);

  const companyLayer = [];
  const removeCompanyLayer = () => {
    for (const entry of companyLayer.splice(0)) jetpack.remove(path.join(brandRoot, entry));
  };
  try {
    // Resolved HERE, received THERE: generated before the tree is staged, removed
    // the moment git holds it.
    writeCompanyLayer(brandRoot, companyLayer, { env });

    const toplevel = git('rev-parse', '--show-toplevel');
    // Index paths are always repo-root relative, so the prefix is what turns
    // the enclosing repo's tree into the brand's own.
    const prefix = path.relative(toplevel, path.resolve(brandRoot)).split(path.sep).join('/');

    if (!packedOnly) {
      // Seed the temporary index from HEAD, then stage the brand folder into it:
      // `git add` writes only the index GIT_INDEX_FILE names, and seeding is what
      // keeps a tracked-but-ignored file (there ON PURPOSE) in the snapshot.
      // A brand whose repo has no commit yet has nothing to seed from.
      if (hasCommit(git)) {
        git('read-tree', 'HEAD');
      }
      git('add', '-A', '--', '.');
    }

    // What the runner cannot make rides by force past any ignore rule: the
    // staged install and the company answer.
    const required = (options.require || []).filter((entry) => jetpack.exists(path.join(brandRoot, entry)));
    const forced = [...required, ...companyLayer];
    if (forced.length) {
      git('add', '-f', '--', ...forced);
    }

    const whole = git('write-tree');
    const tree = prefix ? subtreeOf(git, whole, prefix) : whole;
    removeCompanyLayer();
    await onTree();

    // Chained on the previous snapshot made parentless, never on HEAD: the ref
    // holds the root, this snapshot and any admin publishes since, and the tree
    // it was cut from stays off the brand's repo.
    const { sha, stopped } = await pushTree({
      git: local,
      // On the real index: a fetch can start git's auto maintenance, which must
      // never see the temporary one.
      remote: { cwd: brandRoot, env },
      owner,
      repo,
      ref,
      tree,
      message,
      token,
      refWait,
      stop,
      fetchFn,
      execFn,
    });
    if (stopped !== null) throw Object.assign(stopError(stopped), { finished: true });

    return sha;
  } finally {
    removeCompanyLayer();
    scratch.remove();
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
  const read = [...COMPANY_SHARED, ...codeTargets(brandRoot).flatMap(companyCodePaths)];
  const shared = resolved.root && resolved.dir
    ? read.filter((entry) => jetpack.exists(path.join(resolved.dir, entry)))
    : [];
  if (!shared.length) return;

  const carried = path.join(brandRoot, COMPANY_RESOLVED_DIR);
  written.push(COMPANY_RESOLVED_DIR);
  jetpack.remove(carried);
  for (const entry of shared) copyShared(path.join(resolved.dir, entry), path.join(carried, entry));
}

/**
 * The target names whose backend code a brand's builds read off the company tree. A project used
 * alone has no targets: a backend reads the code kept for `backend`, any other framework none.
 * @param {string} brandRoot - The brand (or standalone-project) root.
 * @returns {string[]}
 */
function codeTargets(brandRoot) {
  const names = listTargetPackages({ brandRoot }).map(({ name }) => name);
  const { id, framework } = targetType('backend');
  const isBackendAlone = names.length === 0 && frameworkPackagesOf(brandRoot).some(({ name }) => name === framework);

  return isBackendAlone ? [id] : names;
}

/**
 * Copy one shared file or folder of the company for the snapshot, which takes it past every ignore
 * rule. So an env file in it is left out here, and a link stays a link: what it leads to stays home.
 * @param {string} from - The company's file or folder.
 * @param {string} to - Where it goes.
 */
function copyShared(from, to) {
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, filter: (file) => !isEnvFile(path.basename(file)) });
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
  const entry = git('ls-tree', '--full-tree', tree, '--', prefix);
  const match = entry.match(/^\d+ tree ([0-9a-f]+)\t/);

  if (!match) {
    throw new Error(`Could not read the brand folder ${prefix} out of the snapshot tree (got: ${entry || 'nothing'})`);
  }

  return match[1];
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
    throw await fail(response, (detail) => `Could not read ${owner}/${repo}'s default branch ${detail}. Nothing is pushed before it is known.`);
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
 * default, and the next web deploy's push would wipe the workflows composed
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

  await pollUntil({
    attempts,
    delayMs,
    check: async (attempt) => {
      const response = await fetchFn(url, { headers: ghHeaders(token) });
      if (response.status === 200) return true;

      if (logger) logger.log(`[${attempt}/${attempts}] ${workflow} is not registered on ${owner}/${repo} yet...`);
      return false;
    },
    failure: (seconds) => `${workflow} is still not registered on ${owner}/${repo} (pushed to ${ref}) ${seconds}s after the push. GitHub indexes a pushed workflow within seconds, so this is a push that did not carry the file, or a repo whose default branch is not where the workflow landed. Check https://github.com/${owner}/${repo}/actions`,
  });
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

  await pollUntil({
    attempts,
    delayMs,
    check: async (attempt) => {
      const response = await fetchFn(url, { headers: ghHeaders(token) });

      // A ref GitHub has not created yet (a first push) answers 404, which is a
      // miss like any other resolution that is not this run's.
      if (response.status !== 200) {
        last = `status ${response.status}`;
        if (logger) logger.log(`[${attempt}/${attempts}] ${owner}/${repo}#${ref} answered ${response.status}, waiting for ${shortSha(sha)}...`);
        return false;
      }

      const seen = ((await response.json()).object || {}).sha;
      if (seen === sha) return true;

      last = seen ? `sha ${seen}` : 'no sha at all';
      if (logger) logger.log(`[${attempt}/${attempts}] ${owner}/${repo}#${ref} still resolves to ${shortSha(seen)}, waiting for ${shortSha(sha)}...`);
      return false;
    },
    failure: (seconds) => `${owner}/${repo}#${ref} still does not carry the snapshot this deploy pushed (${sha}) ${seconds}s after the push: GitHub last reported ${last}. Dispatching now would build a tree this deploy did not push. Check https://github.com/${owner}/${repo}/commits/${ref}`,
  });
}

module.exports = {
  pushSnapshot,
  pushWorkflowFiles,
  composedWorkflowFiles,
  defaultBranchOf,
  healDefaultBranch,
  waitForWorkflow,
  waitForRef,
  SNAPSHOT_MESSAGE,
};
