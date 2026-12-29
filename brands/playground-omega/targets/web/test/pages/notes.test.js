/**
 * The /notes page module (src/assets/js/pages/notes.js) in a real Chrome page, with
 * the real client, DOM, form and bindings: it draws what GET /notes answers, escaped,
 * the empty state following the list, and shows the count of the account the client
 * follows (0 when absent), with no listener of its own. "Export" starts a background job
 * and writes its text out, a page loaded again included. Two clouds are answered here:
 * Google's sign-in by routes, and Firestore by a module holding each document it is
 * asked for (the monorepo's e2e lanes run both on the emulators).
 * Run (from this target): npx omega test test/pages/notes.test.js
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { describe, test, casePage, happensWithin, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');

const wait = { timeout: SPAWN_TIMEOUT };

const modules = { notes: path.join(__dirname, '..', '..', 'src', 'assets', 'js', 'pages', 'notes.js') };

// The backend's own notes function, never /omega/notes: a request anywhere else fails the case.
const LIST = 'GET https://api.brand.test/notes';
const SAVE = 'POST https://api.brand.test/notes';

// omega's own route for a background job, the one request "Export" makes.
const EXPORT = 'POST https://api.brand.test/omega/background-jobs';

// The page's own section, each argument by its name in place of its words. The counter gets an id to
// read it by, and the list a row that no answer has drawn.
const HTML = jetpack.read(path.join(__dirname, '..', '..', 'src', '_sections', 'notes-list', 'section.html'))
  .replace(/{% comment %}[\s\S]*?{% endcomment %}/g, '')
  .replace(/{{\s*args\.(\w+)[^}]*}}/g, '$1')
  .replace('data-omega-bind="@text notes.created"', 'id="created" $&')
  .replace(/<ul id="notes-list"[^>]*>/, '$&<li>stale</li>');

const CONFIG = {
  ...PAGE_CONFIG,
  brand: { id: 'test', url: 'https://brand.test' },
  cloud: { config: { apiKey: 'test-key', authDomain: 'brand.test', projectId: 'brand-test' } },
};

// An unsigned token: the SDK reads its claims and never its signature. A custom token is the uid it signs in.
const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const tokenOf = (uid) => `${part({ alg: 'none' })}.${part({ sub: uid, iat: 0, exp: 4102444800 })}.x`;
const uidOf = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).sub;

const GOOGLE = {
  'POST https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken': ({ body }) => (
    { json: { idToken: tokenOf(body.token), refreshToken: tokenOf(body.token), expiresIn: '3600' } }
  ),
  'POST https://identitytoolkit.googleapis.com/v1/accounts:lookup': ({ body }) => (
    { json: { users: [{ localId: uidOf(body.idToken), email: `${uidOf(body.idToken)}@brand.test` }] } }
  ),
  'POST https://securetoken.googleapis.com/v1/token': ({ body }) => {
    const token = new URLSearchParams(body).get('refresh_token');
    return { json: { access_token: token, refresh_token: token, expires_in: '3600', user_id: uidOf(token) } };
  },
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

/** A page holding the section, its client booted, GET /notes answering `notes`, or what `answer` says to whoever asks. */
async function notesPage(notes = [], answer = () => ({ json: { notes } }), routes = {}) {
  const opened = await casePage({ html: HTML, routes: { ...GOOGLE, ...ACTIVITY, [LIST]: ({ headers }) => answer(headers.authorization), [SAVE]: { json: {} }, ...routes } });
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

/** Have the page's module run as the site runs it. */
const runs = (call) => call(({ notes, omega }) => notes.default({ omega }).then(() => {}));

const follows = (call) => call(() => window.follows.map(({ docPath, stopped }) => ({ docPath, stopped })));

/** Sign <uid> in, whose follow is the <count>th the page has opened. */
async function signsIn(t, call, uid, count = 1) {
  await call(({ omega }, token) => omega.auth.signInWithCustomToken(token).then(() => {}), uid);
  await t.waitFor(async () => assert.strictEqual((await follows(call)).length, count, 'signing in opens one follow'), wait);
}

/** The page's module running, its visitor signed in and their first follow open. */
async function signedInPage(t, answer, routes) {
  const opened = await notesPage([], answer, routes);
  await runs(opened.call);
  await signsIn(t, opened.call, 'uid-1');
  return opened;
}

/** A page with no module running, its visitor signed in and their record there. */
async function landedPage(t, notes) {
  const opened = await notesPage(notes);
  await signsIn(t, opened.call, 'uid-1');
  await counterAfter(opened.call, {});
  return opened;
}

/** Send the newest follow a document; answers what the counter then shows. */
const counterAfter = (call, data) => call((loaded, sent) => {
  window.follows.at(-1).send(sent);
  return document.getElementById('created').textContent;
}, data);

describe('notes', () => {
  test('loadNotes draws what GET /notes answers, escaped', async (t) => {
    const { call, requests } = await landedPage(t, [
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

  test('an empty answer clears the list and shows the empty state', async (t) => {
    const { call } = await landedPage(t, []);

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

  test('the next page shows the count the browser saved at once, and asks for the list once the record is there, one time', async (t) => {
    const { call, page, load, requests } = await signedInPage(t);
    await counterAfter(call, { notes: { created: 4 } });
    await t.waitFor(() => assert.strictEqual(requests(LIST).length, 1), wait);
    await page.reload();
    await load(modules, { stubs: FIRESTORE });
    await call(async ({ notes, omega }, config) => {
      await omega.initialize(config);
      await notes.default({ omega });
    }, CONFIG);

    await t.waitFor(async () => assert.strictEqual(await call(() => document.getElementById('created').textContent), '4'), wait);
    const isAsked = (times) => happensWithin(t, () => assert.ok(requests(LIST).length > times), { timeout: 750, interval: 50 });
    assert.strictEqual(await isAsked(1), false, 'the answer about the record is not there yet');

    assert.strictEqual(await counterAfter(call, { notes: { created: 5 } }), '5');
    await t.waitFor(() => assert.strictEqual(requests(LIST).length, 2), wait);
    assert.strictEqual(await isAsked(2), false);
  });

  test('the page says that there are no notes once an answer has said so, and not before', async (t) => {
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    const { call, requests } = await signedInPage(t, async () => { await arrived; return { json: { notes: [] } }; });
    const isSaid = () => call(() => !document.getElementById('notes-empty').hidden);
    await counterAfter(call, {});
    await t.waitFor(() => assert.strictEqual(requests(LIST).length, 1), wait);

    assert.strictEqual(await isSaid(), false);

    arrive();
    await t.waitFor(async () => assert.strictEqual(await isSaid(), true), wait);
  });

  /** GET /notes, whose answer to uid-1 waits for <arrived>. */
  const firstOneLate = (arrived) => async (bearer) => {
    if (uidOf(bearer) !== 'uid-1') return { json: { notes: [note('n2', 'Words of the next one')] } };
    await arrived;
    return { json: { notes: [note('n1', 'Words of the first')] } };
  };

  // The saved account is drawn at once, while the first one's is still the last the server has answered
  test('the notes of a person that come while the saved account of the next one stands on the page are not shown, nor once the record of that one is there', async (t) => {
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    t.after(arrive);
    const { call, requests } = await notesPage([], firstOneLate(arrived));
    const shows = (part) => call((loaded, id) => document.getElementById(id).innerText, part);
    await runs(call);
    // His own sign-in leaves his copy, which another tab brings back once the first one is here
    await signsIn(t, call, 'uid-2');
    await counterAfter(call, { notes: { created: 7 } });
    const copy = await call(({ omega }) => omega.storage.get('auth'));
    await signsIn(t, call, 'uid-1', 2);
    await counterAfter(call, {});
    await t.waitFor(() => assert.strictEqual(requests(LIST).filter(({ headers }) => uidOf(headers.authorization) === 'uid-1').length, 1, 'the premise: they are asked for'), wait);
    await call(({ omega }, saved) => { omega.storage.set('auth', saved); }, copy);
    await signsIn(t, call, 'uid-2', 3);
    await t.waitFor(async () => assert.strictEqual(await shows('created'), '7', 'the premise: the saved account stands there'), wait);

    const isShown = async () => assert.match(await shows('notes-list'), /Words of the first/);
    arrive();
    assert.strictEqual(await happensWithin(t, isShown, { timeout: 750, interval: 50 }), false);

    await counterAfter(call, { notes: { created: 7 } });
    await t.waitFor(async () => assert.match(await shows('notes-list'), /Words of the next one/), wait);
    assert.strictEqual(await happensWithin(t, isShown, { timeout: 750, interval: 50 }), false);
  });

  test('the notes of a person that come once somebody else has signed in are not shown', async (t) => {
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    const { call, requests } = await signedInPage(t, firstOneLate(arrived));
    const shown = () => call(() => document.getElementById('notes-list').innerText);
    await counterAfter(call, {});
    await t.waitFor(() => assert.strictEqual(requests(LIST).length, 1), wait);

    await signsIn(t, call, 'uid-2', 2);
    await counterAfter(call, {});
    await t.waitFor(async () => assert.match(await shown(), /Words of the next one/), wait);
    arrive();

    const isShown = async () => assert.match(await shown(), /Words of the first/);
    assert.strictEqual(await happensWithin(t, isShown, { timeout: 750, interval: 50 }), false);
  });

  test('a note that is stored empties the form, also when the list cannot be read after it', async (t) => {
    let isDown = false;
    const { call, page, requests } = await signedInPage(t, () => (isDown ? { status: 500, body: 'The list is down' } : { json: { notes: [] } }));
    await counterAfter(call, {});
    await t.waitFor(() => assert.strictEqual(requests(LIST).length, 1), wait);
    isDown = true;
    await page.waitForSelector('#notes-form[data-form-state="ready"]', wait);
    await page.type('[name="text"]', 'Buy milk');

    await call(() => { document.querySelector('#notes-form button').click(); });

    await t.waitFor(async () => assert.match(await call(() => document.body.innerText), /The list is down/), wait);
    await t.waitFor(async () => assert.strictEqual(await call(() => document.querySelector('[name="text"]').value), ''), wait);
    assert.deepStrictEqual(requests(SAVE).map(({ body }) => body), [{ text: 'Buy milk' }]);
  });

  // ─── Export ───
  const JOB = 'background-jobs/export1';
  const [HALF, WHOLE] = ['Buy milk. Call the plumber', 'Buy milk. Call the plumber about the kitchen tap. Water the plants.'];

  /** A page whose visitor is signed in and has pressed "Export": their job waits, and every look at the page is kept. */
  async function exporting(t) {
    const opened = await signedInPage(t, undefined, { [EXPORT]: { json: { job: 'export1' } } });
    await counterAfter(opened.call, {});
    await watchText(opened.call);
    await opened.call(() => { [...document.querySelectorAll('button')].find(($button) => /export/i.test($button.innerText)).click(); });
    await follow(t, opened.call);
    await jobStands(opened.call, { status: 'pending' });
    return opened;
  }

  /** From now on, note at each frame how much of the exported text the page shows. */
  const watchText = (call) => call((loaded, text) => {
    window.looks = [];
    const look = () => {
      const shown = document.body.innerText;
      let length = text.length;
      while (length > 0 && !shown.includes(text.slice(0, length))) length -= 1;
      window.looks.push(length);
      requestAnimationFrame(look);
    };
    look();
  }, WHOLE);

  /** Wait until the page listens to its job. */
  const follow = (t, call) => t.waitFor(async () => assert.ok((await follows(call)).some(({ docPath, stopped }) => docPath === JOB && !stopped), 'the page follows its job'), wait);

  // A job's document holds each value as JSON
  const asStored = (value) => (value === null ? null : JSON.stringify(value));

  /** The job stands like this from now on: `progress` and `result` as the texts they are. */
  const jobStands = (call, { progress = null, result = null, ...fields }) => call((loaded, job, docPath) => {
    window.follows.findLast((one) => one.docPath === docPath).send(job);
  }, { id: 'export1', name: 'notes-export', owner: 'uid-1', data: '{}', status: 'processing', progress: asStored(progress), result: asStored(result), error: null, ...fields }, JOB);

  /** Wait until the page shows so much of the text: every look since the last wait. */
  const showsText = async (t, call, text) => {
    await t.waitFor(async () => assert.strictEqual(await call(() => window.looks.at(-1)), text.length), wait);
    return call(() => window.looks.splice(0));
  };

  test('"Export" starts the job and shows its text grow, then the whole of it', async (t) => {
    const { call, requests } = await exporting(t);

    await jobStands(call, { progress: HALF });
    const looks = await showsText(t, call, HALF);
    await jobStands(call, { status: 'completed', progress: WHOLE, result: WHOLE });
    await showsText(t, call, WHOLE);

    assert.strictEqual(requests(EXPORT)[0].body.name, 'notes-export');
    assert.ok(new Set(looks).size > 5, `the text grew: ${looks.join(', ')}`);
    assert.deepStrictEqual(looks.filter((length, at) => at > 0 && length < looks[at - 1]), [], 'and never shrank');
  });

  test('the page loaded again in the middle of an export goes on with it, and starts no other', async (t) => {
    const { call, page, load, requests } = await exporting(t);
    await jobStands(call, { progress: HALF });
    await showsText(t, call, HALF);

    await page.reload();
    await load(modules, { stubs: FIRESTORE });
    await call(async ({ notes, omega }, config) => {
      await omega.initialize(config);
      await notes.default({ omega });
    }, CONFIG);
    await watchText(call);
    await follow(t, call);
    await jobStands(call, { progress: HALF });
    await showsText(t, call, HALF);
    await jobStands(call, { status: 'completed', progress: WHOLE, result: WHOLE });
    await showsText(t, call, WHOLE);

    assert.strictEqual(requests(EXPORT).length, 1);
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
