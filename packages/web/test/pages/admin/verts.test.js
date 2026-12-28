/**
 * The admin verts page (`core/js/pages/admin/verts/`): it lists every vert there is, and a save
 * that fails lets nothing go that was typed in its dialog.
 *
 * The real page module over its layout's markup, the admin signed in through the real client and
 * the real SDK. The backend's answers are the case's.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { adminMarkup } = require('../../lib/admin-markup.js');
const { brandPage } = require('../../lib/brand-page.js');
const { googleAuth, CLOUD } = require('../../lib/google-auth.js');
const { CORE_DIR, THEMES_DIR } = require('../../lib/web-target.js');

const wait = { timeout: SPAWN_TIMEOUT };

const LIST = 'GET /omega/verts';
const CREATE = 'POST /omega/verts';
const FAILED = { status: 500, body: 'The database is down' };

const vert = (id, enabled = true) => ({ id, title: `Vert ${id}`, link: `https://brand.test/${id}`, enabled });

/**
 * The page with an admin on it, started.
 * @param {object} routes - The backend's answers.
 * @returns {Promise<object>} The page, with `stats()`, the three counts above the table, and `saveNew()`: a new vert is
 *   typed in the dialog and sent.
 */
async function vertsPage(routes) {
  const opened = await brandPage({
    url: 'https://brand.test/admin/verts',
    html: adminMarkup('verts/index'),
    routes: {
      ...googleAuth(),
      // The picture of an account that has none of its own
      'https://ui-avatars.com/api/': { abort: true },
      ...routes,
    },
    modules: {
      theme: path.join(THEMES_DIR, 'bootstrap', '_theme.js'),
      verts: path.join(CORE_DIR, 'js', 'pages', 'admin', 'verts', 'index.js'),
      visit: path.join(__dirname, '..', '..', 'lib', 'page', 'auth.js'),
    },
  });
  const { call, page } = opened;
  await call(async ({ verts, visit }, config) => {
    // Bootstrap takes nothing back from a dialog that still comes up
    document.addEventListener('shown.bs.modal', ({ target }) => { target.dataset.case = 'stands'; });
    await visit.boot(config, { account: { roles: { admin: true } } });
    await verts.default();
  }, { ...PAGE_CONFIG, environment: 'production', cloud: CLOUD });

  return {
    ...opened,
    stats: () => call(() => ['total', 'enabled', 'disabled'].map((each) => document.getElementById(`stat-${each}-verts`).textContent)),
    async saveNew() {
      await call(() => { document.getElementById('btn-new-vert').click(); });
      await page.waitForSelector('#vert-editor-modal[data-case="stands"]', wait);
      await page.type('#vert-title', 'Typed by hand');
      await page.type('#vert-link', 'https://brand.test/new');
      await page.click('#vert-editor-form button[type="submit"]');
    },
  };
}

/** Whether the dialog is open, the title in it, whether the page asks before it is left, and each notice: is it an error. */
const left = ({ call }) => call(({ visit }) => ({
  isOpen: document.getElementById('vert-editor-modal').classList.contains('show'),
  title: document.getElementById('vert-title').value,
  asks: visit.asksToLeave(),
  notices: visit.notifications().map(({ danger }) => danger),
}));

describe('admin-verts', () => {
  test('a list of more than one page is shown whole, and the counts are of all of it', async (t) => {
    const { call, requests, stats } = await vertsPage({
      [LIST]: ({ query: { startAfter } }) => ({
        json: startAfter ? { verts: [vert('v3')], nextCursor: null } : { verts: [vert('v1'), vert('v2', false)], nextCursor: 'v2' },
      }),
    });

    await t.waitFor(async () => assert.deepStrictEqual(await stats(), ['3', '2', '1']), wait);

    assert.deepStrictEqual(await call(() => [...document.querySelectorAll('#verts-tbody .font-monospace')].map(($id) => $id.textContent)), ['v1', 'v2', 'v3']);
    assert.deepStrictEqual(requests(LIST).map(({ query }) => query.startAfter), [undefined, 'v2']);
  });

  test('a save that fails says so once and leaves the dialog open with the words in it, and the page asks before it is left', async (t) => {
    const opened = await vertsPage({ [LIST]: { json: { verts: [], nextCursor: null } }, [CREATE]: FAILED });

    await opened.saveNew();

    await t.waitFor(async () => assert.deepStrictEqual(await left(opened), { isOpen: true, title: 'Typed by hand', asks: true, notices: [true] }), wait);
    await opened.page.waitForSelector('#vert-editor-form[data-form-state="ready"]', wait);
    assert.strictEqual((await left(opened)).asks, true);
  });

  test('a list that cannot be read after a save is no failed save: the dialog closes, and the page asks nothing before it is left', async (t) => {
    let isDown = false;
    const opened = await vertsPage({
      [LIST]: () => (isDown ? FAILED : { json: { verts: [], nextCursor: null } }),
      [CREATE]: () => { isDown = true; return { json: { success: true } }; },
    });

    await opened.saveNew();

    await t.waitFor(async () => assert.deepStrictEqual(await left(opened), { isOpen: false, title: 'Typed by hand', asks: false, notices: [false] }), wait);
    assert.strictEqual(opened.requests(LIST).length, 2);
  });
});
