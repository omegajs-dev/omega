/**
 * The document editor of the admin database explorer (`core/js/pages/admin/firebase/`), a form over a
 * real database: the page's own module on a Firestore emulator of the suite's own, under the
 * framework's real rules. What the page does around the editor is explorer.test.js's.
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

describe('admin-firebase: the document editor', { skip: RULES_SKIP || needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => {
    firebase = await startFirebase({ projectId: 'demo-omega-web-admin-firebase', prefix: 'omega-web-admin-firebase-', rules: frameworkRules() });
  });
  after(() => firebase?.stop());

  /**
   * The editor open on a document of the case's own, which holds STORED.
   * @param {object} t - The case's context.
   * @param {string} id - The document's.
   * @returns {Promise<object>} `save(text)`, an admin's typing over what stands there and pressing Save, `seen()`, what the
   *   page shows then, `stored()`, what the database holds, and `writes()`, how many writes the page sent it.
   */
  async function openEditor(t, id) {
    await firebase.seed(`${COLLECTION}/${id}`, STORED);
    const { call, page } = await adminPage(firebase, 'firebase', {
      html: adminMarkup('firebase/index'),
      modules: { formError: path.join(__dirname, '..', '..', 'lib', 'page', 'form-error.js') },
    });
    await page.click(`[data-collection="${COLLECTION}"]`);
    await page.waitForSelector(`.btn-view-doc[data-doc-id="${id}"]`, wait);
    await page.click(`.btn-view-doc[data-doc-id="${id}"]`);
    await page.click('#btn-edit-doc');

    // Counted on its way to the real one
    await call(({ omega }) => {
      window.writes = 0;
      const { doc } = omega.firestore;
      omega.firestore.doc = (...at) => {
        const ref = doc.apply(omega.firestore, at);
        const { set } = ref;
        return Object.assign(ref, { set(...args) { window.writes += 1; return set.apply(ref, args); } });
      };
    });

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
      stored: () => firebase.read(`${COLLECTION}/${id}`),
      writes: () => call(() => window.writes),
    };
  }

  test('broken JSON is an error under the field, and nothing is written', async (t) => {
    const { save, seen, stored, writes } = await openEditor(t, 'order-broken');

    await save('{ "title": ');

    await t.waitFor(async () => assert.match(String((await seen()).error), /^Invalid JSON: /), wait);
    const { isEditing, text } = await seen();
    assert.deepStrictEqual({ isEditing, text }, { isEditing: true, text: '{ "title": ' });
    assert.strictEqual(await writes(), 0);
    assert.deepStrictEqual(await stored(), STORED);
  });

  test('good JSON is written once, and the viewer shows it', async (t) => {
    const { save, seen, stored, writes } = await openEditor(t, 'order-good');

    await save('{ "title": "As it was typed" }');

    await t.waitFor(async () => assert.strictEqual((await seen()).isEditing, false), wait);
    assert.deepStrictEqual((await seen()).viewer, { title: 'As it was typed' });
    assert.deepStrictEqual(await stored(), { title: 'As it was typed' });
    assert.strictEqual(await writes(), 1);
  });

  test('a write the database refuses keeps the text, and the page says why', async (t) => {
    const { save, seen, stored } = await openEditor(t, 'order-refused');
    // Firestore keeps such names for itself
    const typed = '{ "__title__": "As it was typed" }';

    await save(typed);

    await t.waitFor(async () => assert.match((await seen()).page, /cannot begin and end with "__"/), wait);
    const { isEditing, text } = await seen();
    assert.deepStrictEqual({ isEditing, text }, { isEditing: true, text: typed });
    assert.deepStrictEqual(await stored(), STORED);
  });
});
