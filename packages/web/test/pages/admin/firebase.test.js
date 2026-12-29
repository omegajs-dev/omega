/**
 * The document editor of the admin database explorer (`core/js/pages/admin/firebase/`), a form over a
 * real database: the page's own module on a Firestore emulator of the suite's own, under the
 * framework's real rules. The page reads there, and saves through the backend, whose answer is the
 * case's. What the page does around the editor is explorer.test.js's.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { ask, startFirebase } = require('../../../dist/vendor/devkit/test/firebase-emulator.js');
const { describe, test, before, after, needs, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { adminMarkup } = require('../../lib/admin-markup.js');
const { adminPage } = require('../../lib/admin-page.js');
const { RULES_SKIP, frameworkRules } = require('../../lib/framework-rules.js');

const wait = { timeout: SPAWN_TIMEOUT };

const COLLECTION = 'payments-orders';
const STORED = { title: 'As it is stored', note: 'Stored too' };

const WRITE = 'POST /omega/admin/firestore';

// The date the backend puts on a document it writes, and tells the page
const DATED = { updated: { timestamp: '2026-01-01T00:00:00.000Z', timestampUNIX: 1767225600 }, tag: 'admin/firebase' };

// The backend's answer when the stored document is another than the one the page read, and what the page says then
const CHANGED = { status: 409, body: 'The document was changed meanwhile: read it again, then save once more' };
const CHANGED_WORDS = 'Somebody changed this document after you opened it, so nothing was saved. "Load it again" shows the newer one in place of your text.';

// Bootstrap's own rule, so that what the page hides is out of sight here too
const HIDING = '<style>.d-none { display: none !important; }</style>';

describe('admin-firebase: the document editor', { skip: RULES_SKIP || needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => {
    firebase = await startFirebase({ projectId: 'demo-omega-web-admin-firebase', prefix: 'omega-web-admin-firebase-', rules: frameworkRules() });
  });
  after(() => firebase?.stop());

  const root = () => `projects/${firebase.projectId}/databases/(default)/documents`;
  const addressOf = (id) => `http://127.0.0.1:${firebase.ports.firestore}/v1/${root()}/${COLLECTION}/${id}`;

  /**
   * The editor open on a document of the case's own.
   * @param {string} id - The document's.
   * @param {object} [options]
   * @param {object} [options.answer] - The backend's to every save, that it is written unless the case says otherwise.
   * @param {object} [options.fields] - What the document holds, each field as Firestore's own REST API types it, STORED unless given.
   * @returns {Promise<object>} `save(text)`, an admin's typing over what stands there and pressing Save, or a press alone with
   *   no text, `press(selector)`, `seen()`, what the page shows then, `asked()`, each save the backend was asked for, and
   *   `stored()`, what the database holds, which the page itself never changes.
   */
  async function openEditor(id, { answer = { json: { path: `${COLLECTION}/${id}`, metadata: DATED } }, fields } = {}) {
    await (fields ? ask(addressOf(id), { method: 'PATCH', body: { fields } }) : firebase.seed(`${COLLECTION}/${id}`, STORED));
    const { call, page, requests } = await adminPage(firebase, 'firebase', {
      html: `${HIDING}${adminMarkup('firebase/index')}`,
      modules: { formError: path.join(__dirname, '..', '..', 'lib', 'page', 'form-error.js') },
      routes: { [WRITE]: answer },
    });
    await page.click(`[data-collection="${COLLECTION}"]`);
    await page.waitForSelector(`.btn-view-doc[data-doc-id="${id}"]`, wait);
    await page.click(`.btn-view-doc[data-doc-id="${id}"]`);
    await page.click('#btn-edit-doc');

    return {
      async save(text) {
        if (text) {
          await call(() => { document.querySelector('#doc-edit-form [name="document"]').select(); });
          await page.keyboard.type(text);
        }
        await page.click('#doc-edit-form [type="submit"]');
      },
      press: (selector) => page.click(selector),
      seen: () => call(({ formError }) => {
        const $field = document.querySelector('#doc-edit-form [name="document"]');
        const $reload = document.getElementById('btn-reload-doc');
        return {
          isEditing: $field.closest('.d-none') === null,
          text: $field.value,
          error: formError.errorIn('#doc-edit-form'),
          viewer: JSON.parse(document.getElementById('doc-json-content').textContent),
          reload: $reload?.checkVisibility() ? $reload.textContent.trim() : null,
          // The card the form stands in, a notice over the page left out
          card: document.getElementById('view-document').innerText,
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

  test('a document with a field deleted goes to the backend once and whole, with the one that was read, and the viewer shows it as it was dated', async (t) => {
    const { save, seen, asked, stored } = await openEditor('order-good');

    await save('{ "title": "As it was typed" }');

    await t.waitFor(async () => assert.strictEqual((await seen()).isEditing, false), wait);
    assert.deepStrictEqual(asked(), [{
      path: `${COLLECTION}/order-good`, document: { title: 'As it was typed' }, merge: false, before: STORED, metadataTag: 'admin/firebase',
    }]);
    assert.deepStrictEqual((await seen()).viewer, { title: 'As it was typed', metadata: DATED });
    assert.deepStrictEqual(await stored(), STORED, 'the page itself writes nothing');
  });

  test('a second save starts from the document as the first one stored it, its date included', async (t) => {
    const { save, press, seen, asked } = await openEditor('order-twice');
    await save('{ "title": "Typed first" }');
    await t.waitFor(async () => assert.strictEqual((await seen()).isEditing, false), wait);

    await press('#btn-edit-doc');
    await save('{ "title": "Typed second" }');

    await t.waitFor(() => assert.strictEqual(asked().length, 2), wait);
    assert.deepStrictEqual(asked()[1].before, { title: 'Typed first', metadata: DATED });
  });

  test('a document somebody changed since keeps the typed text and says so at the form, and "Load it again" puts the newer one in its place, to save from', async (t) => {
    const { save, press, seen, asked } = await openEditor('order-changed', { answer: CHANGED });
    const newer = { title: 'By somebody else', note: 'Newer' };
    const typed = '{ "title": "As it was typed" }';
    await firebase.seed(`${COLLECTION}/order-changed`, newer);

    await save(typed);

    await t.waitFor(async () => assert.ok((await seen()).card.includes(CHANGED_WORDS)), wait);
    const refused = await seen();
    assert.deepStrictEqual([refused.isEditing, refused.text, refused.reload], [true, typed, 'Load it again']);

    await press('#btn-reload-doc');

    await t.waitFor(async () => assert.deepStrictEqual(JSON.parse((await seen()).text), newer), wait);
    const loaded = await seen();
    assert.deepStrictEqual([loaded.isEditing, loaded.viewer, loaded.reload], [true, newer, null]);

    await save('{ "title": "Typed over the newer one" }');

    await t.waitFor(() => assert.strictEqual(asked().length, 2), wait);
    assert.deepStrictEqual(asked().map((sent) => sent.before), [STORED, newer]);

    // The list has the newer one too: opened from there, it is no older one again
    await press('#btn-cancel-edit');
    await press('#btn-back-to-list');
    await press('.btn-view-doc[data-doc-id="order-changed"]');
    assert.deepStrictEqual((await seen()).viewer, newer);
  });

  test('"Load it again" says that the document is gone where somebody deleted it, and the typed text stays', async (t) => {
    const { save, press, seen } = await openEditor('order-gone', { answer: CHANGED });
    const typed = '{ "title": "As it was typed" }';
    await ask(addressOf('order-gone'), { method: 'DELETE' });
    await save(typed);
    await t.waitFor(async () => assert.strictEqual((await seen()).reload, 'Load it again'), wait);

    await press('#btn-reload-doc');

    await t.waitFor(async () => assert.ok((await seen()).page.includes('This document is gone: somebody deleted it.')), wait);
    const { isEditing, text } = await seen();
    assert.deepStrictEqual({ isEditing, text }, { isEditing: true, text: typed });
  });

  test('a save the backend refuses for another reason keeps the text, and the page says why and offers no newer document', async (t) => {
    const words = 'Property __title__ contains an invalid nested entity.';
    const { save, seen } = await openEditor('order-refused', { answer: { status: 500, body: words } });
    const typed = '{ "__title__": "As it was typed" }';

    await save(typed);

    await t.waitFor(async () => assert.ok((await seen()).page.includes(words)), wait);
    const { isEditing, text, reload } = await seen();
    assert.deepStrictEqual({ isEditing, text, reload }, { isEditing: true, text: typed, reload: null });
  });

  test('a time, a place and a link stand in the editor in Google\'s form, and go out as they stand there', async (t) => {
    const { save, seen, asked } = await openEditor('order-kinds', {
      fields: {
        paid: { timestampValue: '2026-01-01T00:00:00.123456Z' },
        shop: { geoPointValue: { latitude: 48.25, longitude: -11.5 } },
        buyer: { referenceValue: `${root()}/users/user-1` },
      },
    });
    const inGooglesForm = {
      paid: { type: 'firestore/timestamp/1.0', seconds: 1767225600, nanoseconds: 123456000 },
      shop: { type: 'firestore/geoPoint/1.0', latitude: 48.25, longitude: -11.5 },
      buyer: { type: 'firestore/documentReference/1.0', referencePath: 'users/user-1' },
    };
    assert.deepStrictEqual(JSON.parse((await seen()).text), inGooglesForm);

    await save();

    await t.waitFor(() => assert.strictEqual(asked().length, 1), wait);
    assert.deepStrictEqual(asked()[0].document, inGooglesForm);
  });
});
