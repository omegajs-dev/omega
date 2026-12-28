// Main finds out by itself who is signed in and what they pay for: at a start with a saved session, whose
// saved account its listeners hear first, after a sign-in by link, with no backend to reach, and when the
// date of a plan comes.
//
// Firebase is the suite's own Auth emulator, its session kept in a store of the case's that a real sign-in
// has filled, and the backend is a server in the app, which a case holds back or breaks. A start is auth's
// own, over again, as an app somebody has just opened makes it. The last case launches the built app
// itself, twice, since only a launch holds a link back.

const http = require('node:http');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, before, after, inApp, fixtureOnly, needs, applyEnv, mkTmp, SPAWN_TIMEOUT } = require('@omega.js/desktop/test');
const { startFirebase } = require('../../../dist/vendor/devkit/test/firebase-emulator.js');
const { linkApp, BRAND_ID } = require('../../lib/_link-app.js');

// Main reads no database, so nobody may
const RULES = "rules_version = '2'; service cloud.firestore { match /databases/{db}/documents { match /{document=**} { allow read, write: if false; } } }";

// What a listener of main's is told of a person, and of nobody.
const told = ({ uid }, plan, { stale = false, isSaved = false } = {}) => ({ uid, plan, stale, denied: false, isSaved });
// What it is told first at a start of an app that person has signed in to, before the backend has answered.
const saved = (person) => told(person, 'pro', { isSaved: true });
const NOBODY = told({ uid: null }, 'basic');

describe('main restores its account by itself', { skip: fixtureOnly() || needs('firebase', 'java') }, () => {
  let firebase = null;
  // Node's copy, which the checks read; the app reads the same two from OMEGA_TEST_AUTH_RESTORE.
  let ada = null;
  let bob = null;

  before(async () => {
    firebase = await startFirebase({ projectId: 'demo-omega-desktop-auth-restore', prefix: 'omega-desktop-auth-restore-', rules: RULES });
    [ada, bob] = [await firebase.account(), await firebase.account()];
    applyEnv({
      OMEGA_TEST_AUTH_RESTORE: JSON.stringify({ cloud: firebase.config.cloud, ports: firebase.ports, ada, bob }),
      OMEGA_TEST_FIXTURE_WINDOWLESS: '1',
    });
  });
  after(() => firebase?.stop());

  inApp('boot', ({ test: inAppTest, before: inAppBefore, after: inAppAfter, waitFor, omega, frameworkDistRoot, require }) => {
    const opened = [];    // each address main handed the system browser
    const reads = [];     // whose account main asked the backend for, in order
    const servers = [];
    const wins = [];
    // What the backend has of each person, by uid: their `record`, whether it `isBroken`, and `until`, what an answer waits for
    const backend = {};
    let given = null;     // the emulator and the two people, as Node's before handed them on
    let trips = null;     // devkit's sign-in trips: the website's answer
    let stamp = null;
    let env = null;       // devkit's applyEnv
    let api = null;
    let closed = null;    // a port nothing answers on
    let getFirebaseAuth = null;

    const vendored = (...at) => require(require('path').join(frameworkDistRoot, 'vendor', ...at));
    const turn = () => new Promise((resolve) => { setImmediate(resolve); });
    const plan = (id, more = {}) => ({ subscription: { product: { id }, status: 'active', ...more } });
    // What the emulator takes for a custom token of a person
    const tokenOf = ({ uid }) => JSON.stringify({ uid });

    async function serve(answer) {
      const server = require('http').createServer(answer);
      servers.push(server);
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      return server.address().port;
    }

    inAppBefore(async () => {
      given = JSON.parse(process.env.OMEGA_TEST_AUTH_RESTORE);
      trips = vendored('devkit', 'test', 'sign-in-trips.js');
      ({ applyEnv: env } = vendored('devkit', 'test', 'with-env.js'));
      ({ stamp } = vendored('account', 'stamp.js'));
      getFirebaseAuth = omega.auth._getFirebaseAuth;
      require('electron').shell.openExternal = async (address) => { opened.push(address); };

      api = await serve(async ({ url, headers }, response) => {
        if (url !== '/omega/user' || !headers.authorization) return response.writeHead(404).end();
        const uid = JSON.parse(Buffer.from(headers.authorization.split('.')[1], 'base64url')).user_id;
        const { record, isBroken, until } = backend[uid];
        reads.push(uid);
        await until;
        response.writeHead(isBroken ? 500 : 200, { 'content-type': 'application/json' });
        return response.end(JSON.stringify(isBroken ? {} : { user: record }));
      });
      closed = await serve(() => {});
      await new Promise((resolve) => servers.pop().close(resolve));

      omega.config.cloud = { provider: 'firebase', ...given.cloud };
      omega.config.dev = { origin: 'https://website.invalid', ports: { website: 4000 } };
      env({ OMEGA_HTTPS_PORT: undefined, OMEGA_AUTH_PORT: String(given.ports.auth) });
    });
    inAppAfter(() => Promise.all(servers.map((server) => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }))));

    /**
     * Start main's auth as an app that is opened does.
     * @param {Map} [kept] - Its session store, an empty one for an app nobody has signed in to.
     * @param {{hosting?: number, until?: Promise}} [options] - Where the backend is, and what the store's own answer waits for.
     * @returns {Promise<object[]>} What a listener hears that was there first, as it comes.
     */
    async function start(kept = new Map(), { hosting = api, until } = {}) {
      const { auth } = omega;
      // One Firebase app takes one session store, and holds whom it has restored
      if (auth._firebaseAuth) await auth._firebase.deleteApp(auth._firebaseAuth.app);
      await auth._resetForTests();
      env({ OMEGA_HOSTING_PORT: String(hosting) });
      Object.assign(auth, {
        _initialized: false,
        _firebaseAuth: null,
        // A test run by itself keeps no session
        _getFirebaseAuth: () => getFirebaseAuth.call(auth, {
          name: 'case',
          available: async () => true,
          async getItem(key) {
            await until;
            return kept.get(key) ?? null;
          },
          async setItem(key, value) { kept.set(key, value); },
          async removeItem(key) { kept.delete(key); },
        }),
      });

      const heard = [];
      auth.listen(({ user, stale, denied, saved: isSaved }) => heard.push({ uid: user.uid, plan: user.plan, stale, denied, isSaved: isSaved === true }));
      await auth.initialize(omega);
      return heard;
    }

    /** The session store of an app <person> has signed in to, with `pro` in their record; main's copy of the account is beside it. */
    async function signedInBefore(person) {
      omega.storage.delete('auth');
      backend[person.uid] = { record: plan('pro') };
      const kept = new Map();
      await start(kept);
      await omega.auth.signInWithCustomToken(tokenOf(person));
      await waitFor(() => omega.auth.user.uid === person.uid && kept.size > 0);
      return kept;
    }

    /**
     * Such an app, opened again, whose read of the account has reached the backend and waits there for `release()`.
     * <id> is the plan of their record by then.
     */
    async function readingAgain(person, id = 'pro') {
      const kept = await signedInBefore(person);
      const { promise, resolve: release } = Promise.withResolvers();
      backend[person.uid] = { record: plan(id), until: promise };
      const before = reads.length;
      const heard = await start(kept);
      await waitFor(() => reads.length > before);
      return { heard, release };
    }

    /** Give what the backend has sent by now the time to reach main, and main a turn to land it: each trip starts after it. */
    async function arrived() {
      for (let trip = 0; trip < 2; trip += 1) await (await fetch(`http://127.0.0.1:${api}/nothing`)).text();
      await turn();
    }

    /** A window of the app on its main view; it answers `page(code, ...args)`, which runs a function there. */
    async function openWindow() {
      const win = await omega.windows.create(`auth-restore-${reads.length}`, { view: 'main', show: false, persistBounds: false });
      wins.push(win);
      const page = (code, ...args) => win.webContents.executeJavaScript(`(${code})(...${JSON.stringify(args)})`, true);
      await waitFor(() => page(() => Boolean(window.__omegaInstance?.shell)));
      return page;
    }
    const closeWindows = () => wins.splice(0).forEach((win) => win.destroy());

    // ─── A start ───
    inAppTest('an app that starts with a saved session and no window tells its listeners the saved plan first, and once the backend has answered lands the person and the plan of now', async () => {
      const { heard, release } = await readingAgain(given.ada, 'max');
      const meanwhile = { state: omega.auth.state, heard: heard.slice() };

      release();
      await omega.auth.settled;
      const { uid, plan: id } = omega.auth.user;
      await turn();
      return { meanwhile, settled: { uid, plan: id }, heard, windows: require('electron').BrowserWindow.getAllWindows().length };
    }, (value) => assert.deepStrictEqual(value, {
      meanwhile: { state: null, heard: [saved(ada)] }, settled: { uid: ada.uid, plan: 'max' }, heard: [saved(ada), told(ada, 'max')], windows: 0,
    }));

    inAppTest('with nobody signed in `settled` ends with the signed-out user, and the backend is asked nothing', async () => {
      omega.storage.delete('auth');
      const before = reads.length;
      const heard = await start();
      await omega.auth.settled;
      await arrived();
      return { heard, asked: reads.length - before };
    }, (value) => assert.deepStrictEqual(value, { heard: [NOBODY], asked: 0 }));

    for (const [named, isKept, id] of [
      ['the plan it saved', true, 'pro'],
      ['the sign-in alone where it has saved none', false, 'basic'],
    ]) {
      inAppTest(`an app that starts with no backend to reach has ${named}, and says it is stale`, async () => {
        const kept = await signedInBefore(given.ada);
        if (!isKept) omega.storage.delete('auth');
        const heard = await start(kept, { hosting: closed });
        await omega.auth.settled;
        await turn();
        return heard;
      }, (heard) => assert.deepStrictEqual(heard, [...(isKept ? [saved(ada)] : []), told(ada, id, { stale: true })]));
    }

    inAppTest('a sign-in by link with no window open lands the account', async () => {
      omega.storage.delete('auth');
      backend[given.ada.uid] = { record: plan('pro') };
      const heard = await start();
      await omega.auth.settled;
      await turn();

      await omega.auth.signIn();
      const answer = trips.answerOf(opened.at(-1), { token: tokenOf(given.ada) });
      omega.deepLink.dispatch(`${omega.config.brand.id}://auth/token${new URL(answer).search}`);
      await waitFor(() => heard.length > 1);
      return { heard, windows: require('electron').BrowserWindow.getAllWindows().length };
    }, (value) => assert.deepStrictEqual(value, { heard: [NOBODY, told(ada, 'pro')], windows: 0 }));

    // ─── What comes while main reads ───
    inAppTest('while main reads, a window opens, reads the store and gets its theme; what main\'s own code asks of the account waits for the person', async () => {
      omega.storage.set('auth-restore-case', 'kept');
      const { release } = await readingAgain(given.ada);
      try {
        const page = await openWindow();
        const asked = omega.auth.getUser();
        const has = await page(async () => ({ stored: await window.desktop.storage.get('auth-restore-case'), theme: (await window.desktop.theme.get()).resolved }));
        const isReading = omega.auth.state === null;

        release();
        const { uid, plan: id } = await asked;
        return { stored: has.stored, isThemed: has.theme === omega.theme.resolved(), isReading, uid, plan: id };
      } finally {
        closeWindows();
      }
    }, (value) => assert.deepStrictEqual(value, { stored: 'kept', isThemed: true, isReading: true, uid: ada.uid, plan: 'pro' }));

    inAppTest('an account a window tells main of while main reads is the newer one: it lands, and the answer after it changes nothing', async () => {
      const { heard, release } = await readingAgain(given.ada);
      try {
        const page = await openWindow();
        const { uid, email } = given.ada;
        const { accepted } = await page((payload) => window.desktop.ipc.invoke('desktop:auth:account-resolved', payload), {
          uid, document: plan('max'), identity: { uid, email, displayName: 'Ada', photoURL: null, emailVerified: true },
        });
        release();
        await arrived();
        return { accepted, heard };
      } finally {
        closeWindows();
      }
    }, (value) => assert.deepStrictEqual(value, { accepted: true, heard: [saved(ada), told(ada, 'max')] }));

    inAppTest('the answer for a person who has signed out meanwhile never lands', async () => {
      const { heard, release } = await readingAgain(given.ada);
      await omega.auth.signOut();
      release();
      await arrived();
      return heard;
    }, (heard) => assert.deepStrictEqual(heard, [saved(ada), NOBODY]));

    inAppTest('the answer for a person after whom somebody else has signed in never lands', async () => {
      const { heard, release } = await readingAgain(given.ada);
      backend[given.bob.uid] = { record: plan('basic') };
      await omega.auth.signInWithCustomToken(tokenOf(given.bob));
      await waitFor(() => heard.some(({ uid }) => uid === given.bob.uid));
      release();
      await arrived();
      return heard;
    }, (heard) => assert.deepStrictEqual(heard, [saved(ada), NOBODY, told(bob, 'basic')], 'ada goes before the account of bob is read'));

    // ─── A sign-out while Firebase still looks for the session ───
    inAppTest('a sign-out asked while main still restores its session holds: the person is not back, nor at the next start', async () => {
      const kept = await signedInBefore(given.ada);
      const { promise, resolve: restored } = Promise.withResolvers();
      await start(kept, { until: promise });

      const signingOut = omega.auth.signOut();
      restored();
      await signingOut;
      await omega.auth.settled;
      await arrived();
      const { uid } = omega.auth.user;

      const next = await start(kept);
      await omega.auth.settled;
      await turn();
      return { uid, next };
    }, (value) => assert.deepStrictEqual(value, { uid: null, next: [NOBODY] }));

    inAppTest('that sign-out ends a sign-in that waited before it, and none the person has started after it', async () => {
      const kept = await signedInBefore(given.ada);
      backend[given.bob.uid] = { record: plan('basic') };
      const { promise, resolve: restored } = Promise.withResolvers();
      await start(kept, { until: promise });

      await omega.auth.signIn();
      const signingOut = omega.auth.signOut();
      await omega.auth.signIn();
      const [early, late] = opened.slice(-2);
      const judged = [
        omega.auth.finishSignIn(trips.answerOf(early, { token: tokenOf(given.ada) })),
        omega.auth.finishSignIn(trips.answerOf(late, { token: tokenOf(given.bob) })),
      ];
      restored();
      const accepted = await Promise.all(judged);
      await signingOut;
      await waitFor(() => omega.auth.user.uid === given.bob.uid);
      await arrived();
      return { accepted, uid: omega.auth.user.uid };
    }, (value) => assert.deepStrictEqual(value, { accepted: [false, true], uid: bob.uid }));

    // ─── The date of the plan ───
    for (const [named, isRenewed, id] of [
      ['with a new date the plan stays', true, 'pro'],
      ['with no answer it is over', false, 'basic'],
    ]) {
      // The date is two seconds ahead of the start it comes after
      const dateIn = (seconds) => stamp(Math.ceil(Date.now() / 1000) + seconds);
      const whenAsked = () => { backend[given.ada.uid] = isRenewed ? { record: plan('pro', { expires: dateIn(3600) }) } : { isBroken: true }; };

      inAppTest(`when the renewal date comes main asks the backend again: ${named}`, async () => {
        const kept = await signedInBefore(given.ada);
        backend[given.ada.uid] = { record: plan('pro', { expires: dateIn(2) }) };
        const before = reads.length;
        const heard = await start(kept);
        await omega.auth.settled;

        whenAsked();
        await waitFor(() => heard.length > 2, { timeout: 15000 });
        await arrived();
        return { heard, asked: reads.length - before };
      }, (value) => assert.deepStrictEqual(value, { heard: [saved(ada), told(ada, 'pro'), told(ada, id, { stale: !isRenewed })], asked: 2 }));

      inAppTest(`it asks for a plan it only kept as well, having started with no backend to reach: ${named}`, async () => {
        const kept = await signedInBefore(given.ada);
        omega.storage.set('auth.user.subscription.expires', dateIn(2));
        const before = reads.length;
        const heard = await start(kept, { hosting: closed });
        await omega.auth.settled;

        // The backend is there again, and nothing but the date has main ask
        whenAsked();
        env({ OMEGA_HOSTING_PORT: String(api) });
        await waitFor(() => heard.length > 2, { timeout: 15000 });
        await arrived();
        return { heard, asked: reads.length - before };
      }, (value) => assert.deepStrictEqual(value, { heard: [saved(ada), told(ada, 'pro', { stale: true }), told(ada, id, { stale: !isRenewed })], asked: 1 }));
    }
  });

  /**
   * A launched app Ada signed in to and closed, and the backend of every launch of the case, which answers with the
   * paid plan. `session` is what a next launch starts on, `asked` each address the backend was asked at, and
   * `holds(until)` has it wait before an answer.
   */
  async function closedSignedIn(t) {
    let until = null;
    const asked = [];
    const api = http.createServer(async ({ url }, response) => {
      asked.push(url);
      await until;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ user: { subscription: { product: { id: 'pro' }, status: 'active' } } }));
    });
    await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => {
      api.closeAllConnections();
      api.close(resolve);
    }));
    applyEnv({ OMEGA_HTTPS_PORT: undefined, OMEGA_HOSTING_PORT: String(api.address().port), OMEGA_AUTH_PORT: String(firebase.ports.auth) });

    const session = { file: path.join(mkTmp('auth-restore-'), 'session.json'), cloud: firebase.config.cloud };
    const closed = linkApp(t, { session: { ...session, token: JSON.stringify({ uid: ada.uid }) } });
    await closed.reached('session kept');
    await closed.reached('started');
    await closed.close();

    return { closed, session, asked, holds: (promise) => { until = promise; } };
  }

  test('runtime.log says who has signed in, who is back at the next start and who has signed out, by the id, and no line holds the address', async (t) => {
    const said = (lines) => lines.map((line) => line.match(/Signed (?:in|out): .*/)?.[0]).filter(Boolean);
    const { closed, session } = await closedSignedIn(t);
    const first = closed.logged();

    // The next launch clears the file of this one
    const app = linkApp(t, { session: { ...session, signsOut: true } }, { closed });
    await app.reached('signed out');
    await app.close();
    const second = app.logged();

    assert.deepStrictEqual([said(first), said(second)], [[`Signed in: uid=${ada.uid}`], [`Signed in: uid=${ada.uid}`, `Signed out: uid=${ada.uid}`]]);
    assert.deepStrictEqual([...first, ...second].filter((line) => line.includes(ada.email)), []);
  });

  test('a link of the brand\'s own that opens the app waits for the account, and its route has the person signed in', async (t) => {
    const { closed, session, asked, holds } = await closedSignedIn(t);
    const { promise, resolve: release } = Promise.withResolvers();
    holds(promise);
    asked.length = 0;
    const app = linkApp(t, { routes: [{ name: 'user', on: 'user/:id' }], session }, { argv: [`${BRAND_ID}://user/1`], closed });
    await app.reached('started');
    await t.waitFor(() => assert.ok(asked.includes('/omega/user'), 'main asks for the account'), { timeout: SPAWN_TIMEOUT });
    assert.deepStrictEqual(app.heard(), [], 'the account is still on its way');

    release();

    await t.waitFor(() => assert.deepStrictEqual(app.heard().map(({ by, user }) => ({ by, user })), [{ by: 'user', user: { uid: ada.uid, plan: 'pro' } }]), { timeout: SPAWN_TIMEOUT });
  });
});
