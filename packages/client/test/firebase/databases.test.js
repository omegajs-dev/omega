/**
 * The channel a page holds while Firebase makes databases in it, the module alone, over the real
 * Firebase SDK in a real page. What it is for, a page left in the middle of its start, is walked
 * from page to page in web's test/auth/left-early.test.js.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, clientPage, PAGE_CONFIG, SRC, SPAWN_TIMEOUT } = require('../lib/door.js');

const CHANNEL = 'omega:firebase-databases';
const WARNING = 'Firebase does not tell when its databases are there, so Back loads this page anew:';

const APP = { apiKey: 'test-key', projectId: 'test', appId: '1:1:web:1' };
const FIREBASE = { ...PAGE_CONFIG, cloud: { config: APP } };

// The SDK's browser files, so the case holds the one Firebase its page loads.
const FIREBASE_DIR = path.dirname(require.resolve('firebase/package.json'));
const sdk = (name) => path.join(FIREBASE_DIR, name, 'dist', 'esm', 'index.esm.js');
const modules = { databases: path.join(SRC, 'modules', 'firebase-databases.js'), sdkApp: sdk('app'), sdkAuth: sdk('auth') };

/** A page that listens on the channel. `heard()` is what came since it was asked last. */
async function listening() {
  const { call, clock, page } = await clientPage({ modules });
  const warnings = [];
  page.on('console', (line) => { if (line.type() === 'warn' && line.text().includes(WARNING)) warnings.push(line.text()); });
  await call((given, name) => {
    window.__heard = [];
    window.__ear = new BroadcastChannel(name);
    window.__ear.onmessage = ({ data }) => { window.__heard.push(data); };
  }, CHANNEL);

  // The page's own word goes last, so once it is there all that was sent before it is too.
  const heard = () => call(async (given, name) => {
    const own = new BroadcastChannel(name);
    const came = new Promise((resolve) => { window.__ear.addEventListener('message', ({ data }) => { if (data === 'read to here') resolve(); }); });
    own.postMessage('read to here');
    await came;
    own.close();
    return window.__heard.splice(0).filter((data) => data !== 'read to here');
  }, CHANNEL);
  return { call, clock, heard, warnings };
}

describe('firebase-databases', () => {
  test('announceStart: with a Firebase that has no heartbeat service the start goes on, the channel stays held, and the page warns once', async (t) => {
    const { call, clock, heard, warnings } = await listening();
    const isSame = await call(async ({ databases, sdkApp, sdkAuth }, config) => {
      const app = sdkApp.initializeApp(config);
      app.container.providers.delete('heartbeat');
      const auth = sdkAuth.getAuth(app);
      const answer = databases.announceStart(app, auth);
      await auth.authStateReady();
      return answer === auth;
    }, APP);
    assert.strictEqual(isSame, true, 'it answers the auth it was handed');

    // Only now: Firebase finds out who is signed in on a clock that runs.
    await clock.pause();
    await clock.advance(700);
    await heard();
    await clock.advance(250);
    assert.notDeepStrictEqual(await heard(), [], 'the sign-in is ready, and messages still come');

    await t.waitFor(() => assert.strictEqual(warnings.length, 1), { timeout: SPAWN_TIMEOUT });
  });

  for (const [how, isRefused] of [['fulfilled', false], ['rejected', true]]) {
    test(`announceDatabases: a ${how} promise ends the messages after the first`, async () => {
      const { call, clock, heard } = await listening();
      await call(({ databases }, refused) => {
        databases.announceDatabases(refused ? Promise.reject(new Error('no database')) : Promise.resolve());
      }, isRefused);

      await clock.pause();
      await clock.advance(1000);
      assert.deepStrictEqual(await heard(), ['making']);
    });
  }

  for (const [named, isRefused] of [['has no BroadcastChannel', false], ['refuses one with a SecurityError', true]]) {
    test(`a browser that ${named}: the page's start goes on, and neither call throws`, async () => {
      const { call, clock } = await clientPage({ modules });
      const seen = await call(async ({ omega, databases }, config, refused) => {
        if (refused) window.BroadcastChannel = class { constructor() { throw new DOMException('Access is denied', 'SecurityError'); } };
        else delete window.BroadcastChannel;

        await omega.initialize(config);
        await omega.auth.settled;
        const isSame = databases.announceStart(omega.firebaseApp, omega.firebaseAuth) === omega.firebaseAuth;
        databases.announceDatabases(new Promise(() => {}));
        return { isSame, authenticated: omega.auth.user.authenticated };
      }, FIREBASE, isRefused);
      assert.deepStrictEqual(seen, { isSame: true, authenticated: false });

      // The databases are never there, so a message that would throw later has its turn too.
      await clock.pause();
      await clock.advance(1000);
    });
  }
});
