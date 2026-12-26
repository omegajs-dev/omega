/**
 * The /notes page module (src/assets/js/pages/notes.js) in a real Chrome page, with
 * the real client, DOM, form and bindings: it draws what GET /notes answers, escaped,
 * the empty state following the list, and shows the count of the account the client
 * follows (0 when absent), with no listener of its own. Two clouds are answered here:
 * Google's sign-in by routes, and Firestore by a module holding each document it is
 * asked for (the monorepo's e2e lanes run both on the emulators).
 * Run (from this target): npx omega test test/pages/notes.test.js
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, casePage, PAGE_CONFIG } = require('@omega.js/web/test');

const modules = { notes: path.join(__dirname, '..', '..', 'src', 'assets', 'js', 'pages', 'notes.js') };

// The backend's own notes function, never /omega/notes: a request anywhere else fails the case.
const LIST = 'GET https://api.brand.test/notes';

// What the notes-list section holds of the page's, the counter's binding included.
const HTML = `
  <span id="created" data-omega-bind="@text notes.created"></span>
  <form id="notes-form"><input type="text" name="text"><button type="submit">Add</button></form>
  <ul id="notes-list"><li>stale</li></ul>
  <p id="notes-empty">No notes yet</p>`;

const CONFIG = {
  ...PAGE_CONFIG,
  brand: { id: 'test', url: 'https://brand.test' },
  cloud: { config: { apiKey: 'test-key', authDomain: 'brand.test', projectId: 'brand-test' } },
};

// An unsigned token: the SDK reads its claims and never its signature.
const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const TOKEN = `${part({ alg: 'none' })}.${part({ sub: 'uid-1', iat: 0, exp: 4102444800 })}.x`;

const GOOGLE = {
  'POST https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken': { json: { idToken: TOKEN, refreshToken: TOKEN, expiresIn: '3600' } },
  'POST https://identitytoolkit.googleapis.com/v1/accounts:lookup': { json: { users: [{ localId: 'uid-1', email: 'ada@brand.test' }] } },
  'POST https://securetoken.googleapis.com/v1/token': { json: { access_token: TOKEN, refresh_token: TOKEN, expires_in: '3600', user_id: 'uid-1' } },
};

// What any page tells the backend about the person who signed in on it.
const ACTIVITY = { 'POST https://api.brand.test/omega/user/activity': { json: { agreed: true } } };

// Firestore's side of the SDK: the case sends each follow of a document its snapshots.
const FIRESTORE = {
  'firebase/firestore': `
    const follows = globalThis.follows = [];
    const snapshot = (data) => ({ exists: () => true, data: () => data, metadata: { fromCache: false } });
    export const initializeFirestore = () => 'db';
    export const memoryLocalCache = () => ({});
    export const memoryEagerGarbageCollector = () => ({});
    export const doc = (db, ...segments) => segments.join('/');
    export const onSnapshot = (docPath, options, callback) => {
      const follow = { docPath, stopped: false, send: (data) => callback(snapshot(data)) };
      follows.push(follow);
      return () => { follow.stopped = true; };
    };`,
};

function note(id, text) {
  return { id, owner: 'uid-1', text, metadata: { created: { timestamp: '2026-09-25T12:00:00.000Z', timestampUNIX: 1790337600 } } };
}

/** A page holding the section, its client booted, GET /notes answering `notes`. */
async function notesPage(notes = []) {
  const opened = await casePage({ html: HTML, routes: { ...GOOGLE, ...ACTIVITY, [LIST]: { json: { notes } } } });
  await opened.load(modules, { stubs: FIRESTORE });
  await opened.call(({ omega }, config) => omega.initialize(config).then(() => {}), CONFIG);
  return opened;
}

/** What `loadNotes` hands back, and what it left on the page. */
const drawList = (call) => call(async ({ notes, omega }) => {
  const $list = document.getElementById('notes-list');
  const $empty = document.getElementById('notes-empty');
  const drawn = await notes.loadNotes({ omega, $list, $empty });
  return {
    drawn: drawn.map(({ id }) => id),
    rows: [...$list.children].map(($row) => ({
      text: $row.querySelector('.notes-list__text').textContent,
      deletes: $row.querySelector('[data-note-delete]').dataset.noteDelete,
    })),
    images: $list.querySelectorAll('img').length,
    text: $list.textContent,
    emptyHidden: $empty.hidden,
  };
});

/** The page's module running as the site runs it, its visitor signed in and their first follow open. */
async function signedInPage(t) {
  const opened = await notesPage();
  const { call } = opened;
  await call(async ({ notes, omega }) => {
    await notes.default({ omega });
    await omega.auth.signInWithCustomToken('a-custom-token');
  });
  await t.waitFor(async () => assert.strictEqual((await follows(call)).length, 1, 'signing in opens one follow'));
  return opened;
}

const follows = (call) => call(() => window.follows.map(({ docPath, stopped }) => ({ docPath, stopped })));

/** Send the newest follow a document; answers what the counter then shows. */
const counterAfter = (call, data) => call((loaded, sent) => {
  window.follows.at(-1).send(sent);
  return document.getElementById('created').textContent;
}, data);

describe('notes', () => {
  test('loadNotes draws what GET /notes answers, escaped', async () => {
    const { call, requests } = await notesPage([
      note('n1', 'Buy milk'),
      note('n2', '<img src=x onerror=alert(1)>'),
    ]);

    const list = await drawList(call);

    const asked = requests(LIST);
    assert.strictEqual(asked.length, 1, 'one request');
    assert.deepStrictEqual(asked[0].query, { limit: '20' });
    assert.strictEqual(asked[0].body, undefined, 'a GET carries no body');

    assert.deepStrictEqual(list.drawn, ['n1', 'n2'], 'it hands back the notes it drew');
    assert.deepStrictEqual(list.rows, [
      { text: 'Buy milk', deletes: 'n1' },
      { text: '<img src=x onerror=alert(1)>', deletes: 'n2' },
    ], 'each note renders as text, with its delete button');
    assert.strictEqual(list.images, 0, 'a note\'s markup never becomes markup');
    assert.strictEqual(list.emptyHidden, true, 'the empty state hides while notes exist');
  });

  test('an empty answer clears the list and shows the empty state', async () => {
    const { call } = await notesPage([]);

    const list = await drawList(call);

    assert.strictEqual(list.text, '', 'nothing left from the last draw');
    assert.strictEqual(list.emptyHidden, false, 'the empty state shows');
  });

  test('the page binds notes.created at each change of the account, 0 with no notes key, and loads the list once', async (t) => {
    const { call, requests } = await signedInPage(t);

    assert.deepStrictEqual(await follows(call), [{ docPath: 'users/uid-1', stopped: false }], 'the client alone follows the user\'s own document');

    assert.strictEqual(await counterAfter(call, { notes: { created: 4 } }), '4');
    assert.strictEqual(await counterAfter(call, { auth: { uid: 'uid-1' } }), '0', 'no notes key binds 0');
    await t.waitFor(() => assert.strictEqual(requests(LIST).length, 1));
  });

  test('signing out stops the follow and starts no other', async (t) => {
    const { call } = await signedInPage(t);
    assert.strictEqual((await follows(call))[0].stopped, false, 'nothing stopped while signed in');

    await call(({ omega }) => omega.auth.signOut().then(() => {}));

    await t.waitFor(async () => assert.deepStrictEqual(
      await follows(call), [{ docPath: 'users/uid-1', stopped: true }], 'the follow stops on sign-out, and no new follow starts',
    ));
  });
});
