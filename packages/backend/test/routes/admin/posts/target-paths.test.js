/**
 * Test: the CMS write routes commit INSIDE the web target's folder.
 *
 * In a brand monorepo the website lives at `targets/<name>/`, so a path composed
 * relative to the repo ROOT lands outside the site and never builds.
 *
 * These run the real handlers and read the request Octokit would have sent: the
 * tree the create route commits, the file the repo-content route writes, and
 * the workflow the publish dispatches. The last case runs a sandbox brand
 * shaped like the monorepo's own, built in a temp dir so the suite resolves
 * inside a published install too.
 */
const path = require('node:path');
const jetpack = require('fs-jetpack');

const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const createPost = loadHandler(require.resolve('../../../../dist/omega/routes/admin/post/post.js'));
const editPost = loadHandler(require.resolve('../../../../dist/omega/routes/admin/post/put.js'));
const writeContent = loadHandler(require.resolve('../../../../dist/omega/routes/admin/repo/content/post.js'));
const { omegaOn } = require('../../../lib/_staged-omega.js');
const {
  ADMIN_USER,
  cmsOmega,
  routeContext,
  jsonResponse,
  githubDouble,
  withGithub,
  imageResponse,
} = require('../../../lib/_cms-target-harness.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, applyEnv } = require('@omega.js/backend/test');

const ONE_WEBSITE = { web: { type: 'web' }, backend: { type: 'backend' } };
const TWO_WEBSITES = { web: { type: 'web' }, community: { type: 'web' }, backend: { type: 'backend' } };

// Fixed, so the composed year is the same everywhere the case runs
const NOW = '2026-01-15T12:00:00.000Z';

// New Year's Day in UTC, still New Year's Eve in Los Angeles
const NEW_YEAR = '2026-01-01T03:00:00.000Z';

const POST_SETTINGS = {
  title: 'A Post',
  url: 'a-post',
  description: 'A post about posting',
  headerImageURL: 'https://images.unsplash.com/photo-1',
  body: 'The body of the post.',
  postPath: 'guest',
  id: 1234,
};

/** Run the create route for a brand with these targets, returning what it sent and what GitHub saw. */
async function createAgainst(targets, overrides, now = NOW) {
  const github = githubDouble();
  const omega = await cmsOmega(targets);
  const { ctx, sent } = routeContext(omega, { now });
  const settings = { ...POST_SETTINGS, ...overrides };

  // The header image sits on somebody else's host, answered at the same fetch seam
  const githubFetch = github.fetch;
  github.fetch = (url, init) => (String(url).startsWith(settings.headerImageURL) ? imageResponse() : githubFetch(url, init));

  await withGithub(github, () => createPost({ ctx, omega, user: ADMIN_USER, data: settings, analytics: { event() {} } }));

  return { sent, calls: github.calls, settings: settings };
}

/** Run the edit route on a one-website brand over an `existing` post, returning what it sent and what GitHub saw. */
async function editAgainst(existing, overrides) {
  const github = githubDouble();
  const omega = await cmsOmega(ONE_WEBSITE);
  const { ctx, sent } = routeContext(omega);

  // The route reads the existing post through the backend's own content route, a server of its own
  const githubFetch = github.fetch;
  github.fetch = async (url, init) => (String(url).includes('/omega/content/post') ? jsonResponse(200, existing) : githubFetch(url, init));

  await withGithub(github, () => editPost({ ctx, omega, user: ADMIN_USER, data: { url: 'a-post', body: 'The edited body.', ...overrides }, analytics: { event() {} } }));

  return { sent, calls: github.calls };
}

/** The tree the create route committed: `[{ path }]`. */
function committedTree(calls) {
  const tree = calls.find((call) => call.url.endsWith('/git/trees'));

  return tree ? tree.body.tree : [];
}

/** Run the repo-content route on an instance, returning what it sent and what GitHub saw. */
async function writeAgainst(omega, settings) {
  const github = githubDouble();
  const { ctx, sent } = routeContext(omega);

  await withGithub(github, () => writeContent({ ctx, omega, user: ADMIN_USER, data: settings, analytics: { event() {} } }));

  return { sent, calls: github.calls, settings: settings };
}

/** The path the repo-content route wrote to. */
function writtenPath(calls) {
  const put = calls.find((call) => call.method === 'PUT' && call.url.includes('/contents/'));

  return put ? decodeURIComponent(put.url.split('/contents/')[1]) : null;
}

describe('CMS routes: every commit lands inside the web target', () => {
  test('create-commits-the-post-and-its-images-under-the-target', async () => {
    const run = await createAgainst(ONE_WEBSITE);

    assert.strictEqual(run.sent.code, 200, `the create should succeed, got ${run.sent.code}: ${JSON.stringify(run.sent.body)}`);

    const paths = committedTree(run.calls).map((item) => item.path);
    assert.strictEqual(paths.length, 2, `one header image and one post, got ${JSON.stringify(paths)}`);
    // The date in the filename is the post's own (yesterday, in UTC), so the
    // FOLDER is what this pins: the target, then the site-relative path.
    assert.match(paths[1], /^targets\/web\/src\/_posts\/2026\/guest\/\d{4}-\d{2}-\d{2}-a-post\.md$/, `the post lands in the target's own _posts folder, got ${paths[1]}`);
    assert.match(paths[0], /^targets\/web\/src\/assets\/images\/blog\/post-1234\//, 'the header image lands in the target\'s own assets folder');
    assert.strictEqual(run.settings.target, 'web', 'the response records which website the post belongs to');
  });

  test('create-publishes-the-target-own-workflow', async () => {
    // The dispatch has to name the target too, because a brand
    // monorepo composes one workflow per target.
    const run = await createAgainst(ONE_WEBSITE);
    const dispatch = run.calls.find((call) => call.url.includes('/actions/workflows/'));

    assert.ok(dispatch, 'a create dispatches the site build unless deploy: false');
    assert.match(dispatch.url, /\/actions\/workflows\/web-build\.yml\/dispatches$/, `the web target's composed workflow is the one dispatched, got ${dispatch && dispatch.url}`);
    assert.strictEqual(run.settings.deployDispatched, true);
  });

  test('create-writes-into-the-named-target-when-the-brand-runs-several', async () => {
    const run = await createAgainst(TWO_WEBSITES, { target: 'community' });

    assert.strictEqual(run.sent.code, 200, `the create should succeed, got ${run.sent.code}: ${JSON.stringify(run.sent.body)}`);

    const paths = committedTree(run.calls).map((item) => item.path);
    assert.match(paths[1], /^targets\/community\/src\/_posts\/2026\/guest\/\d{4}-\d{2}-\d{2}-a-post\.md$/);
    assert.match(paths[0], /^targets\/community\/src\/assets\/images\/blog\/post-1234\//);

    const dispatch = run.calls.find((call) => call.url.includes('/actions/workflows/'));
    assert.match(dispatch.url, /\/actions\/workflows\/community-build\.yml\/dispatches$/, 'the second website publishes through its own workflow');
  });

  test('create-refuses-an-unnamed-target-when-the-brand-runs-several', async () => {
    const run = await createAgainst(TWO_WEBSITES);

    assert.strictEqual(run.sent.code, 400, 'two websites and no name is the caller\'s error');
    assert.match(run.sent.body, /Missing required parameter: target/);
    assert.match(run.sent.body, /\[web, community\]/, 'the refusal names the websites to choose from');
    assert.strictEqual(run.calls.length, 0, 'nothing may reach GitHub before the target is known');
  });

  test('edit-writes-the-post-back-to-the-path-it-was-read-from', async () => {
    const existing = { path: 'targets/web/src/_posts/2025/guest/2025-12-30-a-post.md', sha: 'file-sha', frontmatter: 'title: A Post' };
    const { sent, calls } = await editAgainst(existing);

    assert.strictEqual(sent.code, 200, `the edit should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(writtenPath(calls), existing.path, 'its own year and folder, whatever today is');
  });

  test('repo-content-writes-the-site-relative-path-inside-the-target', async () => {
    const run = await writeAgainst(await cmsOmega(ONE_WEBSITE), { path: 'src/assets/data/authors.json', content: '{}' });

    assert.strictEqual(run.sent.code, 200, `the write should succeed, got ${run.sent.code}: ${JSON.stringify(run.sent.body)}`);
    assert.strictEqual(writtenPath(run.calls), 'targets/web/src/assets/data/authors.json');
    assert.strictEqual(run.settings.path, 'src/assets/data/authors.json', 'the caller\'s path stays site-relative');
    assert.strictEqual(run.settings.repoPath, 'targets/web/src/assets/data/authors.json', 'the response says where it landed');
    assert.strictEqual(run.settings.target, 'web');
  });

  test('repo-content-refuses-an-unnamed-target-when-the-brand-runs-several', async () => {
    const run = await writeAgainst(await cmsOmega(TWO_WEBSITES), { path: 'src/assets/data/authors.json', content: '{}' });

    assert.strictEqual(run.sent.code, 400);
    assert.match(run.sent.body, /\[web, community\]/);
    assert.strictEqual(run.calls.length, 0, 'nothing may reach GitHub before the target is known');
  });

  test('the-sandbox-brand-config-lands-under-targets-web', async () => {
    // A sandbox brand shaped like the monorepo's own (a brand layer naming both
    // targets, a backend LOCAL layer under targets/backend), booted from its
    // backend target and run through the real route. Built here, not read out
    // of brands/: a published install ships no such tree.
    const root = mkTmp('cms-sandbox-brand-');
    const sandbox = path.join(root, 'targets', 'backend');

    jetpack.write(path.join(root, 'config', 'omega.json5'), `{
          brand: { id: 'sandbox-brand', name: 'Sandbox Brand', url: 'https://sandbox-brand.example.com' },
          repo: { provider: 'github', owner: 'Demo-Org' },
          targets: { web: { type: 'web' }, backend: { type: 'backend' } },
        }`);
    jetpack.write(path.join(sandbox, 'config', 'omega.json5'), `{
          targets: { backend: { blog: { enabled: false } } },
        }`);

    jetpack.write(path.join(sandbox, 'package.json'), { name: 'sandbox-backend', version: '1.0.0' });

    const omega = omegaOn({ cwd: sandbox }, ownEnv({ OMEGA_HOME: mkTmp('cms-sandbox-home-') }));
    const run = await writeAgainst(omega, { path: 'src/_posts/2026/guest/2026-01-14-a-post.md', content: 'post' });

    assert.strictEqual(run.sent.code, 200, `the write should succeed, got ${run.sent.code}: ${JSON.stringify(run.sent.body)}`);
    assert.match(writtenPath(run.calls), /^targets\/web\//, `the sandbox brand's post must land inside its web target, got ${writtenPath(run.calls)}`);
  });
});

describe('CMS routes: only a "# <title>" heading line of its own leaves the body', () => {
  const EXISTING = { path: 'targets/web/src/_posts/2025/guest/2025-12-30-a-post.md', sha: 'file-sha', frontmatter: 'title: A Post' };
  const ROUTES = {
    create: (overrides) => createAgainst(ONE_WEBSITE, overrides),
    edit: (overrides) => editAgainst(EXISTING, overrides),
  };

  for (const [named, routes, title, body, kept] of [
    ['a heading equal to the title goes, case ignored', ['create', 'edit'], 'A Post', '# a post\n\nThe body.', 'The body.'],
    ['a title holding regex characters is matched as written', ['create', 'edit'], 'What (is', '# What (is\n\nThe body.', 'The body.'],
    ['a heading that only starts with the title stays', ['create', 'edit'], 'A Post', '# A Post Mortem\n\nThe body.', '# A Post Mortem\n\nThe body.'],
    ['a section heading repeating the title stays', ['create', 'edit'], 'Intro', '## Intro\n\nThe body.', '## Intro\n\nThe body.'],
    // A title left out resolves to '', and a create without one is refused
    ['no title strips nothing', ['edit'], '', '## Intro\n\nThe body.', '## Intro\n\nThe body.'],
  ]) {
    for (const route of routes) {
      test(`${route}: ${named}`, async () => {
        const { sent } = await ROUTES[route]({ title, body });

        assert.strictEqual(sent.code, 200, `the ${route} should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
        assert.strictEqual(sent.body.body, kept);
      });
    }
  }
});

describe('CMS routes: a post\'s date and year folder are the UTC ones', () => {
  test('create-dates-the-post-and-picks-its-folder-in-utc', async (t) => {
    // The zone belongs to the whole process, so the case sets it and puts it back
    t.after(applyEnv({ TZ: 'America/Los_Angeles' }));
    const run = await createAgainst(ONE_WEBSITE, {}, NEW_YEAR);

    assert.strictEqual(run.sent.code, 200, `the create should succeed, got ${run.sent.code}: ${JSON.stringify(run.sent.body)}`);
    assert.strictEqual(committedTree(run.calls).map((item) => item.path)[1], 'targets/web/src/_posts/2026/guest/2025-12-31-a-post.md', 'the 2026 folder, dated the UTC day before, though Los Angeles is still in 2025');
  });
});
