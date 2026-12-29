/**
 * The admin post editor (`core/js/pages/admin/posts/editor/`): what it shows and sends of a live
 * post, what a save that fails leaves on it, and what another admin finds who signs in over the one
 * who has it open. The form is emptied for them, so a live post is loaded again, and the slug of a
 * new one follows its title again.
 *
 * The real page module over its layout's markup, its admins signed in through the real client and
 * the real SDK. The backend's answers are the case's, by who asks.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, happensWithin, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { User, savedAccount } = require('../../../dist/vendor/account/index.js');
const { settledDoc } = require('../../../dist/vendor/devkit/test/settled-doc.js');
const { adminMarkup } = require('../../lib/admin-markup.js');
const { brandPage } = require('../../lib/brand-page.js');
const { googleAuth, claimsOf, CLOUD } = require('../../lib/google-auth.js');
const { CORE_DIR } = require('../../lib/web-target.js');

const wait = { timeout: SPAWN_TIMEOUT };

const LOAD = 'GET /omega/content/posts';
const SAVE = 'PUT /omega/admin/posts';
const CREATE = 'POST /omega/admin/posts';
const LIVE = '?post=https%3A%2F%2Fbrand.test%2Fblog%2Fmy-post';
const [ADA, BOB] = ['ada@brand.test', 'bob@brand.test'];

const postFor = (who) => ({
  json: {
    title: `The post for ${who}`,
    description: 'What it is about',
    author: 'grace',
    categories: ['news'],
    tags: ['launch', 'update'],
    headerImageURL: 'https://brand.test/assets/images/blog/post-1234/my-post.jpg',
    body: 'Its words',
    frontmatter: 'layout: blueprint/post',
  },
});

/** What the page shows once the post has come for `who`. */
const loadedFor = (who) => ({ shown: ['editor-form-card'], title: `The post for ${who}`, body: 'Its words' });

/** The fields of the form, in its order. */
const FIELDS = ['title', 'author', 'slug', 'description', 'header-image', 'categories', 'tags', 'body'];

/** What a person types into them for a new post, its slug left to follow the title. */
const NEW_POST = { title: 'My post', author: 'grace', description: 'What it is about', 'header-image': 'https://images.unsplash.com/photo-1', categories: 'news', tags: 'launch', body: 'Its words' };

// Bootstrap's own rule, so that what the page hides is out of sight here too
const HIDING = '<style>.d-none { display: none !important; }</style>';

/**
 * The editor with Ada on it, started, its form ready.
 * @param {string} [query] - The address's: `LIVE` names a post, and none starts a new one.
 * @param {Object<string, (who: string) => object>} [answers] - The backend's by route key, each told who asks.
 * @returns {Promise<object>} The page, with `shows()`, which of its parts are up and what the form holds, `bobSignsIn()`,
 *   `answered()`, which waits for each request asked so far, `holds()`, the words in each field, null for one out of sight,
 *   `type(words)`, some of them typed anew, `save()`, the form sent, and `refused()`, the field marked wrong and its error.
 */
async function editorPage(query = '', answers = {}) {
  const opened = await brandPage({
    url: `https://brand.test/admin/posts/editor${query}`,
    html: `${HIDING}${adminMarkup('posts/editor')}`,
    routes: {
      ...googleAuth(),
      // The picture of an account that has none of its own
      'https://ui-avatars.com/api/': { abort: true },
      ...Object.fromEntries(Object.entries(answers).map(([key, answer]) => [key, ({ headers }) => answer(claimsOf(headers.authorization).email)])),
    },
    modules: {
      editor: path.join(CORE_DIR, 'js', 'pages', 'admin', 'posts', 'editor', 'index.js'),
      visit: path.join(__dirname, '..', '..', 'lib', 'page', 'auth.js'),
      recorders: path.join(__dirname, '..', '..', 'lib', 'page', 'recorders.js'),
      formError: path.join(__dirname, '..', '..', 'lib', 'page', 'form-error.js'),
    },
  });
  const { call, page } = opened;
  await call(async ({ editor, visit }, config, email) => {
    await visit.boot(config, { email });
    await editor.default();
  }, { ...PAGE_CONFIG, environment: 'production', cloud: CLOUD }, ADA);
  await page.waitForSelector('#post-editor-form[data-form-state="ready"]', wait);

  return {
    ...opened,
    shows: () => call(() => ({
      shown: ['editor-loading', 'editor-load-error', 'editor-success', 'editor-form-card'].filter((id) => !document.getElementById(id).classList.contains('d-none')),
      title: document.getElementById('editor-title').value,
      body: document.getElementById('editor-body').value,
    })),
    bobSignsIn: () => call(({ visit }, email) => visit.signIn(email), BOB),
    answered: () => call(({ visit }) => visit.answered()),
    holds: () => call((loaded, names) => Object.fromEntries(names.map((name) => {
      const $field = document.getElementById(`editor-${name}`);
      return [name, $field.checkVisibility() ? $field.value : null];
    })), FIELDS),
    type: (words) => call((loaded, typed) => Object.entries(typed).forEach(([name, text]) => {
      const $field = document.getElementById(`editor-${name}`);
      $field.value = text;
      $field.dispatchEvent(new Event('input', { bubbles: true }));
    }), words),
    save: () => call(() => { document.getElementById('post-editor-form').requestSubmit(); }),
    refused: () => call(({ formError }) => ({
      fields: [...document.querySelectorAll('#post-editor-form .is-invalid')].map(({ id }) => id),
      says: formError.errorIn('#post-editor-form'),
    })),
  };
}

describe('admin-post-editor', () => {
  test('a live post is loaded again for another admin who signs in, behind the loading line', async (t) => {
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    const { shows, bobSignsIn } = await editorPage(LIVE, {
      [LOAD]: async (who) => { if (who === BOB) await arrived; return postFor(who); },
    });
    await t.waitFor(async () => assert.deepStrictEqual(await shows(), loadedFor(ADA)), wait);

    await bobSignsIn();
    assert.deepStrictEqual(await shows(), { shown: ['editor-loading'], title: '', body: '' });

    arrive();
    await t.waitFor(async () => assert.deepStrictEqual(await shows(), loadedFor(BOB)), wait);
  });

  // The form is emptied as his saved account is drawn, while the page still holds the admin before
  test('a live post is loaded for another admin whose account the browser has saved once his record has been read, and no error is left', async (t) => {
    const { call, requests, shows } = await editorPage(LIVE, { [LOAD]: postFor });
    await t.waitFor(async () => assert.deepStrictEqual(await shows(), loadedFor(ADA)), wait);

    await call(async ({ omega, recorders }, email, saved) => {
      const { promise, resolve } = Promise.withResolvers();
      window.arrive = resolve;
      recorders.answerAccount(async () => { await promise; return {}; });
      // Another tab of this browser had him signed in
      omega.storage.set('auth', saved);
      await omega.auth.signInWithEmailAndPassword(email, 'a-password');
    }, BOB, savedAccount(new User(settledDoc(), { uid: BOB, email: BOB })));
    const people = () => call(({ omega }) => ({ drawn: omega.bindings.getContext().auth.user.email, held: omega.auth.user.email }));
    await t.waitFor(async () => assert.deepStrictEqual(await people(), { drawn: BOB, held: ADA }), wait);
    await call(() => { window.arrive(); });

    await t.waitFor(async () => assert.deepStrictEqual(await shows(), loadedFor(BOB)), wait);
    assert.deepStrictEqual(requests(LOAD).map(({ headers }) => claimsOf(headers.authorization).email), [ADA, BOB]);
  });

  for (const [what, answer] of [['answer', postFor(ADA)], ['refusal', { status: 500, body: 'Internal error' }]]) {
    test(`a slow ${what} to the first admin leaves the next one's post as it is`, async (t) => {
      const { promise: arrived, resolve: arrive } = Promise.withResolvers();
      const { requests, shows, bobSignsIn, answered } = await editorPage(LIVE, {
        [LOAD]: async (who) => { if (who === BOB) return postFor(BOB); await arrived; return answer; },
      });
      await t.waitFor(() => assert.strictEqual(requests(LOAD).length, 1), wait);
      await bobSignsIn();
      await t.waitFor(async () => assert.deepStrictEqual(await shows(), loadedFor(BOB)), wait);

      arrive();
      await answered();

      assert.deepStrictEqual(await shows(), loadedFor(BOB));
    });
  }

  test('the answer to a save that comes once another admin has signed in leaves them their post', async (t) => {
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    const { call, page, requests, shows, bobSignsIn } = await editorPage(LIVE, {
      [LOAD]: postFor,
      [SAVE]: async () => { await arrived; return { json: { deployDispatched: true } }; },
    });
    await t.waitFor(async () => assert.deepStrictEqual(await shows(), loadedFor(ADA)), wait);
    await call(() => { document.getElementById('post-editor-form').requestSubmit(); });
    await t.waitFor(() => assert.strictEqual(requests(SAVE).length, 1), wait);
    await bobSignsIn();

    arrive();
    await page.waitForSelector('#post-editor-form[data-form-state="ready"]', wait);

    await t.waitFor(async () => assert.deepStrictEqual(await shows(), loadedFor(BOB)), wait);
  });

  for (const [what, answer, says] of [
    ['a save that stayed on this computer', { deploy: true, local: true }, ['Saved on this computer', 'Only your local website shows it. Nothing was sent to GitHub.']],
    ['a save whose build has started', { deploy: true, deployDispatched: true }, ['Changes committed', 'A site build was dispatched. It goes live when the build finishes.']],
  ]) {
    test(`${what} is told as such on the last page`, async (t) => {
      const { call, shows } = await editorPage(LIVE, { [LOAD]: postFor, [SAVE]: () => ({ json: answer }) });
      await t.waitFor(async () => assert.deepStrictEqual(await shows(), loadedFor(ADA)), wait);

      await call(() => { document.getElementById('post-editor-form').requestSubmit(); });
      await t.waitFor(async () => assert.deepStrictEqual((await shows()).shown, ['editor-success']), wait);

      assert.deepStrictEqual(await call(() => ['editor-success-title', 'editor-success-detail'].map((id) => document.getElementById(id).textContent)), says);
    });
  }

  for (const [status, words] of [
    [500, 'The repo is down'],
    // A live post has no address field, so no field can say it
    [409, 'The post was changed meanwhile: read it again, then send the edit once more'],
  ]) {
    test(`a save that fails with a ${status} says why once and leaves the words in the form, and the page asks before it is left`, async (t) => {
      const { call, page, shows, save } = await editorPage(LIVE, {
        [LOAD]: postFor,
        [SAVE]: () => ({ status, body: words }),
      });
      await t.waitFor(async () => assert.deepStrictEqual(await shows(), loadedFor(ADA)), wait);
      await page.type('#editor-title', '!');
      // The page's own line for a post that cannot be loaded is an alert as well, a hidden one
      const notices = () => page.$$eval('body > .alert:not(.d-none)', ($all, why) => $all.map(($one) => $one.classList.contains('alert-danger') && $one.textContent.includes(why)), words);
      assert.deepStrictEqual(await notices(), []);

      await save();
      await t.waitFor(async () => assert.deepStrictEqual(await notices(), [true]), wait);
      await page.waitForSelector('#post-editor-form[data-form-state="ready"]', wait);

      assert.deepStrictEqual(await shows(), { ...loadedFor(ADA), title: `The post for ${ADA}!` });
      assert.strictEqual(await call(({ visit }) => visit.asksToLeave()), true);
      assert.deepStrictEqual(await notices(), [true]);
    });
  }

  test('a live post fills the fields of a new one, all but its address, and the field of the header picture is empty', async (t) => {
    const { shows, holds } = await editorPage(LIVE, { [LOAD]: postFor });
    await t.waitFor(async () => assert.deepStrictEqual(await shows(), loadedFor(ADA)), wait);

    assert.deepStrictEqual(await holds(), {
      title: `The post for ${ADA}`,
      author: 'grace',
      slug: null,
      description: 'What it is about',
      'header-image': '',
      categories: 'news',
      tags: 'launch, update',
      body: 'Its words',
    });
  });

  test('a save of a live post sends each field it shows, an emptied author too, and the header picture only once one is typed', async (t) => {
    const { page, requests, shows, type, save } = await editorPage(LIVE, { [LOAD]: postFor, [SAVE]: () => ({ status: 500, body: 'The repo is down' }) });
    await t.waitFor(async () => assert.deepStrictEqual(await shows(), loadedFor(ADA)), wait);
    const sent = async (words) => {
      const earlier = requests(SAVE).length;
      await type(words);
      await save();
      await t.waitFor(() => assert.strictEqual(requests(SAVE).length, earlier + 1), wait);
      await page.waitForSelector('#post-editor-form[data-form-state="ready"]', wait);
      return requests(SAVE).at(-1).body;
    };
    const first = {
      url: 'https://brand.test/blog/my-post',
      title: 'Another title',
      description: 'What it is about',
      author: 'grace',
      categories: ['news'],
      tags: ['launch', 'update'],
      body: 'Its words',
      deploy: true,
    };

    assert.deepStrictEqual(await sent({ title: 'Another title' }), first);
    assert.deepStrictEqual(await sent({ author: '', 'header-image': 'https://images.unsplash.com/photo-2' }), {
      ...first,
      author: '',
      headerImageURL: 'https://images.unsplash.com/photo-2',
    });
  });

  test('a live post that never had a description is saved without one, and with the one that is typed', async (t) => {
    const { description, ...bare } = postFor(ADA).json;
    const { page, requests, shows, type, save } = await editorPage(LIVE, {
      [LOAD]: () => ({ json: bare }), [SAVE]: () => ({ status: 500, body: 'The repo is down' }),
    });
    await t.waitFor(async () => assert.deepStrictEqual(await shows(), loadedFor(ADA)), wait);

    for (const words of [{ title: 'Another title' }, { description }]) {
      const earlier = requests(SAVE).length;
      await type(words);
      await save();
      await t.waitFor(() => assert.strictEqual(requests(SAVE).length, earlier + 1), wait);
      await page.waitForSelector('#post-editor-form[data-form-state="ready"]', wait);
    }

    const [without, typed] = requests(SAVE).map(({ body }) => body);
    assert.strictEqual(without.title, 'Another title');
    assert.ok(!('description' in without), 'nothing is said of what is not there');
    assert.strictEqual(typed.description, description);
  });

  test('a live post that has a description cannot be saved without it', async (t) => {
    const { page, requests, shows, type, save } = await editorPage(LIVE, { [LOAD]: postFor, [SAVE]: () => ({ status: 500, body: 'The repo is down' }) });
    await t.waitFor(async () => assert.deepStrictEqual(await shows(), loadedFor(ADA)), wait);

    await type({ description: '' });
    await save();

    // The browser holds the form back itself, at the field it marks
    assert.strictEqual(await happensWithin(t, () => assert.notDeepStrictEqual(requests(SAVE), []), { timeout: 750, interval: 50 }), false);
    assert.deepStrictEqual(await page.$$eval('#post-editor-form :invalid', ($fields) => $fields.map(({ id }) => id)), ['editor-description']);
  });

  test('a new post whose address is taken: the field of the address says whose it is, every word stays, and "Save" works again', async (t) => {
    const taken = 'A post has the address /blog/my-post already: targets/web/src/_posts/2026/guest/2026-01-14-my-post.md. Choose another address, or change that post.';
    const answers = [{ status: 409, body: taken }, { json: { deploy: true, deployDispatched: true } }];
    const { page, requests, shows, holds, type, save, refused } = await editorPage('', { [CREATE]: () => answers.shift() });
    await type(NEW_POST);
    const words = { ...NEW_POST, slug: 'my-post' };
    assert.deepStrictEqual(await holds(), words, 'the premise');

    await save();
    await t.waitFor(async () => assert.deepStrictEqual(await refused(), { fields: ['editor-slug'], says: taken }), wait);
    await page.waitForSelector('#post-editor-form[data-form-state="ready"]', wait);
    assert.deepStrictEqual(await holds(), words);

    await type({ slug: 'my-post-of-today' });
    await save();
    await t.waitFor(async () => assert.deepStrictEqual((await shows()).shown, ['editor-success']), wait);
    assert.deepStrictEqual(requests(CREATE).map(({ body }) => body.url), ['my-post', 'my-post-of-today']);
  });

  test('a new post that was there already, saved the first time, is told as such with a link to its edit page, and one just made is not', async (t) => {
    const lastPage = async (answer) => {
      const { call, shows, type, save } = await editorPage('', { [CREATE]: () => ({ json: { url: 'my-post', deploy: true, deployDispatched: true, ...answer } }) });
      await type(NEW_POST);
      await save();
      await t.waitFor(async () => assert.deepStrictEqual((await shows()).shown, ['editor-success']), wait);
      return call(() => ({
        says: ['editor-success-title', 'editor-success-detail'].map((id) => document.getElementById(id).textContent),
        edits: [...document.querySelectorAll('#editor-success a')].filter(($link) => $link.checkVisibility())
          .map(({ href }) => new URL(href)).filter(({ pathname }) => pathname === '/admin/posts/editor').map(({ searchParams }) => searchParams.get('post')),
      }));
    };
    const made = await lastPage({ body: 'Its words' });
    const there = await lastPage({ body: 'The words of the first time', existed: true });

    assert.deepStrictEqual([made.edits, there.edits], [[], ['https://brand.test/blog/my-post']]);
    assert.notDeepStrictEqual(there.says, made.says);
  });

  // The backend answers the same id as the same post, sent again after a lost answer
  test('a new post that is saved again carries the id of the first try, and another one once its address has changed', async (t) => {
    const { page, requests, type, save } = await editorPage('', { [CREATE]: () => ({ status: 500, body: 'The repo is down' }) });

    for (const words of [NEW_POST, { body: 'More words' }, { slug: 'another-address' }]) {
      const earlier = requests(CREATE).length;
      await type(words);
      await save();
      await t.waitFor(() => assert.strictEqual(requests(CREATE).length, earlier + 1), wait);
      await page.waitForSelector('#post-editor-form[data-form-state="ready"]', wait);
    }

    const [first, again, other] = requests(CREATE).map(({ body }) => body.id);
    assert.ok(Number.isSafeInteger(first) && Number.isSafeInteger(other), `${first}, ${other}`);
    assert.strictEqual(again, first);
    assert.notStrictEqual(other, first);
  });

  test('the slug of a new post follows its title again for another admin who signs in', async () => {
    const { bobSignsIn, holds, type } = await editorPage();
    await type({ slug: 'words-of-ada' });
    await type({ title: 'Something else' });
    assert.strictEqual((await holds()).slug, 'words-of-ada', 'the premise: a slug typed by hand stays');

    await bobSignsIn();
    await type({ title: 'Words of Bob' });

    assert.strictEqual((await holds()).slug, 'words-of-bob');
  });
});
