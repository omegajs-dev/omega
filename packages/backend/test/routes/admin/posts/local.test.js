/**
 * Test: the post and file routes on a backend that is not deployed
 *
 * A post tried out on a laptop must never reach the live website. So these routes keep what they
 * write in the website's `.omega/local-content/`, which git ignores, and read it from there before
 * the website's own folder. The real routes run on a brand in a temp folder, its backend where the
 * emulator runs it from, and GitHub's stand-in counts the calls: there must be none.
 *
 * Who may ask is in the suites beside this one, over the run's own backend, which is a local one.
 */
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, withEnv, writeTree, runOk } = require('@omega.js/backend/test');
const { ADMIN, ownBackend } = require('../../../lib/_request-lines.js');
const { omegaOn } = require('../../../lib/_staged-omega.js');
const {
  ONE_WEBSITE,
  PICTURE_HOST,
  POST_SETTINGS,
  answerOf,
  cmsOmega,
  githubDouble,
  pictureBytes,
  postFile,
  runOn,
} = require('../../../lib/_cms-target-harness.js');

/** A backend on this computer, as a normal test run and the emulator have it. */
const LOCAL = { OMEGA_ENVIRONMENT: 'testing', TEST_EXTENDED_MODE: undefined, GCLOUD_PROJECT: undefined };

/** Where the website lies in the brand, and where a local run keeps the website's files. */
const WEBSITE = 'targets/web';
const KEPT = `${WEBSITE}/.omega/local-content`;

/** The post POST_SETTINGS make and its one picture, from the website's folder. */
const POST = 'src/_posts/2026/guest/2026-01-14-a-post.md';
const PICTURE = 'src/assets/images/blog/post-1234/a-post.jpg';
const ADDRESS = 'https://acme.com/blog/a-post';

/** A post in the website's own folder, at the same address in a brand that did not make the other. */
const OWN = 'src/_posts/2025/guest/2025-12-30-a-post.md';

/** Every file under a folder, links left alone, as `{ path: text }`. */
function filesIn(folder) {
  const files = fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());

  return Object.fromEntries(files.map(({ parentPath, name }) => {
    const file = path.join(parentPath, name);

    return [path.relative(folder, file).replaceAll(path.sep, '/'), fs.readFileSync(file, 'latin1')];
  }));
}

/** The files of `filesIn()` under one of its folders, each from there. */
const under = (files, folder) => Object.fromEntries(Object.entries(files)
  .filter(([file]) => file.startsWith(`${folder}/`))
  .map(([file, text]) => [file.slice(folder.length + 1), text]));

/**
 * A brand on this computer, and its backend.
 *
 * @param {Object<string, string>} [files] - What the website holds, each path from its folder.
 * @param {object} [options] - `{ env }` vars of the backend beside LOCAL's, `{ repo }` false for a config with no `repo`.
 * @returns {object} `root`, `run(file, data)` one route as runOn() runs it, `pictures` each one downloaded, `all()` every file
 *   of the brand, `kept()` those a local run made, and `own()` the website's own, the last two from the website's folder.
 */
function localBrand(files = {}, { env, repo = true } = {}) {
  const config = { brand: { id: 'acme', name: 'Acme' }, ...(repo && { repo: { provider: 'github', owner: 'Acme-Org' } }), targets: ONE_WEBSITE };
  const root = writeTree({
    'config/omega.json5': JSON.stringify(config),
    'targets/backend/dist/package.json': '{ "name": "acme-backend", "version": "1.0.0" }',
    [`${WEBSITE}/package.json`]: '{ "name": "acme-web" }',
    ...Object.fromEntries(Object.entries(files).map(([file, text]) => [`${WEBSITE}/${file}`, text])),
  }, 'cms-local-brand-');
  const omega = omegaOn({ cwd: path.join(root, 'targets', 'backend', 'dist') }, ownEnv({ ...LOCAL, ...env, OMEGA_HOME: mkTmp('cms-local-home-') }));
  const github = githubDouble();
  const all = () => filesIn(root);

  return {
    root,
    run: (file, data) => runOn(omega, file, data, { github }),
    pictures: github.pictures,
    all,
    kept: () => under(all(), KEPT),
    own: () => Object.fromEntries(Object.entries(under(all(), WEBSITE)).filter(([file]) => !file.startsWith('.omega/'))),
  };
}

/** What a run was answered, which must be a 200 GitHub had no part in. */
function answeredLocally(run) {
  const { code, body } = answerOf(run);

  assert.deepStrictEqual(run.calls.map(({ method, url }) => `${method} ${url}`), [], 'GitHub is never asked');
  assert.strictEqual(code, 200, JSON.stringify(body));

  return body;
}

/** `answeredLocally()`, of a run that wrote something: the answer says where, and nothing of a branch or a build. */
function writtenLocally(run) {
  const body = answeredLocally(run);

  assert.deepStrictEqual([body.local, 'deployBranch' in body, 'deployDispatched' in body], [true, false, false]);

  return body;
}

/** The front matter of a post's text, and the text under it. */
const partsOf = (text) => {
  const [frontmatter, ...body] = text.split('\n---\n');

  return { frontmatter, body: body.join('\n---\n').trim() };
};

describe('A post made on a local backend stays in the website\'s ignored folder', () => {
  /** Make the post, and check its files and what the website's reader is told of it. */
  async function assertMade(brand) {
    const own = brand.own();
    const made = writtenLocally(await brand.run('admin/posts/post.js', POST_SETTINGS));

    assert.strictEqual(made.path, `${WEBSITE}/${POST}`);
    assert.deepStrictEqual(Object.keys(brand.kept()).filter((file) => file !== '.gitignore').sort(), [POST, PICTURE]);
    assert.strictEqual((await sharp(path.join(brand.root, KEPT, PICTURE)).metadata()).format, 'jpeg');
    assert.deepStrictEqual(brand.own(), own);

    const { title, id, body, headerImageURL } = answeredLocally(await brand.run('content/posts/get.js', { url: ADDRESS }));
    assert.deepStrictEqual({ title, id, body, headerImageURL }, {
      title: 'A Post',
      id: 1234,
      body: 'The body of the post.',
      headerImageURL: 'https://acme.com/assets/images/blog/post-1234/a-post.jpg',
    });
  }

  for (const [named, env] of Object.entries({
    'a testing run, which is also what npm start runs': {},
    'an extended testing run': { TEST_EXTENDED_MODE: 'true' },
    'a development one': { OMEGA_ENVIRONMENT: 'development' },
  })) {
    test(`${named}: its file and its picture are there, it is read from there, and GitHub is never asked`, async () => {
      await assertMade(localBrand({}, { env }));
    });
  }

  test('the same with no GH_TOKEN and no repo in the config', async () => {
    // The token is also read from the process, so the case takes it from there and puts it back
    await withEnv({ GH_TOKEN: undefined }, () => assertMade(localBrand({}, { repo: false })));
  });

  test('a change of it writes the new text under the old front matter', async () => {
    const brand = localBrand();
    writtenLocally(await brand.run('admin/posts/post.js', POST_SETTINGS));
    const { frontmatter } = partsOf(brand.kept()[POST]);

    writtenLocally(await brand.run('admin/posts/put.js', { url: ADDRESS, body: 'The edited body.' }));

    assert.deepStrictEqual(partsOf(brand.kept()[POST]), { frontmatter, body: 'The edited body.' });
  });

  test('a change of its picture puts the new one among the copies and takes the old copy out', async () => {
    const brand = localBrand();
    writtenLocally(await brand.run('admin/posts/post.js', { ...POST_SETTINGS, body: `![A cat](${PICTURE_HOST}photo-2)` }));
    writtenLocally(await brand.run('admin/posts/put.js', { url: ADDRESS, body: `![A cat](${PICTURE_HOST}photo-3)` }));

    const kept = brand.kept();
    const [, name] = /^!\[A cat\]\(@post\/(a-cat-[0-9a-z]{8}\.jpg)\)$/.exec(partsOf(kept[POST]).body) || [];
    const picture = `${path.posix.dirname(PICTURE)}/${name}`;

    assert.deepStrictEqual(Object.keys(kept).filter((file) => file !== '.gitignore').sort(), [POST, picture, PICTURE]);
    assert.strictEqual(kept[picture], (await pictureBytes(brand.pictures.at(-1))).toString('latin1'));
  });
});

describe('A post of the website\'s own folder, on a local backend', () => {
  test('a change of its pictures leaves both of its own where they are, and the reader is told of the new copy', async () => {
    const shown = postFile().replace('The body of the post.', '![The map](@post/the-map.jpg)');
    const brand = localBrand({ [OWN]: shown, [PICTURE]: 'Its header', [`${path.posix.dirname(PICTURE)}/the-map.jpg`]: 'Its map' });
    const own = brand.own();
    writtenLocally(await brand.run('admin/posts/put.js', { url: ADDRESS, body: 'The edited body.', headerImageURL: `${PICTURE_HOST}photo-5` }));

    const pictures = Object.keys(brand.kept()).filter((file) => file.endsWith('.jpg'));
    assert.deepStrictEqual(brand.own(), own);
    assert.strictEqual(pictures.length, 1, pictures.join(', '));

    const { headerImageURL, body } = answeredLocally(await brand.run('content/posts/get.js', { url: ADDRESS }));
    assert.deepStrictEqual({ headerImageURL, body }, { headerImageURL: `https://acme.com/${pictures[0].replace('src/', '')}`, body: 'The edited body.' });
  });

  test('a change of it leaves its file as it is, and every read answers the changed copy', async () => {
    const brand = localBrand({ [OWN]: postFile() });
    const own = brand.own();

    writtenLocally(await brand.run('admin/posts/put.js', { url: ADDRESS, body: 'The edited body.' }));

    assert.deepStrictEqual(brand.own(), own);

    const read = answeredLocally(await brand.run('content/posts/get.js', { url: ADDRESS }));
    const { post } = answeredLocally(await brand.run('admin/posts/get.js', { path: `${WEBSITE}/${OWN}` }));
    assert.deepStrictEqual([read, post].map(({ path: file, title, body }) => ({ path: file, title, body })), Array(2).fill({
      path: `${WEBSITE}/${OWN}`,
      title: 'A Post',
      body: 'The edited body.',
    }));
  });

  test('the list holds the website\'s own posts and the local ones, each once, the copy in place of the file it copies, newest first and page by page', async () => {
    const [newest, copied, oldest] = ['2026/guest/2026-01-10-newest.md', '2025/tech/2025-12-31-copied.md', '2025/guest/2025-06-01-oldest.md'].map((file) => `src/_posts/${file}`);
    const brand = localBrand({ [oldest]: postFile({ title: 'Oldest' }), [newest]: postFile({ title: 'Newest' }), [copied]: postFile({ title: 'Before' }) });
    await brand.run('admin/repo/content/post.js', { path: copied, content: postFile({ title: 'After' }) });
    await brand.run('admin/posts/post.js', POST_SETTINGS);

    const list = async (query) => {
      const { posts, nextCursor } = answeredLocally(await brand.run('admin/posts/get.js', query));

      return { posts: posts.map(({ path: file, title }) => [file, title]), nextCursor };
    };
    const IN_ORDER = [[POST, 'A Post'], [newest, 'Newest'], [copied, 'After'], [oldest, 'Oldest']].map(([file, title]) => [`${WEBSITE}/${file}`, title]);

    assert.deepStrictEqual(await list({}), { posts: IN_ORDER, nextCursor: null });

    const first = await list({ limit: 3 });
    assert.deepStrictEqual(first, { posts: IN_ORDER.slice(0, 3), nextCursor: `${WEBSITE}/${copied}` });
    assert.deepStrictEqual(await list({ limit: 3, startAfter: first.nextCursor }), { posts: IN_ORDER.slice(3), nextCursor: null });
  });
});

describe('On a local backend an address belongs to one post, as on a deployed one', () => {
  for (const [named, start, file] of [
    ['a post of the website\'s own folder', { [OWN]: postFile() }, OWN],
    ['a post made on this computer', {}, POST],
  ]) {
    test(`${named}: a second one of its address is a 409, the same one sent again a 200, and neither writes anything`, async () => {
      const brand = localBrand(start);
      if (file === POST) writtenLocally(await brand.run('admin/posts/post.js', POST_SETTINGS));
      const before = brand.all();
      const create = (data) => brand.run('admin/posts/post.js', { ...POST_SETTINGS, postPath: 'tech', ...data });

      const second = await create({ id: 5678 });
      assert.deepStrictEqual(answerOf(second), {
        code: 409,
        body: `A post has the address /blog/a-post already: ${WEBSITE}/${file}. Choose another address, or change that post.`,
      });
      assert.deepStrictEqual(second.calls, []);

      const { path: madeAt, existed, body } = writtenLocally(await create({ body: 'The corrected words.' }));
      assert.deepStrictEqual({ madeAt, existed, body }, { madeAt: `${WEBSITE}/${file}`, existed: true, body: 'The body of the post.' });
      assert.deepStrictEqual(brand.all(), before);
    });
  }
});

describe('A local backend deletes what a local run made, and nothing else', () => {
  const deletePost = (brand, file) => brand.run('admin/posts/delete.js', { path: `${WEBSITE}/${file}` });

  test('a local post goes with its picture folder, and the website\'s own files stay', async () => {
    const brand = localBrand({ 'src/_posts/2025/guest/2025-12-30-own-post.md': postFile({ id: 5678 }) });
    const own = brand.own();
    await brand.run('admin/posts/post.js', POST_SETTINGS);

    assert.deepStrictEqual(answeredLocally(await deletePost(brand, POST)), { path: `${WEBSITE}/${POST}`, target: 'web', deleted: true, local: true });
    assert.deepStrictEqual(Object.keys(brand.kept()).filter((file) => file !== '.gitignore'), []);
    assert.strictEqual(fs.existsSync(path.join(brand.root, KEPT, path.dirname(PICTURE))), false);
    assert.deepStrictEqual(brand.own(), own);
  });

  test('a post made with an empty postPath is deleted by the path its create answered', async () => {
    const brand = localBrand();
    const made = writtenLocally(await brand.run('admin/posts/post.js', { ...POST_SETTINGS, postPath: '' }));

    assert.strictEqual(made.path, `${WEBSITE}/src/_posts/2026/2026-01-14-a-post.md`);
    assert.strictEqual(answeredLocally(await brand.run('admin/posts/delete.js', { path: made.path })).deleted, true);
    assert.deepStrictEqual(Object.keys(brand.kept()), ['.gitignore']);
  });

  for (const [named, change] of Object.entries({
    'as it stands': () => {},
    'changed locally': (brand) => brand.run('admin/posts/put.js', { url: ADDRESS, body: 'The edited body.' }),
  })) {
    test(`a post of the website's own folder, ${named}, is refused with a 500, and nothing is gone`, async () => {
      const brand = localBrand({ [OWN]: postFile(), [PICTURE]: 'Its picture' });
      await change(brand);
      const before = brand.all();
      const run = await deletePost(brand, OWN);

      assert.deepStrictEqual(answerOf(run), { code: 500, body: `Not deleted: only a deployed backend changes a website's own files, and ${WEBSITE}/${OWN} is one` });
      assert.deepStrictEqual(run.calls, []);
      assert.deepStrictEqual(brand.all(), before);
    });
  }
});

describe('The file routes on a local backend', () => {
  const FILE = 'src/assets/data/authors.json';

  test('a file is written beside the website\'s own of that path, and read back from there', async () => {
    const brand = localBrand({ [FILE]: '["the website\'s own"]' });
    const own = brand.own();

    const { repoPath } = writtenLocally(await brand.run('admin/repo/content/post.js', { path: FILE, content: '["Zoë"]' }));
    assert.strictEqual(repoPath, `${WEBSITE}/${FILE}`);
    assert.deepStrictEqual(brand.own(), own);

    const { file: { sha, ...file } } = answeredLocally(await brand.run('admin/repo/content/get.js', { path: FILE }));
    assert.deepStrictEqual(file, { path: FILE, repoPath: `${WEBSITE}/${FILE}`, target: 'web', size: 8, content: '["Zoë"]' });
  });

  test('a whole request keeps the file\'s first spaces and its last line\'s end', async (t) => {
    const brand = localBrand();
    const { ask, omega } = await ownBackend(t, { docs: ADMIN.docs, config: { targets: ONE_WEBSITE } });
    omega.cwd = path.join(brand.root, 'targets', 'backend', 'dist');
    const content = '  indented\n\ntext\n';

    const { status, text } = await ask({ path: '/omega/admin/repo/content', method: 'POST', body: { path: ` ${FILE} `, content }, key: ADMIN.key });

    assert.strictEqual(status, 200, text);
    assert.strictEqual(brand.kept()[FILE], content);
  });

  test('a file a local run made is deleted, and one of the website\'s own is refused with a 500', async () => {
    const brand = localBrand({ [FILE]: '[]' });
    const before = brand.all();
    const made = 'src/assets/data/teams.json';
    await brand.run('admin/repo/content/post.js', { path: made, content: '[]' });

    assert.strictEqual(answeredLocally(await brand.run('admin/repo/content/delete.js', { path: made })).deleted, made);
    assert.strictEqual(made in brand.kept(), false);

    assert.deepStrictEqual(answerOf(await brand.run('admin/repo/content/delete.js', { path: FILE })), {
      code: 500,
      body: `Not deleted: only a deployed backend changes a website's own files, and ${WEBSITE}/${FILE} is one`,
    });
    assert.strictEqual(brand.own()[FILE], before[`${WEBSITE}/${FILE}`]);
  });

  test('what stands in the website\'s folder and in no repo reads as a file that is not there', async () => {
    const outOfRepo = ['.env', '.env.local', '.env.production', '.omega/asset-manifest.json', '.temp/certs/a.pem', '.temp'];
    const brand = localBrand(Object.fromEntries(outOfRepo.slice(0, -1).map((file) => [file, 'NOT="yours"'])));

    for (const file of [...outOfRepo, 'src/none.json']) {
      assert.deepStrictEqual(answerOf(await brand.run('admin/repo/content/get.js', { path: file })), { code: 404, body: 'File not found' }, file);
    }
  });

  test('the .gitignore of the ignored folder is no place to write to, and git goes on ignoring the folder', async () => {
    const brand = localBrand({ '.gitignore': 'dist/\n' });
    await brand.run('admin/posts/post.js', POST_SETTINGS);
    const before = brand.all();

    assert.deepStrictEqual(answerOf(await brand.run('admin/repo/content/post.js', { path: '.gitignore', content: 'nothing' })), {
      code: 400,
      body: 'Not written: a local run needs the .gitignore of its copies to stay as it is',
    });
    assert.deepStrictEqual(brand.all(), before);
    assert.strictEqual(brand.kept()['.gitignore'], '*\n');
  });
});

describe('A local backend writes nothing outside the ignored folder', () => {
  for (const [named, file, data] of [
    ['a file beside the website', 'admin/repo/content/post.js', { path: '../backend/x.json', content: '{}' }],
    ['a file beside it, by a longer way', 'admin/repo/content/post.js', { path: 'src/../../backend/x.json', content: '{}' }],
    // From the ignored folder these two lead to the website's own posts, and out of the brand
    ['a post in the website\'s own folder', 'admin/posts/post.js', { ...POST_SETTINGS, postPath: '../../../../../src/_posts' }],
    ['a post outside the brand', 'admin/posts/post.js', { ...POST_SETTINGS, postPath: '../../../../../../../../outside' }],
    // These stay inside, and make a path no list and no delete would know the post by
    ['a post with an empty part in its path', 'admin/posts/post.js', { ...POST_SETTINGS, postPath: 'a//b' }],
    ['a post with a part that is one dot', 'admin/posts/post.js', { ...POST_SETTINGS, postPath: './guest' }],
  ]) {
    test(`a path that climbs out, or names no folder, is a 400 before a picture is downloaded: ${named}`, async () => {
      const brand = localBrand({ [OWN]: postFile() });
      const before = brand.all();
      const run = await brand.run(file, data);

      assert.deepStrictEqual(answerOf(run), { code: 400, body: `Invalid path: it must stay inside ${WEBSITE}` });
      assert.deepStrictEqual([brand.pictures, run.calls], [[], []]);
      assert.deepStrictEqual(brand.all(), before);
    });
  }

  for (const [named, folder] of [['in the website\'s own folder', WEBSITE], ['in the ignored one', KEPT]]) {
    test(`a path that a link ${named} leads out of the website is a 400 to a read and a write, and nothing is written there`, async () => {
      const brand = localBrand({ [OWN]: postFile() });
      const outside = writeTree({ 'secret.json': 'A file of somebody else' }, 'cms-local-outside-');
      const link = path.join(brand.root, folder, 'src', 'linked');
      fs.mkdirSync(path.dirname(link), { recursive: true });
      // A junction needs no right of its own on Windows, and is a plain link elsewhere
      fs.symlinkSync(outside, link, 'junction');
      const before = brand.all();

      for (const [route, file] of [['get', 'secret.json'], ['post', 'secret.json'], ['post', 'new.json']]) {
        const run = await brand.run(`admin/repo/content/${route}.js`, { path: `src/linked/${file}`, content: 'Written' });

        assert.strictEqual(run.sent.code, 400, `${route} ${file}: ${JSON.stringify(run.sent.body)}`);
        assert.deepStrictEqual(run.calls, []);
      }

      assert.deepStrictEqual(brand.all(), before);
      assert.deepStrictEqual(filesIn(outside), { 'secret.json': 'A file of somebody else' });
    });
  }
});

describe('What a local run made, to git', () => {
  test('after a post made, one changed, a file written and a delete, git status prints nothing', async () => {
    const brand = localBrand({ [OWN]: postFile({ id: 5678 }) });
    const git = (...args) => runOk('git', args, { cwd: brand.root });
    git('init', '-q');
    git('config', 'user.email', 'posts@example.com');
    git('config', 'user.name', 'Posts Test');
    // The developer's own signing and hooks never reach this commit
    git('config', 'commit.gpgsign', 'false');
    git('config', 'core.hooksPath', '/dev/null');
    git('add', '--all');
    git('commit', '-q', '-m', 'The brand');

    for (const [file, data] of [
      ['admin/posts/put.js', { url: ADDRESS, body: 'The edited body.' }],
      ['admin/posts/post.js', { ...POST_SETTINGS, url: 'another-post' }],
      ['admin/repo/content/post.js', { path: 'src/assets/data/authors.json', content: '[]' }],
      ['admin/repo/content/post.js', { path: 'src/assets/data/teams.json', content: '[]' }],
      ['admin/repo/content/delete.js', { path: 'src/assets/data/teams.json' }],
    ]) {
      answeredLocally(await brand.run(file, data));
    }

    assert.deepStrictEqual(Object.keys(brand.kept()).filter((file) => file !== '.gitignore').sort(), [
      OWN,
      'src/_posts/2026/guest/2026-01-14-another-post.md',
      'src/assets/data/authors.json',
      'src/assets/images/blog/post-1234/another-post.jpg',
    ]);
    assert.strictEqual(git('status', '--porcelain'), '');
  });
});

// The two deletes say it in the suites beside this one
describe('A local backend with no brand folder above it', () => {
  for (const [file, data] of [
    ['admin/posts/post.js', POST_SETTINGS],
    ['admin/posts/put.js', { url: ADDRESS, body: 'The edited body.' }],
    ['admin/posts/get.js', {}],
    ['admin/repo/content/post.js', { path: 'src/x.json', content: '{}' }],
    ['admin/repo/content/get.js', { path: 'src/x.json' }],
    ['content/posts/get.js', { url: ADDRESS }],
  ]) {
    test(`${file} answers a 500 that says so, and GitHub is never asked`, async () => {
      const run = await runOn(await cmsOmega(ONE_WEBSITE, undefined, LOCAL), file, data, { github: githubDouble() });

      assert.deepStrictEqual(answerOf(run), { code: 500, body: 'No brand folder above this backend: a local run keeps a website\'s files in it' });
      assert.deepStrictEqual(run.calls, []);
    });
  }
});
