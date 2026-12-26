/**
 * The admin page that makes an account for someone (`core/js/pages/admin/users/new/`): the
 * backend makes it, as a person's, and the admin stays who they are.
 *
 * The real page module over the page a build renders, the admin signed in through the real
 * client and the real Firebase SDK, Google's and the backend's answers on the routes.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { brandPage } = require('../../lib/brand-page.js');
const { buildWith, miniData } = require('../../lib/build.js');
const { builtBody } = require('../../lib/built-body.js');
const { googleAuth, AUTH, CLOUD } = require('../../lib/google-auth.js');
const { CORE_DIR } = require('../../lib/web-target.js');

const ADMIN = 'admin@brand.test';
const CREATE = 'POST /omega/admin/users';
const FORM = '#create-user-form';

const MODULES = {
  newUser: path.join(CORE_DIR, 'js', 'pages', 'admin', 'users', 'new', 'index.js'),
  visit: path.join(__dirname, '..', '..', 'lib', 'page', 'auth.js'),
};

describe('admin-new-user', () => {
  test('the form asks the backend for a person\'s account, and the admin stays signed in', async (t) => {
    const pages = await buildWith(miniData, {}, 'new-user');
    const { page, call, requests } = await brandPage({
      url: 'https://brand.test/admin/users/new',
      html: builtBody(pages.get('/admin/users/new')),
      routes: {
        ...googleAuth(),
        [CREATE]: { json: { uid: 'made' } },
        'GET /admin/users': { abort: true },
        // The picture of an account that has none of its own
        'https://ui-avatars.com/api/': { body: '' },
      },
      modules: MODULES,
    });
    await call(async ({ newUser, visit }, config, email) => {
      await visit.boot(config, { email });
      newUser.default();
    }, { ...PAGE_CONFIG, environment: 'production', cloud: CLOUD }, ADMIN);
    await page.waitForSelector(`${FORM}[data-form-state="ready"]`, { timeout: SPAWN_TIMEOUT });

    await page.type(`${FORM} #email`, 'someone@example.com');
    await page.type(`${FORM} #password`, 'a-long-password');
    await page.type(`${FORM} #confirmPassword`, 'a-long-password');
    await page.click(`${FORM} button[type="submit"]`);
    await t.waitFor(() => assert.strictEqual(requests(CREATE).length, 1), { timeout: SPAWN_TIMEOUT });

    assert.deepStrictEqual(requests(CREATE)[0].body, { kind: 'person', email: 'someone@example.com', password: 'a-long-password' });
    assert.deepStrictEqual(requests(AUTH.signUp), [], 'the page itself makes no account');
    assert.strictEqual(await call(({ omega }) => omega.firebaseAuth.currentUser.email), ADMIN);
  });
});
