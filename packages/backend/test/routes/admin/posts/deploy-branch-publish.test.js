/**
 * Test: the admin publish writes to the DEPLOY branch and dispatches there.
 *
 * CI only ever builds `omega-deploy`, where the last local deploy left the framework
 * tarballs and the rewritten manifests. On the default branch the runner's install would
 * hit a `file:` spec naming a folder on the developer's machine, so the write goes to
 * both branches and the dispatch names the deploy one.
 *
 * All THREE writers are pinned: the post CREATE (a Git Trees commit), the post EDIT and
 * the content route (contents-API writes). The real routes run on a deployed backend, and
 * what GitHub's stand-in was sent is the assertion.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const {
  ONE_WEBSITE,
  POST_SETTINGS,
  EXISTING_POST,
  answerOf,
  answeredAs,
  githubDouble,
  jsonResponse,
  postsAt,
  runAgainst,
} = require('../../../lib/_cms-target-harness.js');
const { headOf, isBuild, refuse } = require('../../../lib/_github-repo.js');
const { SNAPSHOT_REF } = require('../../../../dist/vendor/devkit/deploy.js');

const create = (github) => runAgainst('admin/posts/post.js', ONE_WEBSITE, POST_SETTINGS, { github });
const edit = (github) => runAgainst('admin/posts/put.js', ONE_WEBSITE, { url: 'https://acme.com/blog/a-post', body: 'The new body.' }, { github });

/** A GitHub that holds the post an edit names. */
const withPost = () => githubDouble({ contents: postsAt(EXISTING_POST) });

/** The same GitHub, for a brand nobody has deployed locally yet. */
const undeployed = (github) => answeredAs(github, headOf(SNAPSHOT_REF), refuse(404, 'Not Found'));

/** Each file the contents API was told to write, its branch undefined on the default one. */
const writesIn = (calls) => calls
  .filter((call) => call.method === 'PUT')
  .map(({ url, body: { branch, sha, content } }) => ({ path: decodeURIComponent(url.split('/contents/')[1]), branch, sha, content: Buffer.from(content, 'base64').toString() }));

/** What the git-data API was sent, in order: the body of each blob, tree and commit, and each branch that moved. */
const commitsIn = (calls) => {
  const sent = (what) => calls.filter((call) => call.method === 'POST' && call.url.endsWith(`/git/${what}`)).map((call) => call.body);

  return {
    blobs: sent('blobs'),
    trees: sent('trees'),
    commits: sent('commits'),
    moved: calls.filter((call) => call.method === 'PATCH').map((call) => decodeURIComponent(call.url).split('/git/refs/heads/')[1]),
  };
};

/** What a run was answered, which must be a 200. */
function succeeded(run) {
  const { code, body } = answerOf(run);

  assert.strictEqual(code, 200, JSON.stringify(body));

  return body;
}

describe('admin publish: both branches written, the deploy branch dispatched', () => {
  test('dispatch: the ref is the DEPLOY branch, never the default one', async () => {
    const run = await create(githubDouble());

    assert.strictEqual(succeeded(run).deployDispatched, true);
    assert.deepStrictEqual(run.calls.filter(isBuild).map((call) => call.body.ref), [SNAPSHOT_REF], 'one dispatch, of the branch CI builds');
  });

  test('dispatch: no deploy branch yet is a LOUD failure, never a build of main', async () => {
    const run = await create(undeployed(githubDouble()));

    assert.strictEqual(succeeded(run).deployDispatched, false, 'the publish says the deploy did not happen');
    assert.deepStrictEqual(run.calls.filter(isBuild), [], 'no fallback to building the default branch');
    assert.ok(run.logs.some((line) => line.includes('no deploy branch yet: run omega deploy once from the brand')), run.logs.join('\n'));
  });

  test('the POST write lands on the default branch AND the deploy branch', async () => {
    // The two branches hold different commits, so the file's sha is read from the branch
    // being written, never carried over from the other
    const isOnDeploy = (call) => call.method === 'GET' && call.url.endsWith(`?ref=${SNAPSHOT_REF}`);
    const run = await edit(answeredAs(withPost(), isOnDeploy, () => jsonResponse(200, { sha: 'sha-on-deploy' })));
    const content = postsAt(EXISTING_POST)[EXISTING_POST].replace('The body of the post.', 'The new body.');

    assert.strictEqual(succeeded(run).deployBranch, true, 'the response says the deploy branch has it');
    assert.deepStrictEqual(writesIn(run.calls), [
      { path: EXISTING_POST, branch: undefined, sha: 'file-sha', content },
      { path: EXISTING_POST, branch: SNAPSHOT_REF, sha: 'sha-on-deploy', content },
    ], 'the record first');
  });

  test('the CONTENT write lands on the default branch AND the deploy branch', async () => {
    const run = await runAgainst('admin/repo/content/post.js', ONE_WEBSITE, { path: 'src/_data/x.json', content: '{"a":1}' }, { github: githubDouble() });
    const written = { path: 'targets/web/src/_data/x.json', sha: undefined, content: '{"a":1}' };

    assert.strictEqual(succeeded(run).deployBranch, true);
    assert.deepStrictEqual(writesIn(run.calls), [{ ...written, branch: undefined }, { ...written, branch: SNAPSHOT_REF }], 'a file neither branch holds yet is created on both');
  });

  // The CREATE route commits the article AND its images in ONE Git Trees
  // commit, so it reaches the deploy branch as a tree, not a file write.
  test('the CREATE commit lands on the default branch AND the deploy branch, reusing its blobs', async () => {
    const run = await create(githubDouble());
    const { blobs, trees, commits, moved } = commitsIn(run.calls);

    assert.strictEqual(succeeded(run).deployBranch, true, 'the response says the deploy branch has it');
    assert.strictEqual(blobs.length, 2, 'the post and its picture, each uploaded ONCE for both branches');
    assert.deepStrictEqual(moved, ['master', SNAPSHOT_REF], 'the record first, then the branch CI builds');

    // The deploy branch's commit is built on ITS head, never on the default
    // branch's: the two hold different history, and a tree off the wrong
    // base would deploy the other branch's files away.
    assert.deepStrictEqual(trees.map((tree) => tree.base_tree), ['tree-of-head-of-master', `tree-of-head-of-${SNAPSHOT_REF}`]);
    assert.deepStrictEqual(commits.map((commit) => commit.parents), [['head-of-master'], [`head-of-${SNAPSHOT_REF}`]]);
    assert.deepStrictEqual(trees[1].tree, trees[0].tree, 'the same blobs ride both trees');
    assert.strictEqual(commits[1].message, commits[0].message, 'and the same commit message');
  });

  test('no deploy branch: the CREATE commit stays on the default branch and says so', async () => {
    const run = await create(undeployed(githubDouble()));
    const { commits, moved } = commitsIn(run.calls);

    assert.strictEqual(succeeded(run).deployBranch, false);
    assert.deepStrictEqual([commits.length, moved], [1, ['master']], 'the record never depends on the deploy branch');
    assert.ok(run.logs.some((line) => line.includes('Run `omega deploy` once from the brand')), run.logs.join('\n'));
  });

  // Only a 404 means "no deploy branch". A token that cannot READ the ref
  // answers 401, and swallowing that would land the post on the default
  // branch alone with a warning naming the wrong fix.
  test('a 401 on the deploy-branch read PROPAGATES, never reads as no branch', async () => {
    const run = await edit(answeredAs(withPost(), headOf(SNAPSHOT_REF), refuse(401, 'Bad credentials')));
    const { code, body } = answerOf(run);

    assert.strictEqual(code, 500, 'a failure of GitHub\'s, which is no sign-out of the caller');
    assert.ok(body.includes('Bad credentials'), body);
    assert.deepStrictEqual(writesIn(run.calls).map(({ branch }) => branch), [undefined], 'the default branch still has the record');
  });

  test('no deploy branch: the write lands on the default branch alone and says so', async () => {
    const run = await edit(undeployed(withPost()));

    assert.strictEqual(succeeded(run).deployBranch, false, 'the response says the deploy branch missed it');
    assert.deepStrictEqual(writesIn(run.calls).map(({ branch }) => branch), [undefined], 'the record never depends on the deploy branch');
    assert.ok(run.logs.some((line) => line.includes('Run `omega deploy` once from the brand')), run.logs.join('\n'));
  });
});
