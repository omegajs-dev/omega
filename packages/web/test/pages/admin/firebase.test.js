/**
 * The document editor of the admin database explorer (`core/js/pages/admin/firebase/`), a form over a
 * real database: the page's own module on a Firestore emulator of the suite's own, under the
 * framework's real rules. The page reads there, and saves through the backend, whose answer is the
 * case's. What the page does around the editor is explorer.test.js's.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { startFirebase } = require('../../../dist/vendor/devkit/test/firebase-emulator.js');
const { describe, test, before, after, needs, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { adminMarkup } = require('../../lib/admin-markup.js');
const { adminPage } = require('../../lib/admin-page.js');
const { RULES_SKIP, frameworkRules } = require('../../lib/framework-rules.js');

const wait = { timeout: SPAWN_TIMEOUT };

const COLLECTION = 'payments-orders';
const STORED = { title: 'As it is stored' };

const WRITE = 'POST /omega/admin/firestore';

describe('admin-firebase: the document editor', { skip: RULES_SKIP || needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => {
    firebase = await startFirebase({ projectId: 'demo-omega-web-admin-firebase', prefix: 'omega-web-admin-firebase-', rules: frameworkRules() });
  });
  after(() => firebase?.stop());

  /**
   * The editor open on a document of the case's own, which holds STORED.
   * @param {string} id - The document's.
   * @param {object} [answer] - The backend's to a save, that it is written unless the case says otherwise.
   * @returns {Promise<object>} `save(text)`, an admin's typing over what stands there and pressing Save, `seen()`, what the
   *   page shows then, `asked()`, each save the backend was asked for, and `stored()`, what the database holds, which the
   *   page itself never changes.
   */
  async function openEditor(id, answer = { json: { path: `${COLLECTION}/${id}` } }) {
    await firebase.seed(`${COLLECTION}/${id}`, STORED);
    const { call, page, requests } = await adminPage(firebase, 'firebase', {
      html: adminMarkup('firebase/index'),
      modules: { formError: path.join(__dirname, '..', '..', 'lib', 'page', 'form-error.js') },
      routes: { [WRITE]: answer },
    });
    await page.click(`[data-collection="${COLLECTION}"]`);
    await page.waitForSelector(`.btn-view-doc[data-doc-id="${id}"]`, wait);
    await page.click(`.btn-view-doc[data-doc-id="${id}"]`);
    await page.click('#btn-edit-doc');

    return {
      async save(text) {
        await call(() => { document.querySelector('#doc-edit-form [name="document"]').select(); });
        await page.keyboard.type(text);
        await page.click('#doc-edit-form [type="submit"]');
      },
      seen: () => call(({ formError }) => {
        const $field = document.querySelector('#doc-edit-form [name="document"]');
        return {
          isEditing: $field.closest('.d-none') === null,
          text: $field.value,
          error: formError.errorIn('#doc-edit-form'),
          viewer: JSON.parse(document.getElementById('doc-json-content').textContent),
          page: document.body.innerText,
        };
      }),
      asked: () => requests(WRITE).map(({ body }) => body),
      stored: () => firebase.read(`${COLLECTION}/${id}`),
    };
  }

  test('broken JSON is an error under the field, and nothing is sent', async (t) => {
    const { save, seen, asked, stored } = await openEditor('order-broken');

    await save('{ "title": ');

    await t.waitFor(async () => assert.match(String((await seen()).error), /^Invalid JSON: /), wait);
    const { isEditing, text } = await seen();
    assert.deepStrictEqual({ isEditing, text }, { isEditing: true, text: '{ "title": ' });
    assert.deepStrictEqual(asked(), []);
    assert.deepStrictEqual(await stored(), STORED);
  });

  test('a list is an error under the field, and nothing is sent', async (t) => {
    const { save, seen, asked } = await openEditor('order-list');

    await save('[1, 2]');

    await t.waitFor(async () => assert.match(String((await seen()).error), /^A document is an object/), wait);
    const { isEditing, text } = await seen();
    assert.deepStrictEqual({ isEditing, text }, { isEditing: true, text: '[1, 2]' });
    assert.deepStrictEqual(asked(), []);
  });

  test('good JSON goes to the backend once with the document\'s path, and the viewer shows it', async (t) => {
    const { save, seen, asked, stored } = await openEditor('order-good');

    await save('{ "title": "As it was typed" }');

    await t.waitFor(async () => assert.strictEqual((await seen()).isEditing, false), wait);
    assert.deepStrictEqual((await seen()).viewer, { title: 'As it was typed' });
    assert.deepStrictEqual(asked(), [{ path: `${COLLECTION}/order-good`, document: { title: 'As it was typed' }, metadataTag: 'admin/firebase' }]);
    assert.deepStrictEqual(await stored(), STORED, 'the page itself writes nothing');
  });

  test('a save the backend refuses keeps the text, and the page says why', async (t) => {
    const words = 'Property __title__ contains an invalid nested entity.';
    const { save, seen } = await openEditor('order-refused', { status: 500, body: words });
    const typed = '{ "__title__": "As it was typed" }';

    await save(typed);

    await t.waitFor(async () => assert.ok((await seen()).page.includes(words)), wait);
    const { isEditing, text } = await seen();
    assert.deepStrictEqual({ isEditing, text }, { isEditing: true, text: typed });
  });
});
