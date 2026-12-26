// Main-process tests for lib/storage.js: round-trip, dot-notation, persistence, broadcast, the
// two keys no page may reach, and a page of another site, which reaches none.
//
// `omega` is a fully-initialized @omega.js/desktop main instance (skipWindowCreation: true).

const http = require('node:http');
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');
const { notePrinted } = require('../../lib/_printed-during.js');

// Main's own copy of the signed-in account, as the store holds it.
const COPY = { user: { uid: 'ada', email: 'ada@brand.test' } };

// Ways to write the copy's key, a part of it, or something near it: some name the copy to the store, some another place.
const SPELLINGS = [
  'auth', 'auth.user', 'auth.user.email', '\\auth', 'a\\uth', 'aut\\h', '\\auth.\\user', '\\auth.user.email', 'auth\\', 'auth.', 'auth..user', 'auth[0]', 'auth[user]',
  '[auth]', '.auth', 'auth\\.user', ' auth', '*', '', '__proto__', 'constructor', null, ['auth'], ['auth', 'user'], { auth: { user: { uid: 'eve' } } },
];

// All that main keeps for itself: what it is, its key, a value, a word of that value a page must never see, and the keys to try.
const MAINS_OWN = [
  { what: 'the copy of the account', key: 'auth', kept: COPY, secret: 'ada', spellings: SPELLINGS },
  {
    what: 'the one-time value of a sign-in',
    key: 'signIn',
    kept: { state: 'one-time-value', expires: 4102444800000 },
    secret: 'one-time-value',
    spellings: ['signIn', 'signIn.state', '\\signIn', 'sign\\In.state', 'signIn[0]', 'signIn.', '[signIn]', ['signIn'], { signIn: { state: 'eve', expires: 4102444800000 } }],
  },
];

/**
 * Run `fn` with a page of the brand's website in a real window: it may ask main for the store, as the app's own pages may.
 * @param {object} omega - The booted main instance.
 * @param {function({ask: Function, heard: Function}): Promise<*>} fn - `ask(verb, payload)` is the page's own call, answered
 *   `{ value }` or `{ isRefused: true }`, and `heard()` each change main has told the window of so far.
 * @param {{isElsewhere?: boolean}} [options] - `isElsewhere`: the website stands at another address, so the page is another site's.
 * @returns {Promise<*>} What `fn` answers.
 */
async function withPage(omega, fn, { isElsewhere = false } = {}) {
  const { BrowserWindow } = require('electron');
  const { dev } = omega.config;
  const site = http.createServer((request, response) => response.end('<p>a page in a window</p>'));
  const win = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false } });
  const run = (code, ...args) => win.webContents.executeJavaScript(`(${code})(...${JSON.stringify(args)})`);
  const ask = (verb, payload = {}) => run((channel, sent) => require('electron').ipcRenderer.invoke(channel, sent).then(
    (value) => ({ value: value ?? null }), () => ({ isRefused: true }),
  ), verb === 'device' ? 'desktop:context:get' : `desktop:storage:${verb}`, payload);

  try {
    await new Promise((resolve) => { site.listen(0, '127.0.0.1', resolve); });
    const address = `http://127.0.0.1:${site.address().port}`;
    omega.config.dev = { ...dev, origin: isElsewhere ? 'https://website.invalid' : address };
    await win.loadURL(address);
    await run(() => {
      window.heard = [];
      require('electron').ipcRenderer.on('desktop:storage:change', (event, change) => { window.heard.push(change); });
    });
    return await fn({
      ask,
      async heard() {
        // A round trip: what main told the window by now has arrived
        await ask('get', { key: 'a-round-trip' });
        return run(() => JSON.parse(JSON.stringify(window.heard)));
      },
    });
  } finally {
    win.destroy();
    site.closeAllConnections();
    site.close();
    omega.config.dev = dev;
  }
}

// Whether something handed to a page holds any of what main keeps for itself.
const holds = (value, secret) => JSON.stringify(value).includes(secret);

describe('storage (main)', () => {
  inApp('main', ({ test, after, steps, omega }) => {
    const step = steps();
    after(async () => {
      omega.storage.clear();
    });

    test('set + get round-trip', step(() => {
      omega.storage.set('hello', 'world');
      return omega.storage.get('hello');
    }), (value) => assert.strictEqual(value, 'world'));

    test('get returns default when missing', step(() => ({
      fallback: omega.storage.get('nope', 'fallback'),
      missing: typeof omega.storage.get('nope'),
    })), ({ fallback, missing }) => {
      assert.strictEqual(fallback, 'fallback');
      assert.strictEqual(missing, 'undefined');
    });

    test('has reflects presence', step(() => {
      omega.storage.set('present', 1);
      return { present: omega.storage.has('present'), absent: omega.storage.has('absent') };
    }), ({ present, absent }) => {
      assert.strictEqual(present, true);
      assert.strictEqual(absent, false);
    });

    test('delete removes the key', step(() => {
      omega.storage.set('temp', 'x');
      omega.storage.delete('temp');
      return omega.storage.has('temp');
    }), (value) => assert.strictEqual(value, false));

    test('dot-notation nested paths', step(() => {
      omega.storage.set('window.main.bounds', { x: 10, y: 20, w: 800, h: 600 });
      return { bounds: omega.storage.get('window.main.bounds'), width: omega.storage.get('window.main.bounds.w') };
    }), ({ bounds, width }) => {
      assert.deepStrictEqual(bounds, { x: 10, y: 20, w: 800, h: 600 });
      assert.strictEqual(width, 800);
    });

    test('onChange fires for the watched key', step(async () => {
      const calls = [];
      const unsub = omega.storage.onChange('watched', (value, previous) => {
        calls.push({ value, previous });
      });
      omega.storage.set('watched', 'first');
      omega.storage.set('watched', 'second');
      unsub();
      omega.storage.set('watched', 'third'); // should NOT fire after unsub
      return { calls };
    }), ({ calls }) => {
      assert.strictEqual(calls.length, 2);
      assert.strictEqual(calls[0].value, 'first');
      assert.strictEqual(calls[1].value, 'second');
      assert.strictEqual(calls[1].previous, 'first');
    });

    test('main\'s copy of the account is no page\'s: a window gets its default, changes nothing and hears of no change, while main and every other key work as before', step(() => withPage(omega, async ({ ask, heard }) => {
      const uid = () => omega.storage.get('auth.user.uid');
      omega.storage.set('auth', COPY);
      omega.storage.set('author', 'Bob');
      omega.storage.set('notes', { count: 1 });

      const page = {
        whole: await ask('get', { key: 'auth', def: 'none' }),
        under: await ask('get', { key: 'auth.user.email', def: 'none' }),
        set: await ask('set', { key: 'auth', val: { user: { uid: 'eve' } } }),
        setUnder: await ask('set', { key: 'auth.user.uid', val: 'eve' }),
        delete: await ask('delete', { key: 'auth' }),
        deleteUnder: await ask('delete', { key: 'auth.user' }),
        setNoText: await ask('set', { key: { auth: { user: { uid: 'eve' } } } }),
        getNoText: await ask('get', { key: ['auth'], def: 'none' }),
        kept: uid(),
      };
      await ask('set', { key: 'notes.count', val: 2 });
      const others = [await ask('get', { key: 'author' }), await ask('get', { key: 'notes.count' })];

      omega.storage.set('auth.user.uid', 'grace');
      const main = [uid()];
      omega.storage.delete('auth');
      main.push(omega.storage.has('auth'));
      return { page, others, main, heard: (await heard()).map(({ key }) => key) };
    })), ({ page, others, main, heard }) => {
      const refused = { isRefused: true };
      assert.deepStrictEqual(page, {
        whole: { value: 'none' }, under: { value: 'none' }, set: refused, setUnder: refused, delete: refused, deleteUnder: refused, setNoText: refused, getNoText: { value: 'none' }, kept: 'ada',
      });
      assert.deepStrictEqual(others, [{ value: 'Bob' }, { value: 2 }]);
      assert.deepStrictEqual(main, ['grace', false]);
      assert.deepStrictEqual(heard, ['author', 'notes', 'notes.count']);
    });

    // What counts is the place in the store a key names, however it is written
    for (const { what, key: own, kept, secret, spellings } of MAINS_OWN) {
      test(`no spelling of its key leads a page to ${what}, to read it, to change it or to hear of it`, step(() => withPage(omega, async ({ ask, heard }) => {
        omega.storage.set(own, kept);
        const [given, changed] = [[], []];

        for (const key of spellings) {
          const answers = [await ask('has', { key }), await ask('get', { key, def: 'none' })];
          if (answers[0].value === true || holds(answers, secret)) given.push(JSON.stringify(key));
        }
        for (const key of spellings) {
          for (const verb of ['set', 'delete']) {
            await ask(verb, { key, val: 'eve' });
            if (JSON.stringify(omega.storage.get(own)) === JSON.stringify(kept)) continue;
            changed.push(`${verb} ${JSON.stringify(key)}`);
            omega.storage.set(own, kept);
          }
        }
        return { given, changed, isTold: holds(await heard(), secret) };
      })), (value) => assert.deepStrictEqual(value, { given: [], changed: [], isTold: false }));
    }

    test('a page that clears the store leaves all that main keeps for itself and takes the rest, and no window is told of what stayed', step(() => withPage(omega, async ({ ask, heard }) => {
      for (const { key, kept } of MAINS_OWN) omega.storage.set(key, kept);
      omega.storage.set('notes', { count: 1 });

      const { isRefused = false } = await ask('clear');

      const told = await heard();
      return {
        isRefused,
        stayed: MAINS_OWN.map(({ key }) => omega.storage.get(key)),
        hasNotes: omega.storage.has('notes'),
        isTold: MAINS_OWN.some(({ secret }) => holds(told, secret)),
      };
    })), (value) => assert.deepStrictEqual(value, { isRefused: false, stayed: MAINS_OWN.map(({ kept }) => kept), hasNotes: false, isTold: false }));

    // A brand's own web view gives a page of any site the preload, and with it every message of main.
    test('a page of another site is refused the store and the facts of the device, with one line in the log each, and hears of no change; a page of the website is not', step(async () => {
      const visit = (options) => withPage(omega, async ({ ask, heard }) => {
        omega.storage.clear();
        omega.storage.set('notes', 'kept');
        const { text, stop } = notePrinted();
        const refused = [];
        for (const verb of ['get', 'has', 'set', 'delete', 'device', 'clear']) {
          const { isRefused } = await ask(verb, { key: verb === 'set' ? 'remoteConfig' : 'notes', val: { status: 'maintenance' } });
          if (isRefused) refused.push(verb);
        }
        stop();
        return {
          refused,
          lines: text().match(/^\[@omega\.js\/desktop:ipc\] .*refused: /gm)?.length ?? 0,
          left: { notes: omega.storage.get('notes', null), remoteConfig: omega.storage.get('remoteConfig', null) },
          heard: (await heard()).map(({ key }) => key),
        };
      }, options);

      return { website: await visit(), elsewhere: await visit({ isElsewhere: true }) };
    }), (value) => assert.deepStrictEqual(value, {
      website: { refused: [], lines: 0, left: { notes: null, remoteConfig: null }, heard: ['*', 'notes', 'remoteConfig', 'notes', '*'] },
      elsewhere: { refused: ['get', 'has', 'set', 'delete', 'device', 'clear'], lines: 6, left: { notes: 'kept', remoteConfig: null }, heard: [] },
    }));

    test('clear empties the store', step(() => {
      omega.storage.set('a', 1);
      omega.storage.set('b', 2);
      omega.storage.clear();
      return { a: omega.storage.has('a'), b: omega.storage.has('b') };
    }), ({ a, b }) => {
      assert.strictEqual(a, false);
      assert.strictEqual(b, false);
    });

    test('getPath returns the on-disk file location', step(() => {
      const p = omega.storage.getPath();
      return { type: typeof p, p };
    }), ({ type, p }) => {
      assert.strictEqual(type, 'string');
      assert.match(p, /omega-storage\.json$/);
    });
  });
});
