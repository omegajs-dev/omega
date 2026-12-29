/**
 * The notes panel of this project's OWN main view, in a real window of the
 * booted app (`inApp('boot', { view: 'main' })`) with the real preload and the
 * real main process behind it.
 *
 * Real events on the real DOM: a submit through FormManager, and an app-store
 * write whose change broadcast the page follows. The boot profile is signed
 * out, so a submit is refused before any request, until a case signs somebody in.
 *
 * NOTE: the frame is sent into the app as text, so a case closes over nothing
 * from this module; it waits with the frame's own `waitFor`.
 */

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('the main view\'s notes panel (real page, real preload)', () => {
  inApp('boot', { view: 'main' }, ({ test, waitFor }) => {
    test('signed out: the sign-in line shows and the list stays hidden', async () => {
      const signedOutShown = await waitFor(() => !document.getElementById('notes-signed-out').hidden, { timeout: 15000 });

      return {
        signedOutShown,
        signedInHidden: document.getElementById('notes-signed-in').hidden,
        listHidden: document.getElementById('notes-list').closest('[hidden]') !== null,
      };
    }, ({ signedOutShown, signedInHidden, listHidden }) => {
      assert.strictEqual(signedOutShown, true);
      assert.strictEqual(signedInHidden, true);
      assert.strictEqual(listHidden, true);
    });

    test('a submit while signed out shows the refusal and sends nothing', async () => {
      const $form = document.getElementById('notes-form');

      // FormManager marks the form ready once it owns the submit
      const ready = await waitFor(() => $form.getAttribute('data-form-state') === 'ready', { timeout: 15000 });

      document.getElementById('note-text').value = 'a note from the renderer test';
      $form.requestSubmit();

      const refused = await waitFor(() => [...document.querySelectorAll('.alert-danger')]
        .some(($alert) => $alert.textContent.includes('Sign in to save notes.')), { timeout: 15000 });

      return { ready, refused };
    }, ({ ready, refused }) => {
      assert.strictEqual(ready, true);
      assert.strictEqual(refused, true);
    });

    test('the count follows the app store: a write shows, a delete falls back to 0', async () => {
      const count = () => document.getElementById('notes-count').textContent;

      // The first paint reads the store; the form's readiness means the
      // change listener is attached too
      const ready = await waitFor(() => document.getElementById('notes-form').getAttribute('data-form-state') === 'ready', { timeout: 15000 });

      await window.desktop.storage.set('notes.count', 7);
      const written = await waitFor(() => count() === '7', { timeout: 15000 });

      await window.desktop.storage.delete('notes.count');
      const deleted = await waitFor(() => count() === '0', { timeout: 15000 });

      return { ready, written, deleted };
    }, ({ ready, written, deleted }) => {
      assert.strictEqual(ready, true);
      assert.strictEqual(written, true);
      assert.strictEqual(deleted, true);
    });
  });

  // From the main process, which signs the window in and holds its account back. Past the app are
  // Google's sign-in, the brand's API and Firestore, all clouds: the page's `fetch` answers for the
  // first two, and Firestore cannot be reached, which lands whoever signed in once a case says so.
  inApp('boot', ({ test, before, waitFor, omega }) => {
    const lines = [];
    let win = null;

    const inPage = (fn, ...args) => win.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);

    // Runs in the page. A token is unsigned and names its person: the SDK reads its claims alone
    const answerFetch = () => {
      const personOf = (token) => JSON.parse(atob(token.split('.')[1])).sub;
      const answers = {
        'accounts:signInWithCustomToken': ({ token }) => ({ idToken: token, refreshToken: token, expiresIn: '3600' }),
        'accounts:lookup': ({ idToken }) => ({ users: [{ localId: personOf(idToken), email: 'a@brand.test', displayName: personOf(idToken) }] }),
        '/v1/token': ({ refresh_token: token }) => ({ access_token: token, refresh_token: token, expires_in: '3600', user_id: personOf(token) }),
        '/notes': ({ text }, { method, headers }) => {
          if (method === 'POST') window.sent.push({ as: personOf(headers.Authorization), text });
          return { notes: [] };
        },
      };
      const read = (body = '{}') => (body.startsWith('{') ? JSON.parse(body) : Object.fromEntries(new URLSearchParams(body)));

      window.fetch = async (address, init = {}) => {
        const { hostname, pathname } = new URL(address.url ?? address);
        if (hostname.startsWith('firestore.')) await window.landing.promise;
        const key = Object.keys(answers).find((end) => pathname.endsWith(end));
        if (!key) throw new TypeError(`no answer for ${pathname}`);
        return Response.json(answers[key](read(init.body), init));
      };
    };

    before(async () => {
      win = await waitFor(() => omega.windows.get('main'));
      win.webContents.on('console-message', ({ message }) => { lines.push(message); });
      await waitFor(() => inPage(() => document.querySelector('#notes-form[data-form-state="ready"]') !== null));
      await inPage(answerFetch);
    });

    // Sign the window in as main has it do, up to the moment Firebase names them: their account is on its way
    const signIn = async (uid) => {
      const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64');
      await inPage(() => { window.landing = Promise.withResolvers(); });
      omega.ipc.send(win.webContents, 'desktop:auth:sign-in-with-token', { token: `${part({ alg: 'none' })}.${part({ sub: uid, iat: 0, exp: 4102444800 })}.x` });
      await waitFor(() => lines.some((line) => line.includes(`Signed in: uid=${uid}`)));
    };
    const land = () => inPage(() => { window.landing.resolve(); });

    // Whom the window shows, null for nobody
    const shown = () => inPage(() => {
      const $line = document.getElementById('notes-signed-in');
      return $line.hidden ? null : $line.querySelector('strong').textContent;
    });
    const begin = () => inPage(() => {
      window.sent = [];
      document.querySelectorAll('.alert').forEach(($alert) => $alert.remove());
    });
    // Press "Save", and "Save selection as note" of the context menu; both have reached the page as it returns
    const save = async ({ typed, selected }) => {
      await inPage((text) => {
        document.getElementById('note-text').value = text;
        document.getElementById('notes-form').requestSubmit();
      }, typed);
      omega.contextMenu.buildItems({ selectionText: selected, isEditable: false, editFlags: {} }, win.webContents)
        .find((item) => item.id === 'save-note').click();
      await inPage(() => window.desktop.ipc.invoke('notes:count'));
    };
    // What came of `count` presses: what was sent, and as whom, and what the page said instead
    const outcome = (count) => waitFor(() => inPage((wanted) => {
      const refused = [...document.querySelectorAll('.alert-danger')].map(($alert) => $alert.textContent.trim());
      return window.sent.length + refused.length >= wanted && { sent: window.sent, refused };
    }, count));

    test('a note saved while the account of whoever signed in is still on its way goes out as them, once it is there', async () => {
      await begin();
      await signIn('ada');
      const shownBefore = await shown();

      await save({ typed: 'typed', selected: 'selected' });
      await land();

      return { shownBefore, ...await outcome(2) };
    }, ({ shownBefore, sent, refused }) => {
      assert.strictEqual(shownBefore, null, 'the premise: the window knows nobody yet');
      assert.deepStrictEqual(refused, []);
      assert.deepStrictEqual(sent.toSorted((one, other) => one.text.localeCompare(other.text)), [{ as: 'ada', text: 'selected' }, { as: 'ada', text: 'typed' }]);
    });

    test('a note one person saves while the account of the next one is on its way is not sent, and the page says why', async () => {
      await signIn('bob');
      await land();
      await waitFor(async () => await shown() === 'bob');
      await begin();
      await signIn('cleo');
      const shownBefore = await shown();

      await save({ typed: 'typed', selected: 'selected' });
      await land();

      return { shownBefore, ...await outcome(2) };
    }, ({ shownBefore, sent, refused }) => {
      const words = 'Somebody else is signed in now, so nothing was sent. Check who is signed in and try again.';
      assert.strictEqual(shownBefore, 'bob', 'the premise: the window still shows the one who pressed');
      assert.deepStrictEqual(sent, []);
      assert.deepStrictEqual(refused, [words, words]);
    });
  });
});
