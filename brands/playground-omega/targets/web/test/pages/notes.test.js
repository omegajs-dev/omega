/**
 * The /notes page module (src/assets/js/pages/notes.js): loadNotes() draws what
 * GET /notes answers, escaped, each note with its delete button, the empty state
 * following the list; the page follows users/{uid} live, binds notes.created
 * (0 when absent) and stops the follow on sign-out. It loads through loadModule,
 * bundled as the asset build bundles it. The stand-ins are only for what node
 * lacks: `omega.request` (no backend here), the DOM elements and the
 * `document`/`window` FormManager reads, `omega.auth.listen` and
 * `omega.firestore` (the e2e lane drives the real ones), and an escapeHTML
 * escaping the same five characters as the client's.
 * Run (from this target): npx omega test test/pages/notes.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, loadModule } = require('@omega.js/web/test');
const path = require('node:path');

const MODULE_PATH = path.join(__dirname, '..', '..', 'src', 'assets', 'js', 'pages', 'notes.js');

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };

function note(id, text) {
  return { id, owner: 'uid-1', text, metadata: { created: { timestamp: '2026-09-25T12:00:00.000Z', timestampUNIX: 1790337600 } } };
}

function harness(notes) {
  const calls = [];
  const omega = {
    request: async (url, options) => {
      calls.push({ url, options });
      return { notes };
    },
    utilities: {
      escapeHTML: (text) => String(text).replace(/[&<>"']/g, (c) => ENTITIES[c]),
    },
  };

  return { omega, calls, $list: { innerHTML: 'stale' }, $empty: { hidden: false } };
}

// An element as much as the page and its FormManager touch: listeners, the
// state attribute, no controls, and the two properties renderNotes writes
function element(id) {
  return { id, innerHTML: '', hidden: false, setAttribute: () => {}, addEventListener: () => {}, querySelector: () => null, querySelectorAll: () => [] };
}

// The page's default export run against stand-ins that record the auth
// listener, every users/{uid} follow and its stop, and every bindings update
async function bootPage(t) {
  const elements = { 'notes-form': element('notes-form'), 'notes-list': element('notes-list'), 'notes-empty': element('notes-empty') };
  const { omega } = harness([]);
  const page = { listeners: [], follows: [], stops: 0, bindings: [] };

  omega.utilities.showNotification = () => {};
  omega.bindings = { update: (payload) => page.bindings.push(payload) };
  omega.auth = { listen: (callback) => page.listeners.push(callback) };
  omega.firestore = {
    doc: (docPath) => ({
      onSnapshot: (callback) => {
        page.follows.push({ docPath, callback });
        return () => { page.stops += 1; };
      },
    }),
  };

  const saved = { document: globalThis.document, window: globalThis.window };
  globalThis.document = { readyState: 'complete', getElementById: (id) => elements[id], addEventListener: () => {} };
  globalThis.window = { location: { search: '' }, addEventListener: () => {} };
  t.after(() => Object.assign(globalThis, saved));

  const { default: start } = await loadModule(MODULE_PATH, { omega });
  await start({ omega });

  return page;
}

describe('notes', () => {
  test('loadNotes draws what GET /notes answers, escaped', async () => {
    const { omega, calls, $list, $empty } = harness([
      note('n1', 'Buy milk'),
      note('n2', '<img src=x onerror=alert(1)>'),
    ]);
    const { loadNotes, NOTES_ROUTE } = await loadModule(MODULE_PATH, { omega });

    const drawn = await loadNotes({ omega, $list, $empty });

    assert.strictEqual(calls.length, 1, 'one request');
    assert.strictEqual(NOTES_ROUTE, '/notes', 'the backend\'s own notes function, never /omega/notes');
    assert.strictEqual(calls[0].url, `${NOTES_ROUTE}?limit=20`, 'a GET of the notes route');
    assert.strictEqual(calls[0].options, undefined, 'with no method or body, so fetch sends GET');

    assert.strictEqual(drawn.length, 2, 'it hands back the notes it drew');
    assert.match($list.innerHTML, /Buy milk/, 'the first note renders');
    assert.match($list.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/, 'a note\'s markup renders as text');
    assert.ok(!$list.innerHTML.includes('<img'), 'and never as markup');
    assert.match($list.innerHTML, /data-note-delete="n1"/, 'each note carries its delete button');
    assert.match($list.innerHTML, /data-note-delete="n2"/, 'every one of them');
    assert.strictEqual($empty.hidden, true, 'the empty state hides while notes exist');
  });

  test('an empty answer clears the list and shows the empty state', async () => {
    const { omega, $list, $empty } = harness([]);
    const { loadNotes } = await loadModule(MODULE_PATH, { omega });

    await loadNotes({ omega, $list, $empty });

    assert.strictEqual($list.innerHTML, '', 'nothing left from the last draw');
    assert.strictEqual($empty.hidden, false, 'the empty state shows');
  });

  test('the page binds notes.created from a live follow of users/{uid}, 0 with no notes key', async (t) => {
    const page = await bootPage(t);

    assert.strictEqual(page.listeners.length, 1, 'the page listens to auth once');
    page.listeners[0]({ user: { authenticated: true, uid: 'uid-1' } });

    assert.deepStrictEqual(page.follows.map((follow) => follow.docPath), ['users/uid-1'], 'it follows the user\'s own document');

    page.follows[0].callback({ data: () => ({ notes: { created: 4 } }) });
    assert.deepStrictEqual(page.bindings[page.bindings.length - 1], { notes: { created: 4 } });

    page.follows[0].callback({ data: () => ({ auth: { uid: 'uid-1' } }) });
    assert.deepStrictEqual(page.bindings[page.bindings.length - 1], { notes: { created: 0 } }, 'no notes key binds 0');
  });

  test('signing out stops the follow and starts no other', async (t) => {
    const page = await bootPage(t);

    page.listeners[0]({ user: { authenticated: true, uid: 'uid-1' } });
    assert.strictEqual(page.stops, 0, 'nothing stopped while signed in');

    page.listeners[0]({ user: { authenticated: false, uid: null } });

    assert.strictEqual(page.stops, 1, 'the follow stops on sign-out');
    assert.strictEqual(page.follows.length, 1, 'and no new follow starts');
  });
});
