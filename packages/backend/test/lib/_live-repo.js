/**
 * The one repo a live GitHub case writes to: `<account>/omega-live-test-omega`, of a brand
 * that has no website, no workflow and no deploy. What a cut-off run leaves there can go
 * nowhere, and the next case's seed clears it, so no case deletes what it wrote.
 * `_`-prefixed: a helper, never a suite.
 */
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { Octokit } = require('@octokit/rest');
const { SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { SNAPSHOT_REF } = require('../../dist/vendor/devkit/deploy.js');
const { sourceRepo } = require('./_shared-config.js');
const { STAND_IN_TOKEN, callOf } = require('./_cms-target-harness.js');

/** The live brand's id, the same whatever brand the run boots on. */
const LIVE_BRAND_ID = 'omega-live-test';

/** The two branches the CMS routes write, as `read` takes them: the default one, then the deploy one. */
const LIVE_BRANCHES = [undefined, SNAPSHOT_REF];

/** The repo's description, the sign that it was made for this: a repo without it is never cleared. */
const MARK = 'The live test repo of @omega.js/backend. Every live case clears it first.';

const README = `${MARK} No website is built from it.\n`;

/** What GitHub answers, or null for a 404. */
function orNull(request) {
  return request.catch((e) => {
    if (e.status === 404) return null;
    throw e;
  });
}

/**
 * The repo's default branch, the repo made first when GitHub has none. A repo of this name
 * that was not made for this is refused: a clear has no way back.
 *
 * @param {object} octokit - The signed-in client.
 * @param {{ owner: string, name: string, slug: string }} source - The repo, as sourceRepo() names it.
 * @returns {Promise<string>} The branch.
 * @throws {Error} For a repo made for something else, or when the token may not make it, with the command that does by hand.
 */
async function defaultBranch(octokit, { owner, name, slug }) {
  const found = await orNull(octokit.rest.repos.get({ owner, repo: name }));
  if (found) {
    // GitHub answers for a renamed repo under its old name too, so the name is checked with the rest
    const own = found.data.full_name === slug && found.data.private && found.data.description === MARK;
    assert.ok(own, `${slug} was not made for the live tests, so they never clear it. Rename it, and the next run makes one of its own`);

    return found.data.default_branch;
  }

  try {
    // `auto_init` gives it a first commit: GitHub takes no tree in an empty repo
    const made = await octokit.rest.repos.createForAuthenticatedUser({ name, description: MARK, private: true, auto_init: true });

    return made.data.default_branch;
  } catch (e) {
    throw new Error(`Could not make ${slug}: ${e.message}. Make it once by hand: gh repo create ${slug} --private --add-readme --description "${MARK}"`, { cause: e });
  }
}

/** Look until GitHub shows what a write did: right after one it may still answer what was there. */
async function shown(look, message) {
  const end = Date.now() + SPAWN_TIMEOUT;

  while (!(await look())) {
    if (Date.now() >= end) throw new Error(message);
    await delay(500);
  }
}

/**
 * Put a branch at this commit, the branch made when the repo has none, and wait until GitHub
 * shows it.
 *
 * @param {object} octokit - The signed-in client.
 * @param {{ owner: string, repo: string }} at - The repo.
 * @param {string} branch - The branch.
 * @param {string} sha - The commit.
 * @returns {Promise<void>}
 */
async function moveBranch(octokit, at, branch, sha) {
  if (await orNull(octokit.rest.git.getRef({ ...at, ref: `heads/${branch}` }))) {
    // Forced: the new commit does not come after the old one
    await octokit.rest.git.updateRef({ ...at, ref: `heads/${branch}`, sha, force: true });
  } else {
    await octokit.rest.git.createRef({ ...at, ref: `refs/heads/${branch}`, sha });
  }

  await shown(
    async () => (await orNull(octokit.rest.repos.getBranch({ ...at, branch })))?.data.commit.sha === sha,
    `GitHub still shows an older commit on ${branch}`,
  );
}

/**
 * Delete every branch but these, and wait until GitHub shows them gone.
 *
 * @param {object} octokit - The signed-in client.
 * @param {{ owner: string, repo: string }} at - The repo.
 * @param {string[]} kept - The branches that stay.
 * @returns {Promise<void>}
 */
async function deleteOtherBranches(octokit, at, kept) {
  const others = async () => (await octokit.paginate(octokit.rest.repos.listBranches, { ...at, per_page: 100 }))
    .map(({ name }) => name)
    .filter((name) => !kept.includes(name));

  for (const name of await others()) {
    await octokit.rest.git.deleteRef({ ...at, ref: `heads/${name}` });
  }

  await shown(async () => (await others()).length === 0, 'GitHub still shows a branch an earlier case left');
}

/**
 * Clear the live repo: its two branches at one new commit, holding a README and the case's own
 * files alone, and no other branch, however an earlier run ended.
 *
 * @param {Object<string, string>} [files] - The files the case starts from, as `{ path: text }`.
 * @returns {Promise<{ brand: { id: string, owner: string }, repo: string, github: { fetch: Function, calls: Array<object> }, read: function(string, string=): Promise<Buffer|null> }>}
 *   `brand` and `github` are what the CMS harness takes, `github` the real one with its calls recorded;
 *   `repo` is the live repo's name;
 *   `read(path, branch)` is a file's bytes on a branch, the default one unless named, or null
 * @throws {Error} With no token of the run's own, or when the repo is not one of these and cannot be made.
 */
async function seedLiveRepo(files = {}) {
  const token = process.env.GH_TOKEN;
  assert.ok(token && token !== STAND_IN_TOKEN, 'The live GitHub cases need GH_TOKEN');

  const octokit = new Octokit({ auth: token });
  const { data: account } = await octokit.rest.users.getAuthenticated();
  const brand = { id: LIVE_BRAND_ID, owner: account.login };
  const source = sourceRepo({ brand, repo: { provider: 'github', owner: brand.owner } });
  const at = { owner: source.owner, repo: source.name };
  const main = await defaultBranch(octokit, source);

  const { data: tree } = await octokit.rest.git.createTree({
    ...at,
    tree: Object.entries({ 'README.md': README, ...files }).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content })),
  });
  const { data: commit } = await octokit.rest.git.createCommit({ ...at, message: 'test: the start of a live case', tree: tree.sha, parents: [] });

  await moveBranch(octokit, at, main, commit.sha);
  await moveBranch(octokit, at, SNAPSHOT_REF, commit.sha);
  await deleteOtherBranches(octokit, at, [main, SNAPSHOT_REF]);

  const realFetch = globalThis.fetch;
  const calls = [];

  return {
    brand,
    repo: source.name,
    github: {
      calls,
      fetch: (url, init) => {
        calls.push(callOf(url, init));

        return realFetch(url, init);
      },
    },
    read: async (path, branch) => {
      const file = await orNull(octokit.rest.repos.getContent({ ...at, path, ref: branch }));
      if (!file) return null;

      // The contents API leaves out the bytes of a file over 1 MB, and a blob never does
      const { data: blob } = await octokit.rest.git.getBlob({ ...at, file_sha: file.data.sha });

      return Buffer.from(blob.content, 'base64');
    },
  };
}

/**
 * The live repo in place of one whose name is fixed in shipped code, at the test's own fetch:
 * a request for that repo goes to the live one, and any other stops the case before it leaves.
 *
 * @param {object} live - What seedLiveRepo() answered.
 * @param {string} slug - The repo it stands in for, `<owner>/<name>`.
 * @returns {{ fetch: function(string, object=): Promise<Response>, calls: Array<object> }} The fetch, and each call it sent on.
 */
function inPlaceOf({ brand, repo, github }, slug) {
  const own = `${brand.owner}/${repo}`;
  const addressOf = (name) => `https://api.github.com/repos/${name}`;
  // The slash keeps a repo whose name only starts the same out of it
  const isFor = (name, url) => `${url}/`.startsWith(`${addressOf(name)}/`);

  return {
    calls: github.calls,
    fetch: async (url, init) => {
      const { href } = new URL(url);
      const target = isFor(slug, href) ? `${addressOf(own)}${href.slice(addressOf(slug).length)}` : href;

      assert.ok(isFor(own, target), `A live case may reach ${own} alone, got ${href}`);

      return github.fetch(target, init);
    },
  };
}

module.exports = { LIVE_BRAND_ID, LIVE_BRANCHES, seedLiveRepo, inPlaceOf };
