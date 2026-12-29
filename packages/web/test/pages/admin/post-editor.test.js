/**
 * The admin post editor (`core/js/pages/admin/posts/editor/`): what a save that fails leaves on it,
 * and what another admin finds who signs in over the one who has it open. The form is emptied for
 * them, so a live post is loaded again, and the slug of a new one follows its title again.
 *
 * The real page module over its layout's markup, its admins signed in through the real client and
 * the real SDK. The backend's answers are the case's, by who asks.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { User, savedAccount } = require('../../../dist/vendor/account/index.js');
const { settledDoc } = require('../../../dist/vendor/devkit/test/settled-doc.js');
const { adminMarkup } = require('../../lib/admin-markup.js');
const { brandPage } = require('../../lib/brand-page.js');
const { googleAuth, claimsOf, CLOUD } = require('../../lib/google-auth.js');
const { CORE_DIR } = require('../../lib/web-target.js');

const wait = { timeout: SPAWN_TIMEOUT };

const LOAD = 'GET /omega/content/posts';
const SAVE = 'PUT /omega/admin/posts';
const LIVE = '?post=https%3A%2F%2Fbrand.test%2Fblog%2Fmy-post';
const [ADA, BOB] = ['ada@brand.test', 'bob@brand.test'];

const postFor = (who) => ({ json: { title: `The post for ${who}`, body: 'Its words', frontmatter: 'layout: blueprint/post' } });

/** What the page shows once the post has come for `who`. */
const loadedFor = (who) => ({ shown: ['editor-form-card'], title: `The post for ${who}`, body: 'Its words' });

/**
 * The editor with Ada on it, started, its form ready.
 * @param {string} [query] - The address's: `LIVE` names a post, and none starts a new one.
 * @param {Object<string, (who: string) => object>} [answers] - The backend's by route key, each told who asks.
 * @returns {Promise<object>} The page, with `shows()`, which of its parts are up and what the form holds, `bobSignsIn()`,
 *   and `answered()`, which waits for each request asked so far.
 */
async function editorPage(query = '', answers = {}) {
  const opened = await brandPage({
    url: `https://brand.test/admin/posts/editor${query}`,
    html: adminMarkup('posts/editor'),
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

  test('a save that fails says so once and leaves the words in the form, and the page asks before it is left', async (t) => {
    const { call, page, shows } = await editorPage(LIVE, {
      [LOAD]: postFor,
      [SAVE]: () => ({ status: 500, body: 'The repo is down' }),
    });
    await t.waitFor(async () => assert.deepStrictEqual(await shows(), loadedFor(ADA)), wait);
    await page.type('#editor-title', '!');
    // The page's own line for a post that cannot be loaded is an alert as well, a hidden one
    const notices = () => page.$$eval('body > .alert:not(.d-none)', ($all) => $all.map(($one) => $one.classList.contains('alert-danger')));
    assert.deepStrictEqual(await notices(), []);

    await call(() => { document.getElementById('post-editor-form').requestSubmit(); });
    await t.waitFor(async () => assert.deepStrictEqual(await notices(), [true]), wait);
    await page.waitForSelector('#post-editor-form[data-form-state="ready"]', wait);

    assert.deepStrictEqual(await shows(), { ...loadedFor(ADA), title: `The post for ${ADA}!` });
    assert.strictEqual(await call(({ visit }) => visit.asksToLeave()), true);
    assert.deepStrictEqual(await notices(), [true]);
  });

  test('the slug of a new post follows its title again for another admin who signs in', async () => {
    const { call, bobSignsIn } = await editorPage();
    const type = (id, text) => call((loaded, field, words) => {
      const $field = document.getElementById(field);
      $field.value = words;
      $field.dispatchEvent(new Event('input', { bubbles: true }));
      return document.getElementById('editor-slug').value;
    }, id, text);
    await type('editor-slug', 'words-of-ada');
    assert.strictEqual(await type('editor-title', 'Something else'), 'words-of-ada', 'the premise: a slug typed by hand stays');

    await bobSignsIn();

    assert.strictEqual(await type('editor-title', 'Words of Bob'), 'words-of-bob');
  });
});
