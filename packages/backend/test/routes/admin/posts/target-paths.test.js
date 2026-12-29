/**
 * Test: the CMS write routes commit INSIDE the web target's folder.
 *
 * In a brand monorepo the website lives at `targets/<name>/`, so a path composed
 * relative to the repo ROOT lands outside the site and never builds.
 *
 * These run the real handlers and read the request Octokit would have sent: the
 * tree a create and an edit commit, the file the repo-content route writes, what the
 * delete route takes away, and the workflow each dispatches. One case runs a sandbox brand
 * shaped like the monorepo's own, built in a temp dir so the suite resolves
 * inside a published install too.
 */
const path = require('node:path');
const jetpack = require('fs-jetpack');

const { omegaOn } = require('../../../lib/_staged-omega.js');
const {
  DEPLOYED,
  ONE_WEBSITE,
  TWO_WEBSITES,
  EXISTING_POST,
  POST_SETTINGS,
  answerOf,
  answeredAs,
  cmsOmega,
  githubDouble,
  postFile,
  readAgainst,
  createAgainst,
  editAgainst,
  writeAgainst,
  runAgainst,
  deleteAgainst,
} = require('../../../lib/_cms-target-harness.js');
const { githubRepo, headOf, isBuild, isRepo, isWrite, refuse } = require('../../../lib/_github-repo.js');
const { LIVE_BRAND_ID } = require('../../../lib/_live-repo.js');
const { SNAPSHOT_REF } = require('../../../../dist/vendor/devkit/deploy.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, applyEnv } = require('@omega.js/backend/test');

// New Year's Day in UTC, still New Year's Eve in Los Angeles
const NEW_YEAR = '2026-01-01T03:00:00.000Z';

/** The tree a create or an edit committed: `[{ path }]`. */
function committedTree(calls) {
  const tree = calls.find((call) => call.url.endsWith('/git/trees'));

  return tree ? tree.body.tree : [];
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
    const github = githubDouble();

    await assert.rejects(createAgainst(TWO_WEBSITES, {}, { github }), { code: 400, message: /Missing required parameter: target.*\[web, community\]/s }, 'the caller\'s error, naming the websites to choose from');
    assert.strictEqual(github.calls.length, 0, 'nothing may reach GitHub before the target is known');
  });

  // Its twin on a local backend is in local.test.js
  for (const postPath of ['../../../../../.github/workflows', 'guest/../..', 'a//b', '/guest', 'guest/', './guest', 'a/./b']) {
    test(`create refuses the postPath ${postPath} with a 400, before a picture is downloaded or GitHub is asked`, async () => {
      const github = githubDouble();

      await assert.rejects(createAgainst(ONE_WEBSITE, { postPath }, { github }), { code: 400, message: 'Invalid path: it must stay inside targets/web' });
      assert.deepStrictEqual([github.pictures, github.calls], [[], []]);
    });
  }

  test('create-with-an-empty-postPath-answers-the-path-the-list-and-the-delete-know-it-by', async () => {
    const { sent, calls } = await createAgainst(ONE_WEBSITE, { postPath: '' });
    const file = 'targets/web/src/_posts/2026/2026-01-14-a-post.md';

    assert.strictEqual(sent.code, 200, `the create should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.deepStrictEqual([sent.body.path, committedTree(calls).at(-1).path], [file, file]);
  });

  test('edit-writes-the-post-back-to-the-path-it-was-read-from', async () => {
    const { sent, calls } = await editAgainst(EXISTING_POST);

    assert.strictEqual(sent.code, 200, `the edit should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.deepStrictEqual(committedTree(calls).map((item) => item.path), [EXISTING_POST], 'its own year and folder, whatever today is');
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
    const github = githubDouble();
    const omega = await cmsOmega(TWO_WEBSITES);

    await assert.rejects(writeAgainst(omega, { path: 'src/assets/data/authors.json', content: '{}' }, { github }), { code: 400, message: /\[web, community\]/ });
    assert.strictEqual(github.calls.length, 0, 'nothing may reach GitHub before the target is known');
  });

  test('delete-takes-the-post-and-its-images-from-the-named-target-alone', async () => {
    // The two websites hold a post of the same name with the same id, each with its own picture
    const [web, community] = ['web', 'community'].map((target) => ({
      [`targets/${target}/src/_posts/2026/guest/2026-01-14-a-post.md`]: postFile(),
      [`targets/${target}/src/assets/images/blog/post-1234/a-post.jpg`]: `The picture on ${target}`,
    }));
    const github = githubRepo({ main: { ...web, ...community }, [SNAPSHOT_REF]: { ...web, ...community } });
    const [path] = Object.keys(community);
    const run = await deleteAgainst(TWO_WEBSITES, { path, target: 'community' }, { github });

    assert.deepStrictEqual(answerOf(run), { code: 200, body: { path, target: 'community', deleted: true, deployDispatched: true } });
    assert.deepStrictEqual([github.files('main'), github.files(SNAPSHOT_REF)], [web, web]);
    assert.deepStrictEqual(run.calls.filter(isBuild).map(({ url }) => url.split('/actions/workflows/')[1]), ['community-build.yml/dispatches']);
  });

  test('delete-refuses-an-unnamed-or-unknown-target-when-the-brand-runs-several', async () => {
    for (const [target, message] of [[undefined, /Missing required parameter: target.*\[web, community\]/], ['blog', /Unknown target "blog".*\[web, community\]/]]) {
      const run = await deleteAgainst(TWO_WEBSITES, { path: EXISTING_POST, target }, { github: githubRepo({ main: { [EXISTING_POST]: postFile() } }) });

      assert.strictEqual(run.sent.code, 400);
      assert.match(run.sent.body, message);
      assert.deepStrictEqual(run.calls, [], 'nothing may reach GitHub before the target is known');
    }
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

    const omega = omegaOn({ cwd: sandbox }, ownEnv({ ...DEPLOYED, OMEGA_HOME: mkTmp('cms-sandbox-home-') }));
    const run = await writeAgainst(omega, { path: 'src/_posts/2026/guest/2026-01-14-a-post.md', content: 'post' });

    assert.strictEqual(run.sent.code, 200, `the write should succeed, got ${run.sent.code}: ${JSON.stringify(run.sent.body)}`);
    assert.match(writtenPath(run.calls), /^targets\/web\//, `the sandbox brand's post must land inside its web target, got ${writtenPath(run.calls)}`);
  });
});

describe('CMS routes: the live brand\'s writes reach its own repo and no website\'s', () => {
  const brand = { id: LIVE_BRAND_ID, owner: 'the-account' };

  for (const [route, run] of Object.entries({
    create: () => createAgainst(ONE_WEBSITE, {}, { brand }),
    edit: () => editAgainst(EXISTING_POST, {}, { brand }),
    'repo content': async () => writeAgainst(await cmsOmega(ONE_WEBSITE, brand), { path: 'src/assets/data/authors.json', content: '{}' }),
  })) {
    test(`the ${route} route`, async () => {
      const { sent, calls } = await run();
      const writes = calls.filter((call) => call.method !== 'GET').map((call) => call.url);

      assert.strictEqual(sent.code, 200, `the ${route} should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
      assert.notStrictEqual(writes.length, 0, 'something is written');
      assert.deepStrictEqual(writes.filter((url) => !url.startsWith('https://api.github.com/repos/the-account/omega-live-test-omega/')), [], 'and nothing outside the live repo');
    });
  }
});

describe('CMS routes: the address names the one post that is written', () => {
  test('edit-asks-the-read-for-the-address-as-it-was-sent', async () => {
    const url = 'https://acme.com/blog/my-blog/';
    const { sent, asked } = await editAgainst('targets/web/src/_posts/2026/guest/2026-01-02-my-blog.md', { url });

    assert.strictEqual(asked, url);
    assert.strictEqual(sent.code, 200, `the edit should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(sent.body.url, url, 'the answer carries it too');
  });

  test('edit-of-a-missing-post-leaves-the-one-with-a-longer-name-alone', async () => {
    const { sent, calls } = await editAgainst('targets/web/src/_posts/2026/guest/2026-01-02-seo-tips-2.md', { url: 'https://acme.com/blog/seo-tips' });

    assert.strictEqual(sent.code, 404, `got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.deepStrictEqual(calls.filter((call) => call.method !== 'GET'), [], 'nothing is written');
  });

  for (const [url, file] of [
    ['seo-blog/tips', 'seo-blog-tips.md'],
    ['blog/my-post', 'my-post.md'],
  ]) {
    test(`create drops a leading "blog/" alone: ${url} is written to ${file}`, async () => {
      const run = await createAgainst(ONE_WEBSITE, { url });

      assert.strictEqual(run.sent.code, 200, `the create should succeed, got ${run.sent.code}: ${JSON.stringify(run.sent.body)}`);
      assert.strictEqual(path.basename(committedTree(run.calls)[1].path).replace(/^\d{4}-\d{2}-\d{2}-/, ''), file);
    });
  }
});

describe('CMS routes: the default branch is the one GitHub names', () => {
  const POST = 'targets/web/src/_posts/2026/guest/2026-01-14-a-post.md';
  const REST = { 'README.md': 'The brand.' };

  for (const [named, branch, beside] of [
    ['main, with an old master beside it', 'main', 'master'],
    ['master, with a main beside it', 'master', 'main'],
    ['one of another name', 'trunk', null],
  ]) {
    test(`${named}: a post is made, read, edited and deleted there, and on the deploy branch`, async () => {
      const github = githubRepo({ [branch]: REST, ...(beside && { [beside]: REST }), [SNAPSHOT_REF]: REST });
      const head = beside && github.head(beside);
      const ask = async (file, data) => {
        const { code, body } = answerOf(await runAgainst(file, ONE_WEBSITE, data, { github }));
        assert.strictEqual(code, 200, `${file}: ${JSON.stringify(body)}`);

        return body;
      };
      const holds = () => [branch, SNAPSHOT_REF].map((name) => github.files(name)[POST]?.split('---\n').pop().trim());

      await ask('admin/posts/post.js', POST_SETTINGS);
      assert.deepStrictEqual(holds(), Array(2).fill('The body of the post.'));

      const url = 'https://acme.com/blog/a-post';
      await ask('admin/posts/put.js', { url, body: 'The new words.' });
      assert.deepStrictEqual(holds(), Array(2).fill('The new words.'));
      assert.strictEqual((await ask('content/posts/get.js', { url })).body, 'The new words.');

      assert.strictEqual((await ask('admin/posts/delete.js', { path: POST })).deleted, true);
      assert.deepStrictEqual([branch, SNAPSHOT_REF].map(github.files), [REST, REST]);
      assert.strictEqual(beside && github.head(beside), head, 'the other branch is no part of it');
    });
  }

  for (const [named, matches] of [['name', isRepo], ['head', headOf('main')]]) {
    test(`its ${named}, which GitHub refuses to say, is a 500 with the reason, and nothing is written`, async () => {
      const github = answeredAs(githubDouble(), matches, refuse(401, 'Bad credentials'));
      const { sent, calls } = await createAgainst(ONE_WEBSITE, {}, { github });

      assert.strictEqual(sent.code, 500, JSON.stringify(sent.body));
      assert.ok(sent.body.includes('Bad credentials'), sent.body);
      assert.deepStrictEqual(calls.filter(isWrite), []);
    });
  }
});

describe('CMS routes: the file a create writes', () => {
  /** Create a post, and answer its file as it was committed: `{ file, text }`. */
  const createdPost = async (words) => {
    const { sent, calls } = await createAgainst(ONE_WEBSITE, words);

    assert.strictEqual(sent.code, 200, `the create should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);

    // The post itself is the last file written, after its pictures
    const blob = calls.filter((call) => call.url.endsWith('/git/blobs')).at(-1);

    return { file: committedTree(calls).at(-1).path, text: Buffer.from(blob.body.content, 'base64').toString() };
  };

  test('a post of plain words has them as they are', async () => {
    const { text } = await createdPost({ layout: 'blueprint/blog/post', author: 'ada', tags: ['one', 'two'], categories: [], source: 'https://news.test/story' });

    assert.deepStrictEqual(text.split('\n'), [
      '---',
      'layout: blueprint/blog/post',
      '',
      'post:',
      '  title: "A Post"',
      '  description: "A post about posting"',
      '  author: ada',
      '  id: 1234',
      '  tags: ["one","two"]',
      '  categories: []',
      '  source: https://news.test/story',
      '---',
      '',
      'The body of the post.',
      '',
    ]);
  });

  test('words YAML has a use for are read back as they were sent', async () => {
    const words = { title: 'Say "hi": the C:\\new folder', description: 'A "quoted" word: and a \\ too', author: '@ada', source: 'News: a "site"' };
    const { file, text } = await createdPost(words);
    const { body: { title, description, author, source, id } } = answerOf(await readAgainst(ONE_WEBSITE, { url: 'https://acme.com/blog/a-post' }, githubDouble({ contents: { [file]: text } })));

    // A delete finds the post's pictures by the id, which one unreadable word would hide
    assert.deepStrictEqual({ title, description, author, source, id }, { ...words, id: 1234 });
  });

  for (const field of ['title', 'description']) {
    test(`a ${field} of blanks alone is none: a 400, and nothing is written`, async () => {
      const { sent, calls } = await createAgainst(ONE_WEBSITE, { [field]: ' \t ' });

      assert.strictEqual(sent.code, 400, JSON.stringify(sent.body));
      assert.deepStrictEqual(calls.filter(isWrite), []);
    });
  }
});

describe('CMS routes: only a "# <title>" heading line of its own leaves the body', () => {
  const ROUTES = {
    create: (overrides) => createAgainst(ONE_WEBSITE, overrides),
    edit: (overrides) => editAgainst(EXISTING_POST, overrides),
  };

  for (const [named, routes, title, body, kept] of [
    ['a heading equal to the title goes, case ignored', ['create', 'edit'], 'A Post', '# a post\n\nThe body.', 'The body.'],
    ['a title holding regex characters is matched as written', ['create', 'edit'], 'What (is', '# What (is\n\nThe body.', 'The body.'],
    ['a heading that only starts with the title stays', ['create', 'edit'], 'A Post', '# A Post Mortem\n\nThe body.', '# A Post Mortem\n\nThe body.'],
    ['a section heading repeating the title stays', ['create', 'edit'], 'Intro', '## Intro\n\nThe body.', '## Intro\n\nThe body.'],
    // A create without one is refused. The edited post is named "A Post"
    ['no title strips nothing', ['edit'], undefined, '# A Post\n\nThe body.', '# A Post\n\nThe body.'],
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
    const run = await createAgainst(ONE_WEBSITE, {}, { now: NEW_YEAR });

    assert.strictEqual(run.sent.code, 200, `the create should succeed, got ${run.sent.code}: ${JSON.stringify(run.sent.body)}`);
    assert.strictEqual(committedTree(run.calls).map((item) => item.path)[1], 'targets/web/src/_posts/2026/guest/2025-12-31-a-post.md', 'the 2026 folder, dated the UTC day before, though Los Angeles is still in 2025');
  });
});
