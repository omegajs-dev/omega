/**
 * The admin database explorer (`core/js/pages/admin/firebase/`) over a real database: the page's own
 * module on a Firestore emulator of the suite's own, under the framework's real rules. What a slow
 * answer does there is slow-answers.test.js's.
 */
const assert = require('node:assert/strict');
const { startFirebase } = require('../../../dist/vendor/devkit/test/firebase-emulator.js');
const { describe, test, before, after, needs, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { adminMarkup } = require('../../lib/admin-markup.js');
const { adminPage, ADMIN } = require('../../lib/admin-page.js');
const { RULES_SKIP, frameworkRules } = require('../../lib/framework-rules.js');

const wait = { timeout: SPAWN_TIMEOUT };

describe('admin-explorer', { skip: RULES_SKIP || needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => {
    firebase = await startFirebase({ projectId: 'demo-omega-web-admin-explorer', prefix: 'omega-web-admin-explorer-', rules: frameworkRules() });
  });
  after(() => firebase?.stop());

  /** The explorer with an admin on it, `press(selector)`, and `listed()`, the ids of the documents it lists. */
  async function explorerPage() {
    const opened = await adminPage(firebase, 'firebase', { html: adminMarkup('firebase/index') });
    const { call } = opened;

    return {
      ...opened,
      press: (selector) => call((loaded, found) => { document.querySelector(found).click(); }, selector),
      listed: () => call(() => [...document.querySelectorAll('#docs-tbody .btn-view-doc')].map(({ dataset }) => dataset.docId)),
    };
  }

  test('the editor of a document keeps what an admin types through a new plan of theirs, and closes, the words gone and nothing to save, when another admin signs in', async (t) => {
    const stored = { title: 'As it is stored' };
    await firebase.seed('payments-orders/order-1', stored);
    const { call, admin, nextSignsIn, press, listed } = await explorerPage();
    const editor = () => call(() => {
      const $editor = document.getElementById('doc-json-editor');
      // "Save" stands in the same wrapper
      return { isOpen: document.getElementById('btn-save-doc').closest('.d-none') === null, holds: $editor.value };
    });
    const typed = '{ "title": "Half typed" }';
    await press('[data-collection="payments-orders"]');
    await t.waitFor(async () => assert.deepStrictEqual(await listed(), ['order-1']), wait);
    await press('.btn-view-doc');
    await press('#btn-edit-doc');
    await call((loaded, words) => { document.getElementById('doc-json-editor').value = words; }, typed);

    await firebase.seed(`users/${admin.uid}`, { ...ADMIN, subscription: { product: { id: 'pro' }, status: 'active' } });
    await t.waitFor(async () => assert.strictEqual(await call(({ omega }) => omega.auth.user.plan), 'pro'), wait);
    assert.deepStrictEqual(await editor(), { isOpen: true, holds: typed });

    await nextSignsIn();
    assert.deepStrictEqual(await editor(), { isOpen: false, holds: '' });
    assert.deepStrictEqual(await call(() => JSON.parse(document.getElementById('doc-json-content').textContent)), stored);
  });

  test('"Load more" adds the next documents of a collection to the list, each once, and is there to press again', async (t) => {
    // The page lists twenty at a time
    const ids = Array.from({ length: 42 }, (entry, index) => `note-${String(index).padStart(2, '0')}`);
    await Promise.all(ids.map((id) => firebase.seed(`notifications/${id}`, { title: id })));
    const { call, press, listed } = await explorerPage();
    await press('[data-collection="notifications"]');
    await t.waitFor(async () => assert.deepStrictEqual(await listed(), ids.slice(0, 20)), wait);

    for (const count of [40, 42]) {
      await press('#btn-load-more-docs');

      await t.waitFor(async () => assert.deepStrictEqual(await listed(), ids.slice(0, count)), wait);
      assert.deepStrictEqual(await call(() => {
        const $button = document.getElementById('btn-load-more-docs');
        return { says: $button.textContent.trim(), isHeld: $button.disabled };
      }), { says: 'Load more', isHeld: false });
    }
  });
});
